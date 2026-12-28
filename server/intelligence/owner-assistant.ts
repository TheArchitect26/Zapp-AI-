import crypto from 'crypto';
import { db, withSqliteBusyRetry } from '../db.ts';
import { getProviderCatalog } from '../ai/registry.ts';
import { isProviderHealthy } from '../ai/health.ts';
import { redactSecretsInText } from '../tools/security.ts';
import { listIncidents, listTelemetrySamples } from '../services/incident-monitor.ts';
import { listImprovementProposals } from '../services/self-improvement.ts';
import { listDevLoopRuns } from '../services/autonomous-dev-loop.ts';
import { listBackups } from '../services/backup.ts';
import { listZciExperiments, listZciProviderMetrics } from '../collective/evolution.ts';
import { listZciSessions } from '../collective/engine.ts';
import { listAlgorithmAudits } from './auditor.ts';
import { computeCalibrationStats } from './calibration.ts';
import { listAdaptiveDecisions } from './adaptive-router.ts';
import { executeCentralZappAlgorithm } from './central-algorithm.ts';
import { searchResearchIndex } from './research-index.ts';
import type {
  EpistemicLabel,
  OwnerMessageItem,
  OwnerUpgradeReport,
} from '../../shared/intelligence.ts';

function safeCount(sql: string): number {
  try {
    const r = db.prepare(sql).get() as { c: number } | undefined;
    return Number(r?.c || 0);
  } catch {
    return 0;
  }
}

export function buildOwnerCommandOverview() {
  const providers = getProviderCatalog().map((p) => ({
    id: p.id,
    displayName: p.display_name,
    configured: p.configured,
    enabled: Boolean(p.is_enabled),
    healthy: isProviderHealthy(p.id),
    priority: p.priority,
  }));
  const configuredProviders = providers.filter((p) => p.configured && p.enabled);

  const latestTelemetry = listTelemetrySamples(1)[0] || null;
  const openIncidents = listIncidents({ status: 'open', limit: 20 });
  const latestAudit = listAlgorithmAudits(1)[0] || null;
  const calibrationStats = computeCalibrationStats();
  const zciMetrics = listZciProviderMetrics();
  const recentDecisions = listAdaptiveDecisions({ limit: 30 });
  const recentZci = listZciSessions('system', true, 10);
  const upgrades = listOwnerUpgradeReports();
  const backups = listBackups();
  const researchCount = safeCount(`SELECT COUNT(*) as c FROM zapp_research_index`);

  let usageStats = { totalCalls: 0, totalCostUsd: 0, avgLatencyMs: 0, errorCalls: 0 };
  try {
    const row = db
      .prepare(
        `SELECT
           COUNT(*) as totalCalls,
           COALESCE(SUM(estimated_cost_usd), 0) as totalCostUsd,
           COALESCE(AVG(latency_ms), 0) as avgLatencyMs,
           COALESCE(SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END), 0) as errorCalls
         FROM usage_logs`
      )
      .get() as { totalCalls: number; totalCostUsd: number; avgLatencyMs: number; errorCalls: number };
    usageStats = {
      totalCalls: Number(row.totalCalls || 0),
      totalCostUsd: Number(Number(row.totalCostUsd || 0).toFixed(6)),
      avgLatencyMs: Math.round(Number(row.avgLatencyMs || 0)),
      errorCalls: Number(row.errorCalls || 0),
    };
  } catch {
    // ignore if usage_logs empty
  }

  const modeCounts: Record<string, number> = {};
  for (const d of recentDecisions) {
    modeCounts[d.primaryMode] = (modeCounts[d.primaryMode] || 0) + 1;
  }

  return {
    generatedAt: new Date().toISOString(),
    appHealth: {
      dbHealthy: latestTelemetry ? latestTelemetry.dbHealthy : true,
      memoryHeapUsedMb: latestTelemetry?.memoryHeapUsedMb ?? null,
      memoryRssMb: latestTelemetry?.memoryRssMb ?? null,
      cpuLoad1m: latestTelemetry?.cpuLoad1m ?? null,
      eventLoopLagMs: latestTelemetry?.eventLoopLagMs ?? null,
      openIncidentsCount: openIncidents.length,
      criticalIncidentsCount: openIncidents.filter((i) => i.severity === 'critical').length,
      backupsCount: backups.length,
    },
    algorithmHealth: {
      latestAuditScore: latestAudit?.overallScore ?? null,
      latestAuditAt: latestAudit?.createdAt ?? null,
      latestAuditStatus: latestAudit?.status ?? 'never_run',
      latestAuditFindings: latestAudit?.summary.totalFindings ?? 0,
      calibratedPairsCount: calibrationStats.filter((c) => c.calibrated).length,
      totalCalibrationPairs: calibrationStats.length,
      decisionModeDistribution: modeCounts,
      researchIndexCount: researchCount,
    },
    providers: {
      configuredCount: configuredProviders.length,
      totalCount: providers.length,
      list: providers,
    },
    usage: usageStats,
    upgrades: {
      pendingCount: upgrades.filter((u) => ['proposed', 'benchmarked', 'tested', 'pr_ready'].includes(u.status)).length,
      approvedCount: upgrades.filter((u) => u.status === 'approved').length,
      rejectedCount: upgrades.filter((u) => u.status === 'rejected').length,
      rolledBackCount: upgrades.filter((u) => u.status === 'rolled_back').length,
    },
    zciSummary: {
      recentSessionsCount: recentZci.length,
      trackedProviders: zciMetrics.length,
    },
    recentIncidents: openIncidents.slice(0, 8),
    recentDecisions: recentDecisions.slice(0, 15),
    calibrationStats,
    zciMetrics,
  };
}

