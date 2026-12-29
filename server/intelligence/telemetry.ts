import crypto from 'node:crypto';
import { db, withSqliteBusyRetry } from '../db.ts';
import { redactSecretsInText } from '../tools/security.ts';

export type TelemetryStatus = 'success' | 'error' | 'timeout' | 'fallback';

export interface ProviderTelemetryInput {
  source: 'central_algorithm' | 'owner_partner' | 'collective' | 'router' | 'other';
  providerId: string;
  modelId: string;
  taskTier?: string;
  orchestrationId?: string | null;
  status: TelemetryStatus;
  retryCount?: number;
  providerLatencyMs: number;
  orchestrationLatencyMs?: number | null;
  isFallback?: boolean;
  errorSummary?: string | null;
}

export interface ProviderLatencyBreakdown {
  providerId: string;
  attempts: number;
  successCount: number;
  errorCount: number;
  timeoutCount: number;
  retryCount: number;
  minMs: number;
  maxMs: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  errorRate: number;
}

export interface LatencyMetricsReport {
  generatedAt: string;
  windowLabel: string;
  totalAttempts: number;
  successCount: number;
  errorCount: number;
  timeoutCount: number;
  fallbackCount: number;
  totalRetries: number;
  providerLatency: {
    sampleCount: number;
    minMs: number | null;
    maxMs: number | null;
    avgMs: number | null;
    p50Ms: number | null;
    p95Ms: number | null;
    p99Ms: number | null;
  };
  orchestrationLatency: {
    sampleCount: number;
    minMs: number | null;
    maxMs: number | null;
    avgMs: number | null;
    p50Ms: number | null;
    p95Ms: number | null;
    p99Ms: number | null;
  };
  byProvider: ProviderLatencyBreakdown[];
  legacyUsageLogs: {
    totalRows: number;
    zeroMsRows: number;
    nonZeroMsRows: number;
    minMs: number | null;
    maxMs: number | null;
    avgMs: number | null;
    p50Ms: number | null;
    p95Ms: number | null;
    p99Ms: number | null;
  };
  dataIntegrityNote: string;
}

let tableEnsured = false;

