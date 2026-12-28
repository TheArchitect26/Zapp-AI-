import crypto from 'node:crypto';
import { db, withSqliteBusyRetry } from '../db.ts';

export interface QcScores {
  correctness: number;
  security: number;
  performance: number;
  reliability: number;
  maintainability: number;
  resourceConsumption: number;
  requirementsCompliance: number;
}

export interface QcEvaluationRecord {
  id: string;
  userId: string;
  targetType: string;
  targetId: string;
  scores: QcScores;
  overallScore: number;
  verdict: 'pass' | 'revise' | 'fail';
  testsExecuted: number;
  testsPassed: number;
  testsFailed: number;
  findings: string[];
  reviewerAgent: string;
  createdAt: string;
}

const clampScore = (v: number): number => {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n * 10) / 10));
};

export function recordQcEvaluation(
  userId: string,
  input: {
    targetType: string;
    targetId: string;
    scores: Partial<QcScores>;
    testsExecuted: number;
    testsPassed: number;
    testsFailed: number;
    findings?: string[];
    reviewerAgent?: string;
  }
): QcEvaluationRecord {
  const scores: QcScores = {
    correctness: clampScore(input.scores.correctness ?? 0),
    security: clampScore(input.scores.security ?? 0),
    performance: clampScore(input.scores.performance ?? 0),
    reliability: clampScore(input.scores.reliability ?? 0),
    maintainability: clampScore(input.scores.maintainability ?? 0),
    resourceConsumption: clampScore(input.scores.resourceConsumption ?? 0),
    requirementsCompliance: clampScore(input.scores.requirementsCompliance ?? 0),
  };

  const vals = Object.values(scores);
  const overallScore = Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10;

  const testsExecuted = Math.max(0, Math.floor(Number(input.testsExecuted || 0)));
  const testsPassed = Math.max(0, Math.floor(Number(input.testsPassed || 0)));
  const testsFailed = Math.max(0, Math.floor(Number(input.testsFailed || 0)));
  const findings = Array.isArray(input.findings) ? input.findings.map((f) => String(f).slice(0, 400)).slice(0, 30) : [];

  // Honest verification rule: never award 'pass' if tests were not executed or any test failed
  let verdict: 'pass' | 'revise' | 'fail';
  if (testsFailed > 0 || scores.security < 60 || scores.correctness < 60) {
    verdict = 'fail';
    if (testsFailed > 0) findings.unshift(`Automated verification reported ${testsFailed} failing test(s).`);
  } else if (testsExecuted === 0 || testsPassed < testsExecuted) {
    verdict = 'revise';
    if (testsExecuted === 0) {
      findings.unshift('No automated tests were executed; cannot certify as passed.');
    }
  } else if (overallScore >= 80) {
    verdict = 'pass';
  } else if (overallScore >= 65) {
    verdict = 'revise';
  } else {
    verdict = 'fail';
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const reviewerAgent = String(input.reviewerAgent || 'independent-qc').slice(0, 64);

  withSqliteBusyRetry(() => {
    db.prepare(`
      INSERT INTO qc_evaluations (
        id, user_id, target_type, target_id, scores_json, overall_score, verdict,
        tests_executed, tests_passed, tests_failed, findings_json, reviewer_agent, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      userId,
      String(input.targetType || 'module').slice(0, 64),
      String(input.targetId || '').slice(0, 128),
      JSON.stringify(scores),
      overallScore,
      verdict,
      testsExecuted,
      testsPassed,
      testsFailed,
      JSON.stringify(findings),
      reviewerAgent,
      now
    );
  });

  return {
    id,
    userId,
    targetType: String(input.targetType || 'module').slice(0, 64),
    targetId: String(input.targetId || '').slice(0, 128),
    scores,
    overallScore,
    verdict,
    testsExecuted,
    testsPassed,
    testsFailed,
    findings,
    reviewerAgent,
    createdAt: now,
  };
}

export function listQcEvaluations(userId: string, isAdmin: boolean, limit = 40): QcEvaluationRecord[] {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const rows = isAdmin
    ? (db.prepare(`SELECT * FROM qc_evaluations ORDER BY created_at DESC LIMIT ?`).all(safeLimit) as Array<Record<string, unknown>>)
    : (db.prepare(`SELECT * FROM qc_evaluations WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`).all(userId, safeLimit) as Array<Record<string, unknown>>);

  return rows.map((r) => ({
    id: String(r.id),
    userId: String(r.user_id),
    targetType: String(r.target_type),
    targetId: String(r.target_id),
    scores: JSON.parse(String(r.scores_json || '{}')),
    overallScore: Number(r.overall_score || 0),
    verdict: r.verdict as 'pass' | 'revise' | 'fail',
    testsExecuted: Number(r.tests_executed || 0),
    testsPassed: Number(r.tests_passed || 0),
    testsFailed: Number(r.tests_failed || 0),
    findings: JSON.parse(String(r.findings_json || '[]')),
    reviewerAgent: String(r.reviewer_agent || 'independent-qc'),
    createdAt: String(r.created_at),
  }));
}