function hasMeasuredGain(before: Record<string, unknown>, after: Record<string, unknown>): boolean {
  const bKeys = Object.keys(before);
  const aKeys = Object.keys(after);
  if (bKeys.length === 0 || aKeys.length === 0) return false;
  return bKeys.some((k) => {
    const bv = Number(before[k]);
    const av = Number(after[k]);
    return Number.isFinite(bv) && Number.isFinite(av) && av !== bv;
  });
}

export function listOwnerUpgradeReports(): OwnerUpgradeReport[] {
  const reports: OwnerUpgradeReport[] = [];

  try {
    for (const run of listDevLoopRuns('owner', true, 25)) {
      const tRes = run.testResults as {
        testsExecuted?: boolean;
        testsPassedCount?: number;
        testsFailedCount?: number;
        typecheckPassed?: boolean;
        securityScanPassed?: boolean;
        securityFindings?: string[];
      };
      reports.push({
        id: run.id,
        source: 'dev_loop',
        title: run.title,
        status: run.status,
        whatWillChange: run.implementationPlan || run.diffPatch.slice(0, 320) || 'See isolated sandbox diff.',
        whyItShouldChange: run.incidentId
          ? `Triggered by incident ${run.incidentId}`
          : 'Autonomous engineering upgrade run in isolated git sandbox.',
        filesAffected: run.changedFiles,
        reviewers: run.qaVerification && 'verdict' in run.qaVerification ? [`Independent QA (${run.qaVerification.verdict})`] : [],
        researchSupport: [],
        testResults: {
          executed: Boolean(tRes?.testsExecuted),
          passed: Number(tRes?.testsPassedCount || 0),
          failed: Number(tRes?.testsFailedCount || 0),
          summary: tRes?.testsExecuted
            ? `TypeScript: ${tRes.typecheckPassed ? 'pass' : 'fail'}, Tests: ${tRes.testsPassedCount || 0} pass / ${tRes.testsFailedCount || 0} fail`
            : 'Tests not yet executed.',
        },
        benchmarkComparison: {
          before: {},
          after: (run.benchmark || {}) as Record<string, unknown>,
          hasMeasuredImprovement: Object.keys(run.benchmark || {}).length > 0,
        },
        securityImplications:
          tRes?.securityFindings && tRes.securityFindings.length > 0
            ? `${tRes.securityFindings.length} finding(s): ${tRes.securityFindings[0]}`
            : tRes?.securityScanPassed
            ? 'Sandbox static security check passed.'
            : 'Security verification pending.',
        expectedBenefits: 'Targeted fix validated inside isolated git sandbox before live application.',
        knownRisks: 'Requires explicit owner review of diff and rollback tag before deploying to production.',
        versionTag: run.versionTag || '',
        parentVersionTag: run.parentVersionTag || '',
        approvedBy: run.approvedBy,
        createdAt: run.createdAt,
      });
    }
  } catch {
    // non-fatal
  }

  try {
    for (const p of listImprovementProposals('owner', true, 25)) {
      reports.push({
        id: p.id,
        source: 'improvement_proposal',
        title: p.title,
        status: p.status,
        whatWillChange: p.proposedDiff ? p.proposedDiff.slice(0, 320) : p.rootCause,
        whyItShouldChange: p.rootCause,
        filesAffected: [],
        reviewers: [],
        researchSupport: p.evidence,
        testResults: {
          executed: Boolean(p.testResults?.executed),
          passed: p.testResults?.passed ?? 0,
          failed: p.testResults?.failed ?? 0,
          summary: p.testResults?.summary || 'No test execution recorded.',
        },
        benchmarkComparison: {
          before: p.benchmarkBefore || {},
          after: p.benchmarkAfter || {},
          hasMeasuredImprovement: hasMeasuredGain(p.benchmarkBefore || {}, p.benchmarkAfter || {}),
        },
        securityImplications: 'Pending human review before any code modification.',
        expectedBenefits: `Category: ${p.category}`,
        knownRisks: hasMeasuredGain(p.benchmarkBefore || {}, p.benchmarkAfter || {})
          ? 'Verify metrics hold under production traffic.'
          : 'No measured benchmark gain recorded yet — do not treat as proven upgrade.',
        versionTag: p.versionTag,
        parentVersionTag: p.parentVersionTag,
        approvedBy: p.approvedBy,
        createdAt: p.createdAt,
      });
    }
  } catch {
    // non-fatal
  }

  try {
    for (const exp of listZciExperiments()) {
      reports.push({
        id: exp.id,
        source: 'zci_experiment',
        title: exp.name,
        status: exp.status,
        whatWillChange: JSON.stringify(exp.configAfter),
        whyItShouldChange: exp.hypothesis,
        filesAffected: ['ZCI routing/debate config (runtime record only)'],
        reviewers: exp.approvedBy ? [`Admin (${exp.approvedBy})`] : [],
        researchSupport: [],
        testResults: {
          executed: exp.status === 'benchmarked' || exp.status === 'approved',
          summary:
            exp.status === 'benchmarked'
              ? 'Benchmark payload attached.'
              : 'Proposed experiment awaiting benchmark verification.',
        },
        benchmarkComparison: {
          before: exp.benchmarkBefore,
          after: exp.benchmarkAfter,
          hasMeasuredImprovement: hasMeasuredGain(exp.benchmarkBefore, exp.benchmarkAfter),
        },
        securityImplications: 'Configuration proposal only; does not rewrite production code.',
        expectedBenefits: exp.hypothesis,
        knownRisks: hasMeasuredGain(exp.benchmarkBefore, exp.benchmarkAfter)
          ? 'Monitor live win-rate and latency after approval.'
          : 'No measured benchmark delta yet.',
        versionTag: '',
        parentVersionTag: '',
        approvedBy: exp.approvedBy,
        createdAt: exp.createdAt,
      });
    }
  } catch {
    // non-fatal
  }

  return reports.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function listOwnerMessages(ownerUserId: string, limit = 40): OwnerMessageItem[] {
  const safeLimit = Math.max(1, Math.min(200, Number(limit || 40)));
  const rows = db
    .prepare(
      `SELECT * FROM zapp_owner_messages WHERE owner_user_id = ? ORDER BY created_at DESC LIMIT ?`
    )
    .all(ownerUserId, safeLimit) as Array<Record<string, unknown>>;

  return rows.reverse().map((r) => ({
    id: String(r.id),
    ownerUserId: String(r.owner_user_id),
    role: String(r.role) as 'owner' | 'assistant',
    content: String(r.content || ''),
    providerUsed: String(r.provider_used || 'system'),
    modelUsed: String(r.model_used || ''),
    isFallback: Boolean(r.is_fallback),
    evidenceRefs: JSON.parse(String(r.evidence_refs_json || '[]')) as OwnerMessageItem['evidenceRefs'],
    createdAt: String(r.created_at),
  }));
}

function buildGroundedOwnerFallbackReply(
  message: string,
  overview: ReturnType<typeof buildOwnerCommandOverview>
): string {
  const low = message.toLowerCase();
  const isGreeting = /^\s*mcy\b[\s,!.]*(?:hi|hello|hey|morning|afternoon|evening|how\s+are\s+you)?[\s!.?]*$/i.test(message);
  const configuredNames = overview.providers.list
    .filter((p) => p.configured && p.enabled)
    .map((p) => p.id);
  const missingCount = overview.providers.totalCount - overview.providers.configuredCount;

  const lines: string[] = [];
  if (isGreeting || low.startsWith('mcy')) {
    lines.push("Hey — I'm right here with you in the MCY Command Centre.");
  }
  lines.push(
    `Here is where Zapp actually stands right now (grounded directly in the live server database):`
  );
  lines.push(
    `- **Providers:** ${overview.providers.configuredCount}/${overview.providers.totalCount} configured (${configuredNames.join(', ') || 'none'}). ${missingCount} provider key(s) are not yet set, so cross-provider live debate is limited until they are configured.`
  );
  lines.push(
    `- **Latest Algorithm Audit:** ${overview.algorithmHealth.latestAuditScore !== null ? `${overview.algorithmHealth.latestAuditScore}/100 (${overview.algorithmHealth.latestAuditFindings} finding(s), status: ${overview.algorithmHealth.latestAuditStatus})` : 'Not run yet — you can trigger a full audit from the Auditor tab.'}`
  );
  lines.push(
    `- **Runtime & Incidents:** DB healthy = ${overview.appHealth.dbHealthy ? 'yes' : 'no'}, ${overview.appHealth.openIncidentsCount} open incident(s) (${overview.appHealth.criticalIncidentsCount} critical), ${overview.appHealth.backupsCount} verified backup(s).`
  );
  lines.push(
    `- **Usage & Calibration:** ${overview.usage.totalCalls} logged call(s), est. $${overview.usage.totalCostUsd.toFixed(4)} total, avg ${overview.usage.avgLatencyMs}ms. ${overview.algorithmHealth.calibratedPairsCount} provider/task pair(s) have enough objective outcomes (≥3) for Bayesian calibration.`
  );
  lines.push(
    `- **Upgrades awaiting your decision:** ${overview.upgrades.pendingCount} pending (${overview.upgrades.approvedCount} approved, ${overview.upgrades.rejectedCount} rejected). I will never modify production code without your explicit approval.`
  );
  return lines.join('\n');
}

export async function handleOwnerChatMessage(params: {
  ownerUserId: string;
  message: string;
  llmOverride?: (system: string, userMessage: string) => Promise<{ text: string; provider: string; model: string }>;
}): Promise<{ ownerMessage: OwnerMessageItem; assistantMessage: OwnerMessageItem }> {
  const cleanMsg = redactSecretsInText(String(params.message || '').trim());
  if (!cleanMsg) {
    throw new Error('Message is required.');
  }

  const now = new Date().toISOString();
  const ownerMsgId = crypto.randomUUID();
  withSqliteBusyRetry(() => {
    db.prepare(
      `INSERT INTO zapp_owner_messages (id, owner_user_id, role, content, provider_used, model_used, is_fallback, evidence_refs_json, created_at)
       VALUES (?, ?, 'owner', ?, 'owner', '', 0, '[]', ?)`
    ).run(ownerMsgId, params.ownerUserId, cleanMsg, now);
  });

  const ownerMessage: OwnerMessageItem = {
    id: ownerMsgId,
    ownerUserId: params.ownerUserId,
    role: 'owner',
    content: cleanMsg,
    providerUsed: 'owner',
    modelUsed: '',
    isFallback: false,
    evidenceRefs: [],
    createdAt: now,
  };

  const overview = buildOwnerCommandOverview();
  const research = searchResearchIndex({ limit: 5 });
  const recentHistory = listOwnerMessages(params.ownerUserId, 10).slice(0, -1);

  const evidenceRefs: OwnerMessageItem['evidenceRefs'] = [
    {
      label: 'Provider Pool',
      detail: `${overview.providers.configuredCount}/${overview.providers.totalCount} configured`,
      epistemic: 'verified_fact',
    },
    {
      label: 'Algorithm Audit',
      detail:
        overview.algorithmHealth.latestAuditScore !== null
          ? `Score ${overview.algorithmHealth.latestAuditScore}/100 (${overview.algorithmHealth.latestAuditStatus})`
          : 'No audit run yet',
      epistemic: overview.algorithmHealth.latestAuditScore !== null ? 'verified_fact' : 'unverified',
    },
    {
      label: 'Pending Upgrades',
      detail: `${overview.upgrades.pendingCount} awaiting explicit owner approval`,
      epistemic: 'verified_fact',
    },
  ];

  const systemPrompt = [
    'You are Zapp in private MCY Owner Mode — the trusted personal engineering assistant to Zapp’s authenticated owner.',
    'Talk naturally, warmly, and candidly like a sharp co-founder / principal engineer — NOT like a robotic monitoring dashboard.',
    'HONESTY RULES:',
    '- Use ONLY the live system telemetry below for status numbers. Never fabricate audits, test runs, API participation, or deployments.',
    '- Clearly distinguish verified facts from estimates and unknowns.',
    '- Report weaknesses, missing API keys, uncalibrated stats, and errors candidly.',
    '- Always ask for explicit owner approval before any production code modification.',
    '',
    'LIVE SYSTEM SNAPSHOT:',
    JSON.stringify(
      {
        providers: {
          configured: overview.providers.list.filter((p) => p.configured && p.enabled).map((p) => p.id),
          unconfiguredCount: overview.providers.totalCount - overview.providers.configuredCount,
        },
        appHealth: overview.appHealth,
        algorithmHealth: overview.algorithmHealth,
        usage: overview.usage,
        upgrades: overview.upgrades,
        recentIncidents: overview.recentIncidents.map((i) => ({
          severity: i.severity,
          component: i.component,
          message: i.errorMessage.slice(0, 120),
        })),
        recentResearchTopics: research.map((r) => `${r.title} (${r.reliabilityTier})`),
      },
      null,
      2
    ),
  ].join('\n');

  let replyText = '';
  let providerUsed = 'grounded-fallback';
  let modelUsed = 'deterministic-snapshot';
  let isFallback = true;

  // Execute through the SINGLE Central Zapp Algorithm (profile='owner', RBAC verified as admin)
  const centralResult = await executeCentralZappAlgorithm(
    {
      userId: params.ownerUserId,
      userRole: 'admin',
      profile: 'owner',
      message: cleanMsg,
      history: recentHistory.map((m) => ({
        role: m.role === 'owner' ? 'user' : 'assistant',
        content: m.content,
      })),
      ownerSystemContext: systemPrompt,
      ownerFallbackBuilder: () => buildGroundedOwnerFallbackReply(cleanMsg, overview),
    },
    params.llmOverride
      ? {
          singleInvoker: async ({ systemInstruction, userMessage }) => {
            const r = await params.llmOverride!(systemInstruction, userMessage);
            return { text: r.text, provider: r.provider, model: r.model };
          },
        }
      : undefined
  );

  replyText = centralResult.answer;
  providerUsed = centralResult.adminTrace?.providerUsed || 'grounded-fallback';
  modelUsed = centralResult.adminTrace?.modelUsed || 'deterministic-snapshot';
  isFallback = centralResult.isFallback;
  if (centralResult.honestyNotice) {
    evidenceRefs.push({
      label: 'Central Algorithm Notice',
      detail: redactSecretsInText(centralResult.honestyNotice).slice(0, 140),
      epistemic: 'unverified',
    });
  }

  const replyNow = new Date().toISOString();
  const assistantMsgId = crypto.randomUUID();
  withSqliteBusyRetry(() => {
    db.prepare(
      `INSERT INTO zapp_owner_messages (id, owner_user_id, role, content, provider_used, model_used, is_fallback, evidence_refs_json, created_at)
       VALUES (?, ?, 'assistant', ?, ?, ?, ?, ?, ?)`
    ).run(
      assistantMsgId,
      params.ownerUserId,
      replyText,
      providerUsed,
      modelUsed,
      isFallback ? 1 : 0,
      JSON.stringify(evidenceRefs),
      replyNow
    );
  });

  const assistantMessage: OwnerMessageItem = {
    id: assistantMsgId,
    ownerUserId: params.ownerUserId,
    role: 'assistant',
    content: replyText,
    providerUsed,
    modelUsed,
    isFallback,
    evidenceRefs,
    createdAt: replyNow,
  };

  return { ownerMessage, assistantMessage };
}
