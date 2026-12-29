import { runDeepHealthCheck } from '../services/deployment.ts';
import { runAlgorithmAudit } from '../intelligence/auditor.ts';
import { CENTRAL_ALGORITHM_ID } from '../intelligence/central-algorithm.ts';
import { recordAuditLog } from '../services/audit-service.ts';
import { getCerebralApiStatus } from './client.ts';
import { getFullArchitectureMap, scanCodeForDefects } from './code-intelligence.ts';
import { evaluateProviderEcosystem } from './evaluator.ts';
import { CEREBRAL_IDENTITY } from './identity.ts';
import { listCerebralImprovements } from './lifecycle.ts';
import {
  listCerebralMemory,
  listCerebralNotifications,
  recordCerebralMemory,
  recordCerebralNotification,
} from './memory.ts';
import { computeCerebralPredictionMetrics } from './predictions.ts';
import { listCerebralBridgeLogs } from './bridge.ts';
import type { CerebralOverviewPayload } from '../../shared/cerebral.ts';

export * from './identity.ts';
export * from './client.ts';
export * from './code-intelligence.ts';
export * from './memory.ts';
export * from './predictions.ts';
export * from './evaluator.ts';
export * from './lifecycle.ts';
export * from './assistant.ts';
export * from './bridge.ts';
export * from './gemini-collab.ts';

export async function runFullCerebralArchitectureAudit(actor: {
  userId: string;
  email: string;
  role: string;
}) {
  const arch = getFullArchitectureMap();
  const defects = scanCodeForDefects();
  const health = runDeepHealthCheck();
  const providers = evaluateProviderEcosystem();
  const predictions = computeCerebralPredictionMetrics();
  const algorithmAudit = await runAlgorithmAudit({
    triggerType: 'owner_manual',
    triggeredBy: actor.userId,
    includeSecurityScan: true,
  });

  const highOrCritical = defects.filter((d) => d.severity === 'high' || d.severity === 'critical');
  recordCerebralMemory({
    category: 'audit',
    outcomeStatus: highOrCritical.length > 0 ? 'pending' : 'succeeded',
    title: `Architecture audit: ${arch.totalAuthorizedFiles} files, ${defects.length} finding(s)`,
    content: `Health=${health.status}, ZKN=${health.checks.knowledgeNetwork.connectorsSeeded}/${health.checks.knowledgeNetwork.connectorsRegistered}, Defects=${defects.length} (high/critical=${highOrCritical.length}), AlgorithmAuditScore=${algorithmAudit.overallScore ?? 'n/a'}.`,
    tags: ['audit', 'architecture', 'cerebral'],
    sourceRef: algorithmAudit.id,
  });

  if (highOrCritical.length > 0 || !health.ok) {
    recordCerebralNotification({
      severity: !health.ok ? 'critical' : 'high',
      category: !health.ok ? 'audit' : 'security',
      title: `Audit flagged ${highOrCritical.length} high/critical finding(s) (health: ${health.status})`,
      detail: highOrCritical[0]
        ? `${highOrCritical[0].filePath}:${highOrCritical[0].line} — ${highOrCritical[0].summary}`
        : 'Deep readiness check reported critical subsystem failure.',
      sourceRef: algorithmAudit.id,
    });
  }

  recordAuditLog({
    actorUserId: actor.userId,
    actorEmail: actor.email,
    actorRole: actor.role,
    action: 'cerebral.audit.run',
    resourceType: 'cerebral_audit',
    resourceId: algorithmAudit.id,
    status: 'success',
    details: { totalFiles: arch.totalAuthorizedFiles, defectsCount: defects.length, highOrCritical: highOrCritical.length },
  });

  return {
    auditedAt: new Date().toISOString(),
    architecture: arch,
    defects,
    health,
    providers,
    predictions,
    algorithmAudit,
  };
}

export function buildCerebralOverview(): CerebralOverviewPayload {
  const health = runDeepHealthCheck();
  const improvements = listCerebralImprovements({ limit: 50 });
  const memory = listCerebralMemory({ limit: 30 });
  const notifications = listCerebralNotifications({ limit: 25 });
  const lastAudit = memory.find((m) => m.category === 'audit') || null;
  const active = improvements.find((i) => i.status === 'testing' || i.status === 'awaiting_approval' || i.status === 'patched');

  return {
    generatedAt: new Date().toISOString(),
    identity: {
      name: CEREBRAL_IDENTITY.name,
      role: CEREBRAL_IDENTITY.role,
      creator: CEREBRAL_IDENTITY.creator,
      organization: CEREBRAL_IDENTITY.organization,
    },
    apiStatus: getCerebralApiStatus(),
    systemHealth: {
      ok: health.ok,
      status: health.status,
      dbOk: health.checks.database.ok,
      zknSeeded: health.checks.knowledgeNetwork.connectorsSeeded,
      zknRegistered: health.checks.knowledgeNetwork.connectorsRegistered,
      centralAlgorithmId: CENTRAL_ALGORITHM_ID,
    },
    lastAuditAt: lastAudit?.createdAt || null,
    activeAssignment: active
      ? `${active.status.replace('_', ' ')}: ${active.title}`
      : 'Monitoring Central Zapp Algorithm, providers, and prediction accuracy',
    improvementCounts: {
      total: improvements.length,
      pendingApproval: improvements.filter((i) => i.status === 'awaiting_approval').length,
      tested: improvements.filter((i) => i.status === 'tested').length,
      approved: improvements.filter((i) => i.status === 'approved').length,
      deployed: improvements.filter((i) => i.status === 'deployed').length,
      rolledBack: improvements.filter((i) => i.status === 'rolled_back').length,
      failedTests: improvements.filter((i) => i.status === 'failed_tests').length,
    },
    unreadNotificationsCount: notifications.filter((n) => !n.isRead).length,
    predictionMetrics: computeCerebralPredictionMetrics(),
    providerEvaluations: evaluateProviderEcosystem(),
    recentMemory: memory.slice(0, 15),
    recentNotifications: notifications.slice(0, 15),
    recentImprovements: improvements.slice(0, 20),
    recentBridgeLogs: listCerebralBridgeLogs(20),
    architecture: getFullArchitectureMap(),
  };
}
