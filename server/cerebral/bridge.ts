import crypto from 'node:crypto';
import { db, withSqliteBusyRetry } from '../db.ts';
import { runDeepHealthCheck } from '../services/deployment.ts';
import { analyzeRecurringFailures } from '../services/self-improvement.ts';
import { redactSecretsInText } from '../tools/security.ts';
import { getFullArchitectureMap, scanCodeForDefects } from './code-intelligence.ts';
import { evaluateProviderEcosystem } from './evaluator.ts';
import { recordCerebralMemory, recordCerebralNotification } from './memory.ts';
import { computeCerebralPredictionMetrics } from './predictions.ts';
import type {
  CerebralBridgeLogEntry,
  CerebralBridgeRequestType,
} from '../../shared/cerebral.ts';

export interface CerebralBridgeResponse {
  id: string;
  requestType: CerebralBridgeRequestType;
  advisoryOnly: true;
  overridesCentralAlgorithm: false;
  summary: string;
  recommendations: string[];
  evidenceSnapshot: Record<string, unknown>;
  createdAt: string;
}

/**
 * Dedicated read-only/advisory bridge through which the single Central Zapp Algorithm
 * (zapp-central-v1) requests technical audits, diagnoses, optimization proposals,
 * prediction evaluations, code reviews, security assessments, performance analyses,
 * or reports detected failures to Cerebral AI.
 *
 * Strictly advisory: Cerebral never silently replaces Central Algorithm decisions or
 * overrides its security, risk, or budget controls.
 */
export function requestCerebralAnalysis(input: {
  requestType: CerebralBridgeRequestType;
  caller?: string;
  summary: string;
  context?: Record<string, unknown>;
}): CerebralBridgeResponse {
  const caller = String(input.caller || 'zapp-central-v1').slice(0, 80);
  const summary = redactSecretsInText(String(input.summary || '').trim()).slice(0, 1200);
  if (!summary) {
    throw new Error('Bridge analysis summary is required.');
  }

  const recommendations: string[] = [];
  const evidenceSnapshot: Record<string, unknown> = {};
  let resultSummary = '';

  switch (input.requestType) {
    case 'audit':
    case 'security_assessment': {
      const defects = scanCodeForDefects();
      const arch = getFullArchitectureMap();
      const high = defects.filter((d) => d.severity === 'high' || d.severity === 'critical');
      evidenceSnapshot.totalFiles = arch.totalAuthorizedFiles;
      evidenceSnapshot.defectsTotal = defects.length;
      evidenceSnapshot.highOrCriticalCount = high.length;
      resultSummary = `Scanned ${arch.totalAuthorizedFiles} live files: ${defects.length} finding(s) (${high.length} high/critical).`;
      if (high.length > 0) {
        recommendations.push(`Prioritize remediation of ${high.length} high/critical finding(s) starting with ${high[0].filePath}:${high[0].line}.`);
      } else {
        recommendations.push('No high or critical static defects detected in live server/shared code.');
      }
      break;
    }
    case 'prediction_eval': {
      const pred = computeCerebralPredictionMetrics();
      evidenceSnapshot.metrics = pred;
      resultSummary = `Resolved ${pred.resolvedCount}/${pred.totalPredictions} predictions; Brier=${pred.brierScore ?? 'n/a'}, ECE=${pred.calibrationError ?? 'n/a'}, drift=${pred.driftDetected}.`;
      if (pred.driftDetected) {
        recommendations.push(pred.driftDetail);
      } else if (pred.resolvedCount < 6) {
        recommendations.push('Record more verified outcomes to unlock concept-drift and tighter calibration estimates.');
      } else {
        recommendations.push('Prediction error remains within stable bounds.');
      }
      break;
    }
    case 'performance_analysis':
    case 'optimization': {
      const providers = evaluateProviderEcosystem();
      const configured = providers.filter((p) => p.configured);
      const degraded = configured.filter((p) => !p.healthy || p.errorRate >= 0.15);
      evidenceSnapshot.configuredProviders = configured.length;
      evidenceSnapshot.degradedProviders = degraded.map((p) => p.providerId);
      resultSummary = `Evaluated ${providers.length} integrated provider(s); ${configured.length} configured, ${degraded.length} showing health/error degradation.`;
      for (const p of degraded) {
        recommendations.push(`${p.displayName}: ${p.recommendation}`);
      }
      if (degraded.length === 0) {
        recommendations.push('All configured providers report healthy circuit breakers and acceptable error rates.');
      }
      break;
    }
    case 'code_review': {
      const targetFiles = Array.isArray(input.context?.files)
        ? (input.context.files as unknown[]).map((f) => String(f)).slice(0, 12)
        : undefined;
      const defects = scanCodeForDefects({ filePaths: targetFiles });
      evidenceSnapshot.reviewedFiles = targetFiles || 'server+shared';
      evidenceSnapshot.findingsCount = defects.length;
      resultSummary = `Reviewed ${targetFiles ? targetFiles.length : 'all server/shared'} file(s): ${defects.length} finding(s).`;
      if (defects.length > 0) {
        recommendations.push(`Review finding at ${defects[0].filePath}:${defects[0].line} (${defects[0].summary}).`);
      } else {
        recommendations.push('Static review found no defect patterns in target files.');
      }
      break;
    }
    case 'diagnosis':
    case 'failure_report': {
      const health = runDeepHealthCheck();
      const failures = analyzeRecurringFailures();
      evidenceSnapshot.healthStatus = health.status;
      evidenceSnapshot.errorClusters = failures.errorClusters.slice(0, 5);
      evidenceSnapshot.failedRunsCount = failures.failedRunsCount;
      resultSummary = `Diagnosis on '${summary.slice(0, 100)}': system=${health.status}, failedRuns=${failures.failedRunsCount}, clusters=${failures.errorClusters.length}.`;
      recommendations.push(...failures.recommendations.slice(0, 4));
      recordCerebralMemory({
        category: 'bug',
        outcomeStatus: 'pending',
        title: `Bridge failure report: ${summary.slice(0, 120)}`,
        content: `${summary}\nDiagnosis: ${resultSummary}`,
        tags: ['bridge', input.requestType, caller],
        sourceRef: caller,
      });
      if (health.status !== 'ok') {
        recordCerebralNotification({
          severity: health.status === 'error' ? 'critical' : 'warning',
          category: 'audit',
          title: `Central Algorithm reported issue (${health.status})`,
          detail: resultSummary,
          sourceRef: caller,
        });
      }
      break;
    }
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  withSqliteBusyRetry(() => {
    db.prepare(`
      INSERT INTO cerebral_bridge_logs (
        id, request_type, caller, summary, result_summary, recommendations_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, input.requestType, caller, summary, resultSummary, JSON.stringify(recommendations), now);
  });

  return {
    id,
    requestType: input.requestType,
    advisoryOnly: true,
    overridesCentralAlgorithm: false,
    summary: resultSummary,
    recommendations,
    evidenceSnapshot,
    createdAt: now,
  };
}

export function listCerebralBridgeLogs(limit = 40): CerebralBridgeLogEntry[] {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const rows = db
    .prepare('SELECT * FROM cerebral_bridge_logs ORDER BY created_at DESC LIMIT ?')
    .all(safeLimit) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    requestType: String(r.request_type) as CerebralBridgeRequestType,
    caller: String(r.caller || 'zapp-central-v1'),
    summary: String(r.summary),
    resultSummary: String(r.result_summary || ''),
    recommendations: JSON.parse(String(r.recommendations_json || '[]')),
    createdAt: String(r.created_at),
  }));
}
