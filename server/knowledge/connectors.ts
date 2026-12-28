import crypto from 'crypto';
import { db, withSqliteBusyRetry } from '../db.ts';
import {
  redactSecretsInText,
  safeFetchHttps,
  sanitizeUntrustedText,
  stripHtmlToText,
} from '../tools/security.ts';
import { classifyLicenceAndReuse, enforceContentByReusePolicy } from './licensing.ts';
import {
  buildSparseEmbeddingVector,
  computeContentHash,
  extractTopKeywords,
} from './hybrid-search.ts';
import { evaluateFreshness } from './freshness.ts';
import type {
  KnowledgeConnectorId,
  KnowledgeConnectorInfo,
  KnowledgeDocument,
  KnowledgeDomain,
  KnowledgeLicenceClass,
  KnowledgeSourceType,
  KnowledgeSyncResult,
} from '../../shared/knowledge.ts';

export interface ConnectorDefinition {
  id: KnowledgeConnectorId;
  displayName: string;
  baseEndpoint: string;
  domains: KnowledgeDomain[];
  sourceType: KnowledgeSourceType;
  defaultLicenceClass: KnowledgeLicenceClass;
  defaultLicenceId: string;
  authEnvVar: string | null;
  authRequired: boolean;
  rateLimitPerMinute: number;
  scheduleIntervalMinutes: number;
  baseTrustScore: number;
  apiTermsNote: string;
  defaultQuery: string;
}

