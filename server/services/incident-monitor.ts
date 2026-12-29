import crypto from 'node:crypto';
import os from 'node:os';
import type { NextFunction, Request, Response } from 'express';
import { db, withSqliteBusyRetry } from '../db.ts';
import { redactSecretsInText } from '../tools/security.ts';
import { recoverInterruptedWorkspaceTasks } from './workspace-executor.ts';
import { createImprovementProposal } from './self-improvement.ts';

export type IncidentSourceType =
  | 'backend_exception'
  | 'frontend_error'
  | 'api_failure'
  | 'slow_response'
  | 'db_failure'
  | 'provider_failure'
  | 'integration_failure'
  | 'resource_pressure'
  | 'scheduled_task'
  | 'test_failure'
  | 'security_vulnerability';

export type IncidentSeverity = 'info' | 'low' | 'medium' | 'high' | 'critical';
export type IncidentStatus = 'open' | 'investigating' | 'self_healed' | 'pr_ready' | 'resolved' | 'dismissed';

export interface SystemIncident {
  id: string;
  fingerprint: string;
  sourceType: IncidentSourceType;
  severity: IncidentSeverity;
  component: string;
  errorMessage: string;
  stackTrace: string;
  rootCause: string;
  recommendedAction: string;
  resolutionStatus: IncidentStatus;
  occurrences: number;
  metadata: Record<string, unknown>;
  firstSeenAt: string;
  lastSeenAt: string;
  resolvedAt: string | null;
}

export interface TelemetrySample {
  id: string;
  memoryRssMb: number;
  memoryHeapUsedMb: number;
  memoryHeapTotalMb: number;
  cpuLoad1m: number;
  cpuCount: number;
  eventLoopLagMs: number;
  apiRequestsWindow: number;
  apiErrorsWindow: number;
  apiSlowWindow: number;
  avgResponseMs: number;
  dbHealthy: boolean;
  createdAt: string;
}

export interface HealingActionRecord {
  id: string;
  incidentId: string | null;
  actionType: string;
  target: string;
  status: 'succeeded' | 'failed' | 'skipped';
  details: Record<string, unknown>;
  createdAt: string;
}

const SLOW_API_THRESHOLD_MS = 1500;
const SLOW_AI_OR_AUDIT_THRESHOLD_MS = 30000;
const HIGH_HEAP_MB_THRESHOLD = 1024;

function isLongRunningAiOrAuditPath(reqPath: string): boolean {
  return /\/(?:chat|collective|orchestration|owner\/chat|owner\/audit\/run|owner\/proposals\/[^/]+\/(?:test|evaluate)|autonomy\/run|knowledge\/sync)/i.test(
    reqPath
  );
}

// Sliding window API counters (reset on each telemetry sample)
let reqCountWindow = 0;
let errCountWindow = 0;
let slowCountWindow = 0;
let totalDurationMsWindow = 0;

function sanitizeText(raw: unknown, maxLen: number): string {
  const str = typeof raw === 'string' ? raw : raw instanceof Error ? raw.message : String(raw ?? '');
  return redactSecretsInText(str).slice(0, maxLen);
}

