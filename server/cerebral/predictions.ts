import crypto from 'node:crypto';
import { db, withSqliteBusyRetry } from '../db.ts';
import { redactSecretsInText } from '../tools/security.ts';
import type {
  CerebralPredictionMetrics,
  CerebralPredictionRecord,
} from '../../shared/cerebral.ts';

function clampProbabilityHonest(raw: number): number {
  if (!Number.isFinite(raw)) {
    throw new Error('predictedProbability must be a finite number.');
  }
  // Never manufacture 0% or 100% certainty: bounded strictly inside (0.01, 0.99).
  return Math.max(0.01, Math.min(0.99, Number(raw)));
}

function mapPredictionRow(r: Record<string, unknown>): CerebralPredictionRecord {
  return {
    id: String(r.id),
    domain: String(r.domain || 'algorithm'),
    subject: String(r.subject),
    predictedOutcome: String(r.predicted_outcome),
    predictedProbability: Number(r.predicted_probability),
    binaryTarget: Number(r.binary_target) === 0 ? 0 : 1,
    supportingEvidence: JSON.parse(String(r.supporting_evidence_json || '[]')),
    assumptions: JSON.parse(String(r.assumptions_json || '[]')),
    uncertaintyNote: String(r.uncertainty_note || ''),
    historicalBaseline: r.historical_baseline !== null && r.historical_baseline !== undefined ? Number(r.historical_baseline) : null,
    actualOutcome: r.actual_outcome === null || r.actual_outcome === undefined ? null : (Number(r.actual_outcome) === 1 ? 1 : 0),
    actualValue: r.actual_value === null || r.actual_value === undefined ? null : Number(r.actual_value),
    predictedValue: r.predicted_value === null || r.predicted_value === undefined ? null : Number(r.predicted_value),
    outcomeNotes: String(r.outcome_notes || ''),
    brierError: r.brier_error === null || r.brier_error === undefined ? null : Number(r.brier_error),
    logLossError: r.log_loss_error === null || r.log_loss_error === undefined ? null : Number(r.log_loss_error),
    createdAt: String(r.created_at),
    resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
  };
}

