import crypto from 'crypto';
import { db, withSqliteBusyRetry } from '../db.ts';
import { redactSecretsInText } from '../tools/security.ts';
import {
  runCollectiveIntelligence,
  type ZciRunOptions,
} from '../collective/engine.ts';
import type { ZciSessionResult } from '../../shared/collective.ts';
import type {
  BayesianCalibrationStat,
  CalibrationEvidenceType,
} from '../../shared/intelligence.ts';

const OBJECTIVE_EVIDENCE_TYPES = new Set<CalibrationEvidenceType>([
  'verified_test',
  'verified_fact',
  'independent_judge',
  'benchmark',
]);

// Weight objective verification strictly higher than subjective user opinion
const EVIDENCE_WEIGHT: Record<CalibrationEvidenceType, number> = {
  verified_test: 1.0,
  verified_fact: 1.0,
  benchmark: 0.9,
  independent_judge: 0.7,
  user_feedback: 0.35,
};

/**
 * Normal approximation quantile for 95% Beta credible interval when alpha, beta >= 1.
 * Avoids inventing hardcoded confidence numbers when sample size is zero.
 */
function betaCredibleInterval95(alpha: number, beta: number): [number, number] {
  const n = alpha + beta;
  const mean = alpha / n;
  const variance = (alpha * beta) / (n * n * (n + 1));
  const sd = Math.sqrt(Math.max(0, variance));
  const low = Math.max(0, mean - 1.96 * sd);
  const high = Math.min(1, mean + 1.96 * sd);
  return [Number(low.toFixed(4)), Number(high.toFixed(4))];
}