function inferRootCauseAndAction(sourceType: IncidentSourceType, message: string): { rootCause: string; action: string } {
  const low = message.toLowerCase();
  if (low.includes('sqlite_busy') || low.includes('database is locked')) {
    return {
      rootCause: 'Concurrent SQLite write contention detected.',
      action: 'Verify WAL mode, busy_timeout, immediate transactions, and bounded retries.',
    };
  }
  if (sourceType === 'provider_failure' || low.includes('429') || low.includes('rate limit')) {
    return {
      rootCause: 'Upstream AI provider returned rate limit, timeout, or availability failure.',
      action: 'Fail over to healthy fallback provider and refresh cooldown state.',
    };
  }
  if (sourceType === 'slow_response') {
    return {
      rootCause: 'Endpoint execution latency exceeded target SLA threshold.',
      action: 'Profile database queries, external HTTP calls, and add caching or pagination.',
    };
  }
  if (sourceType === 'resource_pressure') {
    return {
      rootCause: 'Runtime memory usage or CPU load crossed warning threshold.',
      action: 'Inspect retained caches/streams, reduce concurrent jobs, and verify GC headroom.',
    };
  }
  if (sourceType === 'frontend_error') {
    return {
      rootCause: 'Unhandled client runtime or rendering exception captured by ErrorBoundary/window hook.',
      action: 'Inspect redacted stack trace, reproduce in isolated sandbox, add regression test, and open fix branch.',
    };
  }
  if (sourceType === 'security_vulnerability') {
    return {
      rootCause: 'Static scan or runtime guard flagged a potential security weakness.',
      action: 'Review finding in defensive security report, apply minimal fix on isolated branch, and verify with tests.',
    };
  }
  if (sourceType === 'test_failure') {
    return {
      rootCause: 'Automated test assertion or build check failed.',
      action: 'Reproduce failure in isolated sandbox, fix root cause in source (never weaken tests), and rerun suite.',
    };
  }
  return {
    rootCause: 'Unexpected runtime failure pending detailed source inspection.',
    action: 'Collect diagnostic context, inspect affected component, and queue an isolated dev-loop fix if reproducible.',
  };
}

function rowToIncident(r: Record<string, unknown>): SystemIncident {
  return {
    id: String(r.id),
    fingerprint: String(r.fingerprint),
    sourceType: r.source_type as IncidentSourceType,
    severity: r.severity as IncidentSeverity,
    component: String(r.component),
    errorMessage: String(r.error_message),
    stackTrace: String(r.stack_trace || ''),
    rootCause: String(r.root_cause || ''),
    recommendedAction: String(r.recommended_action || ''),
    resolutionStatus: r.resolution_status as IncidentStatus,
    occurrences: Number(r.occurrences || 1),
    metadata: JSON.parse(String(r.metadata_json || '{}')),
    firstSeenAt: String(r.first_seen_at),
    lastSeenAt: String(r.last_seen_at),
    resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
  };
}

export function recordIncident(input: {
  sourceType: IncidentSourceType;
  severity: IncidentSeverity;
  component: string;
  errorMessage: string;
  stackTrace?: string;
  rootCause?: string;
  recommendedAction?: string;
  metadata?: Record<string, unknown>;
}): SystemIncident {
  const component = sanitizeText(input.component || 'unknown', 120);
  const errorMessage = sanitizeText(input.errorMessage || 'Unknown error', 1000);
  const stackTrace = sanitizeText(input.stackTrace || '', 4000);
  const normalizedMsg = errorMessage.replace(/[0-9a-f]{8,}/gi, '#').replace(/\d+/g, '#').slice(0, 180);
  const fingerprint = crypto
    .createHash('sha256')
    .update(`${input.sourceType}|${component}|${normalizedMsg}`)
    .digest('hex')
    .slice(0, 32);

  const inferred = inferRootCauseAndAction(input.sourceType, errorMessage);
  const rootCause = sanitizeText(input.rootCause || inferred.rootCause, 1000);
  const recommendedAction = sanitizeText(input.recommendedAction || inferred.action, 1000);
  const safeMeta = redactSecretsInText(JSON.stringify(input.metadata || {})).slice(0, 2000);
  const now = new Date().toISOString();
  const id = crypto.randomUUID();

  return withSqliteBusyRetry(() => {
    const tx = db.transaction(() => {
      const existing = db
        .prepare(`SELECT id, resolution_status FROM system_incidents WHERE fingerprint = ?`)
        .get(fingerprint) as { id: string; resolution_status: IncidentStatus } | undefined;

      if (existing) {
        const reopen = existing.resolution_status === 'resolved' || existing.resolution_status === 'self_healed';
        db.prepare(`
          UPDATE system_incidents
          SET occurrences = occurrences + 1,
              last_seen_at = ?,
              severity = ?,
              error_message = ?,
              stack_trace = CASE WHEN ? != '' THEN ? ELSE stack_trace END,
              resolution_status = CASE WHEN ? THEN 'open' ELSE resolution_status END,
              resolved_at = CASE WHEN ? THEN NULL ELSE resolved_at END
          WHERE id = ?
        `).run(now, input.severity, errorMessage, stackTrace, stackTrace, reopen ? 1 : 0, reopen ? 1 : 0, existing.id);
        return rowToIncident(
          db.prepare(`SELECT * FROM system_incidents WHERE id = ?`).get(existing.id) as Record<string, unknown>
        );
      }

      db.prepare(`
        INSERT INTO system_incidents (
          id, fingerprint, source_type, severity, component, error_message, stack_trace,
          root_cause, recommended_action, resolution_status, occurrences, metadata_json,
          first_seen_at, last_seen_at, resolved_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', 1, ?, ?, ?, NULL)
      `).run(
        id,
        fingerprint,
        input.sourceType,
        input.severity,
        component,
        errorMessage,
        stackTrace,
        rootCause,
        recommendedAction,
        safeMeta,
        now,
        now
      );
      return rowToIncident(db.prepare(`SELECT * FROM system_incidents WHERE id = ?`).get(id) as Record<string, unknown>);
    });
    return tx.immediate();
  });
}

