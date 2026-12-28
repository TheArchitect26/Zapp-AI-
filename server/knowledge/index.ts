import crypto from 'crypto';
import { db, withSqliteBusyRetry } from '../db.ts';
import { probeScientificTools } from './compute-tools.ts';
import {
  ensureConnectorRegistrySeeded,
  KNOWLEDGE_CONNECTORS,
  listKnowledgeConnectors,
  mapDocumentRow,
  syncKnowledgeConnector,
  type SafeFetchFn,
} from './connectors.ts';
import { getContradictions, getEvidenceSummaryCounts } from './evidence-engine.ts';
import { getFreshnessReport, refreshAllDocumentFreshness } from './freshness.ts';
import {
  buildSparseEmbeddingVector,
  computeKeywordOverlapScore,
  cosineSimilaritySparse,
  tokenizeTechnicalText,
} from './hybrid-search.ts';
import { listReproducibleExperiments } from './reproducible-testing.ts';
import type {
  KnowledgeConnectorId,
  KnowledgeDocument,
  KnowledgeDomain,
  KnowledgeOverviewPayload,
  KnowledgeRetrievalPlan,
  KnowledgeRetrievalResponse,
  KnowledgeSearchResult,
  KnowledgeSyncResult,
} from '../../shared/knowledge.ts';

export * from './connectors.ts';
export * from './compute-tools.ts';
export * from './evidence-engine.ts';
export * from './freshness.ts';
export * from './hybrid-search.ts';
export * from './licensing.ts';
export * from './reproducible-testing.ts';

const DOMAIN_RULES: Array<{ domain: KnowledgeDomain; re: RegExp }> = [
  { domain: 'cybersecurity_threats', re: /\b(cve|ghsa|osv|nvd|epss|kev|vulnerabilit|exploit|xss|ssrf|sql injection|csrf|auth|security|threat|advisory|ransomware|zero-day|patch|owasp)\b/i },
  { domain: 'oss_dependencies', re: /\b(npm|pypi|dependency|dependencies|package\.json|semver|upgrade|release|changelog|github|open[- ]source|license|licence|spdx|library|sdk)\b/i },
  { domain: 'mathematics_stats', re: /\b(theorem|proof|equation|calculus|matrix|eigenvalue|probability|bayesian|regression|variance|std|brier|statistic|distribution|hypothesis|quadratic|integral|derivative|sympy)\b/i },
  { domain: 'ml_neural_networks', re: /\b(neural|transformer|llm|embedding|fine-tun|gradient|backprop|overfitting|leakage|pytorch|tensorflow|jax|scikit|hugging ?face|dataset|benchmark|loss|attention|diffusion)\b/i },
  { domain: 'ai_agents_orchestration', re: /\b(agent|orchestrat|multi-agent|tool[- ]call|mcp|planner|workflow|collective|routing|debate|critic|judge|self-improv|autonom)\b/i },
  { domain: 'data_scientific_computing', re: /\b(pandas|numpy|scipy|dataframe|csv|time[- ]series|simulation|scientific|forecast|signal|optimization|clustering|pca|anova)\b/i },
  { domain: 'academic_research', re: /\b(arxiv|paper|journal|doi|citation|peer[- ]review|study|meta-analysis|preprint|openalex|semantic scholar|crossref)\b/i },
  { domain: 'latest_tech_ai', re: /\b(latest|recent|today|new release|2025|2026|announcement|breaking|update|trend|news)\b/i },
  { domain: 'software_engineering', re: /\b(code|typescript|javascript|python|node|sqlite|express|react|api|refactor|debug|test|architecture|database|concurrency|performance|latency|algorithm)\b/i },
];

/**
 * Intelligent Retrieval Orchestrator: inspects a query and decides which knowledge domains,
 * connectors, freshness requirements, independent multi-source checks, and math/code/security
 * checks are needed.
 */