export function ensureTelemetryTable(): void {
  if (tableEnsured) return;
  withSqliteBusyRetry(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS zapp_latency_events (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        model_id TEXT NOT NULL DEFAULT '',
        task_tier TEXT NOT NULL DEFAULT 'general',
        orchestration_id TEXT,
        status TEXT NOT NULL,
        retry_count INTEGER NOT NULL DEFAULT 0,
        provider_latency_ms REAL NOT NULL,
        orchestration_latency_ms REAL,
        is_fallback INTEGER NOT NULL DEFAULT 0,
        error_summary TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_zapp_latency_events_created_at
        ON zapp_latency_events(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_zapp_latency_events_provider
        ON zapp_latency_events(provider_id, created_at DESC);
    `);
  });
  tableEnsured = true;
}

export function resetTelemetryTableCheckForTests(): void {
  tableEnsured = false;
}

export function percentile(sortedAsc: number[], p: number): number | null {
  if (sortedAsc.length === 0) return null;
  const clamped = Math.max(0, Math.min(100, p));
  if (sortedAsc.length === 1) return Number(sortedAsc[0].toFixed(2));
  const rank = (clamped / 100) * (sortedAsc.length - 1);
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  const weight = rank - low;
  const value = sortedAsc[low] + (sortedAsc[high] - sortedAsc[low]) * weight;
  return Number(value.toFixed(2));
}

function summarizeDurations(values: number[]): {
  sampleCount: number;
  minMs: number | null;
  maxMs: number | null;
  avgMs: number | null;
  p50Ms: number | null;
  p95Ms: number | null;
  p99Ms: number | null;
} {
  if (values.length === 0) {
    return {
      sampleCount: 0,
      minMs: null,
      maxMs: null,
      avgMs: null,
      p50Ms: null,
      p95Ms: null,
      p99Ms: null,
    };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    sampleCount: sorted.length,
    minMs: Number(sorted[0].toFixed(2)),
    maxMs: Number(sorted[sorted.length - 1].toFixed(2)),
    avgMs: Number((sum / sorted.length).toFixed(2)),
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    p99Ms: percentile(sorted, 99),
  };
}

/**
 * Records a genuine, measured provider-level and/or orchestration-level latency event.
 * Never fabricates historical entries; rejects non-finite negative durations.
 */
export function recordProviderTelemetry(input: ProviderTelemetryInput): string | null {
  try {
    ensureTelemetryTable();
    const rawProviderMs = Number(input.providerLatencyMs);
    if (!Number.isFinite(rawProviderMs) || rawProviderMs < 0) return null;
    const rawOrchMs =
      input.orchestrationLatencyMs !== undefined && input.orchestrationLatencyMs !== null
        ? Number(input.orchestrationLatencyMs)
        : null;
    const safeOrchMs = rawOrchMs !== null && Number.isFinite(rawOrchMs) && rawOrchMs >= 0 ? Number(rawOrchMs.toFixed(2)) : null;

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    withSqliteBusyRetry(() => {
      db.prepare(
        `INSERT INTO zapp_latency_events (
          id, source, provider_id, model_id, task_tier, orchestration_id,
          status, retry_count, provider_latency_ms, orchestration_latency_ms,
          is_fallback, error_summary, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        input.source,
        String(input.providerId || 'unknown').trim().slice(0, 64),
        String(input.modelId || '').trim().slice(0, 120),
        String(input.taskTier || 'general').trim().slice(0, 40),
        input.orchestrationId ? String(input.orchestrationId).slice(0, 80) : null,
        input.status,
        Math.max(0, Math.floor(Number(input.retryCount || 0))),
        Number(rawProviderMs.toFixed(2)),
        safeOrchMs,
        input.isFallback ? 1 : 0,
        input.errorSummary ? redactSecretsInText(input.errorSummary).slice(0, 240) : '',
        now
      );
    });
    return id;
  } catch (err) {
    console.warn('[telemetry] Failed to persist latency event:', err instanceof Error ? err.message : String(err));
    return null;
  }
}

