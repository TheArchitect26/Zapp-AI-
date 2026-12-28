import crypto from 'crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db, withSqliteBusyRetry } from '../db.ts';
import { redactSecretsInText, sanitizeUntrustedText } from '../tools/security.ts';
import { createImprovementProposal, decideImprovementProposal } from '../services/self-improvement.ts';
import { recordAuditLog } from '../services/audit-service.ts';
import { recordSecurityEvent } from '../services/security-events.ts';
import { challengeProposalWithModels } from '../intelligence/calibration.ts';
import { probeScientificTools, runMathematicalVerification } from './compute-tools.ts';
import { recordEvidence } from './evidence-engine.ts';
import type {
  ExperimentVerdict,
  KnowledgeDomain,
  KnowledgeFreshnessStatus,
  MathVerificationResult,
  ReproducibleExperiment,
  ScientificToolId,
} from '../../shared/knowledge.ts';

function readProjectDependencies(): Record<string, string> {
  try {
    const pkgPath = path.join(process.cwd(), 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(pkg.dependencies || {})) {
      out[k] = v;
    }
    if (pkg.devDependencies?.typescript) out.typescript = pkg.devDependencies.typescript;
    return out;
  } catch {
    return {};
  }
}

function mapExperimentRow(r: Record<string, unknown>): ReproducibleExperiment {
  return {
    id: String(r.id),
    title: String(r.title),
    domain: String(r.domain) as KnowledgeDomain,
    problemFound: String(r.problem_found),
    howDiscovered: String(r.how_discovered),
    hypothesis: String(r.hypothesis),
    candidateVersion: String(r.candidate_version),
    parentVersion: String(r.parent_version),
    codeDiff: String(r.code_diff || ''),
    researchRefs: JSON.parse(String(r.research_refs_json || '[]')),
    testEnvironment: JSON.parse(String(r.test_environment_json || '{}')),
    dependencies: JSON.parse(String(r.dependencies_json || '{}')),
    datasetVersion: String(r.dataset_version || 'unspecified'),
    randomSeed: r.random_seed !== null && r.random_seed !== undefined ? Number(r.random_seed) : null,
    testCommands: JSON.parse(String(r.test_commands_json || '[]')),
    baselineMetrics: JSON.parse(String(r.baseline_metrics_json || '{}')),
    candidateMetrics: JSON.parse(String(r.candidate_metrics_json || '{}')),
    metricDeltas: JSON.parse(String(r.metric_deltas_json || '{}')),
    testResults: JSON.parse(String(r.test_results_json || '{}')),
    securityResults: JSON.parse(String(r.security_results_json || '{}')),
    mathVerification: r.math_verification_json
      ? (JSON.parse(String(r.math_verification_json)) as MathVerificationResult)
      : null,
    multiApiReviews: JSON.parse(String(r.multi_api_reviews_json || '[]')),
    licensingImplications: String(r.licensing_implications || ''),
    remainingRisks: JSON.parse(String(r.remaining_risks_json || '[]')),
    verdict: String(r.verdict) as ExperimentVerdict,
    ownerStatus: String(r.owner_status) as ReproducibleExperiment['ownerStatus'],
    approvedBy: r.approved_by ? String(r.approved_by) : null,
    approvedAt: r.approved_at ? String(r.approved_at) : null,
    improvementProposalId: r.improvement_proposal_id ? String(r.improvement_proposal_id) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

function determineExperimentVerdict(params: {
  baselineMetrics: Record<string, number>;
  candidateMetrics: Record<string, number>;
  higherIsBetterKeys?: Set<string>;
  lowerIsBetterKeys?: Set<string>;
  testResults: ReproducibleExperiment['testResults'];
  securityPassed: boolean;
  mathVerification: MathVerificationResult | null;
}): { verdict: ExperimentVerdict; deltas: Record<string, number> } {
  const deltas: Record<string, number> = {};
  const sharedKeys = Object.keys(params.candidateMetrics).filter(
    (k) => Number.isFinite(params.baselineMetrics[k]) && Number.isFinite(params.candidateMetrics[k])
  );

  for (const key of sharedKeys) {
    deltas[key] = Number((params.candidateMetrics[key] - params.baselineMetrics[key]).toFixed(6));
  }

  const totalTests =
    params.testResults.unitPassed +
    params.testResults.unitFailed +
    params.testResults.integrationPassed +
    params.testResults.integrationFailed +
    params.testResults.regressionPassed +
    params.testResults.regressionFailed;
  const anyTestFailed =
    params.testResults.unitFailed > 0 ||
    params.testResults.integrationFailed > 0 ||
    params.testResults.regressionFailed > 0;

  // Hard failure conditions always produce 'regressed'
  if (anyTestFailed || !params.securityPassed || params.mathVerification?.passed === false) {
    return { verdict: 'regressed', deltas };
  }

  // No executed tests or no comparable metrics => insufficient evidence
  if (totalTests === 0 || sharedKeys.length === 0) {
    return { verdict: 'insufficient_evidence', deltas };
  }

  const lowerIsBetterPattern = /(error|loss|latency|cost|brier|rmse|ece|failure|memory|ms|sec)/i;
  let improvements = 0;
  let regressions = 0;

  for (const key of sharedKeys) {
    const delta = deltas[key];
    if (delta === 0) continue;
    const isLowerBetter =
      params.lowerIsBetterKeys?.has(key) ||
      (!params.higherIsBetterKeys?.has(key) && lowerIsBetterPattern.test(key));
    if (isLowerBetter) {
      if (delta < 0) improvements += 1;
      else regressions += 1;
    } else {
      if (delta > 0) improvements += 1;
      else regressions += 1;
    }
  }

  if (regressions > 0 && improvements === 0) {
    return { verdict: 'regressed', deltas };
  }
  if (regressions > 0 && improvements > 0) {
    return { verdict: 'insufficient_evidence', deltas };
  }
  if (improvements > 0) {
    return { verdict: 'demonstrably_better', deltas };
  }
  return { verdict: 'no_gain', deltas };
}

export interface RunReproducibleExperimentInput {
  actorUserId: string;
  title: string;
  domain: KnowledgeDomain;
  problemFound: string;
  howDiscovered: string;
  hypothesis: string;
  candidateVersion: string;
  parentVersion?: string;
  codeDiff?: string;
  researchRefs?: Array<{
    title: string;
    url: string;
    licenceId: string;
    freshnessStatus: KnowledgeFreshnessStatus;
  }>;
  datasetVersion?: string;
  randomSeed?: number | null;
  testCommands?: string[];
  baselineMetrics: Record<string, number>;
  candidateMetrics: Record<string, number>;
  higherIsBetterKeys?: string[];
  lowerIsBetterKeys?: string[];
  testResults: ReproducibleExperiment['testResults'];
  securityResults: ReproducibleExperiment['securityResults'];
  mathCheck?: {
    operation: 'descriptive_stats' | 'linear_regression' | 'quadratic' | 'ml_heldout_check' | 'brier_score' | 'python_sandbox';
    toolRequested?: ScientificToolId;
    payload: Record<string, unknown>;
  };
  licensingImplications?: string;
  remainingRisks?: string[];
  runMultiApiChallenge?: boolean;
  linkToImprovementProposal?: boolean;
}

/**
 * Runs a reproducible baseline-vs-candidate experiment, optionally runs math/ML verification
 * and multi-API independent critique (never majority-vote proof), records objective verdict,
 * and files a pending Improvement Proposal in MCY Command Centre for human owner approval.
 */
export async function runReproducibleExperiment(
  input: RunReproducibleExperimentInput
): Promise<ReproducibleExperiment> {
  const title = redactSecretsInText(sanitizeUntrustedText(input.title || '', 180)).trim();
  const problemFound = redactSecretsInText(sanitizeUntrustedText(input.problemFound || '', 1500)).trim();
  const hypothesis = redactSecretsInText(sanitizeUntrustedText(input.hypothesis || '', 1500)).trim();
  if (!title || !problemFound || !hypothesis) {
    throw new Error('title, problemFound, and hypothesis are required.');
  }

  const probe = await probeScientificTools();
  const nowIso = new Date().toISOString();
  const mathVerification = input.mathCheck
    ? await runMathematicalVerification(input.mathCheck)
    : null;

  const { verdict, deltas } = determineExperimentVerdict({
    baselineMetrics: input.baselineMetrics || {},
    candidateMetrics: input.candidateMetrics || {},
    higherIsBetterKeys: input.higherIsBetterKeys ? new Set(input.higherIsBetterKeys) : undefined,
    lowerIsBetterKeys: input.lowerIsBetterKeys ? new Set(input.lowerIsBetterKeys) : undefined,
    testResults: input.testResults,
    securityPassed: Boolean(input.securityResults?.passed),
    mathVerification,
  });

  const multiApiReviews: ReproducibleExperiment['multiApiReviews'] = [];
  if (input.runMultiApiChallenge) {
    try {
      const challenge = await challengeProposalWithModels({
        userId: input.actorUserId,
        title,
        weakness: problemFound,
        proposedSolution: `${hypothesis}\n\nDiff:\n${(input.codeDiff || '').slice(0, 1500)}`,
        researchContext: (input.researchRefs || []).map((r) => `${r.title} (${r.url})`).join('\n'),
      });
      for (const p of challenge.session.participatingProviders) {
        const critique = challenge.session.round2Critiques.find(
          (c) => c.reviewerProviderId === p.providerId
        );
        multiApiReviews.push({
          providerId: p.providerId,
          role: `independent_challenger (${p.model})`,
          position: challenge.hasHighDisagreement ? 'challenge' : critique ? 'challenge' : 'support',
          summary: critique
            ? redactSecretsInText(critique.rawSummary.slice(0, 300))
            : 'Completed independent review without blocking critique.',
          risks: critique?.potentialRisks?.slice(0, 4) || [],
        });
      }
      if (multiApiReviews.length === 0) {
        multiApiReviews.push({
          providerId: 'unavailable',
          role: 'independent_challenger',
          position: 'inconclusive',
          summary: 'No additional external AI provider keys configured for multi-API challenge.',
          risks: ['Single-provider review only — verify empirically via automated tests.'],
        });
      }
    } catch (err) {
      multiApiReviews.push({
        providerId: 'challenge_error',
        role: 'independent_challenger',
        position: 'inconclusive',
        summary: redactSecretsInText(err instanceof Error ? err.message : 'Multi-API challenge unavailable.'),
        risks: ['Challenge call failed; relying solely on reproducible test evidence.'],
      });
    }
  }

  const testEnv = {
    nodeVersion: process.version,
    pythonVersion: probe.pythonVersion,
    platform: `${process.platform}-${process.arch}`,
    installedScientificTools: probe.tools.filter((t) => t.installed).map((t) => `${t.id}@${t.version}`),
    timestamp: nowIso,
  };
  const dependencies = readProjectDependencies();
  const researchRefs = (input.researchRefs || []).slice(0, 12);
  const remainingRisks = [
    ...(input.remainingRisks || []).map((r) => redactSecretsInText(r).slice(0, 300)),
  ];
  if (mathVerification?.warnings?.length) {
    remainingRisks.push(...mathVerification.warnings);
  }
  if (verdict !== 'demonstrably_better') {
    remainingRisks.push(`Verdict is '${verdict}': do NOT promote to production.`);
  }

  let improvementProposalId: string | null = null;
  if (input.linkToImprovementProposal !== false) {
    const passedTotal =
      input.testResults.unitPassed +
      input.testResults.integrationPassed +
      input.testResults.regressionPassed;
    const failedTotal =
      input.testResults.unitFailed +
      input.testResults.integrationFailed +
      input.testResults.regressionFailed;
    const proposal = createImprovementProposal(input.actorUserId, {
      category: `zkn_${input.domain}`,
      title: `[ZKN] ${title}`,
      rootCause: `${problemFound}\n\nDiscovery: ${input.howDiscovered}\nVerdict: ${verdict}`,
      evidence: researchRefs.map((r) => `${r.title} (${r.licenceId}, ${r.freshnessStatus}) — ${r.url}`),
      proposedDiff: input.codeDiff || '',
      benchmarkBefore: input.baselineMetrics,
      benchmarkAfter: input.candidateMetrics,
      testResults: {
        executed: passedTotal + failedTotal > 0,
        passed: passedTotal,
        failed: failedTotal,
        summary: `${input.testResults.summary} | Verdict: ${verdict} | Security: ${input.securityResults.passed ? 'pass' : 'fail'}`,
      },
      versionTag: input.candidateVersion,
      parentVersionTag: input.parentVersion || 'zapp-central-v1',
    });
    improvementProposalId = proposal.id;
  }

  const id = crypto.randomUUID();
  withSqliteBusyRetry(() => {
    db.prepare(
      `INSERT INTO zkn_experiments (
        id, title, domain, problem_found, how_discovered, hypothesis,
        candidate_version, parent_version, code_diff, research_refs_json,
        test_environment_json, dependencies_json, dataset_version, random_seed,
        test_commands_json, baseline_metrics_json, candidate_metrics_json,
        metric_deltas_json, test_results_json, security_results_json,
        math_verification_json, multi_api_reviews_json, licensing_implications,
        remaining_risks_json, verdict, owner_status, approved_by, approved_at,
        improvement_proposal_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_approval', NULL, NULL, ?, ?, ?)`
    ).run(
      id,
      title,
      input.domain,
      problemFound,
      redactSecretsInText(sanitizeUntrustedText(input.howDiscovered || 'Manual / MCY audit', 600)),
      hypothesis,
      String(input.candidateVersion || `cand-${id.slice(0, 6)}`).slice(0, 60),
      String(input.parentVersion || 'zapp-central-v1').slice(0, 60),
      redactSecretsInText(String(input.codeDiff || '')).slice(0, 16000),
      JSON.stringify(researchRefs),
      JSON.stringify(testEnv),
      JSON.stringify(dependencies),
      String(input.datasetVersion || 'internal-eval-v1').slice(0, 120),
      input.randomSeed ?? null,
      JSON.stringify((input.testCommands || []).slice(0, 20)),
      JSON.stringify(input.baselineMetrics || {}),
      JSON.stringify(input.candidateMetrics || {}),
      JSON.stringify(deltas),
      JSON.stringify(input.testResults),
      JSON.stringify(input.securityResults),
      mathVerification ? JSON.stringify(mathVerification) : null,
      JSON.stringify(multiApiReviews),
      redactSecretsInText(
        sanitizeUntrustedText(
          input.licensingImplications || 'No external copyleft/restricted code copied; attribution preserved.',
          800
        )
      ),
      JSON.stringify(remainingRisks.slice(0, 16)),
      verdict,
      improvementProposalId,
      nowIso,
      nowIso
    );
  });

  // Record objective test outcome in the Evidence Ledger so learning reflects empirical reality
  recordEvidence({
    topicKey: `experiment-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48)}`,
    domain: input.domain,
    evidenceClass:
      verdict === 'demonstrably_better'
        ? 'confirmed_test'
        : verdict === 'regressed'
        ? 'rejected_disproven'
        : 'raw_info',
    claimSummary: `Experiment '${title}' (${input.candidateVersion} vs ${input.parentVersion || 'zapp-central-v1'}): ${verdict}.`,
    detail: `Metric deltas: ${JSON.stringify(deltas)}. Security: ${input.securityResults.passed ? 'pass' : 'fail'}.`,
    sourceType: 'primary_source',
    confidence: verdict === 'demonstrably_better' ? 0.88 : verdict === 'regressed' ? 0.9 : 0.4,
    confidenceBasis: 'empirical_test',
    submittedBy: input.actorUserId,
  });

  const saved = db.prepare(`SELECT * FROM zkn_experiments WHERE id = ?`).get(id) as Record<string, unknown>;
  return mapExperimentRow(saved);
}

/**
 * Human administrator approval/rejection/rollback gate.
 * Autonomous agents are strictly blocked from approving or modifying experiment status.
 */
export function decideReproducibleExperiment(params: {
  id: string;
  decision: 'approve' | 'reject' | 'rollback';
  actorUserId: string;
  actorEmail: string;
  actorRole: string;
  actorAgentId?: string | null;
}): ReproducibleExperiment {
  if (params.actorAgentId) {
    recordSecurityEvent({
      severity: 'critical',
      eventType: 'zkn_agent_self_approval_blocked',
      userId: params.actorUserId,
      resourceType: 'zkn_experiment',
      resourceId: params.id,
      details: { actorAgentId: params.actorAgentId, attemptedDecision: params.decision },
    });
    throw new Error('Autonomous AI agents cannot approve, reject, or roll back experiments.');
  }
  if (params.actorRole !== 'admin') {
    throw new Error('Administrator approval is required.');
  }

  const row = db.prepare(`SELECT * FROM zkn_experiments WHERE id = ?`).get(params.id) as
    | Record<string, unknown>
    | undefined;
  if (!row) throw new Error('Reproducible experiment not found.');
  const exp = mapExperimentRow(row);

  if (params.decision === 'approve' && exp.verdict !== 'demonstrably_better') {
    throw new Error(
      `Cannot approve experiment with verdict '${exp.verdict}'. Only 'demonstrably_better' experiments with passing tests and security checks can be approved.`
    );
  }

  if (exp.improvementProposalId) {
    decideImprovementProposal({
      id: exp.improvementProposalId,
      decision: params.decision,
      actorUserId: params.actorUserId,
      actorEmail: params.actorEmail,
      actorRole: params.actorRole,
      actorAgentId: params.actorAgentId,
    });
  }

  const nextStatus: ReproducibleExperiment['ownerStatus'] =
    params.decision === 'approve' ? 'approved' : params.decision === 'reject' ? 'rejected' : 'rolled_back';
  const nowIso = new Date().toISOString();

  withSqliteBusyRetry(() => {
    db.prepare(
      `UPDATE zkn_experiments
       SET owner_status = ?, approved_by = ?, approved_at = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      nextStatus,
      params.actorUserId,
      params.decision === 'approve' ? nowIso : exp.approvedAt,
      nowIso,
      params.id
    );
  });

  recordAuditLog({
    actorUserId: params.actorUserId,
    actorEmail: params.actorEmail,
    actorRole: params.actorRole,
    action: `zkn.experiment.${params.decision}`,
    resourceType: 'zkn_experiment',
    resourceId: params.id,
    status: 'success',
    details: { verdict: exp.verdict, nextStatus, candidateVersion: exp.candidateVersion },
  });

  const updated = db.prepare(`SELECT * FROM zkn_experiments WHERE id = ?`).get(params.id) as Record<string, unknown>;
  return mapExperimentRow(updated);
}

export function listReproducibleExperiments(limit = 40): ReproducibleExperiment[] {
  const safeLimit = Math.max(1, Math.min(100, limit));
  const rows = db
    .prepare(`SELECT * FROM zkn_experiments ORDER BY updated_at DESC LIMIT ?`)
    .all(safeLimit) as Array<Record<string, unknown>>;
  return rows.map(mapExperimentRow);
}
