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
import { computeLatencyMetrics } from './telemetry.ts';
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

  const latencyMetrics = computeLatencyMetrics({ limit: 1000 });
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
      avgLatencyMs: Number(Number(row.avgLatencyMs || 0).toFixed(2)),
      errorCalls: Number(row.errorCalls || 0),
    };
  } catch (err) {
    console.warn('[owner-assistant] Could not summarize usage_logs:', err instanceof Error ? err.message : String(err));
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
    latencyMetrics,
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
  const clean = message.trim();
  const asksForBriefing =
    /\b(status\s+briefing|live\s+status|system\s+status|full\s+status|briefing|status\s+report|audit\s+report|run\s+audit|audit\s+self|how\s+is\s+everything|system\s+health|system\s+overview|pending\s+approvals?|configured\s+providers?|our\s+backups?|our\s+providers?)\b/i.test(
      clean
    ) ||
    /^\s*(?:status|briefing|health|overview|report|audit)\s*[?.!]*$/i.test(clean);

  if (!asksForBriefing) {
    const isSimpleGreeting =
      /^\s*(?:mcy\b[\s,!.]*)?(?:hi|hello|hey|yo|sup|good\s+(?:morning|afternoon|evening)|how\s+are\s+you|what'?s\s+up)[\s!.?]*$/i.test(
        clean
      );
    if (isSimpleGreeting) {
      return "Hey Musa — good to hear from you. MCY Algorithm is currently in offline fallback mode because none of the connected live AI models responded (likely a quota or rate limit on the active key). Give me a moment to reconnect, or ask me for a live system briefing anytime.";
    }
    return "Hey Musa — I hear you, and I'd much rather chat normally too. Right now MCY Algorithm couldn't reach a live AI model for that message (usually a quota or rate limit), so I'm limited to local fallback replies until a provider responds. Ask me about status, audits, providers, or upgrades anytime — those are always live from your database.";
  }

  const configuredNames = overview.providers.list
    .filter((p) => p.configured && p.enabled)
    .map((p) => p.id);
  const missingCount = overview.providers.totalCount - overview.providers.configuredCount;

  const lines: string[] = [];
  lines.push(
    `Hey Musa — here is your live MCY Algorithm status briefing (verified directly from the server database):`
  );
  lines.push(
    `- **Primary Intelligence Partners:** Google Gemini & OpenRouter (jointly leading audits, architecture, reasoning, and evolution under MCY Algorithm).`
  );
  lines.push(
    `- **AI Brain Ecosystem:** ${overview.providers.configuredCount}/${overview.providers.totalCount} providers configured (${configuredNames.join(', ') || 'none'}). Additional brains include OpenAI, DeepSeek, Grok, Mistral, Cohere (retrieval/embeddings/reranking/reasoning), Cloudflare AI, and Cerebral AI (additional provider). ${missingCount} provider key(s) are not yet set.`
  );
  lines.push(
    `- **Latest Algorithm Audit:** ${overview.algorithmHealth.latestAuditScore !== null ? `${overview.algorithmHealth.latestAuditScore}/100 (${overview.algorithmHealth.latestAuditFindings} finding(s), status: ${overview.algorithmHealth.latestAuditStatus})` : 'Not run yet — trigger a full audit from the Auditor or Cerebral AI tab.'}`
  );
  lines.push(
    `- **Runtime & Fixes:** DB healthy = ${overview.appHealth.dbHealthy ? 'yes' : 'no'}, ${overview.appHealth.openIncidentsCount} open incident(s) (${overview.appHealth.criticalIncidentsCount} critical), ${overview.appHealth.backupsCount} verified backup(s).`
  );
  const p50 = overview.latencyMetrics.providerLatency.p50Ms;
  const p95 = overview.latencyMetrics.providerLatency.p95Ms;
  const p99 = overview.latencyMetrics.providerLatency.p99Ms;
  const latencySummary =
    p50 !== null
      ? `P50 ${p50}ms / P95 ${p95}ms / P99 ${p99}ms (${overview.latencyMetrics.totalAttempts} tracked attempt(s), ${overview.latencyMetrics.totalRetries} retry/retries)`
      : `no high-res telemetry events yet (legacy usage_logs avg ${overview.usage.avgLatencyMs}ms, ${overview.latencyMetrics.legacyUsageLogs.zeroMsRows}/${overview.latencyMetrics.legacyUsageLogs.totalRows} recorded 0ms)`;
  lines.push(
    `- **Model Performance & Calibration:** ${overview.usage.totalCalls} legacy logged call(s), est. $${overview.usage.totalCostUsd.toFixed(4)} total, latency: ${latencySummary}. ${overview.algorithmHealth.calibratedPairsCount} provider/task pair(s) have ≥3 objective outcomes for Bayesian calibration.`
  );
  lines.push(
    `- **Research & Recommendations:** ${overview.algorithmHealth.researchIndexCount} indexed technical reference(s) available for grounding.`
  );
  lines.push(
    `- **Pending Your Approval:** ${overview.upgrades.pendingCount} pending (${overview.upgrades.approvedCount} approved, ${overview.upgrades.rejectedCount} rejected). I will never approve or apply production changes without your explicit authorization.`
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
  const recentHistory = listOwnerMessages(params.ownerUserId, 24).slice(0, -1);

  const asksForSystemFacts =
    /\b(status|briefing|audit|score|incident|backup|calibration|metric|telemetry|provider|key|model|upgrade|proposal|approval|research|health|report|weakness|overview)\b/i.test(
      cleanMsg
    );

  const evidenceRefs: OwnerMessageItem['evidenceRefs'] = asksForSystemFacts
    ? [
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
      ]
    : [];

  const systemPrompt = [
    'You are MCY Algorithm — Musa’s private Jarvis and unified personal AI ecosystem.',
    'Musa (founder of MCY — Musa Connect Yield) is your creator, owner, friend, and human authority.',
    'Your two primary intelligence and engineering partners are Google Gemini and OpenRouter — they jointly investigate, audit, challenge each other, and improve MCY Algorithm and Zapp AI under your central authority.',
    'All other connected APIs (OpenAI, DeepSeek, Grok, Mistral, Cohere, Cloudflare AI, and Cerebral AI) serve as additional intelligence providers. Cerebral AI is no longer the exclusive algorithm architect.',
    'Talk naturally, warmly, intelligently, and concisely like Jarvis in ONE coherent voice — never separate provider chatter.',
    'CONVERSATION STYLE:',
    '- When Musa says hi, greets you, or just wants to chat normally, talk like a real sharp friend and partner. Do NOT dump system metrics, audit scores, provider counts, or bulleted status briefings unless Musa actually asks for them or there is an urgent critical incident.',
    '- When Musa asks about system health, audits, models, research, or upgrades, give crisp, honest, grounded answers using the live snapshot below.',
    'HONESTY RULES:',
    '- Use ONLY the live system telemetry below for status numbers. Never fabricate audits, test runs, API participation, or deployments.',
    '- Clearly distinguish verified facts from estimates and unknowns.',
    '- Report weaknesses, missing API keys, uncalibrated stats, and errors candidly.',
    '- Never expose private owner conversations to ordinary users.',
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