export function listIncidents(options?: { status?: string; limit?: number }): SystemIncident[] {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(options?.limit ?? 60)));
  const rows = options?.status && options.status !== 'all'
    ? (db
        .prepare(`SELECT * FROM system_incidents WHERE resolution_status = ? ORDER BY last_seen_at DESC LIMIT ?`)
        .all(options.status, safeLimit) as Array<Record<string, unknown>>)
    : (db
        .prepare(`SELECT * FROM system_incidents ORDER BY last_seen_at DESC LIMIT ?`)
        .all(safeLimit) as Array<Record<string, unknown>>);
  return rows.map(rowToIncident);
}

export function updateIncidentStatus(id: string, status: IncidentStatus): SystemIncident | null {
  const now = new Date().toISOString();
  const resolvedAt = status === 'resolved' || status === 'self_healed' || status === 'dismissed' ? now : null;
  const res = db
    .prepare(`UPDATE system_incidents SET resolution_status = ?, resolved_at = COALESCE(?, resolved_at) WHERE id = ?`)
    .run(status, resolvedAt, id);
  if (res.changes === 0) return null;
  const row = db.prepare(`SELECT * FROM system_incidents WHERE id = ?`).get(id) as Record<string, unknown>;
  return rowToIncident(row);
}

export function incidentTelemetryMiddleware(req: Request, res: Response, next: NextFunction): void {
  const started = Date.now();
  res.on('finish', () => {
    // Avoid feedback loops when polling telemetry endpoints
    if (req.path.startsWith('/autonomy/telemetry') || req.path.startsWith('/autonomy/incidents/client-error')) {
      return;
    }
    const elapsed = Date.now() - started;
    reqCountWindow++;
    totalDurationMsWindow += elapsed;
    const slowThreshold = isLongRunningAiOrAuditPath(req.path)
      ? SLOW_AI_OR_AUDIT_THRESHOLD_MS
      : SLOW_API_THRESHOLD_MS;
    if (res.statusCode >= 500) {
      errCountWindow++;
      try {
        recordIncident({
          sourceType: 'api_failure',
          severity: 'high',
          component: `${req.method} ${req.path}`.slice(0, 120),
          errorMessage: `HTTP ${res.statusCode} server error on ${req.method} ${req.path}`,
          metadata: { statusCode: res.statusCode, durationMs: elapsed },
        });
      } catch {
        // Never crash response lifecycle while recording telemetry
      }
    } else if (elapsed >= slowThreshold) {
      slowCountWindow++;
      try {
        recordIncident({
          sourceType: 'slow_response',
          severity: 'low',
          component: `${req.method} ${req.path}`.slice(0, 120),
          errorMessage: `Slow API response (${elapsed}ms >= ${slowThreshold}ms threshold)`,
          metadata: { statusCode: res.statusCode, durationMs: elapsed },
        });
      } catch {
        // Non-fatal
      }
    }
  });
  next();
}

async function measureEventLoopLagMs(): Promise<number> {
  const start = process.hrtime.bigint();
  await new Promise<void>((resolve) => setImmediate(resolve));
  const diffNs = Number(process.hrtime.bigint() - start);
  return Math.round((diffNs / 1e6) * 100) / 100;
}