export const KNOWLEDGE_CONNECTORS: ConnectorDefinition[] = [
  {
    id: 'github_rest',
    displayName: 'GitHub REST API',
    baseEndpoint: 'https://api.github.com/search/repositories',
    domains: ['software_engineering', 'oss_dependencies', 'ai_agents_orchestration'],
    sourceType: 'repository_metadata',
    defaultLicenceClass: 'api_terms_restricted',
    defaultLicenceId: 'github-api-terms',
    authEnvVar: 'GITHUB_TOKEN',
    authRequired: false,
    rateLimitPerMinute: 10,
    scheduleIntervalMinutes: 360,
    baseTrustScore: 62,
    apiTermsNote: '60 req/hr unauthenticated; 5,000 req/hr with GITHUB_TOKEN. Repo claims are NOT automatically verified.',
    defaultQuery: 'typescript multi-agent orchestration stars:>50',
  },
  {
    id: 'github_graphql',
    displayName: 'GitHub GraphQL API',
    baseEndpoint: 'https://api.github.com/graphql',
    domains: ['software_engineering', 'oss_dependencies'],
    sourceType: 'repository_metadata',
    defaultLicenceClass: 'api_terms_restricted',
    defaultLicenceId: 'github-api-terms',
    authEnvVar: 'GITHUB_TOKEN',
    authRequired: true,
    rateLimitPerMinute: 10,
    scheduleIntervalMinutes: 360,
    baseTrustScore: 66,
    apiTermsNote: 'Requires GITHUB_TOKEN for targeted GraphQL release & dependency queries.',
    defaultQuery: 'nodejs/node',
  },
  {
    id: 'github_docs',
    displayName: 'GitHub Docs REST API',
    baseEndpoint: 'https://api.github.com/repos/github/docs/contents/content',
    domains: ['software_engineering', 'oss_dependencies'],
    sourceType: 'official_docs',
    defaultLicenceClass: 'creative_commons',
    defaultLicenceId: 'CC-BY-4.0',
    authEnvVar: 'GITHUB_TOKEN',
    authRequired: false,
    rateLimitPerMinute: 10,
    scheduleIntervalMinutes: 720,
    baseTrustScore: 86,
    apiTermsNote: 'GitHub Docs content is CC-BY-4.0 with attribution.',
    defaultQuery: 'rest',
  },
  {
    id: 'github_advisories',
    displayName: 'GitHub Security Advisories',
    baseEndpoint: 'https://api.github.com/advisories',
    domains: ['cybersecurity_threats', 'oss_dependencies'],
    sourceType: 'official_advisory',
    defaultLicenceClass: 'api_terms_restricted',
    defaultLicenceId: 'github-api-terms',
    authEnvVar: 'GITHUB_TOKEN',
    authRequired: false,
    rateLimitPerMinute: 10,
    scheduleIntervalMinutes: 120,
    baseTrustScore: 90,
    apiTermsNote: 'Primary reviewed vulnerability advisories (GHSA).',
    defaultQuery: 'npm',
  },
  {
    id: 'stack_exchange',
    displayName: 'Stack Exchange API',
    baseEndpoint: 'https://api.stackexchange.com/2.3/search/advanced',
    domains: ['software_engineering', 'mathematics_stats', 'data_scientific_computing'],
    sourceType: 'community_discussion',
    defaultLicenceClass: 'creative_commons',
    defaultLicenceId: 'CC-BY-SA-4.0',
    authEnvVar: 'STACKEXCHANGE_KEY',
    authRequired: false,
    rateLimitPerMinute: 15,
    scheduleIntervalMinutes: 360,
    baseTrustScore: 48,
    apiTermsNote: 'CC BY-SA 4.0 attribution required. Community answers must be independently verified.',
    defaultQuery: 'sqlite wal busy_timeout',
  },
  {
    id: 'hf_hub',
    displayName: 'Hugging Face Hub API',
    baseEndpoint: 'https://huggingface.co/api/models',
    domains: ['ml_neural_networks', 'ai_agents_orchestration', 'latest_tech_ai'],
    sourceType: 'repository_metadata',
    defaultLicenceClass: 'open_source',
    defaultLicenceId: 'APACHE-2.0',
    authEnvVar: 'HF_TOKEN',
    authRequired: false,
    rateLimitPerMinute: 20,
    scheduleIntervalMinutes: 360,
    baseTrustScore: 68,
    apiTermsNote: 'Per-model card licences vary; verify licence field before commercial reuse.',
    defaultQuery: 'reasoning',
  },
  {
    id: 'hf_papers',
    displayName: 'Hugging Face Papers API',
    baseEndpoint: 'https://huggingface.co/api/daily_papers',
    domains: ['ml_neural_networks', 'academic_research', 'latest_tech_ai'],
    sourceType: 'preprint',
    defaultLicenceClass: 'open_access',
    defaultLicenceId: 'open-access',
    authEnvVar: 'HF_TOKEN',
    authRequired: false,
    rateLimitPerMinute: 15,
    scheduleIntervalMinutes: 360,
    baseTrustScore: 72,
    apiTermsNote: 'Curated daily ML paper feed referencing arXiv preprints (not peer-reviewed by default).',
    defaultQuery: '',
  },
  {
    id: 'arxiv',
    displayName: 'arXiv API & RSS',
    baseEndpoint: 'https://export.arxiv.org/api/query',
    domains: ['academic_research', 'ml_neural_networks', 'mathematics_stats', 'ai_agents_orchestration'],
    sourceType: 'preprint',
    defaultLicenceClass: 'open_access',
    defaultLicenceId: 'arxiv-non-exclusive',
    authEnvVar: null,
    authRequired: false,
    rateLimitPerMinute: 12,
    scheduleIntervalMinutes: 360,
    baseTrustScore: 74,
    apiTermsNote: 'Preprints are NOT peer-reviewed. Follow arXiv 3s courtesy delay & per-paper licence.',
    defaultQuery: 'cat:cs.AI OR cat:cs.LG',
  },
  {
    id: 'openalex',
    displayName: 'OpenAlex API',
    baseEndpoint: 'https://api.openalex.org/works',
    domains: ['academic_research', 'mathematics_stats', 'ml_neural_networks', 'data_scientific_computing'],
    sourceType: 'peer_reviewed',
    defaultLicenceClass: 'public_domain',
    defaultLicenceId: 'CC0-1.0',
    authEnvVar: 'OPENALEX_EMAIL',
    authRequired: false,
    rateLimitPerMinute: 25,
    scheduleIntervalMinutes: 720,
    baseTrustScore: 84,
    apiTermsNote: 'OpenAlex metadata is CC0. Article full text retains publisher copyright.',
    defaultQuery: 'calibration large language models',
  },
  {
    id: 'semantic_scholar',
    displayName: 'Semantic Scholar API',
    baseEndpoint: 'https://api.semanticscholar.org/graph/v1/paper/search',
    domains: ['academic_research', 'ml_neural_networks', 'ai_agents_orchestration'],
    sourceType: 'peer_reviewed',
    defaultLicenceClass: 'api_terms_restricted',
    defaultLicenceId: 'semantic-scholar-api-terms',
    authEnvVar: 'SEMANTIC_SCHOLAR_API_KEY',
    authRequired: false,
    rateLimitPerMinute: 10,
    scheduleIntervalMinutes: 720,
    baseTrustScore: 82,
    apiTermsNote: 'Public pool heavily rate-limited without SEMANTIC_SCHOLAR_API_KEY; metadata & abstracts only.',
    defaultQuery: 'multi-agent reasoning verification',
  },
  {
    id: 'crossref',
    displayName: 'Crossref API',
    baseEndpoint: 'https://api.crossref.org/works',
    domains: ['academic_research', 'mathematics_stats'],
    sourceType: 'peer_reviewed',
    defaultLicenceClass: 'open_access',
    defaultLicenceId: 'crossref-tdm',
    authEnvVar: 'OPENALEX_EMAIL',
    authRequired: false,
    rateLimitPerMinute: 20,
    scheduleIntervalMinutes: 1440,
    baseTrustScore: 88,
    apiTermsNote: 'Authoritative DOI metadata registry; abstracts/full text subject to publisher licence.',
    defaultQuery: 'machine learning statistical calibration',
  },
  {
    id: 'osv_dev',
    displayName: 'OSV.dev Vulnerability API',
    baseEndpoint: 'https://api.osv.dev/v1/query',
    domains: ['cybersecurity_threats', 'oss_dependencies'],
    sourceType: 'official_advisory',
    defaultLicenceClass: 'open_access',
    defaultLicenceId: 'CC-BY-4.0',
    authEnvVar: null,
    authRequired: false,
    rateLimitPerMinute: 30,
    scheduleIntervalMinutes: 120,
    baseTrustScore: 93,
    apiTermsNote: 'Open Source Vulnerabilities database (CC-BY-4.0) aggregated from primary ecosystems.',
    defaultQuery: 'npm:express',
  },
  {
    id: 'nvd',
    displayName: 'NVD CVE API v2',
    baseEndpoint: 'https://services.nvd.nist.gov/rest/json/cves/2.0',
    domains: ['cybersecurity_threats'],
    sourceType: 'official_advisory',
    defaultLicenceClass: 'public_domain',
    defaultLicenceId: 'us-gov-work',
    authEnvVar: 'NVD_API_KEY',
    authRequired: false,
    rateLimitPerMinute: 5,
    scheduleIntervalMinutes: 180,
    baseTrustScore: 95,
    apiTermsNote: 'NIST NVD public domain data. 5 req/30s without NVD_API_KEY; higher with key.',
    defaultQuery: 'sqlite',
  },
  {
    id: 'cisa_kev',
    displayName: 'CISA KEV Catalogue',
    baseEndpoint: 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json',
    domains: ['cybersecurity_threats'],
    sourceType: 'official_advisory',
    defaultLicenceClass: 'public_domain',
    defaultLicenceId: 'us-gov-work',
    authEnvVar: null,
    authRequired: false,
    rateLimitPerMinute: 6,
    scheduleIntervalMinutes: 180,
    baseTrustScore: 97,
    apiTermsNote: 'Authoritative CISA Known Exploited Vulnerabilities (US public domain).',
    defaultQuery: '',
  },
  {
    id: 'first_epss',
    displayName: 'FIRST EPSS API',
    baseEndpoint: 'https://api.first.org/data/v1/epss',
    domains: ['cybersecurity_threats'],
    sourceType: 'primary_source',
    defaultLicenceClass: 'open_access',
    defaultLicenceId: 'CC-BY-4.0',
    authEnvVar: null,
    authRequired: false,
    rateLimitPerMinute: 20,
    scheduleIntervalMinutes: 360,
    baseTrustScore: 91,
    apiTermsNote: 'Exploit Prediction Scoring System probabilities (statistical estimates, not guarantees).',
    defaultQuery: 'CVE-2024-3094',
  },
  {
    id: 'official_rss',
    displayName: 'Official Tech & Security RSS',
    baseEndpoint: 'https://nodejs.org/en/feed/vulnerability.xml',
    domains: ['latest_tech_ai', 'cybersecurity_threats', 'software_engineering'],
    sourceType: 'news_report',
    defaultLicenceClass: 'commercial_docs',
    defaultLicenceId: 'official-docs-terms',
    authEnvVar: null,
    authRequired: false,
    rateLimitPerMinute: 12,
    scheduleIntervalMinutes: 240,
    baseTrustScore: 80,
    apiTermsNote: 'Curated official release/security feeds (Node.js, GitHub Blog, CISA). Excerpt & link only.',
    defaultQuery: '',
  },
];

const CONNECTOR_MAP = new Map<KnowledgeConnectorId, ConnectorDefinition>(
  KNOWLEDGE_CONNECTORS.map((c) => [c.id, c])
);

const ALLOWED_RSS_FEEDS = new Set([
  'https://nodejs.org/en/feed/vulnerability.xml',
  'https://github.blog/changelog/feed/',
  'https://www.cisa.gov/cybersecurity-advisories/all.xml',
  'https://export.arxiv.org/rss/cs.AI',
  'https://export.arxiv.org/rss/cs.LG',
]);

// In-memory sliding window rate-limit tracker per connector
const connectorRateWindows = new Map<string, number[]>();

