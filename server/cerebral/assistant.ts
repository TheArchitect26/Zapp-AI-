import crypto from 'node:crypto';
import { db, withSqliteBusyRetry } from '../db.ts';
import { runDeepHealthCheck } from '../services/deployment.ts';
import { analyzeRecurringFailures } from '../services/self-improvement.ts';
import { recordAuditLog } from '../services/audit-service.ts';
import { redactSecretsInText } from '../tools/security.ts';
import { callCerebralApi, type CerebralFetchFn } from './client.ts';
import { getFullArchitectureMap, scanCodeForDefects } from './code-intelligence.ts';
import { evaluateProviderEcosystem } from './evaluator.ts';
import { buildCerebralSystemPrompt, CEREBRAL_IDENTITY } from './identity.ts';
import { listCerebralImprovements } from './lifecycle.ts';
import { listCerebralMemory, listCerebralNotifications } from './memory.ts';
import { computeCerebralPredictionMetrics } from './predictions.ts';
import type { CerebralMessage } from '../../shared/cerebral.ts';

function mapMessageRow(r: Record<string, unknown>): CerebralMessage {
  return {
    id: String(r.id),
    ownerUserId: String(r.owner_user_id),
    role: String(r.role) as CerebralMessage['role'],
    content: String(r.content),
    modelUsed: String(r.model_used || ''),
    isLiveApi: Boolean(r.is_live_api),
    isFallback: Boolean(r.is_fallback),
    contextTags: JSON.parse(String(r.context_tags_json || '[]')),
    createdAt: String(r.created_at),
  };
}

export function listCerebralMessages(ownerUserId: string, limit = 60): CerebralMessage[] {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const rows = db
    .prepare(
      `SELECT * FROM (
         SELECT * FROM cerebral_messages WHERE owner_user_id = ? ORDER BY created_at DESC LIMIT ?
       ) ORDER BY created_at ASC`
    )
    .all(ownerUserId, safeLimit) as Array<Record<string, unknown>>;
  return rows.map(mapMessageRow);
}

function buildGroundedBrief(): { block: string; tags: string[]; fallbackAnswer: string } {
  const health = runDeepHealthCheck();
  const failures = analyzeRecurringFailures();
  const improvements = listCerebralImprovements({ limit: 15 });
  const pendingApprovals = improvements.filter((i) => i.status === 'awaiting_approval');
  const failedTests = improvements.filter((i) => i.status === 'failed_tests');
  const pred = computeCerebralPredictionMetrics();
  const providers = evaluateProviderEcosystem();
  const configuredProviders = providers.filter((p) => p.configured);
  const healthyProviders = configuredProviders.filter((p) => p.healthy);
  const defects = scanCodeForDefects();
  const arch = getFullArchitectureMap();
  const mem = listCerebralMemory({ limit: 8 });
  const notifs = listCerebralNotifications({ unreadOnly: true, limit: 5 });

  const tags = ['health', 'architecture', 'defects', 'improvements', 'predictions', 'providers', 'memory'];

  const lines = [
    `Deep Health: ${health.status.toUpperCase()} (DB=${health.checks.database.integrity}/${health.checks.database.journalMode}, ZKN=${health.checks.knowledgeNetwork.connectorsSeeded}/${health.checks.knowledgeNetwork.connectorsRegistered} seeded, CentralAlgorithm=${health.checks.centralAlgorithm.algorithmId})`,
    `Authorized Live Source Files: ${arch.totalAuthorizedFiles} across ${arch.subsystems.filter((s) => s.present).length}/${arch.subsystems.length} subsystems`,
    `Static Code Scan Findings: ${defects.length} (high/critical: ${defects.filter((d) => d.severity === 'high' || d.severity === 'critical').length})`,
    `Recurring Failures: ${failures.failedRunsCount} failed runs, ${failures.lowQcCount} low QC, ${failures.securityHighCount} high/critical security events`,
    `Improvement Queue: ${improvements.length} tracked (${pendingApprovals.length} awaiting your approval, ${failedTests.length} failed isolated tests)`,
    `Prediction Metrics: ${pred.resolvedCount}/${pred.totalPredictions} resolved | Brier=${pred.brierScore ?? 'insufficient data'} | LogLoss=${pred.logLoss ?? 'insufficient data'} | ECE=${pred.calibrationError ?? 'insufficient data'} | Drift=${pred.driftDetected ? 'DETECTED' : 'none/insufficient'}`,
    `AI Providers: ${healthyProviders.length}/${configuredProviders.length} configured healthy (${providers.length} integrated total)`,
    `Unread Proactive Alerts: ${notifs.length}`,
    `Recent Technical Memory (${mem.length}): ${mem.slice(0, 4).map((m) => `[${m.category}/${m.outcomeStatus}] ${m.title}`).join(' | ') || 'none recorded yet'}`,
  ];

  const fallbackAnswer = [
    `Musa — live Cerebral API isn't connected right now, so here is a verified real-time snapshot from Zapp's backend:`,
    '',
    `- **Algorithm Health:** \`${health.status.toUpperCase()}\` — SQLite \`${health.checks.database.integrity}\` (${health.checks.database.journalMode.toUpperCase()}), ZKN \`${health.checks.knowledgeNetwork.connectorsSeeded}/${health.checks.knowledgeNetwork.connectorsRegistered}\` seeded, Central Algorithm \`${health.checks.centralAlgorithm.algorithmId}\`.`,
    `- **Codebase & Defects:** ${arch.totalAuthorizedFiles} live source files visible across ${arch.subsystems.filter((s) => s.present).length} subsystems; static scan currently flags **${defects.length}** finding(s) (${defects.filter((d) => d.severity === 'high' || d.severity === 'critical').length} high/critical).`,
    `- **Improvements:** ${pendingApprovals.length} proposal(s) awaiting your approval, ${failedTests.length} failed isolated test run(s).`,
    `- **Prediction Accuracy:** ${pred.resolvedCount} resolved outcome(s) — Brier: \`${pred.brierScore ?? 'n/a'}\`, Log Loss: \`${pred.logLoss ?? 'n/a'}\`, ECE: \`${pred.calibrationError ?? 'n/a'}\`. (${pred.driftDetail})`,
    `- **AI Providers:** ${healthyProviders.length}/${configuredProviders.length} configured providers healthy across ${providers.length} integrated adapters.`,
    '',
    `Set \`CEREBRAL_API_KEY\` on the server when you want full live reasoning alongside these verified metrics.`,
  ].join('\n');

  return { block: lines.join('\n'), tags, fallbackAnswer };
}