export async function captureRuntimeTelemetry(): Promise<TelemetrySample> {
  const mem = process.memoryUsage();
  const rssMb = Math.round((mem.rss / 1048576) * 100) / 100;
  const heapUsedMb = Math.round((mem.heapUsed / 1048576) * 100) / 100;
  const heapTotalMb = Math.round((mem.heapTotal / 1048576) * 100) / 100;
  const cpuLoad1m = Math.round((os.loadavg()[0] || 0) * 100) / 100;
  const cpuCount = Math.max(1, os.cpus().length);
  const eventLoopLagMs = await measureEventLoopLagMs();

  const apiReq = reqCountWindow;
  const apiErr = errCountWindow;
  const apiSlow = slowCountWindow;
  const avgMs = apiReq > 0 ? Math.round((totalDurationMsWindow / apiReq) * 100) / 100 : 0;
  reqCountWindow = 0;
  errCountWindow = 0;
  slowCountWindow = 0;
  totalDurationMsWindow = 0;

  let dbHealthy = true;
  try {
    db.prepare('SELECT 1').get();
  } catch (err) {
    dbHealthy = false;
    recordIncident({
      sourceType: 'db_failure',
      severity: 'critical',
      component: 'sqlite-primary',
      errorMessage: err instanceof Error ? err.message : 'Database health check failed',
    });
  }

  if (heapUsedMb > HIGH_HEAP_MB_THRESHOLD) {
    recordIncident({
      sourceType: 'resource_pressure',
      severity: 'medium',
      component: 'node-runtime',
      errorMessage: `High heap memory usage: ${heapUsedMb} MB exceeds ${HIGH_HEAP_MB_THRESHOLD} MB`,
      metadata: { rssMb, heapUsedMb, heapTotalMb },
    });
  }

  if (cpuLoad1m > cpuCount * 1.5) {
    recordIncident({
      sourceType: 'resource_pressure',
      severity: 'medium',
      component: 'host-cpu',
      errorMessage: `Elevated CPU load: ${cpuLoad1m} across ${cpuCount} core(s)`,
      metadata: { cpuLoad1m, cpuCount },
    });
  }

  const sample: TelemetrySample = {
    id: crypto.randomUUID(),
    memoryRssMb: rssMb,
    memoryHeapUsedMb: heapUsedMb,
    memoryHeapTotalMb: heapTotalMb,
    cpuLoad1m,
    cpuCount,
    eventLoopLagMs,
    apiRequestsWindow: apiReq,
    apiErrorsWindow: apiErr,
    apiSlowWindow: apiSlow,
    avgResponseMs: avgMs,
    dbHealthy,
    createdAt: new Date().toISOString(),
  };

  withSqliteBusyRetry(() => {
    db.prepare(`
      INSERT INTO system_telemetry_samples (
        id, memory_rss_mb, memory_heap_used_mb, memory_heap_total_mb, cpu_load_1m, cpu_count,
        event_loop_lag_ms, api_requests_window, api_errors_window, api_slow_window,
        avg_response_ms, db_healthy, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      sample.id,
      sample.memoryRssMb,
      sample.memoryHeapUsedMb,
      sample.memoryHeapTotalMb,
      sample.cpuLoad1m,
      sample.cpuCount,
      sample.eventLoopLagMs,
      sample.apiRequestsWindow,
      sample.apiErrorsWindow,
      sample.apiSlowWindow,
      sample.avgResponseMs,
      sample.dbHealthy ? 1 : 0,
      sample.createdAt
    );
  });

  return sample;
}

export function listTelemetrySamples(limit = 30): TelemetrySample[] {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const rows = db
    .prepare(`SELECT * FROM system_telemetry_samples ORDER BY created_at DESC LIMIT ?`)
    .all(safeLimit) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    memoryRssMb: Number(r.memory_rss_mb),
    memoryHeapUsedMb: Number(r.memory_heap_used_mb),
    memoryHeapTotalMb: Number(r.memory_heap_total_mb),
    cpuLoad1m: Number(r.cpu_load_1m),
    cpuCount: Number(r.cpu_count),
    eventLoopLagMs: Number(r.event_loop_lag_ms),
    apiRequestsWindow: Number(r.api_requests_window),
    apiErrorsWindow: Number(r.api_errors_window),
    apiSlowWindow: Number(r.api_slow_window),
    avgResponseMs: Number(r.avg_response_ms),
    dbHealthy: Number(r.db_healthy) === 1,
    createdAt: String(r.created_at),
  }));
}

function logHealingAction(params: {
  incidentId?: string | null;
  actionType: string;
  target: string;
  status: 'succeeded' | 'failed' | 'skipped';
  details: Record<string, unknown>;
}): HealingActionRecord {
  const entry: HealingActionRecord = {
    id: crypto.randomUUID(),
    incidentId: params.incidentId || null,
    actionType: params.actionType,
    target: params.target,
    status: params.status,
    details: params.details,
    createdAt: new Date().toISOString(),
  };
  withSqliteBusyRetry(() => {
    db.prepare(`
      INSERT INTO self_healing_actions (id, incident_id, action_type, target, status, details_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(entry.id, entry.incidentId, entry.actionType, entry.target, entry.status, JSON.stringify(entry.details).slice(0, 2000), entry.createdAt);
  });
  return entry;
}

export function listHealingActions(limit = 50): HealingActionRecord[] {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const rows = db
    .prepare(`SELECT * FROM self_healing_actions ORDER BY created_at DESC LIMIT ?`)
    .all(safeLimit) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    incidentId: r.incident_id ? String(r.incident_id) : null,
    actionType: String(r.action_type),
    target: String(r.target),
    status: r.status as 'succeeded' | 'failed' | 'skipped',
    details: JSON.parse(String(r.details_json || '{}')),
    createdAt: String(r.created_at),
  }));
}

