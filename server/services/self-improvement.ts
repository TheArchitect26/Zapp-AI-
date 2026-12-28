import crypto from 'node:crypto';
import { db, withSqliteBusyRetry } from '../db.ts';
import { recordAuditLog } from './audit-service.ts';
import { recordSecurityEvent } from './security-events.ts';

export type ImprovementStatus = 'proposed' | 'tested' | 'approved' | 'rejected' | 'rolled_back';

export interface ImprovementProposal {
  id: string;
  userId: string;
  category: string;
  title: string;
  rootCause: string;
  evidence: string[];
  proposedDiff: string;
  branchName: string;
  benchmarkBefore: Record<string, number>;
  benchmarkAfter: Record<string, number>;
  testResults: { executed: boolean; passed: number; failed: number; summary: string };
  status: ImprovementStatus;
  versionTag: string;
  parentVersionTag: string;
  approvedBy: string | null;
  approvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

function rowToProposal(r: Record<string, unknown>): ImprovementProposal {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    category: String(r.category),
    title: String(r.title),
    rootCause: String(r.root_cause),
    evidence: JSON.parse(String(r.evidence_json || '[]')),
    proposedDiff: String(r.proposed_diff || ''),
    branchName: String(r.branch_name || ''),
    benchmarkBefore: JSON.parse(String(r.benchmark_before_json || '{}')),
    benchmarkAfter: JSON.parse(String(r.benchmark_after_json || '{}')),
    testResults: JSON.parse(String(r.test_results_json || '{"executed":false,"passed":0,"failed":0,"summary":""}')),
    status: r.status as ImprovementStatus,
    versionTag: String(r.version_tag || ''),
    parentVersionTag: String(r.parent_version_tag || ''),
    approvedBy: r.approved_by ? String(r.approved_by) : null,
    approvedAt: r.approved_at ? String(r.approved_at) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

export function analyzeRecurringFailures(): {
  errorClusters: Array<{ source: string; count: number; sampleMessage: string }>;
  failedRunsCount: number;
  lowQcCount: number;
  securityHighCount: number;
  recommendations: string[];
} {
  let errorClusters: Array<{ source: string; count: number; sampleMessage: string }> = [];
  try {
    errorClusters = (
      db.prepare(`
        SELECT source, COUNT(*) as cnt, MAX(message) as sample
        FROM error_logs
        GROUP BY source
        ORDER BY cnt DESC
        LIMIT 10
      `).all() as Array<{ source: string; cnt: number; sample: string }>
    ).map((r) => ({ source: r.source, count: Number(r.cnt), sampleMessage: String(r.sample || '').slice(0, 180) }));
  } catch {
    errorClusters = [];
  }

  let failedRunsCount = 0;
  try {
    const r = db.prepare(`SELECT COUNT(*) as cnt FROM orchestration_runs WHERE status IN ('failed', 'partial')`).get() as { cnt: number };
    failedRunsCount = Number(r?.cnt || 0);
  } catch {
    failedRunsCount = 0;
  }

  const lowQc = db.prepare(`SELECT COUNT(*) as cnt FROM qc_evaluations WHERE verdict IN ('fail', 'revise')`).get() as { cnt: number };
  let securityHighCount = 0;
  try {
    const sec = db.prepare(`SELECT COUNT(*) as cnt FROM security_events WHERE severity IN ('high', 'critical')`).get() as { cnt: number };
    securityHighCount = Number(sec?.cnt || 0);
  } catch {
    securityHighCount = 0;
  }

  const recommendations: string[] = [];
  if (errorClusters.length > 0) {
    recommendations.push(`Investigate recurring errors in '${errorClusters[0].source}' (${errorClusters[0].count} occurrences).`);
  }
  if (failedRunsCount > 0) {
    recommendations.push(`Review ${failedRunsCount} failed or partial orchestration run(s) for retry/timeout tuning.`);
  }
  if (Number(lowQc?.cnt || 0) > 0) {
    recommendations.push(`Address ${Number(lowQc.cnt)} QC scorecard(s) marked 'revise' or 'fail'.`);
  }
  if (securityHighCount > 0) {
    recommendations.push(`Triage ${securityHighCount} high/critical security event(s) and add regression checks.`);
  }
  if (recommendations.length === 0) {
    recommendations.push('No recurring failure clusters detected in current telemetry.');
  }

  return {
    errorClusters,
    failedRunsCount,
    lowQcCount: Number(lowQc?.cnt || 0),
    securityHighCount,
    recommendations,
  };
}

export function createImprovementProposal(
  userId: string,
  input: {
    category: string;
    title: string;
    rootCause: string;
    evidence?: string[];
    proposedDiff?: string;
    branchName?: string;
    benchmarkBefore?: Record<string, number>;
    benchmarkAfter?: Record<string, number>;
    testResults?: { executed: boolean; passed: number; failed: number; summary: string };
    versionTag?: string;
    parentVersionTag?: string;
  }
): ImprovementProposal {
  const title = String(input.title || '').trim().slice(0, 180);
  const rootCause = String(input.rootCause || '').trim().slice(0, 2000);
  if (!title || !rootCause) {
    throw new Error('Title and rootCause are required for an improvement proposal.');
  }

  const testResults = input.testResults || { executed: false, passed: 0, failed: 0, summary: 'Not yet tested.' };
  const initialStatus: ImprovementStatus =
    testResults.executed && testResults.passed > 0 && testResults.failed === 0 ? 'tested' : 'proposed';
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const branchName = String(input.branchName || `improve/${id.slice(0, 8)}`).slice(0, 120);
  const versionTag = String(input.versionTag || `v0.${Date.now().toString().slice(-6)}`).slice(0, 48);

  withSqliteBusyRetry(() => {
    db.prepare(`
      INSERT INTO improvement_proposals (
        id, user_id, category, title, root_cause, evidence_json, proposed_diff, branch_name,
        benchmark_before_json, benchmark_after_json, test_results_json, status,
        version_tag, parent_version_tag, approved_by, approved_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)
    `).run(
      id,
      userId,
      String(input.category || 'reliability').slice(0, 64),
      title,
      rootCause,
      JSON.stringify((input.evidence || []).slice(0, 20)),
      String(input.proposedDiff || '').slice(0, 16000),
      branchName,
      JSON.stringify(input.benchmarkBefore || {}),
      JSON.stringify(input.benchmarkAfter || {}),
      JSON.stringify(testResults),
      initialStatus,
      versionTag,
      String(input.parentVersionTag || '').slice(0, 48),
      now,
      now
    );
  });

  const row = db.prepare(`SELECT * FROM improvement_proposals WHERE id = ?`).get(id) as Record<string, unknown>;
  return rowToProposal(row);
}

export function decideImprovementProposal(params: {
  id: string;
  decision: 'approve' | 'reject' | 'rollback';
  actorUserId: string;
  actorEmail: string;
  actorRole: string;
  actorAgentId?: string | null;
}): ImprovementProposal {
  if (params.actorAgentId) {
    recordSecurityEvent({
      severity: 'critical',
      eventType: 'self_improvement_agent_approval_blocked',
      userId: params.actorUserId,
      resourceType: 'improvement_proposal',
      resourceId: params.id,
      details: { actorAgentId: params.actorAgentId, attemptedDecision: params.decision },
    });
    throw new Error('AI agents cannot approve, reject, or roll back self-improvement proposals.');
  }
  if (params.actorRole !== 'admin') {
    throw new Error('Administrator approval is required to change proposal status.');
  }

  const row = db.prepare(`SELECT * FROM improvement_proposals WHERE id = ?`).get(params.id) as Record<string, unknown> | undefined;
  if (!row) {
    throw new Error('Improvement proposal not found.');
  }
  const proposal = rowToProposal(row);

  if (params.decision === 'approve') {
    if (!proposal.testResults.executed || proposal.testResults.passed <= 0 || proposal.testResults.failed > 0) {
      throw new Error(
        'Cannot approve untested or failing improvement proposal. Passing automated test results are required.'
      );
    }
  }

  const nextStatus: ImprovementStatus =
    params.decision === 'approve' ? 'approved' : params.decision === 'reject' ? 'rejected' : 'rolled_back';
  const now = new Date().toISOString();

  withSqliteBusyRetry(() => {
    db.prepare(`
      UPDATE improvement_proposals
      SET status = ?, approved_by = ?, approved_at = ?, updated_at = ?
      WHERE id = ?
    `).run(nextStatus, params.actorUserId, params.decision === 'approve' ? now : proposal.approvedAt, now, params.id);
  });

  recordAuditLog({
    actorUserId: params.actorUserId,
    actorEmail: params.actorEmail,
    actorRole: params.actorRole,
    action: `improvement.${params.decision}`,
    resourceType: 'improvement_proposal',
    resourceId: params.id,
    status: 'success',
    details: { versionTag: proposal.versionTag, nextStatus },
  });

  const updated = db.prepare(`SELECT * FROM improvement_proposals WHERE id = ?`).get(params.id) as Record<string, unknown>;
  return rowToProposal(updated);
}

export function listImprovementProposals(userId: string, isAdmin: boolean, limit = 50): ImprovementProposal[] {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const rows = isAdmin
    ? (db.prepare(`SELECT * FROM improvement_proposals ORDER BY updated_at DESC LIMIT ?`).all(safeLimit) as Array<Record<string, unknown>>)
    : (db.prepare(`SELECT * FROM improvement_proposals WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?`).all(userId, safeLimit) as Array<Record<string, unknown>>);
  return rows.map(rowToProposal);
}

export function getImprovementHistory(): ImprovementProposal[] {
  const rows = db
    .prepare(
      `SELECT * FROM improvement_proposals
       WHERE status IN ('approved', 'rolled_back', 'rejected')
       ORDER BY updated_at DESC LIMIT 100`
    )
    .all() as Array<Record<string, unknown>>;
  return rows.map(rowToProposal);
}
