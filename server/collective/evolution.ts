import crypto from 'crypto';
import { db, withSqliteBusyRetry } from '../db.ts';
import { recordAuditLog } from '../services/audit-service.ts';
import type { ZciProviderPerformanceRow, ZciTaskType } from '../../shared/collective.ts';

export const ZCI_TASK_TYPES: readonly ZciTaskType[] = [
  'coding',
  'research',
  'mathematics',
  'business',
  'creative',
  'general',
];

export function detectZciTaskType(question: string): ZciTaskType {
  const q = String(question || '').toLowerCase();

  if (
    /\b(code|bug|debug|typescript|javascript|python|sql|api|endpoint|react|node\.js|dockerfile|algorithm|regex|refactor|compile|function|database|schema|git|unit test|stack trace|security vulnerability|xss|csrf|ssrf)\b/.test(
      q
    )
  ) {
    return 'coding';
  }
  if (
    /\b(equation|integral|derivative|theorem|proof|matrix|probability|statistics|calculate|formula|algebra|calculus|geometry|combinatorics|variance|regression|solve for)\b/.test(
      q
    )
  ) {
    return 'mathematics';
  }
  if (
    /\b(research|cite|citation|source|evidence|latest|current|news|study|paper|compare sources|verify|regulation|policy|legislation|popia|cipc|sars|market size|report)\b/.test(
      q
    )
  ) {
    return 'research';
  }
  if (
    /\b(business|strategy|pricing|revenue|margin|startup|investor|pitch|marketing|sales|unit economics|cash flow|forecast|kpi|go-to-market|saas|b2b|roi|budget|tender)\b/.test(
      q
    )
  ) {
    return 'business';
  }
  if (
    /\b(story|poem|creative|narrative|tagline|slogan|script|essay|copywriting|blog post|brainstorm|brand voice|metaphor|dialogue|fiction)\b/.test(
      q
    )
  ) {
    return 'creative';
  }
  return 'general';
}

export function computeLearnedWeight(stats: {
  totalRuns: number;
  successfulRuns: number;
  judgeScoreSum: number;
  winCount: number;
  hallucinationFlags: number;
  userThumbsUp: number;
  userThumbsDown: number;
}): number {
  const successRate = stats.totalRuns > 0 ? stats.successfulRuns / stats.totalRuns : 1;
  const avgJudgeNorm =
    stats.successfulRuns > 0 ? Math.min(1, Math.max(0, stats.judgeScoreSum / stats.successfulRuns / 100)) : 0.72;
  const winRate = stats.successfulRuns > 0 ? Math.min(1, stats.winCount / stats.successfulRuns) : 0.35;
  const feedbackTotal = stats.userThumbsUp + stats.userThumbsDown;
  const feedbackFactor =
    feedbackTotal > 0 ? ((stats.userThumbsUp - stats.userThumbsDown) / feedbackTotal) * 0.28 : 0;
  const hallucinationPenalty = Math.min(0.65, stats.hallucinationFlags * 0.08);

  // Sample-size dampening so a single early run cannot wildly distort weights
  const confidence = Math.min(1, stats.totalRuns / 6);
  const rawWeight =
    0.55 +
    avgJudgeNorm * 0.95 +
    successRate * 0.3 +
    winRate * 0.25 +
    feedbackFactor -
    hallucinationPenalty;

  const blended = 1.0 * (1 - confidence) + rawWeight * confidence;
  return Number(Math.max(0.2, Math.min(2.5, blended)).toFixed(4));
}

