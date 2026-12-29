import crypto from 'crypto';
import { db, withSqliteBusyRetry } from '../db.ts';
import { performLiveWebSearch } from '../ai/web-search.ts';
import { redactSecretsInText } from '../tools/security.ts';
import type { ResearchIndexEntry } from '../../shared/intelligence.ts';

function classifySource(rawUrl: string): {
  sourceType: ResearchIndexEntry['sourceType'];
  reliabilityTier: ResearchIndexEntry['reliabilityTier'];
} {
  let host = '';
  try {
    host = new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return { sourceType: 'news_or_web', reliabilityTier: 'unverified' };
  }

  if (
    host === 'arxiv.org' ||
    host.endsWith('.arxiv.org') ||
    host.includes('openreview.net') ||
    host.includes('aclanthology.org') ||
    host.includes('ieee.org') ||
    host.includes('acm.org') ||
    host.includes('nature.com') ||
    host.includes('sciencedirect.com') ||
    host.endsWith('.edu') ||
    host.endsWith('.ac.za')
  ) {
    return { sourceType: 'academic', reliabilityTier: 'high' };
  }

  if (
    host.endsWith('.gov') ||
    host.endsWith('.gov.za') ||
    host.includes('owasp.org') ||
    host.includes('nist.gov') ||
    host.includes('ietf.org') ||
    host.includes('w3.org') ||
    host.includes('rfc-editor.org')
  ) {
    return { sourceType: 'standard', reliabilityTier: 'high' };
  }

  if (
    host.includes('developer.mozilla.org') ||
    host.includes('typescriptlang.org') ||
    host.includes('nodejs.org') ||
    host.includes('react.dev') ||
    host.includes('sqlite.org') ||
    host.includes('postgresql.org') ||
    host.includes('python.org') ||
    host.includes('cloud.google.com') ||
    host.includes('ai.google.dev') ||
    host.includes('platform.openai.com') ||
    host.includes('docs.anthropic.com') ||
    host.includes('api-docs.deepseek.com') ||
    host.includes('docs.mistral.ai') ||
    host.includes('docs.cohere.com') ||
    host.includes('docs.x.ai')
  ) {
    return { sourceType: 'official_docs', reliabilityTier: 'high' };
  }

  if (host === 'github.com' || host.endsWith('.github.io')) {
    return { sourceType: 'github', reliabilityTier: 'medium' };
  }

  if (host.includes('wikipedia.org') || host.includes('stackoverflow.com') || host.includes('npmjs.com')) {
    return { sourceType: 'open_source', reliabilityTier: 'medium' };
  }

  return { sourceType: 'news_or_web', reliabilityTier: 'unverified' };
}

function isSafeHttpUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

export function upsertResearchEntry(input: {
  topic: string;
  category?: string;
  title: string;
  sourceUrl: string;
  sourceType?: ResearchIndexEntry['sourceType'];
  publishedAt?: string;
  versionTag?: string;
  reliabilityTier?: ResearchIndexEntry['reliabilityTier'];
  summary: string;
  verifiedBy?: string;
}): ResearchIndexEntry {
  const sourceUrl = String(input.sourceUrl || '').trim();
  if (!isSafeHttpUrl(sourceUrl)) {
    throw new Error('Source URL must be a valid HTTP or HTTPS URL.');
  }
  const title = redactSecretsInText(String(input.title || '').trim()).slice(0, 220);
  const topic = redactSecretsInText(String(input.topic || '').trim()).slice(0, 120);
  if (!title || !topic) {
    throw new Error('Research topic and title are required.');
  }

  const auto = classifySource(sourceUrl);
  const category = String(input.category || 'ai_engineering').trim().slice(0, 60);
  const sourceType = input.sourceType || auto.sourceType;
  const reliabilityTier = input.reliabilityTier || auto.reliabilityTier;
  const summary = redactSecretsInText(String(input.summary || '').trim()).slice(0, 800);
  const publishedAt = String(input.publishedAt || '').trim().slice(0, 60);
  const versionTag = String(input.versionTag || '').trim().slice(0, 40);
  const verifiedBy = String(input.verifiedBy || 'domain_heuristic').trim().slice(0, 60);
  const now = new Date().toISOString();
  const id = crypto.randomUUID();

  withSqliteBusyRetry(() => {
    db.prepare(
      `INSERT INTO zapp_research_index (
        id, topic, category, title, source_url, source_type,
        published_at, version_tag, reliability_tier, summary,
        verified_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(source_url) DO UPDATE SET
        topic = excluded.topic,
        category = excluded.category,
        title = excluded.title,
        source_type = excluded.source_type,
        published_at = CASE WHEN excluded.published_at != '' THEN excluded.published_at ELSE zapp_research_index.published_at END,
        version_tag = CASE WHEN excluded.version_tag != '' THEN excluded.version_tag ELSE zapp_research_index.version_tag END,
        reliability_tier = excluded.reliability_tier,
        summary = excluded.summary,
        verified_by = excluded.verified_by,
        updated_at = excluded.updated_at`
    ).run(
      id,
      topic,
      category,
      title,
      sourceUrl,
      sourceType,
      publishedAt,
      versionTag,
      reliabilityTier,
      summary,
      verifiedBy,
      now,
      now
    );
  });

  const row = db
    .prepare(`SELECT * FROM zapp_research_index WHERE source_url = ?`)
    .get(sourceUrl) as Record<string, unknown>;
  return mapResearchRow(row);
}

