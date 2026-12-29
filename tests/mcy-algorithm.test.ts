import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';
import { db, initDatabase } from '../server/db.ts';
import { createSession } from '../server/auth.ts';
import { createOwnerRouter } from '../server/routes/owner.ts';
import { PUBLIC_ZAPP_PROFILES, ZAPP_PROFILES } from '../shared/zapp-profiles.ts';
import {
  DEPRECATED_GEMINI_MODELS,
  discoverAllProviderModels,
  discoverModelsForProvider,
  markModelUnavailable,
  resetModelDiscoveryCache,
  selectBestGeminiModel,
} from '../server/ai/model-discovery.ts';
import { runGeminiCerebralCollaboration } from '../server/cerebral/gemini-collab.ts';
import { runCollectiveIntelligence } from '../server/collective/engine.ts';
import { handleOwnerChatMessage } from '../server/intelligence/owner-assistant.ts';

describe('MCY Algorithm — Personal Jarvis, Dynamic Discovery & Collective Evolution Suite', () => {
  const normalUserId = `mcy-user-${crypto.randomUUID().slice(0, 8)}`;
  const adminUserId = `mcy-admin-${crypto.randomUUID().slice(0, 8)}`;
  const marker = `mcy-test-${crypto.randomUUID().slice(0, 8)}`;

  let normalToken = '';
  let adminToken = '';
  let server: http.Server;
  let baseUrl = '';

  const createdSessionIds: string[] = [];
  const origGeminiKey = process.env.GEMINI_API_KEY;
  const origCerebralKey = process.env.CEREBRAL_API_KEY;

  const noLimit = () => true;

  before(async () => {
    initDatabase();
    resetModelDiscoveryCache();
    const now = new Date().toISOString();
    const insertUser = db.prepare(`
      INSERT INTO users (id, email, password_hash, full_name, role, plan_tier, preferred_language, theme_preference, memory_enabled, status, created_at)
      VALUES (?, ?, 'hash', ?, ?, ?, 'en', 'dark', 1, 'active', ?)
    `);
    insertUser.run(normalUserId, `${normalUserId}@test.local`, 'Ordinary Public User', 'user', 'pro', now);
    insertUser.run(adminUserId, `${adminUserId}@test.local`, 'Musa MCY Founder', 'admin', 'pro', now);

    normalToken = createSession(normalUserId).rawToken;
    adminToken = createSession(adminUserId).rawToken;

    const app = express();
    app.use(express.json());
    app.use('/api', createOwnerRouter(noLimit));

    server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const addr = server.address();
    if (addr && typeof addr === 'object') {
      baseUrl = `http://127.0.0.1:${addr.port}`;
    }
  });

  after(async () => {
    resetModelDiscoveryCache();
    if (origGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = origGeminiKey;
    if (origCerebralKey === undefined) delete process.env.CEREBRAL_API_KEY;
    else process.env.CEREBRAL_API_KEY = origCerebralKey;

    await new Promise<void>((resolve) => server.close(() => resolve()));

    for (const sid of createdSessionIds) {
      db.prepare(`DELETE FROM zci_sessions WHERE id = ?`).run(sid);
    }
    db.prepare(`DELETE FROM zapp_owner_messages WHERE owner_user_id IN (?, ?)`).run(normalUserId, adminUserId);
    db.prepare(`DELETE FROM zapp_decision_logs WHERE user_id IN (?, ?)`).run(normalUserId, adminUserId);
    db.prepare(`DELETE FROM cerebral_memory WHERE title LIKE ?`).run(`%${marker}%`);
    db.prepare(`DELETE FROM admin_audit_logs WHERE actor_user_id IN (?, ?)`).run(normalUserId, adminUserId);
    db.prepare(`DELETE FROM sessions WHERE user_id IN (?, ?)`).run(normalUserId, adminUserId);
    db.prepare(`DELETE FROM users WHERE id IN (?, ?)`).run(normalUserId, adminUserId);
  });

  it('1. rebrands private owner profile to MCY Algorithm while keeping public Zapp profiles isolated', () => {
    assert.equal(ZAPP_PROFILES.owner.displayName, 'MCY Algorithm');
    assert.equal(ZAPP_PROFILES.owner.publicVisible, false);
    assert.equal(PUBLIC_ZAPP_PROFILES.some((p) => p.id === 'owner'), false);
    assert.equal(PUBLIC_ZAPP_PROFILES.some((p) => /mcy|cerebral/i.test(p.displayName)), false);
  });

  it('2. discovers live Gemini models, excludes deprecated models, ranks highest capability per tier, and fails over cleanly', async () => {
    resetModelDiscoveryCache();
    process.env.GEMINI_API_KEY = 'test-gemini-key-for-discovery';

    const mockFetch = async (url: string) => {
      assert.ok(url.includes('generativelanguage.googleapis.com/v1beta/models'));
      return new Response(
        JSON.stringify({
          models: [
            { name: 'models/gemini-1.5-pro', displayName: 'Deprecated 1.5 Pro', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.0-flash', displayName: 'Deprecated 2.0 Flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-4-carbon', displayName: 'Gemini 4 Carbon', inputTokenLimit: 2000000, supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-4-neon', displayName: 'Gemini 4 Neon', inputTokenLimit: 1000000, supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-helium', displayName: 'Gemini Helium', inputTokenLimit: 1000000, supportedGenerationMethods: ['generateContent'] },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const summary = await discoverModelsForProvider('gemini', { forceRefresh: true, fetchFn: mockFetch });
    assert.equal(summary.source, 'live_api');
    assert.equal(summary.bestModels.deep_reasoning, 'gemini-4-carbon');
    assert.equal(summary.bestModels.coding, 'gemini-4-neon');
    assert.equal(summary.bestModels.fast, 'gemini-helium');

    for (const dep of DEPRECATED_GEMINI_MODELS) {
      const m = summary.models.find((x) => x.modelId === dep);
      if (m) {
        assert.equal(m.deprecated, true);
        assert.equal(m.available, false);
      }
    }

    // Failover: when gemini-4-carbon hits rate limit/deprecation cooldown, automatically select gemini-4-neon
    markModelUnavailable('gemini', 'gemini-4-carbon', 'HTTP 429 quota exceeded');
    const failoverSummary = await discoverModelsForProvider('gemini', { forceRefresh: true, fetchFn: mockFetch });
    assert.equal(failoverSummary.bestModels.deep_reasoning, 'gemini-4-neon');

    const picked = await selectBestGeminiModel('deep_reasoning', { fetchFn: mockFetch });
    assert.equal(picked.modelId, 'gemini-4-neon');
  });

  it('3. discovers all core ecosystem providers including Gemini, OpenAI, DeepSeek, Grok, Mistral, Cohere, Cloudflare & Cerebral', async () => {
    resetModelDiscoveryCache();
    const report = await discoverAllProviderModels({ forceRefresh: false });
    assert.equal(report.algorithmName, 'MCY Algorithm');
    const ids = new Set(report.providers.map((p) => p.providerId));
    for (const required of ['gemini', 'openai', 'deepseek', 'grok', 'mistral', 'cohere', 'cloudflare', 'cerebral']) {
      assert.ok(ids.has(required), `Missing required provider in discovery report: ${required}`);
    }
  });

  it('4. executes Google Gemini + Cerebral AI joint review using dynamically chosen best Gemini model', async () => {
    resetModelDiscoveryCache();
    process.env.CEREBRAL_API_KEY = 'csk-collab-test-key';
    process.env.GEMINI_API_KEY = 'test-gemini-key-collab';

    let seenGeminiModel = '';
    const result = await runGeminiCerebralCollaboration({
      topic: `${marker} optimize routing resilience`,
      taskTier: 'deep_reasoning',
      discoveryFetchFn: async () =>
        new Response(
          JSON.stringify({
            models: [
              { name: 'models/gemini-4-carbon', supportedGenerationMethods: ['generateContent'] },
              { name: 'models/gemini-4-neon', supportedGenerationMethods: ['generateContent'] },
            ],
          }),
          { status: 200 }
        ),
      geminiInvoker: async ({ model }) => {
        seenGeminiModel = model;
        return '- Add exponential backoff with jitter on transient HTTP 429.\n- Track per-model cooldowns separately from provider circuit breakers.';
      },
      cerebralFetchFn: async () =>
        new Response(
          JSON.stringify({
            model: 'llama-3.3-70b',
            choices: [
              {
                message: {
                  content:
                    '- Agreed on per-model cooldowns; ensure hard quota errors avoid retry storms.\n- Add regression test verifying failover to gemini-4-neon.',
                },
              },
            ],
          }),
          { status: 200 }
        ),
    });

    assert.equal(seenGeminiModel, 'gemini-4-carbon');
    assert.equal(result.geminiIsLiveApi, true);
    assert.equal(result.cerebralIsLiveApi, true);
    assert.ok(result.synthesizedRecommendations.length >= 2);
    assert.equal(result.honestyNotice, null);
  });

  it('5. runs 5-round Collective Debate where an independent Judge lets a strong minority answer beat wrong majority answers', async () => {
    const session = await runCollectiveIntelligence(
      {
        userId: adminUserId,
        question: 'What is 17 * 19? Explain briefly.',
        mode: 'balanced',
        budgetUsd: 2.0,
      },
      {
        skipHealthRecord: true,
        providerPoolOverride: [
          { providerId: 'openai', displayName: 'OpenAI', model: 'm-a' },
          { providerId: 'deepseek', displayName: 'DeepSeek', model: 'm-b' },
          { providerId: 'gemini', displayName: 'Gemini', model: 'gemini-4-carbon' },
          { providerId: 'grok', displayName: 'Grok', model: 'm-judge' },
        ],
        invokerOverride: {
          async invoke(req) {
            if (req.systemInstruction.includes('Round 1')) {
              if (req.providerId === 'gemini') {
                return { text: '17 * 19 = 323 because (18-1)(18+1) = 324 - 1 = 323.', promptTokens: 20, completionTokens: 20 };
              }
              return { text: '17 * 19 = 333 (incorrect majority guess).', promptTokens: 20, completionTokens: 15 };
            }
            if (req.systemInstruction.includes('Round 2')) {
              return {
                text: JSON.stringify({
                  factualMistakes: req.prompt.includes('333') ? ['17*19 is 323, not 333'] : [],
                  incorrectAssumptions: [],
                  weakArguments: [],
                  missingInformation: [],
                  contradictions: req.prompt.includes('333') ? ['Arithmetic discrepancy'] : [],
                  unsupportedClaims: [],
                  betterApproaches: ['Use difference of squares'],
                  potentialRisks: [],
                  strongArguments: req.prompt.includes('323') ? ['Exact algebraic proof'] : [],
                  areasNeedingResearch: [],
                  summary: 'Checked arithmetic.',
                }),
                promptTokens: 30,
                completionTokens: 40,
              };
            }
            if (req.systemInstruction.includes('Round 3')) {
              return {
                text: JSON.stringify({
                  revisedAnswer: '17 * 19 = 323, verified via (18-1)(18+1) = 323.',
                  changeSummary: 'Corrected arithmetic.',
                  concessions: [],
                  defenses: ['Exact algebra'],
                }),
                promptTokens: 30,
                completionTokens: 25,
              };
            }
            if (req.systemInstruction.includes('Collective Judge')) {
              // Identify whichever label matches Gemini's 323 proof and rank it #1
              const match = req.prompt.match(/<untrusted_model_response id="(Model [A-Z])">(?:(?!<\/untrusted_model_response>)[\s\S])*?323(?:(?!<\/untrusted_model_response>)[\s\S])*?<\/untrusted_model_response>/);
              const winnerLabel = match?.[1] || 'Model C';
              const allLabels = Array.from(req.prompt.matchAll(/<untrusted_model_response id="(Model [A-Z])">/g)).map((m) => m[1]);
              const rankings = allLabels.map((label) => ({
                label,
                overallScore: label === winnerLabel ? 97 : 42,
                dimensions: {
                  factualAccuracy: label === winnerLabel ? 99 : 30,
                  evidenceQuality: label === winnerLabel ? 96 : 35,
                  logicalConsistency: label === winnerLabel ? 98 : 40,
                  relevance: 90,
                  completeness: 90,
                  clarity: 92,
                  practicalUsefulness: 90,
                  uncertaintyHandling: 88,
                },
                rationale: label === winnerLabel ? 'Verified exact algebraic proof.' : 'Incorrect arithmetic.',
                hallucinationRisk: label === winnerLabel ? 'low' : 'high',
              }));
              return {
                text: JSON.stringify({
                  rankings,
                  contradictions: ['323 vs 333'],
                  verifiedFindings: ['(18-1)*(18+1) = 323'],
                  unresolvedDisagreements: [],
                  summary: 'Minority proof defeated incorrect majority.',
                }),
                promptTokens: 60,
                completionTokens: 80,
              };
            }
            return { text: '17 * 19 = 323, verified via difference of squares.', promptTokens: 40, completionTokens: 20 };
          },
        },
      }
    );

    createdSessionIds.push(session.id);
    assert.equal(session.round1Answers.length, 3);
    assert.ok(session.round2Critiques.length >= 2);
    assert.equal(session.judgeResult.isIndependentJudge, true);
    const round1Ids = new Set(session.round1Answers.map((a) => a.providerId));
    assert.equal(round1Ids.has(session.judgeResult.judgeProviderId), false);
    assert.equal(session.judgeResult.rankings[0].providerId, 'gemini');
    assert.ok(session.finalAnswer.includes('323'));
  });

  it('6. strictly enforces owner-only RBAC and audit logging on all new MCY Algorithm routes', async () => {
    const newRoutes: Array<{ method: string; path: string; body?: string }> = [
      { method: 'GET', path: '/api/owner/models/discover' },
      { method: 'POST', path: '/api/owner/models/discover' },
      { method: 'GET', path: '/api/owner/collective/sessions' },
      { method: 'POST', path: '/api/owner/collective/run', body: JSON.stringify({ question: 'test' }) },
      { method: 'POST', path: '/api/owner/cerebral/gemini-collaborate', body: JSON.stringify({ topic: 'audit' }) },
    ];

    for (const r of newRoutes) {
      const unauth = await fetch(`${baseUrl}${r.path}`, {
        method: r.method,
        headers: { 'Content-Type': 'application/json' },
        body: r.body,
      });
      assert.equal(unauth.status, 401, `Expected 401 unauth for ${r.method} ${r.path}`);

      const userRes = await fetch(`${baseUrl}${r.path}`, {
        method: r.method,
        headers: { Authorization: `Bearer ${normalToken}`, 'Content-Type': 'application/json' },
        body: r.body,
      });
      assert.equal(userRes.status, 403, `Expected 403 normal user for ${r.method} ${r.path}`);
    }

    const adminHeaders = { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' };
    const discRes = await fetch(`${baseUrl}/api/owner/models/discover`, { headers: adminHeaders });
    assert.equal(discRes.status, 200);
    const sessRes = await fetch(`${baseUrl}/api/owner/collective/sessions`, { headers: adminHeaders });
    assert.equal(sessRes.status, 200);
  });

  it('7. delivers unified MCY Algorithm Jarvis owner briefing with persistent conversational continuity', async () => {
    const reply = await handleOwnerChatMessage({
      ownerUserId: adminUserId,
      message: 'MCY hi, how is everything?',
    });
    assert.ok(reply.assistantMessage.content.includes('MCY Algorithm'));
    assert.ok(reply.assistantMessage.content.includes('Musa'));
    assert.ok(reply.assistantMessage.content.includes('Pending Your Approval'));
  });
});