export function recordZciProviderOutcome(params: {
  providerId: string;
  taskType: ZciTaskType;
  succeeded: boolean;
  judgeScore?: number;
  latencyMs: number;
  costUsd: number;
  won?: boolean;
  hallucinationFlagged?: boolean;
}): number {
  const now = new Date().toISOString();
  const tx = db.transaction(() => {
    const existing = db
      .prepare(
        `SELECT * FROM zci_provider_performance WHERE provider_id = ? AND task_type = ?`
      )
      .get(params.providerId, params.taskType) as
      | {
          total_runs: number;
          successful_runs: number;
          failed_runs: number;
          judge_score_sum: number;
          latency_ms_sum: number;
          cost_usd_sum: number;
          win_count: number;
          hallucination_flags: number;
          user_thumbs_up: number;
          user_thumbs_down: number;
        }
      | undefined;

    const totalRuns = (existing?.total_runs ?? 0) + 1;
    const successfulRuns = (existing?.successful_runs ?? 0) + (params.succeeded ? 1 : 0);
    const failedRuns = (existing?.failed_runs ?? 0) + (params.succeeded ? 0 : 1);
    const judgeScoreSum =
      (existing?.judge_score_sum ?? 0) + (params.succeeded && typeof params.judgeScore === 'number' ? params.judgeScore : 0);
    const latencyMsSum = (existing?.latency_ms_sum ?? 0) + Math.max(0, Math.round(params.latencyMs));
    const costUsdSum = Number(((existing?.cost_usd_sum ?? 0) + Math.max(0, params.costUsd)).toFixed(6));
    const winCount = (existing?.win_count ?? 0) + (params.won ? 1 : 0);
    const hallucinationFlags = (existing?.hallucination_flags ?? 0) + (params.hallucinationFlagged ? 1 : 0);
    const userThumbsUp = existing?.user_thumbs_up ?? 0;
    const userThumbsDown = existing?.user_thumbs_down ?? 0;

    const learnedWeight = computeLearnedWeight({
      totalRuns,
      successfulRuns,
      judgeScoreSum,
      winCount,
      hallucinationFlags,
      userThumbsUp,
      userThumbsDown,
    });

    db.prepare(
      `INSERT INTO zci_provider_performance (
        provider_id, task_type, total_runs, successful_runs, failed_runs,
        judge_score_sum, latency_ms_sum, cost_usd_sum, win_count,
        hallucination_flags, user_thumbs_up, user_thumbs_down, learned_weight, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(provider_id, task_type) DO UPDATE SET
        total_runs = excluded.total_runs,
        successful_runs = excluded.successful_runs,
        failed_runs = excluded.failed_runs,
        judge_score_sum = excluded.judge_score_sum,
        latency_ms_sum = excluded.latency_ms_sum,
        cost_usd_sum = excluded.cost_usd_sum,
        win_count = excluded.win_count,
        hallucination_flags = excluded.hallucination_flags,
        learned_weight = excluded.learned_weight,
        updated_at = excluded.updated_at`
    ).run(
      params.providerId,
      params.taskType,
      totalRuns,
      successfulRuns,
      failedRuns,
      judgeScoreSum,
      latencyMsSum,
      costUsdSum,
      winCount,
      hallucinationFlags,
      userThumbsUp,
      userThumbsDown,
      learnedWeight,
      now
    );

    return learnedWeight;
  });

  return withSqliteBusyRetry(() => tx.immediate());
}

export function getLearnedProviderWeights(taskType: ZciTaskType): Map<string, number> {
  const rows = db
    .prepare(
      `SELECT provider_id, learned_weight FROM zci_provider_performance WHERE task_type = ?`
    )
    .all(taskType) as Array<{ provider_id: string; learned_weight: number }>;
  return new Map(rows.map((r) => [r.provider_id, r.learned_weight]));
}

export function listZciProviderMetrics(taskType?: ZciTaskType): ZciProviderPerformanceRow[] {
  const rows = (
    taskType
      ? db
          .prepare(
            `SELECT * FROM zci_provider_performance WHERE task_type = ? ORDER BY learned_weight DESC, successful_runs DESC`
          )
          .all(taskType)
      : db
          .prepare(
            `SELECT * FROM zci_provider_performance ORDER BY task_type ASC, learned_weight DESC, successful_runs DESC`
          )
          .all()
  ) as Array<{
    provider_id: string;
    task_type: ZciTaskType;
    total_runs: number;
    successful_runs: number;
    failed_runs: number;
    judge_score_sum: number;
    latency_ms_sum: number;
    cost_usd_sum: number;
    win_count: number;
    hallucination_flags: number;
    user_thumbs_up: number;
    user_thumbs_down: number;
    learned_weight: number;
    updated_at: string;
  }>;

  return rows.map((r) => ({
    providerId: r.provider_id,
    taskType: r.task_type,
    totalRuns: r.total_runs,
    successfulRuns: r.successful_runs,
    failedRuns: r.failed_runs,
    avgJudgeScore:
      r.successful_runs > 0 ? Number((r.judge_score_sum / r.successful_runs).toFixed(2)) : 0,
    avgLatencyMs: r.total_runs > 0 ? Math.round(r.latency_ms_sum / r.total_runs) : 0,
    avgCostUsd: r.total_runs > 0 ? Number((r.cost_usd_sum / r.total_runs).toFixed(6)) : 0,
    winRate:
      r.successful_runs > 0 ? Number((r.win_count / r.successful_runs).toFixed(3)) : 0,
    hallucinationFlags: r.hallucination_flags,
    userThumbsUp: r.user_thumbs_up,
    userThumbsDown: r.user_thumbs_down,
    learnedWeight: r.learned_weight,
    updatedAt: r.updated_at,
  }));
}