function mapResearchRow(r: Record<string, unknown>): ResearchIndexEntry {
  return {
    id: String(r.id),
    topic: String(r.topic),
    category: String(r.category),
    title: String(r.title),
    sourceUrl: String(r.source_url),
    sourceType: String(r.source_type) as ResearchIndexEntry['sourceType'],
    publishedAt: String(r.published_at || ''),
    versionTag: String(r.version_tag || ''),
    reliabilityTier: String(r.reliability_tier) as ResearchIndexEntry['reliabilityTier'],
    summary: String(r.summary || ''),
    verifiedBy: String(r.verified_by || ''),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

export function searchResearchIndex(filters?: {
  query?: string;
  category?: string;
  limit?: number;
}): ResearchIndexEntry[] {
  const category = filters?.category?.trim() || null;
  const q = filters?.query?.trim();
  const like = q ? `%${q}%` : null;
  const limit = Math.max(1, Math.min(100, Number(filters?.limit || 30)));
  const rows = db
    .prepare(
      `SELECT * FROM zapp_research_index
       WHERE (? IS NULL OR category = ?)
         AND (? IS NULL OR (topic LIKE ? OR title LIKE ? OR summary LIKE ? OR source_url LIKE ?))
       ORDER BY CASE reliability_tier WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END ASC,
                updated_at DESC
       LIMIT ?`
    )
    .all(category, category, like, like, like, like, like, limit) as Array<Record<string, unknown>>;

  return rows.map(mapResearchRow);
}

/**
 * Conducts targeted live technical research via Zapp's existing web search engine
 * and indexes legitimate accessible sources with honest reliability tiers.
 */
export async function runTargetedTechnicalResearch(params: {
  topic: string;
  category?: string;
  searchFn?: typeof performLiveWebSearch;
}): Promise<{
  executed: boolean;
  topic: string;
  providersUsed: string[];
  indexedEntries: ResearchIndexEntry[];
  note: string;
}> {
  const topic = String(params.topic || '').trim();
  if (!topic) {
    throw new Error('Research topic is required.');
  }
  const fn = params.searchFn || performLiveWebSearch;
  const res = await fn(topic);
  if (!res.executed || res.citations.length === 0) {
    return {
      executed: false,
      topic,
      providersUsed: res.providersUsed,
      indexedEntries: [],
      note: 'No live accessible sources returned for this query. No citations were fabricated.',
    };
  }

  const indexed: ResearchIndexEntry[] = [];
  for (const c of res.citations.slice(0, 6)) {
    if (!isSafeHttpUrl(c.url)) continue;
    try {
      const entry = upsertResearchEntry({
        topic,
        category: params.category || 'ai_engineering',
        title: c.title,
        sourceUrl: c.url,
        publishedAt: c.publishedAt || c.accessedAt || '',
        summary: c.snippet || `Source retrieved from ${c.sourceName}.`,
        verifiedBy: 'live_web_search',
      });
      indexed.push(entry);
    } catch {
      // skip malformed entries
    }
  }

  return {
    executed: indexed.length > 0,
    topic,
    providersUsed: res.providersUsed,
    indexedEntries: indexed,
    note: `Indexed ${indexed.length} accessible source(s). Paywalled books and inaccessible sites were not claimed or fabricated.`,
  };
}

/**
 * Bridges existing Zapp Technical Knowledge Network (zkn_documents + zkn_sources)
 * into zapp_research_index without creating duplicate connectors or fabricating papers.
 */
export function syncResearchIndexFromKnowledgeNetwork(): {
  connectorsRegistered: number;
  zknDocumentsFound: number;
  evidenceLedgerCount: number;
  syncedCount: number;
  skippedCount: number;
  errors: string[];
  honestyNote: string;
} {
  let connectorsRegistered = 0;
  let evidenceLedgerCount = 0;
  try {
    const c = db.prepare(`SELECT COUNT(*) as cnt FROM zkn_sources`).get() as { cnt: number };
    connectorsRegistered = Number(c?.cnt || 0);
  } catch (err) {
    console.warn('[research-index] Could not count zkn_sources:', err instanceof Error ? err.message : String(err));
  }
  try {
    const e = db.prepare(`SELECT COUNT(*) as cnt FROM zkn_evidence_ledger`).get() as { cnt: number };
    evidenceLedgerCount = Number(e?.cnt || 0);
  } catch (err) {
    console.warn('[research-index] Could not count zkn_evidence_ledger:', err instanceof Error ? err.message : String(err));
  }

  let docs: Array<{
    id: string;
    connector_id: string;
    domain: string;
    title: string;
    summary: string;
    original_url: string;
    published_at: string | null;
    licence_id: string | null;
    attribution_text: string | null;
    freshness_status: string | null;
    trust_score: number | null;
    base_trust_score: number | null;
    source_type: string | null;
    is_unverified_community: number | null;
  }> = [];

  try {
    docs = db
      .prepare(
        `SELECT
           d.id,
           d.connector_id,
           d.domain,
           d.title,
           d.summary,
           d.original_url,
           d.published_at,
           d.licence_id,
           d.attribution_text,
           d.freshness_status,
           d.trust_score,
           d.is_unverified_community,
           COALESCE(d.source_type, s.source_type) AS source_type,
           s.base_trust_score
         FROM zkn_documents d
         LEFT JOIN zkn_sources s ON s.id = d.connector_id
         ORDER BY d.updated_at DESC
         LIMIT 500`
      )
      .all() as typeof docs;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      connectorsRegistered,
      zknDocumentsFound: 0,
      evidenceLedgerCount,
      syncedCount: 0,
      skippedCount: 0,
      errors: [msg],
      honestyNote: `Failed to read zkn_documents: ${msg}`,
    };
  }

  let syncedCount = 0;
  let skippedCount = 0;
  const errors: string[] = [];

  for (const d of docs) {
    if (!d.original_url || !isSafeHttpUrl(d.original_url)) {
      skippedCount += 1;
      continue;
    }
    const score = Number(d.trust_score ?? d.base_trust_score ?? 0);
    const reliabilityTier: ResearchIndexEntry['reliabilityTier'] = d.is_unverified_community
      ? 'unverified'
      : score >= 0.8
      ? 'high'
      : score >= 0.55
      ? 'medium'
      : score > 0
      ? 'low'
      : classifySource(d.original_url).reliabilityTier;

    const srcTypeRaw = String(d.source_type || '').toLowerCase();
    const sourceType: ResearchIndexEntry['sourceType'] =
      srcTypeRaw.includes('academic') || srcTypeRaw.includes('paper')
        ? 'academic'
        : srcTypeRaw.includes('security') || srcTypeRaw.includes('advisory') || srcTypeRaw.includes('standard')
        ? 'standard'
        : srcTypeRaw.includes('docs')
        ? 'official_docs'
        : srcTypeRaw.includes('repo') || srcTypeRaw.includes('github')
        ? 'github'
        : classifySource(d.original_url).sourceType;

    const summaryParts = [
      String(d.summary || '').trim(),
      d.attribution_text ? `Attribution: ${d.attribution_text}` : '',
      d.freshness_status && d.freshness_status !== 'fresh' ? `[Freshness: ${d.freshness_status}]` : '',
    ].filter(Boolean);

    try {
      upsertResearchEntry({
        topic: String(d.domain || d.connector_id || 'technical_knowledge').slice(0, 120),
        category: String(d.domain || 'ai_engineering').slice(0, 60),
        title: String(d.title || d.connector_id),
        sourceUrl: d.original_url,
        sourceType,
        publishedAt: String(d.published_at || ''),
        versionTag: String(d.licence_id || d.connector_id || '').slice(0, 40),
        reliabilityTier,
        summary: summaryParts.join(' | ').slice(0, 800),
        verifiedBy: `zkn:${d.connector_id}`,
      });
      syncedCount += 1;
    } catch (err) {
      skippedCount += 1;
      if (errors.length < 10) {
        errors.push(`${d.connector_id}:${d.id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  const honestyNote =
    docs.length === 0
      ? `${connectorsRegistered} ZKN connector(s) are registered and ${evidenceLedgerCount} evidence ledger record(s) exist, but 0 documents have been synced into zkn_documents yet. Run live connector sync when outbound network access is available.`
      : `Synced ${syncedCount}/${docs.length} verified ZKN document(s) into zapp_research_index across ${connectorsRegistered} registered connector(s).`;

  return {
    connectorsRegistered,
    zknDocumentsFound: docs.length,
    evidenceLedgerCount,
    syncedCount,
    skippedCount,
    errors,
    honestyNote,
  };
}