export async function runSelfHealingCycle(): Promise<{
  actions: HealingActionRecord[];
  telemetry: TelemetrySample;
  recoveredJobs: number;
  healedIncidentIds: string[];
}> {
  const actions: HealingActionRecord[] = [];
  const healedIncidentIds: string[] = [];

  // 1. Recover interrupted background jobs safely (never duplicates financial transactions)
  let recoveredJobs = 0;
  try {
    const rec = recoverInterruptedWorkspaceTasks() as { recovered?: number; resetTasks?: number };
    recoveredJobs = Number(rec?.recovered ?? rec?.resetTasks ?? 0);
    actions.push(
      logHealingAction({
        actionType: 'recover_interrupted_jobs',
        target: 'workspace_executor',
        status: 'succeeded',
        details: { recoveredJobs, idempotent: true },
      })
    );
  } catch (err) {
    actions.push(
      logHealingAction({
        actionType: 'recover_interrupted_jobs',
        target: 'workspace_executor',
        status: 'failed',
        details: { error: err instanceof Error ? err.message : String(err) },
      })
    );
  }

  // 2. Verify SQLite health & WAL checkpoint PASSIVE
  try {
    db.prepare('SELECT 1').get();
    db.pragma('wal_checkpoint(PASSIVE)');
    actions.push(
      logHealingAction({
        actionType: 'db_health_and_wal_checkpoint',
        target: 'sqlite-primary',
        status: 'succeeded',
        details: { journalMode: String(db.pragma('journal_mode', { simple: true })) },
      })
    );
    const openDbIncidents = db
      .prepare(`SELECT id FROM system_incidents WHERE source_type = 'db_failure' AND resolution_status = 'open'`)
      .all() as Array<{ id: string }>;
    for (const inc of openDbIncidents) {
      updateIncidentStatus(inc.id, 'self_healed');
      healedIncidentIds.push(inc.id);
    }
  } catch (err) {
    actions.push(
      logHealingAction({
        actionType: 'db_health_and_wal_checkpoint',
        target: 'sqlite-primary',
        status: 'failed',
        details: { error: err instanceof Error ? err.message : String(err) },
      })
    );
  }

  // 3. Check configured AI provider count & mark fallback readiness honestly
  try {
    const enabledProviders = (
      db.prepare(`SELECT id, env_var_name FROM ai_providers WHERE is_enabled = 1`).all() as Array<{
        id: string;
        env_var_name: string;
      }>
    ).filter((p) => Boolean(process.env[p.env_var_name]?.trim()));
    actions.push(
      logHealingAction({
        actionType: 'verify_ai_provider_failover',
        target: 'ai_router',
        status: enabledProviders.length > 0 ? 'succeeded' : 'skipped',
        details: {
          configuredProviderIds: enabledProviders.map((p) => p.id),
          fallbackReady: enabledProviders.length >= 2,
        },
      })
    );
  } catch (err) {
    actions.push(
      logHealingAction({
        actionType: 'verify_ai_provider_failover',
        target: 'ai_router',
        status: 'failed',
        details: { error: err instanceof Error ? err.message : String(err) },
      })
    );
  }

  // 4. Sync recent unresolved error_logs into structured system_incidents (no hidden errors)
  try {
    const recentErrors = db
      .prepare(`SELECT source, error_code, message, created_at FROM error_logs ORDER BY created_at DESC LIMIT 20`)
      .all() as Array<{ source: string; error_code: string | null; message: string; created_at: string }>;
    let imported = 0;
    for (const e of recentErrors) {
      const sourceType: IncidentSourceType = /provider|ai|gemini|deepseek|openrouter/i.test(e.source)
        ? 'provider_failure'
        : /webhook|whatsapp|oauth|integration/i.test(e.source)
          ? 'integration_failure'
          : 'backend_exception';
      recordIncident({
        sourceType,
        severity: e.error_code === 'WEBHOOK_AUTH' ? 'medium' : 'high',
        component: e.source || 'server',
        errorMessage: e.message || 'Recorded error_logs entry',
        metadata: { errorCode: e.error_code, sourceTimestamp: e.created_at },
      });
      imported++;
    }
    actions.push(
      logHealingAction({
        actionType: 'sync_error_logs_to_incidents',
        target: 'system_incidents',
        status: 'succeeded',
        details: { scanned: imported },
      })
    );
  } catch (err) {
    actions.push(
      logHealingAction({
        actionType: 'sync_error_logs_to_incidents',
        target: 'system_incidents',
        status: 'failed',
        details: { error: err instanceof Error ? err.message : String(err) },
      })
    );
  }

  const telemetry = await captureRuntimeTelemetry();
  return { actions, telemetry, recoveredJobs, healedIncidentIds };
}