export function planKnowledgeRetrieval(query: string): KnowledgeRetrievalPlan {
  const text = String(query || '').trim();
  const domains: KnowledgeDomain[] = [];
  const rationale: string[] = [];

  for (const rule of DOMAIN_RULES) {
    if (rule.re.test(text)) {
      domains.push(rule.domain);
    }
  }
  if (domains.length === 0) {
    domains.push('software_engineering', 'latest_tech_ai');
    rationale.push('Defaulted to software_engineering and latest_tech_ai for broad technical lookup.');
  } else {
    rationale.push(`Matched domains: ${domains.join(', ')}.`);
  }

  const selectedSet = new Set<KnowledgeConnectorId>();
  for (const def of KNOWLEDGE_CONNECTORS) {
    if (def.domains.some((d) => domains.includes(d))) {
      selectedSet.add(def.id);
    }
  }

  const needsFreshInfo =
    domains.includes('cybersecurity_threats') ||
    domains.includes('latest_tech_ai') ||
    domains.includes('oss_dependencies') ||
    /\b(latest|recent|current|today|new|2026|patch|advisory|cve)\b/i.test(text);

  const needsMathComputation =
    domains.includes('mathematics_stats') ||
    /\b(calculate|compute|prove|solve|regression|variance|brier|mean|median|p-value|confidence interval)\b/i.test(text);

  const needsCodeExecutionCheck =
    domains.includes('software_engineering') &&
    /\b(test|verify|benchmark|run|reproduce|debug|fix|patch|refactor)\b/i.test(text);

  const needsSecurityCheck =
    domains.includes('cybersecurity_threats') ||
    /\b(auth|token|secret|injection|ssrf|xss|sandbox|permission|rbac|vulnerability)\b/i.test(text);

  const needsMultipleIndependentSources =
    needsSecurityCheck ||
    domains.includes('academic_research') ||
    domains.includes('ml_neural_networks') ||
    /\b(verify|compare|audit|research|evidence|fact[- ]check)\b/i.test(text);

  if (needsFreshInfo) rationale.push('Freshness check required (volatile domain or recency cue).');
  if (needsMultipleIndependentSources) rationale.push('Cross-verify across multiple independent sources.');
  if (needsMathComputation) rationale.push('Prefer verifiable computation over narrative estimation.');
  if (needsSecurityCheck) rationale.push('Apply advisory/security verification (NVD/OSV/GHSA/CISA KEV).');

  return {
    domains,
    selectedConnectors: [...selectedSet],
    needsFreshInfo,
    needsMultipleIndependentSources,
    needsMathComputation,
    needsCodeExecutionCheck,
    needsSecurityCheck,
    rationale,
  };
}