export async function handleCerebralChatMessage(params: {
  ownerUserId: string;
  ownerEmail: string;
  message: string;
  fetchFn?: CerebralFetchFn;
}): Promise<{ ownerMessage: CerebralMessage; cerebralMessage: CerebralMessage }> {
  const cleanPrompt = redactSecretsInText(String(params.message || '').trim()).slice(0, 6000);
  if (!cleanPrompt) {
    throw new Error('Message cannot be empty.');
  }

  const nowOwner = new Date().toISOString();
  const ownerId = crypto.randomUUID();
  withSqliteBusyRetry(() => {
    db.prepare(`
      INSERT INTO cerebral_messages (
        id, owner_user_id, role, content, model_used, is_live_api, is_fallback, context_tags_json, created_at
      ) VALUES (?, ?, 'owner', ?, '', 0, 0, '[]', ?)
    `).run(ownerId, params.ownerUserId, cleanPrompt, nowOwner);
  });

  const history = listCerebralMessages(params.ownerUserId, 16)
    .filter((m) => m.id !== ownerId)
    .map((m) => ({
      role: m.role === 'owner' ? ('user' as const) : ('assistant' as const),
      content: m.content,
    }));

  const brief = buildGroundedBrief();
  const systemPrompt = buildCerebralSystemPrompt(brief.block);

  const apiRes = await callCerebralApi(
    [
      { role: 'system', content: systemPrompt },
      ...history,
      { role: 'user', content: cleanPrompt },
    ],
    { fetchFn: params.fetchFn }
  );

  const replyText = apiRes.ok ? apiRes.text : brief.fallbackAnswer;
  const nowReply = new Date().toISOString();
  const replyId = crypto.randomUUID();

  withSqliteBusyRetry(() => {
    db.prepare(`
      INSERT INTO cerebral_messages (
        id, owner_user_id, role, content, model_used, is_live_api, is_fallback, context_tags_json, created_at
      ) VALUES (?, ?, 'cerebral', ?, ?, ?, ?, ?, ?)
    `).run(
      replyId,
      params.ownerUserId,
      replyText,
      apiRes.ok ? apiRes.model : `${CEREBRAL_IDENTITY.id}:grounded-snapshot`,
      apiRes.ok ? 1 : 0,
      apiRes.ok ? 0 : 1,
      JSON.stringify(brief.tags),
      nowReply
    );
  });

  recordAuditLog({
    actorUserId: params.ownerUserId,
    actorEmail: params.ownerEmail,
    actorRole: 'admin',
    action: 'cerebral.chat',
    resourceType: 'cerebral_messages',
    resourceId: replyId,
    status: apiRes.ok ? 'success' : 'failed',
    details: { isLiveApi: apiRes.ok, model: apiRes.model, fallbackUsed: !apiRes.ok },
  });

  const ownerMessage: CerebralMessage = {
    id: ownerId,
    ownerUserId: params.ownerUserId,
    role: 'owner',
    content: cleanPrompt,
    modelUsed: '',
    isLiveApi: false,
    isFallback: false,
    contextTags: [],
    createdAt: nowOwner,
  };
  const cerebralMessage: CerebralMessage = {
    id: replyId,
    ownerUserId: params.ownerUserId,
    role: 'cerebral',
    content: replyText,
    modelUsed: apiRes.ok ? apiRes.model : `${CEREBRAL_IDENTITY.id}:grounded-snapshot`,
    isLiveApi: apiRes.ok,
    isFallback: !apiRes.ok,
    contextTags: brief.tags,
    createdAt: nowReply,
  };

  return { ownerMessage, cerebralMessage };
}