function checkConnectorRateLimit(connectorId: KnowledgeConnectorId, maxPerMinute: number): boolean {
  const now = Date.now();
  const windowMs = 60_000;
  const arr = (connectorRateWindows.get(connectorId) || []).filter((ts) => now - ts < windowMs);
  if (arr.length >= Math.max(1, maxPerMinute)) {
    connectorRateWindows.set(connectorId, arr);
    return false;
  }
  arr.push(now);
  connectorRateWindows.set(connectorId, arr);
  return true;
}

export function ensureConnectorRegistrySeeded(): void {
  const now = new Date().toISOString();
  const stmt = db.prepare(`
    INSERT INTO zkn_sources (
      id, display_name, base_endpoint, domains_json, source_type,
      default_licence_class, default_licence_id, auth_env_var, auth_required,
      rate_limit_per_min, schedule_interval_min, base_trust_score, enabled,
      api_terms_note, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      display_name = excluded.display_name,
      base_endpoint = excluded.base_endpoint,
      domains_json = excluded.domains_json,
      source_type = excluded.source_type,
      default_licence_class = excluded.default_licence_class,
      default_licence_id = excluded.default_licence_id,
      auth_env_var = excluded.auth_env_var,
      auth_required = excluded.auth_required,
      rate_limit_per_min = excluded.rate_limit_per_min,
      schedule_interval_min = excluded.schedule_interval_min,
      base_trust_score = excluded.base_trust_score,
      api_terms_note = excluded.api_terms_note,
      updated_at = excluded.updated_at
  `);

  withSqliteBusyRetry(() => {
    const tx = db.transaction(() => {
      for (const def of KNOWLEDGE_CONNECTORS) {
        stmt.run(
          def.id,
          def.displayName,
          def.baseEndpoint,
          JSON.stringify(def.domains),
          def.sourceType,
          def.defaultLicenceClass,
          def.defaultLicenceId,
          def.authEnvVar,
          def.authRequired ? 1 : 0,
          def.rateLimitPerMinute,
          def.scheduleIntervalMinutes,
          def.baseTrustScore,
          def.apiTermsNote,
          now
        );
      }
    });
    tx();
  });
}

export function listKnowledgeConnectors(): KnowledgeConnectorInfo[] {
  ensureConnectorRegistrySeeded();
  const rows = db.prepare(`SELECT * FROM zkn_sources ORDER BY id ASC`).all() as Array<Record<string, unknown>>;
  const docStats = db
    .prepare(
      `SELECT connector_id,
              COUNT(*) as total,
              SUM(CASE WHEN freshness_status IN ('stale', 'superseded') THEN 1 ELSE 0 END) as stale
       FROM zkn_documents
       GROUP BY connector_id`
    )
    .all() as Array<{ connector_id: string; total: number; stale: number }>;
  const statMap = new Map(docStats.map((s) => [s.connector_id, s]));

  return rows.map((r) => {
    const id = String(r.id) as KnowledgeConnectorId;
    const authEnvVar = r.auth_env_var ? String(r.auth_env_var) : null;
    const authConfigured = authEnvVar ? Boolean(process.env[authEnvVar]?.trim()) : true;
    const st = statMap.get(id);
    return {
      id,
      displayName: String(r.display_name),
      baseEndpoint: String(r.base_endpoint),
      domains: JSON.parse(String(r.domains_json || '[]')) as KnowledgeDomain[],
      sourceType: String(r.source_type) as KnowledgeSourceType,
      defaultLicenceClass: String(r.default_licence_class) as KnowledgeLicenceClass,
      defaultLicenceId: String(r.default_licence_id || 'unknown'),
      authEnvVar,
      authRequired: Boolean(r.auth_required),
      authConfigured,
      rateLimitPerMinute: Number(r.rate_limit_per_min || 10),
      scheduleIntervalMinutes: Number(r.schedule_interval_min || 360),
      baseTrustScore: Number(r.base_trust_score || 60),
      enabled: Boolean(r.enabled),
      lastSyncedAt: r.last_synced_at ? String(r.last_synced_at) : null,
      lastStatus: String(r.last_status || 'never') as KnowledgeConnectorInfo['lastStatus'],
      lastError: String(r.last_error || ''),
      totalDocuments: Number(st?.total || 0),
      staleDocuments: Number(st?.stale || 0),
      consecutiveErrors: Number(r.consecutive_errors || 0),
      apiTermsNote: String(r.api_terms_note || ''),
    };
  });
}

export interface NormalizedIngestRecord {
  externalId: string;
  domain: KnowledgeDomain;
  title: string;
  authorOrPublisher: string;
  originalUrl: string;
  publishedAt?: string;
  updatedAt?: string;
  versionTag?: string;
  supersededByUrl?: string;
  sourceType?: KnowledgeSourceType;
  rawLicenceId?: string | null;
  summary: string;
  excerpt?: string;
  trustAdjustment?: number;
  trustRationale?: string;
}

export type SafeFetchFn = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
  }
) => Promise<{ ok: boolean; status: number; text: string; headers?: Record<string, string> }>;

const defaultSafeFetch: SafeFetchFn = async (url, init) => {
  const res = await safeFetchHttps(
    url,
    {
      method: init?.method || 'GET',
      headers: init?.headers,
      body: init?.body,
    },
    undefined,
    init?.timeoutMs ?? 8000,
    { maxRedirects: 3 }
  );
  const headersObj: Record<string, string> = {};
  res.headers.forEach((v, k) => {
    headersObj[k.toLowerCase()] = v;
  });
  const bodyText = (await res.text()).slice(0, 2_000_000);
  return {
    ok: res.status >= 200 && res.status < 300,
    status: res.status,
    text: bodyText,
    headers: headersObj,
  };
};

async function fetchWithRetry(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number },
  fetchFn: SafeFetchFn,
  maxRetries = 2
): Promise<{ ok: boolean; status: number; text: string; headers?: Record<string, string> }> {
  let attempt = 0;
  while (true) {
    try {
      const res = await fetchFn(url, init);
      if ((res.status === 429 || res.status >= 500) && attempt < maxRetries) {
        const delayMs = 200 * Math.pow(2, attempt);
        await new Promise((r) => setTimeout(r, delayMs));
        attempt += 1;
        continue;
      }
      return res;
    } catch (err) {
      if (attempt >= maxRetries) throw err;
      await new Promise((r) => setTimeout(r, 200 * Math.pow(2, attempt)));
      attempt += 1;
    }
  }
}

