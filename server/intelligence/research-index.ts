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
  const where: string[] = [];
  const params: Array<string | number> = [];

  if (filters?.category && filters.category.trim()) {
    where.push('category = ?');
    params.push(filters.category.trim());
  }
  if (filters?.query && filters.query.trim()) {
    const like = `%${filters.query.trim()}%`;
    where.push('(topic LIKE ? OR title LIKE ? OR summary LIKE ? OR source_url LIKE ?)');
    params.push(like, like, like, like);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const limit = Math.max(1, Math.min(100, Number(filters?.limit || 30)));
  const rows = db
    .prepare(
      `SELECT * FROM zapp_research_index ${whereSql}
       ORDER BY CASE reliability_tier WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END ASC,
                updated_at DESC
       LIMIT ?`
    )
    .all(...params, limit) as Array<Record<string, unknown>>;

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
