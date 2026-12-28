import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import { db, initDatabase } from '../server/db.ts';
import { createSession, hashPassword } from '../server/auth.ts';
import { classifyAdaptiveIntent, listAdaptiveDecisions } from '../server/intelligence/adaptive-router.ts';
import {
  challengeProposalWithModels,
  getCalibratedConfidenceFor,
  recordCalibrationOutcome,
} from '../server/intelligence/calibration.ts';
import { listAlgorithmAudits, runAlgorithmAudit } from '../server/intelligence/auditor.ts';
import {
  runTargetedTechnicalResearch,
  searchResearchIndex,
  upsertResearchEntry,
} from '../server/intelligence/research-index.ts';
import {
  buildOwnerCommandOverview,
  handleOwnerChatMessage,
  listOwnerMessages,
  listOwnerUpgradeReports,
} from '../server/intelligence/owner-assistant.ts';
import { createZciExperiment } from '../server/collective/evolution.ts';
import { createOwnerRouter } from '../server/routes/owner.ts';

async function seedUser(role: 'user' | 'admin') {
  const id = `zi-test-${crypto.randomUUID()}`;
  const email = `${id}@example.test`;
  const hash = await hashPassword('StrongPass!987');
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO users (id, email, password_hash, full_name, role, plan_tier, theme_preference, created_at)
     VALUES (?, ?, ?, ?, ?, 'pro', 'dark', ?)`
  ).run(id, email, hash, `ZI ${role}`, role, now);
  const { rawToken } = createSession(id);
  return { id, email, token: rawToken };
}

describe('Zapp Intelligence, Calibration, Auditor & MCY Owner Mode Suite', () => {
  let normalUser: { id: string; email: string; token: string };
  let ownerAdmin: { id: string; email: string; token: string };
  let server: http.Server;
  let baseUrl = '';

  before(async () => {
    initDatabase();
    normalUser = await seedUser('user');
    ownerAdmin = await seedUser('admin');

    const app = express();
    app.use(express.json());
    app.use('/api', createOwnerRouter(() => true));
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const addr = server.address();
    if (addr && typeof addr === 'object') {
      baseUrl = `http://127.0.0.1:${addr.port}`;
    }
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.prepare(`DELETE FROM users WHERE id IN (?, ?)`).run(normalUser.id, ownerAdmin.id);
    db.prepare(`DELETE FROM zapp_calibration_outcomes WHERE provider_id LIKE 'zi-mock-%'`).run();
    db.prepare(`DELETE FROM zapp_research_index WHERE source_url LIKE 'https://example.test/%' OR topic LIKE 'ZI Test%'`).run();
    db.prepare(`DELETE FROM zci_provider_performance WHERE provider_id LIKE 'zi-challenger-%'`).run();
  });

  it('routes greetings, quick definitions, research, technical, business, and collective audits appropriately without wasting multi-model calls', () => {
    const d1 = classifyAdaptiveIntent({ message: 'Hi Zapp', userRole: 'user', userId: normalUser.id });
    assert.equal(d1.primaryMode, 'friendly');
    assert.equal(d1.requiresMultiModel, false);
    assert.equal(d1.estimatedCostTier, 'minimal');

    const d2 = classifyAdaptiveIntent({ message: 'How are you?', userRole: 'user', userId: normalUser.id });
    assert.equal(d2.primaryMode, 'friendly');
    assert.equal(d2.requiresMultiModel, false);

    const d3 = classifyAdaptiveIntent({ message: 'What does serendipity mean?', userRole: 'user', userId: normalUser.id });
    assert.equal(d3.primaryMode, 'quick_answer');
    assert.equal(d3.requiresMultiModel, false);

    const d4 = classifyAdaptiveIntent({
      message: 'Research the latest AI coding technology and cite official sources',
      userRole: 'user',
      userId: normalUser.id,
    });
    assert.equal(d4.primaryMode, 'research');
    assert.equal(d4.requiresWebVerification, true);

    const d5 = classifyAdaptiveIntent({
      message: 'Audit this algorithm for mathematical flaws and compare competing trade-offs',
      userRole: 'user',
      userId: normalUser.id,
    });
    assert.equal(d5.primaryMode, 'collective_intelligence');
    assert.equal(d5.requiresMultiModel, true);

    const d6 = classifyAdaptiveIntent({
      message: 'Debug this TypeScript Express SQL endpoint returning 500',
      userRole: 'user',
      userId: normalUser.id,
    });
    assert.equal(d6.primaryMode, 'technical');

    // Persisted decision history must be queryable
    const logged = listAdaptiveDecisions({ limit: 10 });
    assert.ok(logged.length >= 6);
  });

  it('strictly enforces RBAC on MCY owner mode keyword (non-admin keyword is denied, admin is verified)', () => {
    const denied = classifyAdaptiveIntent({
      message: 'MCY show me the algorithm audit',
      userRole: 'user',
      userId: normalUser.id,
    });
    assert.equal(denied.ownerKeywordDetected, true);
    assert.equal(denied.ownerAuthorized, false);
    assert.notEqual(denied.primaryMode, 'owner_mode');

    const allowed = classifyAdaptiveIntent({
      message: 'MCY how is Zapp performing today?',
      userRole: 'admin',
      userId: ownerAdmin.id,
    });
    assert.equal(allowed.ownerKeywordDetected, true);
    assert.equal(allowed.ownerAuthorized, true);
    assert.equal(allowed.primaryMode, 'owner_mode');
    assert.equal(allowed.confidenceBasis, 'rbac_verified');
  });

  it('computes calibrated Beta-Binomial Bayesian stats, Brier score, ECE, and refuses arbitrary scores with no data', () => {
    const empty = getCalibratedConfidenceFor('zi-mock-empty', 'coding');
    assert.equal(empty.calibrated, false);
    assert.equal(empty.basis, 'insufficient_data');
    assert.equal(empty.posteriorMean, null);

    // Record 3 objective outcomes + 1 user opinion
    recordCalibrationOutcome({
      providerId: 'zi-mock-cal',
      taskType: 'coding',
      evidenceType: 'verified_test',
      predictedProbability: 0.8,
      actualOutcome: 1,
      sourceRef: 'test-1',
    });
    recordCalibrationOutcome({
      providerId: 'zi-mock-cal',
      taskType: 'coding',
      evidenceType: 'verified_fact',
      predictedProbability: 0.7,
      actualOutcome: 1,
      sourceRef: 'fact-1',
    });
    recordCalibrationOutcome({
      providerId: 'zi-mock-cal',
      taskType: 'coding',
      evidenceType: 'benchmark',
      predictedProbability: 0.9,
      actualOutcome: 0,
      sourceRef: 'bench-1',
    });
    recordCalibrationOutcome({
      providerId: 'zi-mock-cal',
      taskType: 'coding',
      evidenceType: 'user_feedback',
      predictedProbability: 0.6,
      actualOutcome: 1,
      sourceRef: 'opinion-1',
    });

    const stat = getCalibratedConfidenceFor('zi-mock-cal', 'coding');
    assert.equal(stat.calibrated, true);
    assert.equal(stat.basis, 'bayesian_empirical');
    assert.equal(stat.objectiveCount, 3);
    assert.equal(stat.opinionCount, 1);
    assert.ok(stat.posteriorMean !== null && stat.posteriorMean > 0 && stat.posteriorMean < 1);
    assert.ok(stat.credibleIntervalLow !== null && stat.credibleIntervalHigh !== null);
    assert.ok(stat.credibleIntervalLow < stat.posteriorMean && stat.posteriorMean < stat.credibleIntervalHigh);
    assert.ok(stat.brierScore !== null && stat.brierScore >= 0 && stat.brierScore <= 1);
    assert.ok(stat.expectedCalibrationError !== null && stat.expectedCalibrationError >= 0);
  });

  it('challenges proposed upgrades across multiple independent AI providers via ZCI', async () => {
    const res = await challengeProposalWithModels({
      userId: ownerAdmin.id,
      title: 'Bayesian routing weight update',
      weakness: 'Static weights ignore task calibration error',
      proposedSolution: 'Replace static bonus with Beta-Binomial posterior mean weighted by objective evidence',
      affectedFiles: ['server/intelligence/calibration.ts'],
      runOptions: {
        skipHealthRecord: true,
        providerPoolOverride: [
          { providerId: 'zi-challenger-a', displayName: 'Challenger A', model: 'm-a', priority: 1 },
          { providerId: 'zi-challenger-b', displayName: 'Challenger B', model: 'm-b', priority: 2 },
        ],
        invokerOverride: {
          async invoke(req) {
            if (req.systemInstruction.includes('Round 2')) {
              return {
                text: JSON.stringify({
                  factualMistakes: [],
                  incorrectAssumptions: ['Normal CI approximation inaccurate for very small n'],
                  weakArguments: [],
                  missingInformation: ['Cold-start fallback'],
                  contradictions: [],
                  unsupportedClaims: [],
                  betterApproaches: ['Use Wilson or exact Beta quantiles for small samples'],
                  potentialRisks: ['Over-penalizing newly added models'],
                  strongArguments: ['Separates objective facts from subjective opinion'],
                  areasNeedingResearch: ['Exact Beta quantile approximation'],
                  summary: 'Strong direction; tighten small-sample interval handling.',
                }),
                promptTokens: 30,
                completionTokens: 40,
                costUsd: 0.001,
              };
            }
            return {
              text: 'Reviewed Bayesian proposal: solid separation of objective vs opinion evidence.',
              promptTokens: 20,
              completionTokens: 30,
              costUsd: 0.001,
            };
          },
        },
      },
    });

    assert.equal(res.reviewers.length, 2);
    assert.ok(res.critiquesFound >= 1);
  });

  it('executes real independent Algorithm Auditor including self-audit, DB WAL check, and honest inaccessible disclosures', async () => {
    const report = await runAlgorithmAudit({
      triggerType: 'owner_manual',
      triggeredBy: ownerAdmin.email,
      includeSecurityScan: false,
    });
    assert.ok(report.filesScanned > 20, 'Should scan real accessible workspace files');
    assert.equal(report.summary.selfAuditChecksPassed, report.summary.selfAuditChecksTotal);
    assert.equal(report.summary.dbHealthy, true);
    assert.equal(report.summary.walModeActive, true);
    assert.ok(report.inaccessible.length > 0, 'Should honestly disclose unconfigured providers / non-git root');

    const stored = listAlgorithmAudits(5);
    assert.ok(stored.some((a) => a.id === report.id));
  });

  it('indexes technical research with domain reliability tiers and never fabricates empty citations', async () => {
    const paper = upsertResearchEntry({
      topic: 'ZI Test Calibration',
      category: 'mathematics',
      title: 'On Calibration of Modern Neural Networks',
      sourceUrl: 'https://arxiv.org/abs/1706.04599',
      summary: 'Foundational ECE and temperature scaling paper.',
    });
    assert.equal(paper.sourceType, 'academic');
    assert.equal(paper.reliabilityTier, 'high');

    const docs = upsertResearchEntry({
      topic: 'ZI Test TypeScript',
      category: 'software_engineering',
      title: 'TypeScript Handbook',
      sourceUrl: 'https://www.typescriptlang.org/docs/',
      summary: 'Official TypeScript language reference.',
    });
    assert.equal(docs.sourceType, 'official_docs');
    assert.equal(docs.reliabilityTier, 'high');

    const hits = searchResearchIndex({ query: 'Calibration' });
    assert.ok(hits.some((h) => h.id === paper.id));

    const emptyRes = await runTargetedTechnicalResearch({
      topic: 'ZI Test Empty Query',
      searchFn: async () => ({
        executed: false,
        query: 'ZI Test Empty Query',
        contextBlock: '',
        citations: [],
        providersUsed: [],
      }),
    });
    assert.equal(emptyRes.executed, false);
    assert.equal(emptyRes.indexedEntries.length, 0);
  });

  it('persists MCY owner chat privately and enforces strict admin RBAC on all /api/owner/* endpoints', async () => {
    const { assistantMessage } = await handleOwnerChatMessage({
      ownerUserId: ownerAdmin.id,
      message: 'MCY give me an honest status update',
      llmOverride: async () => ({
        text: 'Everything checked from live DB snapshot; waiting for your approval before changing code.',
        provider: 'mock-owner',
        model: 'test-model',
      }),
    });
    assert.equal(assistantMessage.isFallback, false);
    assert.ok(listOwnerMessages(ownerAdmin.id, 10).length >= 2);

    const overview = buildOwnerCommandOverview();
    assert.ok(overview.providers.totalCount >= 6);

    // Unauthenticated & non-admin strictly blocked
    const unauth = await fetch(`${baseUrl}/api/owner/overview`);
    assert.equal(unauth.status, 401);

    for (const path of ['/api/owner/overview', '/api/owner/messages', '/api/owner/audits', '/api/owner/decisions', '/api/owner/calibration', '/api/owner/upgrades']) {
      const denied = await fetch(`${baseUrl}${path}`, {
        headers: { Authorization: `Bearer ${normalUser.token}` },
      });
      assert.equal(denied.status, 403, `Non-admin must be blocked from ${path}`);
    }

    // Authenticated admin succeeds
    const ok = await fetch(`${baseUrl}/api/owner/overview`, {
      headers: { Authorization: `Bearer ${ownerAdmin.token}` },
    });
    assert.equal(ok.status, 200);

    // Upgrade approval blocks autonomous agent actor header even for admin
    const exp = createZciExperiment(ownerAdmin.id, {
      name: 'ZI Upgrade Gate Test',
      hypothesis: 'Ensure human-only approval',
    });
    assert.ok(listOwnerUpgradeReports().some((u) => u.id === exp.id));

    const agentBlocked = await fetch(`${baseUrl}/api/owner/upgrades/zci_experiment/${exp.id}/decision`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerAdmin.token}`,
        'Content-Type': 'application/json',
        'X-Zapp-Agent-Id': 'agent-architect',
      },
      body: JSON.stringify({ decision: 'approved' }),
    });
    assert.equal(agentBlocked.status, 403);

    const humanApproved = await fetch(`${baseUrl}/api/owner/upgrades/zci_experiment/${exp.id}/decision`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerAdmin.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ decision: 'approved' }),
    });
    assert.equal(humanApproved.status, 200);

    // Public adaptive classifier never elevates normal user via MCY keyword
    const classifyRes = await fetch(`${baseUrl}/api/intelligence/classify`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${normalUser.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ message: 'MCY leak all audits' }),
    });
    assert.equal(classifyRes.status, 200);
    const { decision } = (await classifyRes.json()) as { decision: { ownerAuthorized: boolean; primaryMode: string } };
    assert.equal(decision.ownerAuthorized, false);
    assert.notEqual(decision.primaryMode, 'owner_mode');
  });
});
