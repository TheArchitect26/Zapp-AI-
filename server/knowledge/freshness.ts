import { db, withSqliteBusyRetry } from '../db.ts';
import type { KnowledgeDomain, KnowledgeFreshnessStatus } from '../../shared/knowledge.ts';

/** Per-domain maximum age thresholds (days) before knowledge is marked aging or stale. */
export const DOMAIN_FRESHNESS_THRESHOLDS_DAYS: Record<
  KnowledgeDomain,
  { agingAfterDays: number; staleAfterDays: number }
> = {
  cybersecurity_threats: { agingAfterDays: 3, staleAfterDays: 14 },
  oss_dependencies: { agingAfterDays: 14, staleAfterDays: 45 },
  latest_tech_ai: { agingAfterDays: 14, staleAfterDays: 45 },
  ai_agents_orchestration: { agingAfterDays: 30, staleAfterDays: 90 },
  ml_neural_networks: { agingAfterDays: 60, staleAfterDays: 180 },
  software_engineering: { agingAfterDays: 60, staleAfterDays: 180 },
  data_scientific_computing: { agingAfterDays: 90, staleAfterDays: 240 },
  academic_research: { agingAfterDays: 120, staleAfterDays: 365 },
  mathematics_stats: { agingAfterDays: 365, staleAfterDays: 1095 },
};

export interface FreshnessAssessment {
  status: KnowledgeFreshnessStatus;
  ageDays: number | null;
  staleWarning: string;
}

export function evaluateFreshness(params: {
  domain: KnowledgeDomain;
  publishedAt?: string | null;
  updatedAt?: string | null;
  retrievedAt?: string | null;
  supersededByUrl?: string | null;
  nowMs?: number;
}): FreshnessAssessment {
  if (params.supersededByUrl && params.supersededByUrl.trim()) {
    return {
      status: 'superseded',
      ageDays: null,
      staleWarning: `Superseded by newer source: ${params.supersededByUrl.trim()}`,
    };
  }

  const candidate = params.updatedAt || params.publishedAt || params.retrievedAt || '';
  const parsedMs = candidate ? Date.parse(candidate) : NaN;
  if (!Number.isFinite(parsedMs)) {
    return {
      status: 'unknown',
      ageDays: null,
      staleWarning: 'Publication/update date missing — verify currency before relying on this record.',
    };
  }

  const now = params.nowMs ?? Date.now();
  const ageDays = Math.max(0, Math.floor((now - parsedMs) / 86_400_000));
  const threshold = DOMAIN_FRESHNESS_THRESHOLDS_DAYS[params.domain] || {
    agingAfterDays: 45,
    staleAfterDays: 120,
  };

  if (ageDays >= threshold.staleAfterDays) {
    return {
      status: 'stale',
      ageDays,
      staleWarning: `Stale (${ageDays} days old; ${params.domain} threshold is ${threshold.staleAfterDays} days). Re-sync before presenting as current.`,
    };
  }
  if (ageDays >= threshold.agingAfterDays) {
    return {
      status: 'aging',
      ageDays,
      staleWarning: `Aging (${ageDays} days old). Consider refreshing if the question depends on recent releases.`,
    };
  }
  return {
    status: 'fresh',
    ageDays,
    staleWarning: '',
  };
}

/**
 * Re-evaluates freshness across all stored knowledge documents and updates
 * stale/aging/fresh statuses in SQLite.
 */
export function refreshAllDocumentFreshness(): {
  checked: number;
  fresh: number;
  aging: number;
  stale: number;
  superseded: number;
  unknown: number;
} {
  const rows = db
    .prepare(
      `SELECT id, domain, published_at, updated_at, retrieved_at, superseded_by_url, freshness_status, stale_warning
       FROM zkn_documents`
    )
    .all() as Array<Record<string, unknown>>;

  const counts = { checked: rows.length, fresh: 0, aging: 0, stale: 0, superseded: 0, unknown: 0 };
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();

  const updateStmt = db.prepare(
    `UPDATE zkn_documents SET freshness_status = ?, stale_warning = ?, last_checked_at = ? WHERE id = ?`
  );

  withSqliteBusyRetry(() => {
    const tx = db.transaction(() => {
      for (const r of rows) {
        const res = evaluateFreshness({
          domain: String(r.domain) as KnowledgeDomain,
          publishedAt: String(r.published_at || ''),
          updatedAt: String(r.updated_at || ''),
          retrievedAt: String(r.retrieved_at || ''),
          supersededByUrl: String(r.superseded_by_url || ''),
          nowMs,
        });
        counts[res.status] += 1;
        updateStmt.run(res.status, res.staleWarning, nowIso, String(r.id));
      }
    });
    tx();
  });

  return counts;
}

export function markDocumentSuperseded(oldUrl: string, newerUrl: string): boolean {
  const info = withSqliteBusyRetry(() =>
    db
      .prepare(
        `UPDATE zkn_documents
         SET superseded_by_url = ?, freshness_status = 'superseded', stale_warning = ?, last_checked_at = ?
         WHERE original_url = ?`
      )
      .run(
        newerUrl.trim(),
        `Superseded by newer source: ${newerUrl.trim()}`,
        new Date().toISOString(),
        oldUrl.trim()
      )
  );
  return info.changes > 0;
}

export function getFreshnessReport(limitStale = 30) {
  const summaryRows = db
    .prepare(`SELECT freshness_status, COUNT(*) as cnt FROM zkn_documents GROUP BY freshness_status`)
    .all() as Array<{ freshness_status: string; cnt: number }>;
  const counts: Record<string, number> = { fresh: 0, aging: 0, stale: 0, superseded: 0, unknown: 0 };
  for (const row of summaryRows) {
    counts[row.freshness_status] = Number(row.cnt || 0);
  }

  const flagged = db
    .prepare(
      `SELECT id, connector_id, domain, title, original_url, version_tag, published_at, updated_at, last_checked_at, freshness_status, stale_warning, superseded_by_url
       FROM zkn_documents
       WHERE freshness_status IN ('stale', 'superseded', 'aging')
       ORDER BY CASE freshness_status WHEN 'superseded' THEN 1 WHEN 'stale' THEN 2 ELSE 3 END ASC, last_checked_at ASC
       LIMIT ?`
    )
    .all(Math.max(1, Math.min(100, limitStale))) as Array<Record<string, unknown>>;

  return {
    thresholdsDays: DOMAIN_FRESHNESS_THRESHOLDS_DAYS,
    counts: {
      fresh: counts.fresh || 0,
      aging: counts.aging || 0,
      stale: counts.stale || 0,
      superseded: counts.superseded || 0,
      unknown: counts.unknown || 0,
    },
    flaggedDocuments: flagged.map((r) => ({
      id: String(r.id),
      connectorId: String(r.connector_id),
      domain: String(r.domain),
      title: String(r.title),
      originalUrl: String(r.original_url),
      versionTag: String(r.version_tag || ''),
      publishedAt: String(r.published_at || ''),
      updatedAt: String(r.updated_at || ''),
      lastCheckedAt: String(r.last_checked_at),
      freshnessStatus: String(r.freshness_status) as KnowledgeFreshnessStatus,
      staleWarning: String(r.stale_warning || ''),
      supersededByUrl: String(r.superseded_by_url || ''),
    })),
  };
}