export function recordZciFeedback(params: {
  sessionId: string;
  userId: string;
  isAdmin: boolean;
  rating: 1 | -1;
  comment?: string;
}): { ok: boolean; rating: 1 | -1; sessionId: string } {
  if (params.rating !== 1 && params.rating !== -1) {
    throw new Error('Feedback rating must be 1 or -1.');
  }
  const cleanComment = String(params.comment || '').trim().slice(0, 600);
  const now = new Date().toISOString();

  const tx = db.transaction(() => {
    const session = db
      .prepare(
        `SELECT id, user_id, task_type, participating_providers_json FROM zci_sessions WHERE id = ?`
      )
      .get(params.sessionId) as
      | { id: string; user_id: string; task_type: ZciTaskType; participating_providers_json: string }
      | undefined;
    if (!session) {
      const err = new Error('Collective session not found.') as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }
    if (session.user_id !== params.userId && !params.isAdmin) {
      const err = new Error('Forbidden: cannot submit feedback for another user session.') as Error & {
        statusCode?: number;
      };
      err.statusCode = 403;
      throw err;
    }

    const prev = db
      .prepare(`SELECT rating FROM zci_feedback WHERE session_id = ? AND user_id = ?`)
      .get(params.sessionId, params.userId) as { rating: 1 | -1 } | undefined;

    db.prepare(
      `INSERT INTO zci_feedback (id, session_id, user_id, rating, comment, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(session_id, user_id) DO UPDATE SET
         rating = excluded.rating,
         comment = excluded.comment,
         created_at = excluded.created_at`
    ).run(crypto.randomUUID(), params.sessionId, params.userId, params.rating, cleanComment, now);

    let providers: Array<{ providerId: string }> = [];
    try {
      providers = JSON.parse(session.participating_providers_json) as Array<{ providerId: string }>;
    } catch {
      providers = [];
    }

    const upDelta = (params.rating === 1 ? 1 : 0) - (prev?.rating === 1 ? 1 : 0);
    const downDelta = (params.rating === -1 ? 1 : 0) - (prev?.rating === -1 ? 1 : 0);

    if (upDelta !== 0 || downDelta !== 0) {
      for (const p of providers) {
        const row = db
          .prepare(
            `SELECT * FROM zci_provider_performance WHERE provider_id = ? AND task_type = ?`
          )
          .get(p.providerId, session.task_type) as
          | {
              total_runs: number;
              successful_runs: number;
              judge_score_sum: number;
              win_count: number;
              hallucination_flags: number;
              user_thumbs_up: number;
              user_thumbs_down: number;
            }
          | undefined;
        if (!row) continue;

        const nextUp = Math.max(0, row.user_thumbs_up + upDelta);
        const nextDown = Math.max(0, row.user_thumbs_down + downDelta);
        const learnedWeight = computeLearnedWeight({
          totalRuns: row.total_runs,
          successfulRuns: row.successful_runs,
          judgeScoreSum: row.judge_score_sum,
          winCount: row.win_count,
          hallucinationFlags: row.hallucination_flags,
          userThumbsUp: nextUp,
          userThumbsDown: nextDown,
        });

        db.prepare(
          `UPDATE zci_provider_performance
           SET user_thumbs_up = ?, user_thumbs_down = ?, learned_weight = ?, updated_at = ?
           WHERE provider_id = ? AND task_type = ?`
        ).run(nextUp, nextDown, learnedWeight, now, p.providerId, session.task_type);
      }
    }

    return { ok: true, rating: params.rating, sessionId: params.sessionId };
  });

  return withSqliteBusyRetry(() => tx.immediate());
}