export async function runContinuousImprovementEvaluation(userId: string): Promise<{
  telemetry: TelemetrySample;
  openIncidents: number;
  criticalOpen: number;
  avgLatencyMs: number;
  heapUsedMb: number;
  recommendations: string[];
  createdProposalIds: string[];
}> {
  const telemetry = await captureRuntimeTelemetry();
  const samples = listTelemetrySamples(15);
  const avgLatencyMs =
    samples.length > 0
      ? Math.round((samples.reduce((acc, s) => acc + s.avgResponseMs, 0) / samples.length) * 100) / 100
      : telemetry.avgResponseMs;

  const openIncidents = (
    db.prepare(`SELECT COUNT(*) as cnt FROM system_incidents WHERE resolution_status IN ('open', 'investigating')`).get() as {
      cnt: number;
    }
  ).cnt;
  const criticalOpen = (
    db
      .prepare(
        `SELECT COUNT(*) as cnt FROM system_incidents WHERE resolution_status IN ('open', 'investigating') AND severity IN ('high', 'critical')`
      )
      .get() as { cnt: number }
  ).cnt;

  const recommendations: string[] = [];
  const createdProposalIds: string[] = [];

  if (criticalOpen > 0) {
    const rec = `${criticalOpen} high/critical incident(s) remain open; prioritize isolated dev-loop fix and independent QA.`;
    recommendations.push(rec);
    const prop = createImprovementProposal(userId, {
      category: 'reliability',
      title: `Resolve ${criticalOpen} open high/critical runtime incident(s)`,
      rootCause: 'Detected by continuous incident monitor.',
      evidence: [`openIncidents=${openIncidents}`, `criticalOpen=${criticalOpen}`],
      benchmarkBefore: { openIncidents, criticalOpen, avgLatencyMs, heapUsedMb: telemetry.memoryHeapUsedMb },
    });
    createdProposalIds.push(prop.id);
  }
  if (avgLatencyMs > SLOW_API_THRESHOLD_MS) {
    recommendations.push(`Average API latency (${avgLatencyMs}ms) exceeds ${SLOW_API_THRESHOLD_MS}ms; profile slow handlers.`);
  }
  if (telemetry.memoryHeapUsedMb > HIGH_HEAP_MB_THRESHOLD * 0.75) {
    recommendations.push(`Heap memory (${telemetry.memoryHeapUsedMb} MB) approaching threshold; inspect memory retention.`);
  }
  if (recommendations.length === 0) {
    recommendations.push('System metrics are within healthy thresholds; no urgent corrective upgrade required.');
  }

  return {
    telemetry,
    openIncidents,
    criticalOpen,
    avgLatencyMs,
    heapUsedMb: telemetry.memoryHeapUsedMb,
    recommendations,
    createdProposalIds,
  };
}