export function recordCerebralPrediction(input: {
  domain?: string;
  subject: string;
  predictedOutcome: string;
  predictedProbability: number;
  binaryTarget?: 0 | 1;
  supportingEvidence?: string[];
  assumptions?: string[];
  uncertaintyNote?: string;
  predictedValue?: number | null;
}): CerebralPredictionRecord {
  const subject = redactSecretsInText(String(input.subject || '').trim()).slice(0, 200);
  const predictedOutcome = redactSecretsInText(String(input.predictedOutcome || '').trim()).slice(0, 500);
  if (!subject || !predictedOutcome) {
    throw new Error('subject and predictedOutcome are required.');
  }
  const domain = String(input.domain || 'algorithm').trim().slice(0, 60);
  const p = clampProbabilityHonest(Number(input.predictedProbability));
  const binaryTarget: 0 | 1 = input.binaryTarget === 0 ? 0 : 1;

  // Compute historical baseline rate for similar resolved predictions in the same domain
  const histRow = db
    .prepare(
      `SELECT AVG(actual_outcome) AS avg_rate, COUNT(*) AS cnt
       FROM cerebral_predictions
       WHERE domain = ? AND actual_outcome IS NOT NULL`
    )
    .get(domain) as { avg_rate: number | null; cnt: number };
  const historicalBaseline = Number(histRow?.cnt || 0) >= 1 && histRow.avg_rate !== null
    ? Number(Number(histRow.avg_rate).toFixed(4))
    : null;

  const evidence = (Array.isArray(input.supportingEvidence) ? input.supportingEvidence : [])
    .map((e) => redactSecretsInText(String(e).trim()).slice(0, 300))
    .filter(Boolean)
    .slice(0, 12);
  const assumptions = (Array.isArray(input.assumptions) ? input.assumptions : [])
    .map((a) => redactSecretsInText(String(a).trim()).slice(0, 260))
    .filter(Boolean)
    .slice(0, 10);
  const uncertaintyNote = redactSecretsInText(
    String(input.uncertaintyNote || 'Probability capped below certainty; subject to empirical verification.').trim()
  ).slice(0, 400);

  const predictedValue = input.predictedValue !== undefined && input.predictedValue !== null && Number.isFinite(Number(input.predictedValue))
    ? Number(input.predictedValue)
    : null;

  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  withSqliteBusyRetry(() => {
    db.prepare(`
      INSERT INTO cerebral_predictions (
        id, domain, subject, predicted_outcome, predicted_probability, binary_target,
        supporting_evidence_json, assumptions_json, uncertainty_note, historical_baseline,
        predicted_value, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      domain,
      subject,
      predictedOutcome,
      p,
      binaryTarget,
      JSON.stringify(evidence),
      JSON.stringify(assumptions),
      uncertaintyNote,
      historicalBaseline,
      predictedValue,
      now
    );
  });

  const saved = db.prepare('SELECT * FROM cerebral_predictions WHERE id = ?').get(id) as Record<string, unknown>;
  return mapPredictionRow(saved);
}

export function resolveCerebralPrediction(input: {
  id: string;
  actualOutcome: 0 | 1;
  actualValue?: number | null;
  outcomeNotes?: string;
}): CerebralPredictionRecord {
  const row = db.prepare('SELECT * FROM cerebral_predictions WHERE id = ?').get(input.id) as Record<string, unknown> | undefined;
  if (!row) {
    throw new Error('Prediction record not found.');
  }
  const p = Number(row.predicted_probability);
  const actual: 0 | 1 = input.actualOutcome === 1 ? 1 : 0;
  const eps = 1e-6;
  const clipped = Math.max(eps, Math.min(1 - eps, p));
  const brierError = Number(((p - actual) ** 2).toFixed(6));
  const logLossError = Number((-(actual * Math.log(clipped) + (1 - actual) * Math.log(1 - clipped))).toFixed(6));
  const actualValue = input.actualValue !== undefined && input.actualValue !== null && Number.isFinite(Number(input.actualValue))
    ? Number(input.actualValue)
    : null;
  const now = new Date().toISOString();

  withSqliteBusyRetry(() => {
    db.prepare(`
      UPDATE cerebral_predictions
      SET actual_outcome = ?, actual_value = ?, outcome_notes = ?,
          brier_error = ?, log_loss_error = ?, resolved_at = ?
      WHERE id = ?
    `).run(
      actual,
      actualValue,
      redactSecretsInText(String(input.outcomeNotes || '')).slice(0, 600),
      brierError,
      logLossError,
      now,
      input.id
    );
  });

  const updated = db.prepare('SELECT * FROM cerebral_predictions WHERE id = ?').get(input.id) as Record<string, unknown>;
  return mapPredictionRow(updated);
}

export function listCerebralPredictions(options?: {
  domain?: string;
  limit?: number;
}): CerebralPredictionRecord[] {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(options?.limit ?? 50)));
  const rows = options?.domain
    ? (db.prepare('SELECT * FROM cerebral_predictions WHERE domain = ? ORDER BY created_at DESC LIMIT ?').all(options.domain, safeLimit) as Array<Record<string, unknown>>)
    : (db.prepare('SELECT * FROM cerebral_predictions ORDER BY created_at DESC LIMIT ?').all(safeLimit) as Array<Record<string, unknown>>);
  return rows.map(mapPredictionRow);
}

/**
 * Honestly calculates Brier score, Log Loss, Precision, Recall, Calibration Error (ECE),
 * MAE/RMSE, and concept drift over resolved predictions. Returns null when data is insufficient.
 */
export function computeCerebralPredictionMetrics(domain?: string): CerebralPredictionMetrics {
  const rows = (domain
    ? db.prepare('SELECT * FROM cerebral_predictions WHERE domain = ? ORDER BY created_at ASC').all(domain)
    : db.prepare('SELECT * FROM cerebral_predictions ORDER BY created_at ASC').all()) as Array<Record<string, unknown>>;

  const all = rows.map(mapPredictionRow);
  const resolved = all.filter((r) => r.actualOutcome !== null);
  const pendingCount = all.length - resolved.length;

  if (resolved.length === 0) {
    return {
      totalPredictions: all.length,
      resolvedCount: 0,
      pendingCount,
      brierScore: null,
      logLoss: null,
      precision: null,
      recall: null,
      calibrationError: null,
      mae: null,
      rmse: null,
      driftDetected: false,
      driftDetail: 'Insufficient resolved predictions to measure drift.',
      disclaimer: '100% predictive accuracy is an aspirational target, never a guarantee. Metrics remain null until outcomes are verified.',
    };
  }

  let brierSum = 0;
  let logLossSum = 0;
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let absErrSum = 0;
  let sqErrSum = 0;
  let numericCount = 0;
  const bins = Array.from({ length: 10 }, () => ({ count: 0, predSum: 0, outSum: 0 }));

  for (const r of resolved) {
    const y = r.actualOutcome as 0 | 1;
    const p = Math.max(1e-6, Math.min(1 - 1e-6, r.predictedProbability));
    brierSum += (p - y) ** 2;
    logLossSum += -(y * Math.log(p) + (1 - y) * Math.log(1 - p));

    const predictedPos = p >= 0.5 ? 1 : 0;
    if (predictedPos === 1 && y === 1) tp += 1;
    else if (predictedPos === 1 && y === 0) fp += 1;
    else if (predictedPos === 0 && y === 1) fn += 1;

    const binIdx = Math.min(9, Math.floor(p * 10));
    bins[binIdx].count += 1;
    bins[binIdx].predSum += p;
    bins[binIdx].outSum += y;

    if (r.predictedValue !== null && r.actualValue !== null) {
      const err = r.predictedValue - r.actualValue;
      absErrSum += Math.abs(err);
      sqErrSum += err * err;
      numericCount += 1;
    }
  }

  const n = resolved.length;
  const brierScore = Number((brierSum / n).toFixed(4));
  const logLoss = Number((logLossSum / n).toFixed(4));
  const precision = tp + fp > 0 ? Number((tp / (tp + fp)).toFixed(4)) : null;
  const recall = tp + fn > 0 ? Number((tp / (tp + fn)).toFixed(4)) : null;

  let ece = 0;
  for (const b of bins) {
    if (b.count > 0) {
      ece += (b.count / n) * Math.abs(b.predSum / b.count - b.outSum / b.count);
    }
  }
  const calibrationError = Number(ece.toFixed(4));

  const mae = numericCount > 0 ? Number((absErrSum / numericCount).toFixed(4)) : null;
  const rmse = numericCount > 0 ? Number(Math.sqrt(sqErrSum / numericCount).toFixed(4)) : null;

  // Simple honest concept-drift check when at least 6 resolved outcomes exist
  let driftDetected = false;
  let driftDetail = 'Insufficient sample size for concept-drift detection (minimum 6 resolved predictions).';
  if (resolved.length >= 6) {
    const mid = Math.floor(resolved.length / 2);
    const early = resolved.slice(0, mid);
    const recent = resolved.slice(mid);
    const earlyBrier = early.reduce((acc, r) => acc + (r.predictedProbability - Number(r.actualOutcome)) ** 2, 0) / early.length;
    const recentBrier = recent.reduce((acc, r) => acc + (r.predictedProbability - Number(r.actualOutcome)) ** 2, 0) / recent.length;
    const delta = recentBrier - earlyBrier;
    if (delta > 0.08) {
      driftDetected = true;
      driftDetail = `Recent Brier error increased by +${delta.toFixed(4)} (${earlyBrier.toFixed(3)} -> ${recentBrier.toFixed(3)}); recalibration recommended.`;
    } else {
      driftDetail = `Stable error window (early Brier ${earlyBrier.toFixed(3)}, recent ${recentBrier.toFixed(3)}, delta ${delta >= 0 ? '+' : ''}${delta.toFixed(3)}).`;
    }
  }

  return {
    totalPredictions: all.length,
    resolvedCount: n,
    pendingCount,
    brierScore,
    logLoss,
    precision,
    recall,
    calibrationError,
    mae,
    rmse,
    driftDetected,
    driftDetail,
    disclaimer: '100% predictive accuracy is an aspirational optimization target, not a guaranteed capability. All metrics are computed empirically from verified outcomes.',
  };
}