function isSafeHttpLink(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

function parseXmlItems(xml: string, limit = 10): Array<{ title: string; link: string; summary: string; published: string; author: string; id: string }> {
  const items: Array<{ title: string; link: string; summary: string; published: string; author: string; id: string }> = [];
  const blockRe = /<(entry|item)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(xml)) !== null && items.length < limit) {
    const body = match[2];
    const pick = (tag: string) => {
      const m = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i').exec(body);
      return m ? stripHtmlToText(m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, '$1')).trim() : '';
    };
    const linkHrefMatch = /<link\b[^>]*href=["']([^"']+)["'][^>]*>/i.exec(body);
    const link = linkHrefMatch ? linkHrefMatch[1] : pick('link');
    const title = pick('title');
    if (!title || !link || !isSafeHttpLink(link)) continue;
    items.push({
      id: pick('id') || pick('guid') || link,
      title,
      link,
      summary: pick('summary') || pick('description') || pick('content'),
      published: pick('published') || pick('updated') || pick('pubDate') || '',
      author: pick('name') || pick('author') || pick('dc:creator') || '',
    });
  }
  return items;
}

export function ingestNormalizedRecord(
  def: ConnectorDefinition,
  rec: NormalizedIngestRecord
): 'inserted' | 'updated' | 'deduplicated' | 'skipped_licence' | 'invalid' {
  const originalUrl = String(rec.originalUrl || '').trim();
  if (!isSafeHttpLink(originalUrl)) return 'invalid';

  // Prompt-injection sanitization & secret redaction on ALL untrusted external text
  const title = redactSecretsInText(sanitizeUntrustedText(rec.title, 260)).trim();
  if (!title) return 'invalid';
  const authorOrPublisher = redactSecretsInText(sanitizeUntrustedText(rec.authorOrPublisher || def.displayName, 160)).trim();
  const rawSummary = redactSecretsInText(sanitizeUntrustedText(rec.summary || '', 1600)).trim();
  const rawExcerpt = redactSecretsInText(sanitizeUntrustedText(rec.excerpt || '', 1600)).trim();

  const sourceType: KnowledgeSourceType = rec.sourceType || def.sourceType;
  const licence = classifyLicenceAndReuse({
    rawLicenceId: rec.rawLicenceId,
    defaultLicenceClass: def.defaultLicenceClass,
    defaultLicenceId: def.defaultLicenceId,
    authorOrPublisher,
    originalUrl,
    sourceType,
  });

  const enforced = enforceContentByReusePolicy(licence.reusePolicy, rawSummary, rawExcerpt);
  if (!enforced.allowed) return 'skipped_licence';

  const contentHash = computeContentHash(title, enforced.summary, originalUrl);
  const existingByUrl = db
    .prepare(`SELECT id, content_hash FROM zkn_documents WHERE original_url = ?`)
    .get(originalUrl) as { id: string; content_hash: string } | undefined;

  const nowIso = new Date().toISOString();

  // Exact unchanged record -> refresh last_checked_at and mark deduplicated
  if (existingByUrl && existingByUrl.content_hash === contentHash) {
    withSqliteBusyRetry(() => {
      db.prepare(`UPDATE zkn_documents SET last_checked_at = ? WHERE id = ?`).run(nowIso, existingByUrl.id);
    });
    return 'deduplicated';
  }

  // Different URL with identical content hash -> skip duplicate ingestion
  if (!existingByUrl) {
    const existingByHash = db
      .prepare(`SELECT id FROM zkn_documents WHERE content_hash = ?`)
      .get(contentHash) as { id: string } | undefined;
    if (existingByHash) {
      return 'deduplicated';
    }
  }

  const publishedAt = String(rec.publishedAt || '').trim().slice(0, 60);
  const updatedAt = String(rec.updatedAt || publishedAt || '').trim().slice(0, 60);
  const versionTag = String(rec.versionTag || '').trim().slice(0, 60);
  const supersededByUrl = String(rec.supersededByUrl || '').trim();

  const freshness = evaluateFreshness({
    domain: rec.domain,
    publishedAt,
    updatedAt,
    retrievedAt: nowIso,
    supersededByUrl,
  });

  const rawTrust = def.baseTrustScore + (rec.trustAdjustment || 0);
  const trustScore = Math.max(5, Math.min(99, Math.round(rawTrust)));
  const isUnverifiedCommunity =
    sourceType === 'community_discussion' || sourceType === 'repository_metadata' || sourceType === 'news_report';
  const trustRationale =
    rec.trustRationale ||
    (isUnverifiedCommunity
      ? `${sourceType}: do not treat as automatically correct without independent verification.`
      : `${sourceType}: base score from ${def.displayName}.`);

  const searchBlob = `${title} ${enforced.summary} ${enforced.excerpt} ${versionTag}`;
  const keywords = extractTopKeywords(searchBlob, 14);
  const vector = buildSparseEmbeddingVector(searchBlob);

  withSqliteBusyRetry(() => {
    db.prepare(
      `INSERT INTO zkn_documents (
        id, connector_id, external_id, content_hash, domain, title,
        author_or_publisher, original_url, published_at, updated_at,
        retrieved_at, last_checked_at, version_tag, superseded_by_url,
        source_type, trust_score, trust_rationale, licence_class, licence_id,
        reuse_policy, attribution_text, summary, excerpt, keywords_json,
        vector_json, freshness_status, stale_warning, is_unverified_community
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(original_url) DO UPDATE SET
        content_hash = excluded.content_hash,
        title = excluded.title,
        author_or_publisher = excluded.author_or_publisher,
        published_at = CASE WHEN excluded.published_at != '' THEN excluded.published_at ELSE zkn_documents.published_at END,
        updated_at = excluded.updated_at,
        last_checked_at = excluded.last_checked_at,
        version_tag = CASE WHEN excluded.version_tag != '' THEN excluded.version_tag ELSE zkn_documents.version_tag END,
        superseded_by_url = excluded.superseded_by_url,
        source_type = excluded.source_type,
        trust_score = excluded.trust_score,
        trust_rationale = excluded.trust_rationale,
        licence_class = excluded.licence_class,
        licence_id = excluded.licence_id,
        reuse_policy = excluded.reuse_policy,
        attribution_text = excluded.attribution_text,
        summary = excluded.summary,
        excerpt = excluded.excerpt,
        keywords_json = excluded.keywords_json,
        vector_json = excluded.vector_json,
        freshness_status = excluded.freshness_status,
        stale_warning = excluded.stale_warning,
        is_unverified_community = excluded.is_unverified_community`
    ).run(
      existingByUrl?.id || crypto.randomUUID(),
      def.id,
      String(rec.externalId || originalUrl).slice(0, 180),
      contentHash,
      rec.domain,
      title,
      authorOrPublisher,
      originalUrl,
      publishedAt,
      updatedAt,
      nowIso,
      nowIso,
      versionTag,
      supersededByUrl,
      sourceType,
      trustScore,
      trustRationale,
      licence.licenceClass,
      licence.licenceId,
      licence.reusePolicy,
      licence.attributionText,
      enforced.summary,
      enforced.excerpt,
      JSON.stringify(keywords),
      JSON.stringify(vector),
      freshness.status,
      freshness.staleWarning,
      isUnverifiedCommunity ? 1 : 0
    );
  });

  return existingByUrl ? 'updated' : 'inserted';
}