let monitorTimer: ReturnType<typeof setInterval> | null = null;

export function startContinuousMonitoring(intervalMs = 60_000): void {
  if (monitorTimer) return;
  monitorTimer = setInterval(() => {
    void captureRuntimeTelemetry().catch(() => {
      // Never crash host process from background sampler
    });
  }, Math.max(15_000, intervalMs));
  monitorTimer.unref();
}

export function stopContinuousMonitoring(): void {
  if (monitorTimer) {
    clearInterval(monitorTimer);
    monitorTimer = null;
  }
}

export function getRollbackPolicy(): {
  autoRollbackEnabled: boolean;
  maxErrorRatePct: number;
  maxAvgLatencyMs: number;
  updatedBy: string | null;
  updatedAt: string;
} {
  const row = db.prepare(`SELECT * FROM rollback_policies WHERE id = 'global'`).get() as
    | {
        auto_rollback_enabled: number;
        max_error_rate_pct: number;
        max_avg_latency_ms: number;
        updated_by: string | null;
        updated_at: string;
      }
    | undefined;
  return {
    autoRollbackEnabled: row ? row.auto_rollback_enabled === 1 : false,
    maxErrorRatePct: row ? Number(row.max_error_rate_pct) : 10,
    maxAvgLatencyMs: row ? Number(row.max_avg_latency_ms) : 2500,
    updatedBy: row?.updated_by || null,
    updatedAt: row?.updated_at || new Date().toISOString(),
  };
}

export function updateRollbackPolicy(params: {
  autoRollbackEnabled?: boolean;
  maxErrorRatePct?: number;
  maxAvgLatencyMs?: number;
  actorUserId: string;
  actorRole: string;
  actorAgentId?: string | null;
}) {
  if (params.actorAgentId || params.actorRole !== 'admin') {
    throw new Error('Only human administrators may modify rollback policies.');
  }
  const current = getRollbackPolicy();
  const nextAuto =
    params.autoRollbackEnabled !== undefined ? Boolean(params.autoRollbackEnabled) : current.autoRollbackEnabled;
  const nextErr =
    params.maxErrorRatePct !== undefined && Number.isFinite(Number(params.maxErrorRatePct))
      ? Math.max(1, Math.min(100, Number(params.maxErrorRatePct)))
      : current.maxErrorRatePct;
  const nextLat =
    params.maxAvgLatencyMs !== undefined && Number.isFinite(Number(params.maxAvgLatencyMs))
      ? Math.max(200, Math.min(30_000, Number(params.maxAvgLatencyMs)))
      : current.maxAvgLatencyMs;
  const now = new Date().toISOString();
  db.prepare(`
    UPDATE rollback_policies
    SET auto_rollback_enabled = ?, max_error_rate_pct = ?, max_avg_latency_ms = ?, updated_by = ?, updated_at = ?
    WHERE id = 'global'
  `).run(nextAuto ? 1 : 0, nextErr, nextLat, params.actorUserId, now);
  return getRollbackPolicy();
}