export function searchKnowledgeDocumentsHybrid(params: {
  query: string;
  domains?: KnowledgeDomain[];
  connectorIds?: KnowledgeConnectorId[];
  limit?: number;
  includeStale?: boolean;
  minTrustScore?: number;
}): KnowledgeSearchResult[] {
  const queryText = String(params.query || '').trim();
  const qTokens = tokenizeTechnicalText(queryText);
  const qVec = buildSparseEmbeddingVector(queryText);
  const safeLimit = Math.max(1, Math.min(40, params.limit ?? 8));

  const where: string[] = [];
  const args: unknown[] = [];
  if (params.domains && params.domains.length > 0) {
    where.push(`domain IN (${params.domains.map(() => '?').join(',')})`);
    args.push(...params.domains);
  }
  if (params.connectorIds && params.connectorIds.length > 0) {
    where.push(`connector_id IN (${params.connectorIds.map(() => '?').join(',')})`);
    args.push(...params.connectorIds);
  }
  if (params.includeStale === false) {
    where.push(`freshness_status NOT IN ('stale', 'superseded')`);
  }
  if (params.minTrustScore !== undefined) {
    where.push(`trust_score >= ?`);
    args.push(params.minTrustScore);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const rows = db
    .prepare(`SELECT * FROM zkn_documents ${whereSql} ORDER BY updated_at DESC LIMIT 250`)
    .all(...args) as Array<Record<string, unknown>>;

  const scored: KnowledgeSearchResult[] = [];
  for (const r of rows) {
    const doc = mapDocumentRow(r);
    const vec = JSON.parse(String(r.vector_json || '{}')) as Record<string, number>;
    const docTextLower = `${doc.title} ${doc.summary} ${doc.excerpt} ${doc.versionTag}`.toLowerCase();

    const keywordScore = qTokens.length > 0
      ? computeKeywordOverlapScore(qTokens, docTextLower, doc.keywords)
      : 0.25;
    const vectorScore = qTokens.length > 0 ? cosineSimilaritySparse(qVec, vec) : 0.2;

    if (qTokens.length > 0 && keywordScore === 0 && vectorScore < 0.08) {
      continue;
    }

    const trustBoost = (doc.trustScore / 100) * 0.22;
    const freshnessBoost =
      doc.freshnessStatus === 'fresh'
        ? 0.1
        : doc.freshnessStatus === 'aging'
        ? 0.04
        : doc.freshnessStatus === 'stale'
        ? -0.08
        : doc.freshnessStatus === 'superseded'
        ? -0.2
        : 0;
    const communityPenalty = doc.isUnverifiedCommunity ? -0.06 : 0;

    const combinedScore = Math.max(
      0,
      Number((keywordScore * 0.45 + vectorScore * 0.35 + trustBoost + freshnessBoost + communityPenalty).toFixed(4))
    );

    const freshnessNote =
      doc.freshnessStatus === 'fresh'
        ? 'Fresh'
        : doc.staleWarning || `Status: ${doc.freshnessStatus}`;

    scored.push({
      document: doc,
      keywordScore,
      vectorScore,
      combinedScore,
      freshnessNote,
    });
  }

  return scored
    .sort((a, b) => b.combinedScore - a.combinedScore)
    .slice(0, safeLimit);
}

export function listKnowledgeDocuments(filters?: {
  domain?: KnowledgeDomain;
  connectorId?: KnowledgeConnectorId;
  freshnessStatus?: KnowledgeDocument['freshnessStatus'];
  limit?: number;
}): KnowledgeDocument[] {
  const where: string[] = [];
  const args: unknown[] = [];
  if (filters?.domain) {
    where.push('domain = ?');
    args.push(filters.domain);
  }
  if (filters?.connectorId) {
    where.push('connector_id = ?');
    args.push(filters.connectorId);
  }
  if (filters?.freshnessStatus) {
    where.push('freshness_status = ?');
    args.push(filters.freshnessStatus);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const safeLimit = Math.max(1, Math.min(200, filters?.limit ?? 50));
  const rows = db
    .prepare(`SELECT * FROM zkn_documents ${whereSql} ORDER BY retrieved_at DESC LIMIT ?`)
    .all(...args, safeLimit) as Array<Record<string, unknown>>;
  return rows.map(mapDocumentRow);
}

const QUERY_CACHE_TTL_MS = 5 * 60_000;

export function retrieveTechnicalKnowledge(params: {
  query: string;
  domains?: KnowledgeDomain[];
  limit?: number;
  bypassCache?: boolean;
}): KnowledgeRetrievalResponse {
  ensureConnectorRegistrySeeded();
  const query = String(params.query || '').trim();
  const limit = Math.max(1, Math.min(25, params.limit ?? 6));
  const cacheKey = crypto
    .createHash('sha256')
    .update(`${query.toLowerCase()}|${(params.domains || []).sort().join(',')}|${limit}`)
    .digest('hex');

  const nowMs = Date.now();
  if (!params.bypassCache) {
    const cached = db
      .prepare(`SELECT payload_json, expires_at FROM zkn_query_cache WHERE cache_key = ?`)
      .get(cacheKey) as { payload_json: string; expires_at: string } | undefined;
    if (cached && Date.parse(cached.expires_at) > nowMs) {
      const parsed = JSON.parse(cached.payload_json) as KnowledgeRetrievalResponse;
      return { ...parsed, fromCache: true };
    }
  }

  const plan = planKnowledgeRetrieval(query);
  const searchDomains = params.domains && params.domains.length > 0 ? params.domains : plan.domains;
  const results = searchKnowledgeDocumentsHybrid({
    query,
    domains: searchDomains,
    limit,
    includeStale: true,
  });

  // Fallback across all domains if domain-scoped search yielded zero hits
  const finalResults =
    results.length > 0
      ? results
      : searchKnowledgeDocumentsHybrid({
          query,
          limit,
          includeStale: true,
        });

  const freshnessSummary = {
    freshCount: 0,
    agingCount: 0,
    staleCount: 0,
    supersededCount: 0,
    unknownCount: 0,
    hasStaleWarning: false,
    warnings: [] as string[],
  };

  for (const r of finalResults) {
    const st = r.document.freshnessStatus;
    if (st === 'fresh') freshnessSummary.freshCount += 1;
    else if (st === 'aging') freshnessSummary.agingCount += 1;
    else if (st === 'stale') freshnessSummary.staleCount += 1;
    else if (st === 'superseded') freshnessSummary.supersededCount += 1;
    else freshnessSummary.unknownCount += 1;

    if ((st === 'stale' || st === 'superseded') && freshnessSummary.warnings.length < 5) {
      freshnessSummary.warnings.push(`${r.document.title}: ${r.document.staleWarning}`);
    }
    if (r.document.isUnverifiedCommunity && freshnessSummary.warnings.length < 5) {
      freshnessSummary.warnings.push(
        `${r.document.title} is from an unverified community/metadata source (${r.document.sourceType}). Verify independently.`
      );
    }
  }
  freshnessSummary.hasStaleWarning =
    freshnessSummary.staleCount > 0 || freshnessSummary.supersededCount > 0;

  const evidenceSummary = getEvidenceSummaryCounts();
  const contradictions = getContradictions(8).map((c) => ({
    topicKey: c.topicKey,
    claimA: c.claimA,
    claimB: c.claimB,
    status: c.status,
  }));

  const response: KnowledgeRetrievalResponse = {
    query,
    plan,
    results: finalResults,
    freshnessSummary,
    verifiedEvidenceCount: evidenceSummary.verifiedCount,
    contradictions,
    fromCache: false,
    retrievedAt: new Date(nowMs).toISOString(),
  };

  withSqliteBusyRetry(() => {
    const nowIso = new Date(nowMs).toISOString();
    db.prepare(
      `INSERT INTO zkn_query_cache (cache_key, payload_json, expires_at, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET payload_json = excluded.payload_json, expires_at = excluded.expires_at, created_at = excluded.created_at`
    ).run(cacheKey, JSON.stringify(response), new Date(nowMs + QUERY_CACHE_TTL_MS).toISOString(), nowIso);
  });

  return response;
}

export function getLicensingRegistryReport() {
  const byClass = db
    .prepare(
      `SELECT licence_class, reuse_policy, COUNT(*) as cnt
       FROM zkn_documents
       GROUP BY licence_class, reuse_policy
       ORDER BY cnt DESC`
    )
    .all() as Array<{ licence_class: string; reuse_policy: string; cnt: number }>;

  const restrictedDocs = db
    .prepare(
      `SELECT id, connector_id, title, original_url, licence_class, licence_id, reuse_policy, attribution_text
       FROM zkn_documents
       WHERE reuse_policy IN ('link_and_cite_only', 'block') OR licence_class IN ('restricted_copyright', 'api_terms_restricted')
       ORDER BY retrieved_at DESC
       LIMIT 40`
    )
    .all() as Array<Record<string, unknown>>;

  return {
    breakdown: byClass.map((r) => ({
      licenceClass: String(r.licence_class),
      reusePolicy: String(r.reuse_policy),
      count: Number(r.cnt || 0),
    })),
    restrictedRecords: restrictedDocs.map((r) => ({
      id: String(r.id),
      connectorId: String(r.connector_id),
      title: String(r.title),
      originalUrl: String(r.original_url),
      licenceClass: String(r.licence_class),
      licenceId: String(r.licence_id),
      reusePolicy: String(r.reuse_policy),
      attributionText: String(r.attribution_text),
    })),
  };
}

export async function getKnowledgeNetworkOverview(): Promise<KnowledgeOverviewPayload> {
  ensureConnectorRegistrySeeded();
  const connectors = listKnowledgeConnectors();
  const freshness = getFreshnessReport(10);
  const evidence = getEvidenceSummaryCounts();
  const experiments = listReproducibleExperiments(100);
  const toolProbe = await probeScientificTools();

  const licenceRows = db
    .prepare(`SELECT licence_class, COUNT(*) as cnt FROM zkn_documents GROUP BY licence_class`)
    .all() as Array<{ licence_class: string; cnt: number }>;
  const licences: Record<string, number> = {};
  for (const r of licenceRows) licences[r.licence_class] = Number(r.cnt || 0);

  const totalDocsRow = db.prepare(`SELECT COUNT(*) as cnt FROM zkn_documents`).get() as { cnt: number };
  const logs = db
    .prepare(`SELECT * FROM zkn_sync_logs ORDER BY synced_at DESC LIMIT 20`)
    .all() as Array<Record<string, unknown>>;

  return {
    generatedAt: new Date().toISOString(),
    connectorsCount: connectors.length,
    connectorsHealthyCount: connectors.filter((c) => c.lastStatus === 'ok' || (c.lastStatus === 'never' && c.authConfigured)).length,
    totalDocuments: Number(totalDocsRow?.cnt || 0),
    freshness: freshness.counts,
    licences,
    evidenceCounts: evidence.byClass,
    contestedEvidenceCount: evidence.contestedCount,
    experimentsCount: experiments.length,
    pendingExperimentsCount: experiments.filter((e) => e.ownerStatus === 'pending_approval').length,
    scientificTools: toolProbe.tools,
    pythonVersion: toolProbe.pythonVersion,
    recentSyncLogs: logs.map((l) => ({
      id: String(l.id),
      connectorId: String(l.connector_id),
      status: String(l.status),
      fetchedCount: Number(l.fetched_count || 0),
      insertedCount: Number(l.inserted_count || 0),
      deduplicatedCount: Number(l.deduplicated_count || 0),
      skippedLicenceCount: Number(l.skipped_licence_count || 0),
      durationMs: Number(l.duration_ms || 0),
      error: String(l.error || ''),
      syncedAt: String(l.synced_at),
    })),
  };
}

/**
 * Runs scheduled sync for due enabled connectors without throwing on offline or auth-missing sources,
 * then re-evaluates freshness across stored records.
 */
export async function runScheduledKnowledgeSync(options?: {
  connectorIds?: KnowledgeConnectorId[];
  force?: boolean;
  limitPerConnector?: number;
  fetchFn?: SafeFetchFn;
}): Promise<{
  results: KnowledgeSyncResult[];
  freshnessRefreshed: ReturnType<typeof refreshAllDocumentFreshness>;
}> {
  ensureConnectorRegistrySeeded();
  const connectors = listKnowledgeConnectors();
  const nowMs = Date.now();
  const results: KnowledgeSyncResult[] = [];

  for (const c of connectors) {
    if (options?.connectorIds && !options.connectorIds.includes(c.id)) continue;
    if (!c.enabled) continue;
    const due =
      options?.force ||
      !c.lastSyncedAt ||
      nowMs - Date.parse(c.lastSyncedAt) >= c.scheduleIntervalMinutes * 60_000;
    if (!due) continue;

    const res = await syncKnowledgeConnector({
      connectorId: c.id,
      limit: options?.limitPerConnector ?? 6,
      fetchFn: options?.fetchFn,
    });
    results.push(res);
  }

  const freshnessRefreshed = refreshAllDocumentFreshness();
  return { results, freshnessRefreshed };
}