export function recordCalibrationOutcome(params: {
  providerId: string;
  taskType: string;
  evidenceType: CalibrationEvidenceType;
  predictedProbability: number;
  actualOutcome: 0 | 1;
  sourceRef?: string;
  notes?: string;
  recordedBy?: string | null;
}): { id: string; isObjective: boolean; createdAt: string } {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const p = Math.max(0, Math.min(1, Number(params.predictedProbability)));
  if (!Number.isFinite(p)) {
    throw new Error('predictedProbability must be a finite number between 0 and 1.');
  }
  const actual: 0 | 1 = params.actualOutcome === 1 ? 1 : 0;
  const isObjective = OBJECTIVE_EVIDENCE_TYPES.has(params.evidenceType);

  withSqliteBusyRetry(() => {
    db.prepare(
      `INSERT INTO zapp_calibration_outcomes (
        id, provider_id, task_type, evidence_type, is_objective,
        predicted_probability, actual_outcome, source_ref, notes, recorded_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      String(params.providerId || 'unknown').trim().slice(0, 64),
      String(params.taskType || 'general').trim().slice(0, 40),
      params.evidenceType,
      isObjective ? 1 : 0,
      p,
      actual,
      redactSecretsInText(params.sourceRef || '').slice(0, 200),
      redactSecretsInText(params.notes || '').slice(0, 400),
      params.recordedBy || null,
      now
    );
  });

  return { id, isObjective, createdAt: now };
}

export function computeCalibrationStats(filters?: {
  providerId?: string;
  taskType?: string;
}): BayesianCalibrationStat[] {
  const where: string[] = [];
  const params: string[] = [];
  if (filters?.providerId) {
    where.push('provider_id = ?');
    params.push(filters.providerId);
  }
  if (filters?.taskType) {
    where.push('task_type = ?');
    params.push(filters.taskType);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const rows = db
    .prepare(
      `SELECT provider_id, task_type, evidence_type, is_objective, predicted_probability, actual_outcome
       FROM zapp_calibration_outcomes ${whereSql}`
    )
    .all(...params) as Array<{
    provider_id: string;
    task_type: string;
    evidence_type: CalibrationEvidenceType;
    is_objective: number;
    predicted_probability: number;
    actual_outcome: number;
  }>;

  const grouped = new Map<
    string,
    {
      providerId: string;
      taskType: string;
      alpha: number;
      beta: number;
      sampleSize: number;
      objectiveCount: number;
      opinionCount: number;
      brierSum: number;
      weightSum: number;
      bins: Array<{ count: number; predSum: number; outSum: number }>;
    }
  >();

  for (const r of rows) {
    const key = `${r.provider_id}::${r.task_type}`;
    let g = grouped.get(key);
    if (!g) {
      // Uniform uninformative Beta(1, 1) prior
      g = {
        providerId: r.provider_id,
        taskType: r.task_type,
        alpha: 1,
        beta: 1,
        sampleSize: 0,
        objectiveCount: 0,
        opinionCount: 0,
        brierSum: 0,
        weightSum: 0,
        bins: Array.from({ length: 5 }, () => ({ count: 0, predSum: 0, outSum: 0 })),
      };
      grouped.set(key, g);
    }

    const w = EVIDENCE_WEIGHT[r.evidence_type] ?? 0.35;
    g.sampleSize += 1;
    if (r.is_objective) g.objectiveCount += 1;
    else g.opinionCount += 1;

    if (r.actual_outcome === 1) g.alpha += w;
    else g.beta += w;

    const diff = r.predicted_probability - r.actual_outcome;
    g.brierSum += w * diff * diff;
    g.weightSum += w;

    const binIdx = Math.min(4, Math.max(0, Math.floor(r.predicted_probability * 5)));
    g.bins[binIdx].count += 1;
    g.bins[binIdx].predSum += r.predicted_probability;
    g.bins[binIdx].outSum += r.actual_outcome;
  }

  const out: BayesianCalibrationStat[] = [];
  for (const g of grouped.values()) {
    if (g.sampleSize === 0) {
      out.push({
        providerId: g.providerId,
        taskType: g.taskType,
        sampleSize: 0,
        objectiveCount: 0,
        opinionCount: 0,
        alpha: 1,
        beta: 1,
        calibrated: false,
        posteriorMean: null,
        credibleIntervalLow: null,
        credibleIntervalHigh: null,
        brierScore: null,
        expectedCalibrationError: null,
        basis: 'insufficient_data',
      });
      continue;
    }

    const posteriorMean = g.alpha / (g.alpha + g.beta);
    const [ciLow, ciHigh] = betaCredibleInterval95(g.alpha, g.beta);
    const brierScore = g.weightSum > 0 ? g.brierSum / g.weightSum : null;
    let ece = 0;
    for (const b of g.bins) {
      if (b.count > 0) {
        ece += (b.count / g.sampleSize) * Math.abs(b.predSum / b.count - b.outSum / b.count);
      }
    }

    out.push({
      providerId: g.providerId,
      taskType: g.taskType,
      sampleSize: g.sampleSize,
      objectiveCount: g.objectiveCount,
      opinionCount: g.opinionCount,
      alpha: Number(g.alpha.toFixed(3)),
      beta: Number(g.beta.toFixed(3)),
      calibrated: g.objectiveCount >= 3,
      posteriorMean: Number(posteriorMean.toFixed(4)),
      credibleIntervalLow: ciLow,
      credibleIntervalHigh: ciHigh,
      brierScore: brierScore !== null ? Number(brierScore.toFixed(4)) : null,
      expectedCalibrationError: Number(ece.toFixed(4)),
      basis: g.objectiveCount >= 3 ? 'bayesian_empirical' : 'insufficient_data',
    });
  }

  return out.sort((a, b) => (b.sampleSize || 0) - (a.sampleSize || 0));
}

export function getCalibratedConfidenceFor(
  providerId: string,
  taskType: string
): BayesianCalibrationStat {
  const stats = computeCalibrationStats({ providerId, taskType });
  if (stats.length > 0) return stats[0];
  return {
    providerId,
    taskType,
    sampleSize: 0,
    objectiveCount: 0,
    opinionCount: 0,
    alpha: 1,
    beta: 1,
    calibrated: false,
    posteriorMean: null,
    credibleIntervalLow: null,
    credibleIntervalHigh: null,
    brierScore: null,
    expectedCalibrationError: null,
    basis: 'insufficient_data',
  };
}

/**
 * Multi-API technical proposal challenging: reuses Zapp Collective Intelligence
 * to have independent providers critique a proposed algorithm or code upgrade.
 */
export async function challengeProposalWithModels(params: {
  userId: string;
  title: string;
  weakness: string;
  proposedSolution: string;
  affectedFiles?: string[];
  researchContext?: string;
  runOptions?: ZciRunOptions;
}): Promise<{
  session: ZciSessionResult;
  reviewers: string[];
  unavailableProviders: string[];
  critiquesFound: number;
  hasHighDisagreement: boolean;
}> {
  const prompt = [
    `TECHNICAL UPGRADE CHALLENGE REQUEST`,
    `Title: ${params.title}`,
    `Identified Weakness: ${params.weakness}`,
    params.affectedFiles?.length ? `Affected Files: ${params.affectedFiles.join(', ')}` : '',
    params.researchContext ? `Research Context:\n${redactSecretsInText(params.researchContext).slice(0, 1800)}` : '',
    `Proposed Implementation:\n${redactSecretsInText(params.proposedSolution).slice(0, 3000)}`,
    ``,
    `Independently challenge this proposal for:`,
    `1. Mathematical or statistical weaknesses`,
    `2. Security vulnerabilities or privilege regressions`,
    `3. Performance or cost regressions`,
    `4. Missing edge cases or test requirements`,
    `5. Simpler or stronger alternative implementations`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const session = await runCollectiveIntelligence(
    {
      userId: params.userId,
      question: prompt,
      mode: 'full_collective',
      budgetUsd: 0.75,
    },
    params.runOptions
  );

  return {
    session,
    reviewers: session.participatingProviders.map((p) => `${p.displayName} (${p.model})`),
    unavailableProviders: session.unavailableProviders.map((u) => `${u.displayName}: ${u.reason}`),
    critiquesFound: session.round2Critiques.length,
    hasHighDisagreement: session.disagreementLevel === 'high',
  };
}