export function computeLatencyMetrics(options?: {
  limit?: number;
  providerId?: string;
}): LatencyMetricsReport {
  ensureTelemetryTable();
  const limit = Math.max(10, Math.min(5000, Number(options?.limit || 1000)));

  const where: string[] = [];
  const params: Array<string | number> = [];
  if (options?.providerId) {
    where.push('provider_id = ?');
    params.push(options.providerId);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

  const rows = db
    .prepare(
      `SELECT provider_id, status, retry_count, provider_latency_ms, orchestration_latency_ms, is_fallback
       FROM zapp_latency_events ${whereSql}
       ORDER BY created_at DESC
       LIMIT ?`
    )
    .all(...params, limit) as Array<{
    provider_id: string;
    status: TelemetryStatus;
    retry_count: number;
    provider_latency_ms: number;
    orchestration_latency_ms: number | null;
    is_fallback: number;
  }>;

  const providerDurations: number[] = [];
  const orchDurations: number[] = [];
  const grouped = new Map<
    string,
    {
      durations: number[];
      successCount: number;
      errorCount: number;
      timeoutCount: number;
      retryCount: number;
    }
  >();

  let successCount = 0;
  let errorCount = 0;
  let timeoutCount = 0;
  let fallbackCount = 0;
  let totalRetries = 0;

  for (const r of rows) {
    const ms = Number(r.provider_latency_ms);
    if (Number.isFinite(ms) && ms >= 0) {
      providerDurations.push(ms);
    }
    if (r.orchestration_latency_ms !== null && Number.isFinite(Number(r.orchestration_latency_ms))) {
      orchDurations.push(Number(r.orchestration_latency_ms));
    }
    if (r.status === 'success') successCount += 1;
    else if (r.status === 'timeout') timeoutCount += 1;
    else if (r.status === 'error') errorCount += 1;
    if (r.is_fallback || r.status === 'fallback') fallbackCount += 1;
    totalRetries += Number(r.retry_count || 0);

    let g = grouped.get(r.provider_id);
    if (!g) {
      g = { durations: [], successCount: 0, errorCount: 0, timeoutCount: 0, retryCount: 0 };
      grouped.set(r.provider_id, g);
    }
    if (Number.isFinite(ms) && ms >= 0) g.durations.push(ms);
    if (r.status === 'success') g.successCount += 1;
    else if (r.status === 'timeout') g.timeoutCount += 1;
    else if (r.status === 'error') g.errorCount += 1;
    g.retryCount += Number(r.retry_count || 0);
  }

  const byProvider: ProviderLatencyBreakdown[] = Array.from(grouped.entries())
    .map(([providerId, g]) => {
      const stats = summarizeDurations(g.durations);
      const attempts = g.successCount + g.errorCount + g.timeoutCount || g.durations.length;
      const failCount = g.errorCount + g.timeoutCount;
      return {
        providerId,
        attempts,
        successCount: g.successCount,
        errorCount: g.errorCount,
        timeoutCount: g.timeoutCount,
        retryCount: g.retryCount,
        minMs: stats.minMs ?? 0,
        maxMs: stats.maxMs ?? 0,
        avgMs: stats.avgMs ?? 0,
        p50Ms: stats.p50Ms ?? 0,
        p95Ms: stats.p95Ms ?? 0,
        p99Ms: stats.p99Ms ?? 0,
        errorRate: attempts > 0 ? Number((failCount / attempts).toFixed(4)) : 0,
      };
    })
    .sort((a, b) => b.attempts - a.attempts);

  // Inspect legacy usage_logs separately so historical 0ms mock/test rows are never misrepresented
  let legacyZero = 0;
  let legacyNonZero = 0;
  const legacyValues: number[] = [];
  try {
    const legacyRows = db
      .prepare(`SELECT latency_ms FROM usage_logs ORDER BY created_at DESC LIMIT ?`)
      .all(limit) as Array<{ latency_ms: number | null }>;
    for (const lr of legacyRows) {
      const v = Number(lr.latency_ms);
      if (!Number.isFinite(v) || v < 0) continue;
      legacyValues.push(v);
      if (v === 0) legacyZero += 1;
      else legacyNonZero += 1;
    }
  } catch (err) {
    console.warn('[telemetry] Could not read legacy usage_logs:', err instanceof Error ? err.message : String(err));
  }
  const legacyStats = summarizeDurations(legacyValues);

  const notes: string[] = [];
  if (rows.length === 0) {
    notes.push(
      'No high-resolution telemetry events have been recorded yet in zapp_latency_events; live requests will populate real P50/P95/P99 timings going forward.'
    );
  }
  if (legacyZero > 0) {
    notes.push(
      `${legacyZero}/${legacyValues.length} legacy usage_logs rows recorded 0ms (likely fast mocked/test calls). Historical latencies are never fabricated.`
    );
  }
  if (notes.length === 0) {
    notes.push('All timings reflect measured runtime durations using high-resolution performance.now().');
  }

  return {
    generatedAt: new Date().toISOString(),
    windowLabel: `latest_${limit}_events`,
    totalAttempts: rows.length,
    successCount,
    errorCount,
    timeoutCount,
    fallbackCount,
    totalRetries,
    providerLatency: summarizeDurations(providerDurations),
    orchestrationLatency: summarizeDurations(orchDurations),
    byProvider,
    legacyUsageLogs: {
      totalRows: legacyValues.length,
      zeroMsRows: legacyZero,
      nonZeroMsRows: legacyNonZero,
      minMs: legacyStats.minMs,
      maxMs: legacyStats.maxMs,
      avgMs: legacyStats.avgMs,
      p50Ms: legacyStats.p50Ms,
      p95Ms: legacyStats.p95Ms,
      p99Ms: legacyStats.p99Ms,
    },
    dataIntegrityNote: notes.join(' '),
  };
}