function buildConnectorHeaders(def: ConnectorDefinition, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': 'ZappAI-KnowledgeNetwork/1.0 (+https://zapp.ai)',
    ...extra,
  };
  const token = def.authEnvVar ? process.env[def.authEnvVar]?.trim() : '';
  if (token) {
    if (def.id === 'github_rest' || def.id === 'github_graphql' || def.id === 'github_docs' || def.id === 'github_advisories' || def.id === 'hf_hub' || def.id === 'hf_papers') {
      headers.Authorization = `Bearer ${token}`;
    } else if (def.id === 'nvd') {
      headers.apiKey = token;
    } else if (def.id === 'semantic_scholar') {
      headers['x-api-key'] = token;
    }
  }
  return headers;
}

async function fetchConnectorRecords(
  def: ConnectorDefinition,
  query: string,
  limit: number,
  cursor: string,
  fetchFn: SafeFetchFn
): Promise<{ records: NormalizedIngestRecord[]; nextCursor: string }> {
  const safeLimit = Math.max(1, Math.min(20, limit));
  const q = encodeURIComponent(query || def.defaultQuery);
  const headers = buildConnectorHeaders(def);
  const page = Number(cursor || '1') || 1;

  if (def.id === 'github_rest') {
    const res = await fetchWithRetry(
      `${def.baseEndpoint}?q=${q}&sort=updated&order=desc&per_page=${safeLimit}&page=${page}`,
      { headers },
      fetchFn
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = JSON.parse(res.text) as { items?: Array<Record<string, unknown>> };
    const records: NormalizedIngestRecord[] = (data.items || []).map((repo) => ({
      externalId: String(repo.id || repo.full_name || ''),
      domain: 'oss_dependencies',
      title: String(repo.full_name || repo.name || ''),
      authorOrPublisher: String((repo.owner as { login?: string } | undefined)?.login || 'GitHub'),
      originalUrl: String(repo.html_url || ''),
      publishedAt: String(repo.created_at || ''),
      updatedAt: String(repo.pushed_at || repo.updated_at || ''),
      versionTag: String(repo.default_branch || ''),
      rawLicenceId: String((repo.license as { spdx_id?: string } | undefined)?.spdx_id || ''),
      summary: String(repo.description || 'Open-source repository metadata (verify claims independently).'),
      trustRationale: 'GitHub repository metadata — stars/README do not prove correctness.',
    }));
    return { records, nextCursor: records.length >= safeLimit ? String(page + 1) : '' };
  }

  if (def.id === 'github_graphql') {
    const [owner, name] = (query || def.defaultQuery).split('/');
    const gql = JSON.stringify({
      query: `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){nameWithOwner description url updatedAt licenseInfo{spdxId} releases(first:${Math.min(5, safeLimit)},orderBy:{field:CREATED_AT,direction:DESC}){nodes{tagName name publishedAt url description}}}}`,
      variables: { owner: owner || 'nodejs', name: name || 'node' },
    });
    const res = await fetchWithRetry(
      def.baseEndpoint,
      { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: gql },
      fetchFn
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = JSON.parse(res.text) as {
      data?: {
        repository?: {
          nameWithOwner?: string;
          url?: string;
          licenseInfo?: { spdxId?: string };
          releases?: { nodes?: Array<Record<string, unknown>> };
        };
      };
    };
    const repo = data.data?.repository;
    const nodes = repo?.releases?.nodes || [];
    return {
      records: nodes.map((rel) => ({
        externalId: `${repo?.nameWithOwner}@${String(rel.tagName || '')}`,
        domain: 'oss_dependencies',
        title: `${repo?.nameWithOwner || 'repo'} ${String(rel.tagName || rel.name || '')}`,
        authorOrPublisher: repo?.nameWithOwner || 'GitHub',
        originalUrl: String(rel.url || repo?.url || ''),
        publishedAt: String(rel.publishedAt || ''),
        updatedAt: String(rel.publishedAt || ''),
        versionTag: String(rel.tagName || ''),
        rawLicenceId: repo?.licenseInfo?.spdxId || null,
        summary: String(rel.description || `Release ${String(rel.tagName || '')}`).slice(0, 600),
      })),
      nextCursor: '',
    };
  }

  if (def.id === 'github_docs') {
    const pathSeg = (query || def.defaultQuery).replace(/[^a-z0-9/_-]/gi, '');
    const res = await fetchWithRetry(
      `${def.baseEndpoint}/${pathSeg}`,
      { headers },
      fetchFn
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const items = JSON.parse(res.text) as Array<Record<string, unknown>>;
    return {
      records: (Array.isArray(items) ? items : []).slice(0, safeLimit).map((it) => ({
        externalId: String(it.sha || it.path || ''),
        domain: 'software_engineering',
        title: `GitHub Docs: ${String(it.name || it.path || '')}`,
        authorOrPublisher: 'GitHub Docs',
        originalUrl: String(it.html_url || ''),
        rawLicenceId: 'CC-BY-4.0',
        summary: `Official GitHub documentation entry at ${String(it.path || '')}.`,
      })),
      nextCursor: '',
    };
  }

  if (def.id === 'github_advisories') {
    const eco = encodeURIComponent(query || 'npm');
    const res = await fetchWithRetry(
      `${def.baseEndpoint}?ecosystem=${eco}&per_page=${safeLimit}`,
      { headers },
      fetchFn
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const items = JSON.parse(res.text) as Array<Record<string, unknown>>;
    return {
      records: (Array.isArray(items) ? items : []).map((adv) => ({
        externalId: String(adv.ghsa_id || adv.cve_id || ''),
        domain: 'cybersecurity_threats',
        title: `${String(adv.ghsa_id || '')} ${String(adv.summary || '')}`.trim(),
        authorOrPublisher: 'GitHub Security Advisories',
        originalUrl: String(adv.html_url || ''),
        publishedAt: String(adv.published_at || ''),
        updatedAt: String(adv.updated_at || adv.published_at || ''),
        versionTag: String(adv.severity || ''),
        summary: String(adv.description || adv.summary || ''),
      })),
      nextCursor: '',
    };
  }

  if (def.id === 'stack_exchange') {
    const keyParam = process.env.STACKEXCHANGE_KEY?.trim()
      ? `&key=${encodeURIComponent(process.env.STACKEXCHANGE_KEY.trim())}`
      : '';
    const res = await fetchWithRetry(
      `${def.baseEndpoint}?order=desc&sort=votes&q=${q}&site=stackoverflow&pagesize=${safeLimit}&page=${page}${keyParam}`,
      { headers },
      fetchFn
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = JSON.parse(res.text) as { items?: Array<Record<string, unknown>>; has_more?: boolean };
    return {
      records: (data.items || []).map((it) => ({
        externalId: String(it.question_id || ''),
        domain: 'software_engineering',
        title: stripHtmlToText(String(it.title || '')),
        authorOrPublisher: 'Stack Overflow (CC BY-SA 4.0)',
        originalUrl: String(it.link || ''),
        publishedAt: it.creation_date ? new Date(Number(it.creation_date) * 1000).toISOString() : '',
        updatedAt: it.last_activity_date ? new Date(Number(it.last_activity_date) * 1000).toISOString() : '',
        rawLicenceId: 'CC-BY-SA-4.0',
        summary: `Community Q&A (score: ${Number(it.score || 0)}, answered: ${Boolean(it.is_answered)}). Verify solutions independently.`,
      })),
      nextCursor: data.has_more ? String(page + 1) : '',
    };
  }

  if (def.id === 'hf_hub') {
    const res = await fetchWithRetry(
      `${def.baseEndpoint}?search=${q}&sort=downloads&direction=-1&limit=${safeLimit}`,
      { headers },
      fetchFn
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const items = JSON.parse(res.text) as Array<Record<string, unknown>>;
    return {
      records: (Array.isArray(items) ? items : []).map((m) => ({
        externalId: String(m.id || m.modelId || ''),
        domain: 'ml_neural_networks',
        title: String(m.id || m.modelId || ''),
        authorOrPublisher: String(m.author || 'Hugging Face Hub'),
        originalUrl: `https://huggingface.co/${encodeURIComponent(String(m.id || '')).replace(/%2F/g, '/')}`,
        updatedAt: String(m.lastModified || ''),
        versionTag: String(m.pipeline_tag || ''),
        rawLicenceId: Array.isArray(m.tags)
          ? String(m.tags.find((t) => String(t).startsWith('license:')) || '').replace('license:', '') || null
          : null,
        summary: `Model metadata (pipeline: ${String(m.pipeline_tag || 'general')}, downloads: ${Number(m.downloads || 0)}).`,
      })),
      nextCursor: '',
    };
  }

  if (def.id === 'hf_papers') {
    const res = await fetchWithRetry(`${def.baseEndpoint}?limit=${safeLimit}`, { headers }, fetchFn);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const items = JSON.parse(res.text) as Array<Record<string, unknown>>;
    return {
      records: (Array.isArray(items) ? items : []).slice(0, safeLimit).map((entry) => {
        const paper = (entry.paper || entry) as Record<string, unknown>;
        const paperId = String(paper.id || '');
        return {
          externalId: paperId,
          domain: 'ml_neural_networks',
          title: String(paper.title || entry.title || ''),
          authorOrPublisher: 'Hugging Face Daily Papers',
          originalUrl: paperId ? `https://huggingface.co/papers/${encodeURIComponent(paperId)}` : '',
          publishedAt: String(paper.publishedAt || entry.publishedAt || ''),
          updatedAt: String(paper.publishedAt || entry.publishedAt || ''),
          rawLicenceId: 'open-access',
          summary: String(paper.summary || entry.summary || ''),
        };
      }),
      nextCursor: '',
    };
  }

  if (def.id === 'arxiv') {
    const start = (page - 1) * safeLimit;
    const res = await fetchWithRetry(
      `${def.baseEndpoint}?search_query=${q}&start=${start}&max_results=${safeLimit}&sortBy=submittedDate&sortOrder=descending`,
      { headers: { ...headers, Accept: 'application/atom+xml' } },
      fetchFn
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const entries = parseXmlItems(res.text, safeLimit);
    return {
      records: entries.map((e) => ({
        externalId: e.id,
        domain: 'academic_research',
        title: e.title,
        authorOrPublisher: e.author || 'arXiv preprint',
        originalUrl: e.link,
        publishedAt: e.published,
        updatedAt: e.published,
        rawLicenceId: 'arxiv-non-exclusive',
        summary: e.summary,
        trustRationale: 'arXiv preprint — useful early research, NOT peer-reviewed by default.',
      })),
      nextCursor: entries.length >= safeLimit ? String(page + 1) : '',
    };
  }

  if (def.id === 'openalex') {
    const mailto = process.env.OPENALEX_EMAIL?.trim()
      ? `&mailto=${encodeURIComponent(process.env.OPENALEX_EMAIL.trim())}`
      : '';
    const res = await fetchWithRetry(
      `${def.baseEndpoint}?search=${q}&per-page=${safeLimit}&page=${page}&sort=publication_date:desc${mailto}`,
      { headers },
      fetchFn
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = JSON.parse(res.text) as { results?: Array<Record<string, unknown>> };
    return {
      records: (data.results || []).map((w) => ({
        externalId: String(w.id || ''),
        domain: 'academic_research',
        title: String(w.display_name || w.title || ''),
        authorOrPublisher: String(
          ((w.primary_location as { source?: { display_name?: string } } | undefined)?.source?.display_name) ||
            'OpenAlex'
        ),
        originalUrl: String(w.doi || w.id || '').startsWith('http')
          ? String(w.doi || w.id)
          : `https://openalex.org/${String(w.id || '').split('/').pop()}`,
        publishedAt: String(w.publication_date || ''),
        updatedAt: String(w.updated_date || w.publication_date || ''),
        versionTag: String(w.publication_year || ''),
        rawLicenceId: String(
          ((w.primary_location as { license?: string } | undefined)?.license) || 'CC0-1.0'
        ),
        summary: `Scholarly work (cited_by_count: ${Number(w.cited_by_count || 0)}, open_access: ${Boolean((w.open_access as { is_oa?: boolean } | undefined)?.is_oa)}).`,
      })),
      nextCursor: (data.results || []).length >= safeLimit ? String(page + 1) : '',
    };
  }

  if (def.id === 'semantic_scholar') {
    const res = await fetchWithRetry(
      `${def.baseEndpoint}?query=${q}&limit=${safeLimit}&fields=title,url,abstract,year,publicationDate,authors,venue,openAccessPdf`,
      { headers },
      fetchFn
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = JSON.parse(res.text) as { data?: Array<Record<string, unknown>> };
    return {
      records: (data.data || []).map((p) => ({
        externalId: String(p.paperId || p.title || ''),
        domain: 'academic_research',
        title: String(p.title || ''),
        authorOrPublisher: String(p.venue || 'Semantic Scholar'),
        originalUrl: String(p.url || `https://www.semanticscholar.org/paper/${String(p.paperId || '')}`),
        publishedAt: String(p.publicationDate || p.year || ''),
        versionTag: String(p.year || ''),
        rawLicenceId: p.openAccessPdf ? 'open-access' : 'semantic-scholar-api-terms',
        summary: String(p.abstract || 'Metadata record retrieved via Semantic Scholar.'),
      })),
      nextCursor: '',
    };
  }

  if (def.id === 'crossref') {
    const mailto = process.env.OPENALEX_EMAIL?.trim()
      ? `&mailto=${encodeURIComponent(process.env.OPENALEX_EMAIL.trim())}`
      : '';
    const res = await fetchWithRetry(
      `${def.baseEndpoint}?query=${q}&rows=${safeLimit}&sort=published&order=desc${mailto}`,
      { headers },
      fetchFn
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = JSON.parse(res.text) as { message?: { items?: Array<Record<string, unknown>> } };
    return {
      records: (data.message?.items || []).map((it) => {
        const titleArr = Array.isArray(it.title) ? it.title : [];
        const doi = String(it.DOI || '');
        const issuedParts = (it.issued as { 'date-parts'?: number[][] } | undefined)?.['date-parts']?.[0];
        const pubDate = issuedParts ? issuedParts.map((n) => String(n).padStart(2, '0')).join('-') : '';
        return {
          externalId: doi,
          domain: 'academic_research',
          title: String(titleArr[0] || doi),
          authorOrPublisher: String(it.publisher || 'Crossref'),
          originalUrl: String(it.URL || (doi ? `https://doi.org/${doi}` : '')),
          publishedAt: pubDate,
          versionTag: doi,
          rawLicenceId: Array.isArray(it.license) && it.license[0]
            ? String((it.license[0] as { URL?: string }).URL || 'crossref-tdm')
            : 'crossref-tdm',
          summary: stripHtmlToText(String(it.abstract || `DOI record ${doi} (${String(it.type || 'article')}).`)),
        };
      }),
      nextCursor: '',
    };
  }

  if (def.id === 'osv_dev') {
    const [ecoRaw, pkgRaw] = (query || def.defaultQuery).split(':');
    const body = JSON.stringify({
      package: {
        ecosystem: ecoRaw === 'pypi' ? 'PyPI' : ecoRaw === 'go' ? 'Go' : 'npm',
        name: pkgRaw || 'express',
      },
    });
    const res = await fetchWithRetry(
      def.baseEndpoint,
      { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body },
      fetchFn
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = JSON.parse(res.text) as { vulns?: Array<Record<string, unknown>> };
    return {
      records: (data.vulns || []).slice(0, safeLimit).map((v) => ({
        externalId: String(v.id || ''),
        domain: 'cybersecurity_threats',
        title: `${String(v.id || '')}: ${String(v.summary || 'Vulnerability advisory')}`,
        authorOrPublisher: 'OSV.dev',
        originalUrl: `https://osv.dev/vulnerability/${encodeURIComponent(String(v.id || ''))}`,
        publishedAt: String(v.published || ''),
        updatedAt: String(v.modified || v.published || ''),
        rawLicenceId: 'CC-BY-4.0',
        summary: String(v.details || v.summary || ''),
      })),
      nextCursor: '',
    };
  }

  if (def.id === 'nvd') {
    const res = await fetchWithRetry(
      `${def.baseEndpoint}?keywordSearch=${q}&resultsPerPage=${safeLimit}`,
      { headers },
      fetchFn
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = JSON.parse(res.text) as { vulnerabilities?: Array<{ cve?: Record<string, unknown> }> };
    return {
      records: (data.vulnerabilities || []).map((wrap) => {
        const cve = wrap.cve || {};
        const cveId = String(cve.id || '');
        const descs = Array.isArray(cve.descriptions) ? (cve.descriptions as Array<{ lang?: string; value?: string }>) : [];
        const en = descs.find((d) => d.lang === 'en')?.value || descs[0]?.value || '';
        return {
          externalId: cveId,
          domain: 'cybersecurity_threats',
          title: `${cveId} — NVD Advisory`,
          authorOrPublisher: 'NIST NVD',
          originalUrl: `https://nvd.nist.gov/vuln/detail/${encodeURIComponent(cveId)}`,
          publishedAt: String(cve.published || ''),
          updatedAt: String(cve.lastModified || cve.published || ''),
          rawLicenceId: 'us-gov-work',
          summary: en,
        };
      }),
      nextCursor: '',
    };
  }

  if (def.id === 'cisa_kev') {
    const res = await fetchWithRetry(def.baseEndpoint, { headers }, fetchFn);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = JSON.parse(res.text) as { vulnerabilities?: Array<Record<string, unknown>> };
    const filter = (query || '').trim().toLowerCase();
    const matched = (data.vulnerabilities || [])
      .filter((v) =>
        !filter
          ? true
          : `${String(v.cveID || '')} ${String(v.vendorProject || '')} ${String(v.product || '')} ${String(v.vulnerabilityName || '')}`
              .toLowerCase()
              .includes(filter)
      )
      .slice(0, safeLimit);
    return {
      records: matched.map((v) => {
        const cveId = String(v.cveID || '');
        return {
          externalId: cveId,
          domain: 'cybersecurity_threats',
          title: `${cveId}: ${String(v.vulnerabilityName || '')}`.trim(),
          authorOrPublisher: 'CISA KEV Catalogue',
          originalUrl: `https://nvd.nist.gov/vuln/detail/${encodeURIComponent(cveId)}`,
          publishedAt: String(v.dateAdded || ''),
          updatedAt: String(v.dateAdded || ''),
          versionTag: `due:${String(v.dueDate || '')}`,
          rawLicenceId: 'us-gov-work',
          summary: `${String(v.shortDescription || '')} Action: ${String(v.requiredAction || '')}`.trim(),
        };
      }),
      nextCursor: '',
    };
  }

  if (def.id === 'first_epss') {
    const cveParam = encodeURIComponent((query || def.defaultQuery).toUpperCase());
    const res = await fetchWithRetry(`${def.baseEndpoint}?cve=${cveParam}`, { headers }, fetchFn);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = JSON.parse(res.text) as { data?: Array<Record<string, unknown>> };
    return {
      records: (data.data || []).slice(0, safeLimit).map((row) => ({
        externalId: `${String(row.cve || '')}@${String(row.date || '')}`,
        domain: 'cybersecurity_threats',
        title: `EPSS Score: ${String(row.cve || '')} (${(Number(row.epss || 0) * 100).toFixed(2)}%)`,
        authorOrPublisher: 'FIRST EPSS',
        originalUrl: `https://www.first.org/epss/?cve=${encodeURIComponent(String(row.cve || ''))}`,
        publishedAt: String(row.date || ''),
        updatedAt: String(row.date || ''),
        versionTag: `pct:${(Number(row.percentile || 0) * 100).toFixed(1)}`,
        rawLicenceId: 'CC-BY-4.0',
        summary: `30-day exploit probability estimate: ${String(row.epss || '0')} (percentile ${String(row.percentile || '0')}). Statistical estimate, not certainty.`,
      })),
      nextCursor: '',
    };
  }

  // official_rss (allowlisted feeds only — prevents arbitrary SSRF)
  const requestedFeed = (query || def.baseEndpoint).trim();
  const safeFeed = ALLOWED_RSS_FEEDS.has(requestedFeed) ? requestedFeed : def.baseEndpoint;
  const res = await fetchWithRetry(
    safeFeed,
    { headers: { ...headers, Accept: 'application/rss+xml, application/atom+xml, text/xml' } },
    fetchFn
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const items = parseXmlItems(res.text, safeLimit);
  return {
    records: items.map((item) => ({
      externalId: item.id,
      domain: safeFeed.includes('cisa') || safeFeed.includes('vulnerability') ? 'cybersecurity_threats' : 'latest_tech_ai',
      title: item.title,
      authorOrPublisher: item.author || new URL(safeFeed).hostname,
      originalUrl: item.link,
      publishedAt: item.published,
      updatedAt: item.published,
      summary: item.summary,
    })),
    nextCursor: '',
  };
}

export async function syncKnowledgeConnector(params: {
  connectorId: KnowledgeConnectorId;
  query?: string;
  limit?: number;
  fetchFn?: SafeFetchFn;
}): Promise<KnowledgeSyncResult> {
  ensureConnectorRegistrySeeded();
  const def = CONNECTOR_MAP.get(params.connectorId);
  if (!def) {
    throw new Error(`Unknown knowledge connector: ${params.connectorId}`);
  }

  const startedAt = Date.now();
  const nowIso = new Date().toISOString();
  const queryUsed = String(params.query ?? def.defaultQuery).trim();

  const logAndUpdate = (res: KnowledgeSyncResult, nextCursor = '') => {
    withSqliteBusyRetry(() => {
      db.prepare(
        `UPDATE zkn_sources
         SET last_synced_at = ?, last_status = ?, last_error = ?,
             cursor_token = CASE WHEN ? != '' THEN ? ELSE cursor_token END,
             consecutive_errors = CASE WHEN ? = 'ok' THEN 0 ELSE consecutive_errors + 1 END,
             updated_at = ?
         WHERE id = ?`
      ).run(
        nowIso,
        res.status,
        redactSecretsInText(res.error).slice(0, 300),
        nextCursor,
        nextCursor,
        res.status,
        nowIso,
        def.id
      );

      db.prepare(
        `INSERT INTO zkn_sync_logs (
          id, connector_id, status, query_used, fetched_count, inserted_count,
          updated_count, deduplicated_count, skipped_licence_count, duration_ms, error, synced_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        def.id,
        res.status,
        queryUsed.slice(0, 180),
        res.fetchedCount,
        res.insertedCount,
        res.updatedCount,
        res.deduplicatedCount,
        res.skippedLicenceCount,
        res.durationMs,
        redactSecretsInText(res.error).slice(0, 300),
        nowIso
      );
    });
  };

  if (def.authRequired && def.authEnvVar && !process.env[def.authEnvVar]?.trim() && !params.fetchFn) {
    const res: KnowledgeSyncResult = {
      connectorId: def.id,
      status: 'auth_missing',
      queryUsed,
      fetchedCount: 0,
      insertedCount: 0,
      updatedCount: 0,
      deduplicatedCount: 0,
      skippedLicenceCount: 0,
      durationMs: Date.now() - startedAt,
      error: `Missing required environment variable: ${def.authEnvVar}`,
      syncedAt: nowIso,
    };
    logAndUpdate(res);
    return res;
  }

  if (!checkConnectorRateLimit(def.id, def.rateLimitPerMinute)) {
    const res: KnowledgeSyncResult = {
      connectorId: def.id,
      status: 'rate_limited',
      queryUsed,
      fetchedCount: 0,
      insertedCount: 0,
      updatedCount: 0,
      deduplicatedCount: 0,
      skippedLicenceCount: 0,
      durationMs: Date.now() - startedAt,
      error: `Local rate limit reached (${def.rateLimitPerMinute}/min) for ${def.displayName}.`,
      syncedAt: nowIso,
    };
    logAndUpdate(res);
    return res;
  }

  const row = db
    .prepare(`SELECT cursor_token FROM zkn_sources WHERE id = ?`)
    .get(def.id) as { cursor_token?: string } | undefined;

  try {
    const { records, nextCursor } = await fetchConnectorRecords(
      def,
      queryUsed,
      params.limit ?? 8,
      row?.cursor_token || '',
      params.fetchFn || defaultSafeFetch
    );

    let insertedCount = 0;
    let updatedCount = 0;
    let deduplicatedCount = 0;
    let skippedLicenceCount = 0;

    for (const rec of records) {
      const outcome = ingestNormalizedRecord(def, rec);
      if (outcome === 'inserted') insertedCount += 1;
      else if (outcome === 'updated') updatedCount += 1;
      else if (outcome === 'deduplicated') deduplicatedCount += 1;
      else if (outcome === 'skipped_licence') skippedLicenceCount += 1;
    }

    const res: KnowledgeSyncResult = {
      connectorId: def.id,
      status: 'ok',
      queryUsed,
      fetchedCount: records.length,
      insertedCount,
      updatedCount,
      deduplicatedCount,
      skippedLicenceCount,
      durationMs: Date.now() - startedAt,
      error: '',
      syncedAt: nowIso,
    };
    logAndUpdate(res, nextCursor);
    return res;
  } catch (err) {
    const res: KnowledgeSyncResult = {
      connectorId: def.id,
      status: 'error',
      queryUsed,
      fetchedCount: 0,
      insertedCount: 0,
      updatedCount: 0,
      deduplicatedCount: 0,
      skippedLicenceCount: 0,
      durationMs: Date.now() - startedAt,
      error: redactSecretsInText(err instanceof Error ? err.message : 'Connector sync failed.'),
      syncedAt: nowIso,
    };
    logAndUpdate(res);
    return res;
  }
}

export function mapDocumentRow(r: Record<string, unknown>): KnowledgeDocument {
  return {
    id: String(r.id),
    connectorId: String(r.connector_id) as KnowledgeConnectorId,
    externalId: String(r.external_id),
    contentHash: String(r.content_hash),
    domain: String(r.domain) as KnowledgeDomain,
    title: String(r.title),
    authorOrPublisher: String(r.author_or_publisher || ''),
    originalUrl: String(r.original_url),
    publishedAt: String(r.published_at || ''),
    updatedAt: String(r.updated_at || ''),
    retrievedAt: String(r.retrieved_at),
    lastCheckedAt: String(r.last_checked_at),
    versionTag: String(r.version_tag || ''),
    supersededByUrl: String(r.superseded_by_url || ''),
    sourceType: String(r.source_type) as KnowledgeSourceType,
    trustScore: Number(r.trust_score || 50),
    trustRationale: String(r.trust_rationale || ''),
    licenceClass: String(r.licence_class) as KnowledgeLicenceClass,
    licenceId: String(r.licence_id || 'unknown'),
    reusePolicy: String(r.reuse_policy) as KnowledgeDocument['reusePolicy'],
    attributionText: String(r.attribution_text || ''),
    summary: String(r.summary || ''),
    excerpt: String(r.excerpt || ''),
    keywords: JSON.parse(String(r.keywords_json || '[]')) as string[],
    freshnessStatus: String(r.freshness_status) as KnowledgeDocument['freshnessStatus'],
    staleWarning: String(r.stale_warning || ''),
    isUnverifiedCommunity: Boolean(r.is_unverified_community),
  };
}