export interface ZciExperimentRecord {
  id: string;
  userId: string;
  name: string;
  hypothesis: string;
  configBefore: Record<string, unknown>;
  configAfter: Record<string, unknown>;
  benchmarkBefore: Record<string, unknown>;
  benchmarkAfter: Record<string, unknown>;
  status: 'proposed' | 'benchmarked' | 'approved' | 'rejected';
  approvedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

function mapExperimentRow(row: {
  id: string;
  user_id: string;
  name: string;
  hypothesis: string;
  config_before_json: string;
  config_after_json: string;
  benchmark_before_json: string;
  benchmark_after_json: string;
  status: 'proposed' | 'benchmarked' | 'approved' | 'rejected';
  approved_by: string | null;
  created_at: string;
  updated_at: string;
}): ZciExperimentRecord {
  const safeParse = (raw: string): Record<string, unknown> => {
    try {
      return JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return {};
    }
  };
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    hypothesis: row.hypothesis,
    configBefore: safeParse(row.config_before_json),
    configAfter: safeParse(row.config_after_json),
    benchmarkBefore: safeParse(row.benchmark_before_json),
    benchmarkAfter: safeParse(row.benchmark_after_json),
    status: row.status,
    approvedBy: row.approved_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listZciExperiments(): ZciExperimentRecord[] {
  const rows = db
    .prepare(`SELECT * FROM zci_experiments ORDER BY updated_at DESC LIMIT 50`)
    .all() as Array<Parameters<typeof mapExperimentRow>[0]>;
  return rows.map(mapExperimentRow);
}

export function createZciExperiment(
  userId: string,
  input: {
    name: string;
    hypothesis: string;
    configBefore?: Record<string, unknown>;
    configAfter?: Record<string, unknown>;
    benchmarkBefore?: Record<string, unknown>;
    benchmarkAfter?: Record<string, unknown>;
  }
): ZciExperimentRecord {
  const name = String(input.name || '').trim().slice(0, 140);
  const hypothesis = String(input.hypothesis || '').trim().slice(0, 600);
  if (!name || !hypothesis) {
    throw new Error('Experiment name and hypothesis are required.');
  }
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const hasBench =
    Boolean(input.benchmarkBefore && Object.keys(input.benchmarkBefore).length > 0) &&
    Boolean(input.benchmarkAfter && Object.keys(input.benchmarkAfter).length > 0);
  const status = hasBench ? 'benchmarked' : 'proposed';

  withSqliteBusyRetry(() => {
    db.prepare(
      `INSERT INTO zci_experiments (
        id, user_id, name, hypothesis,
        config_before_json, config_after_json,
        benchmark_before_json, benchmark_after_json,
        status, approved_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`
    ).run(
      id,
      userId,
      name,
      hypothesis,
      JSON.stringify(input.configBefore || {}),
      JSON.stringify(input.configAfter || {}),
      JSON.stringify(input.benchmarkBefore || {}),
      JSON.stringify(input.benchmarkAfter || {}),
      status,
      now,
      now
    );
  });

  const row = db
    .prepare(`SELECT * FROM zci_experiments WHERE id = ?`)
    .get(id) as Parameters<typeof mapExperimentRow>[0];
  return mapExperimentRow(row);
}

export function decideZciExperiment(params: {
  id: string;
  decision: 'approved' | 'rejected';
  actorUserId: string;
  actorEmail: string;
  actorRole: string;
  actorAgentId?: string | null;
}): ZciExperimentRecord {
  if (params.actorAgentId) {
    const err = new Error('Autonomous agents cannot self-approve ZCI experiments.') as Error & {
      statusCode?: number;
    };
    err.statusCode = 403;
    throw err;
  }
  if (params.actorRole !== 'admin') {
    const err = new Error('Only human administrators can approve or reject ZCI experiments.') as Error & {
      statusCode?: number;
    };
    err.statusCode = 403;
    throw err;
  }
  if (params.decision !== 'approved' && params.decision !== 'rejected') {
    throw new Error('Decision must be approved or rejected.');
  }

  const existing = db
    .prepare(`SELECT * FROM zci_experiments WHERE id = ?`)
    .get(params.id) as Parameters<typeof mapExperimentRow>[0] | undefined;
  if (!existing) {
    const err = new Error('Experiment not found.') as Error & { statusCode?: number };
    err.statusCode = 404;
    throw err;
  }

  const now = new Date().toISOString();
  withSqliteBusyRetry(() => {
    db.prepare(
      `UPDATE zci_experiments SET status = ?, approved_by = ?, updated_at = ? WHERE id = ?`
    ).run(params.decision, params.actorEmail || params.actorUserId, now, params.id);
  });

  recordAuditLog({
    actorUserId: params.actorUserId,
    actorEmail: params.actorEmail,
    actorRole: params.actorRole,
    action: `zci.experiment.${params.decision}`,
    resourceType: 'zci_experiment',
    resourceId: params.id,
    status: 'success',
    details: { name: existing.name, priorStatus: existing.status, decision: params.decision },
  });

  const updated = db
    .prepare(`SELECT * FROM zci_experiments WHERE id = ?`)
    .get(params.id) as Parameters<typeof mapExperimentRow>[0];
  return mapExperimentRow(updated);
}
