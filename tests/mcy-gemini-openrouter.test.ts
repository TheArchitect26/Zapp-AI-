import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';
import { db, initDatabase } from '../server/db.ts';
import { createSession } from '../server/auth.ts';
import { createOwnerRouter } from '../server/routes/owner.ts';
import { CEREBRAL_IDENTITY, buildCerebralSystemPrompt } from '../server/cerebral/identity.ts';
import { CENTRAL_ALGORITHM_ID } from '../server/intelligence/central-algorithm.ts';
import {
  getPartnerEcosystemStatus,
  inspectCodeForPartner,
  reviewProposalWithPartners,
  runJointArchitectureAudit,
  runPrimaryPartnerCollaboration,
} from '../server/intelligence/partners.ts';
import {
  DEPRECATED_GEMINI_MODELS,
  discoverModelsForProvider,
  rankOpenRouterCandidatesForTier,
  resetModelDiscoveryCache,
  selectBestGeminiModel,
} from '../server/ai/model-discovery.ts';
import { runCollectiveIntelligence } from '../server/collective/engine.ts';
import { handleOwnerChatMessage } from '../server/intelligence/owner-assistant.ts';
import {
  decideCerebralImprovement,
  proposeCerebralImprovement,
  rollbackCerebralImprovement,
  testImprovementInIsolation,
} from '../server/cerebral/lifecycle.ts';
import type { DiscoveredModelEntry } from '../shared/mcy.ts';

describe('MCY Algorithm — Unified Gemini & OpenRouter Primary Partners (15 Acceptance Criteria)', () => {
  const normalUserId = `mcy-p-user-${crypto.randomUUID().slice(0, 8)}`;
  const adminUserId = `mcy-p-admin-${crypto.randomUUID().slice(0, 8)}`;
  const marker = `mcy-p-${crypto.randomUUID().slice(0, 8)}`;

  let normalToken = '';
  let adminToken = '';
  let server: http.Server;
  let baseUrl = '';

  const createdSessionIds: string[] = [];
  const createdImprovementIds: string[] = [];
  const origGeminiKey = process.env.GEMINI_API_KEY;
  const origOpenRouterKey = process.env.OPENROUTER_API_KEY;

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
    if (origOpenRouterKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = origOpenRouterKey;

    await new Promise<void>((resolve) => server.close(() => resolve()));

    for (const sid of createdSessionIds) {
      db.prepare(`DELETE FROM zci_sessions WHERE id = ?`).run(sid);
    }
    for (const iid of createdImprovementIds) {
      db.prepare(`DELETE FROM cerebral_improvements WHERE id = ?`).run(iid);
    }
    db.prepare(`DELETE FROM zapp_owner_messages WHERE owner_user_id IN (?, ?)`).run(normalUserId, adminUserId);
    db.prepare(`DELETE FROM zapp_decision_logs WHERE user_id IN (?, ?)`).run(normalUserId, adminUserId);
    db.prepare(`DELETE FROM cerebral_memory WHERE title LIKE ? OR content LIKE ?`).run(`%${marker}%`, `%${marker}%`);
    db.prepare(`DELETE FROM zapp_audit_reports WHERE triggered_by IN (?, ?)`).run(normalUserId, adminUserId);
    db.prepare(`DELETE FROM admin_audit_logs WHERE actor_user_id IN (?, ?)`).run(normalUserId, adminUserId);
    db.prepare(`DELETE FROM sessions WHERE user_id IN (?, ?)`).run(normalUserId, adminUserId);
    db.prepare(`DELETE FROM users WHERE id IN (?, ?)`).run(normalUserId, adminUserId);
  });

  it('1. Gemini and OpenRouter are configured as MCY Algorithm primary intelligence partners', async () => {
    const status = await getPartnerEcosystemStatus();
    const primaryIds = status.primaryPartners.map((p) => p.providerId);
    assert.deepEqual(primaryIds, ['gemini', 'openrouter']);
    assert.equal(status.algorithmName, 'MCY Algorithm');
    assert.equal(status.creator, 'Musa');
    assert.equal(status.centralAlgorithmId, 'zapp-central-v1');
    assert.equal(status.improvementLifecycle.length, 11);
    assert.equal(status.collectiveRounds.length, 7);
  });

  it('2. Both Gemini and OpenRouter can inspect authorized source code while blocking secrets and traversal', () => {
    const gemRead = inspectCodeForPartner('gemini', 'server/intelligence/central-algorithm.ts', {
      userId: adminUserId,
      email: `${adminUserId}@test.local`,
      role: 'admin',
    });
    assert.equal(gemRead.partner, 'gemini');
    assert.ok(gemRead.file.content.includes('CENTRAL_ALGORITHM_ID'));

    const orRead = inspectCodeForPartner('openrouter', 'server/ai/model-discovery.ts', {
      userId: adminUserId,
      email: `${adminUserId}@test.local`,
      role: 'admin',
    });
    assert.equal(orRead.partner, 'openrouter');
    assert.ok(orRead.file.content.includes('DEPRECATED_GEMINI_MODELS'));
    assert.ok(orRead.file.lineCount > 0);

    assert.throws(() => inspectCodeForPartner('gemini', '.env'));
    assert.throws(() => inspectCodeForPartner('openrouter', '../../etc/passwd'));
    assert.throws(() => inspectCodeForPartner('gemini', 'data/zapp.db'));

    const auditLogs = db
      .prepare(`SELECT action FROM admin_audit_logs WHERE actor_user_id = ? AND action = 'mcy.partner.code_read'`)
      .all(adminUserId);
    assert.ok(auditLogs.length >= 2);
  });

  it('3. Both Gemini and OpenRouter communicate with the Central MCY Algorithm', async () => {
    const statusRes = await fetch(`${baseUrl}/api/owner/partners/status`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(statusRes.status, 200);
    const body = (await statusRes.json()) as { centralAlgorithmId: string; primaryPartners: Array<{ providerId: string }> };
    assert.equal(body.centralAlgorithmId, CENTRAL_ALGORITHM_ID);
    assert.deepEqual(
      body.primaryPartners.map((p) => p.providerId),
      ['gemini', 'openrouter']
    );
  });

  it('4. Gemini and OpenRouter collaborate on technical improvements with independent investigation and cross-challenge', async () => {
    let gemCalls = 0;
    let orCalls = 0;
    const result = await runPrimaryPartnerCollaboration({
      topic: `Improve routing resilience ${marker}`,
      taskTier: 'deep_reasoning',
      targetFiles: ['server/intelligence/central-algorithm.ts'],
      geminiInvoker: async () => {
        gemCalls += 1;
        return gemCalls === 1
          ? '- Add per-provider circuit-breaker jitter to avoid synchronized retries.\n- Track cooldown hits in owner telemetry.'
          : '- Peer critique: OpenRouter overlooks SQLite WAL lock contention under burst load.';
      },
      openRouterInvoker: async () => {
        orCalls += 1;
        return orCalls === 1
          ? '- Enforce value-weighted model selection so high-cost models do not starve budgets.\n- Cache live discovery metadata safely.'
          : '- Peer critique: Gemini should also verify fallback latency ceilings before failover.';
      },
    });
    assert.equal(gemCalls, 2);
    assert.equal(orCalls, 2);
    assert.equal(result.gemini.isLiveApi, true);
    assert.equal(result.openrouter.isLiveApi, true);
    assert.equal(result.requiresHumanApproval, true);
    assert.ok(result.filesInspected.includes('server/intelligence/central-algorithm.ts'));
    assert.ok(result.synthesizedRecommendations.length >= 2);
    assert.equal(result.honestyNotice, null);
  });

  it('5. Both partners independently audit the architecture and persist audit trail', async () => {
    const report = await runJointArchitectureAudit(
      { userId: adminUserId, email: `${adminUserId}@test.local`, role: 'admin' },
      {
        focus: `Full architecture audit ${marker}`,
        geminiInvoker: async () => '- Audit finding: verify owner rate limits on all heavy discovery routes.',
        openRouterInvoker: async () => '- Audit finding: ensure provider cooldowns reset cleanly after recovery.',
      }
    );
    assert.equal(report.centralAlgorithmId, 'zapp-central-v1');
    assert.ok(report.totalAuthorizedFiles > 0);
    assert.equal(typeof report.algorithmAuditScore, 'number');
    assert.equal(report.collaboration.gemini.isLiveApi, true);
    assert.equal(report.collaboration.openrouter.isLiveApi, true);
  });

  it('6. Both partners challenge and review improvement proposals without self-approving', async () => {
    const proposal = proposeCerebralImprovement({
      title: `Proposal for partner review ${marker}`,
      category: 'routing',
      rootCause: 'Verify dual-partner advisory review.',
      targetFiles: ['server/ai/model-discovery.ts'],
      proposedBy: 'owner',
      actorUserId: adminUserId,
      actorEmail: `${adminUserId}@test.local`,
    });
    createdImprovementIds.push(proposal.id);

    const review = await reviewProposalWithPartners(
      proposal.id,
      { userId: adminUserId, email: `${adminUserId}@test.local`, role: 'admin' },
      {
        geminiInvoker: async () => '- Review: logic is sound; confirm fallback model when discovery fails.',
        openRouterInvoker: async () => '- Review: check latency overhead and cost ceiling on fast tier.',
      }
    );
    assert.equal(review.approvedByPartner, false);
    assert.equal(review.requiresMusaApproval, true);
    assert.equal(review.recommendedAction, 'ready_for_musa_review');
  });

  it('7. Other connected providers participate in collective intelligence alongside Gemini and OpenRouter', async () => {
    const session = await runCollectiveIntelligence(
      {
        userId: adminUserId,
        question: `Compare distributed caching trade-offs ${marker}`,
        mode: 'balanced',
      },
      {
        skipHealthRecord: true,
        providerPoolOverride: [
          { providerId: 'gemini', displayName: 'Google Gemini', model: 'gemini-4-neon', priority: 1 },
          { providerId: 'openrouter', displayName: 'OpenRouter', model: 'openrouter/free', priority: 2 },
          { providerId: 'openai', displayName: 'OpenAI', model: 'gpt-4o', priority: 3 },
          { providerId: 'deepseek', displayName: 'DeepSeek', model: 'deepseek-reasoner', priority: 4 },
          { providerId: 'cerebral', displayName: 'Cerebral AI', model: 'llama-3.3-70b', priority: 5 },
        ],
        invokerOverride: {
          async invoke(req) {
            if (req.systemInstruction.includes('Collective Judge')) {
              return {
                text: JSON.stringify({
                  rankings: [
                    { label: 'Model A', overallScore: 91, rationale: 'Best grounded evidence.' },
                    { label: 'Model B', overallScore: 84, rationale: 'Solid analysis.' },
                    { label: 'Model C', overallScore: 79, rationale: 'Missing edge cases.' },
                  ],
                  contradictions: [],
                  verifiedFindings: [],
                  unresolvedDisagreements: [],
                  summary: 'Evidence-weighted decision completed.',
                }),
                promptTokens: 40,
                completionTokens: 40,
              };
            }
            if (req.systemInstruction.includes('peer reviewer')) {
              return {
                text: JSON.stringify({
                  factualMistakes: [],
                  incorrectAssumptions: [],
                  weakArguments: [],
                  missingInformation: ['Mention cache stampede mitigation.'],
                  contradictions: [],
                  unsupportedClaims: [],
                  betterApproaches: [],
                  potentialRisks: [],
                  strongArguments: ['Clear trade-off breakdown.'],
                  areasNeedingResearch: [],
                  summary: 'Constructive critique.',
                }),
                promptTokens: 30,
                completionTokens: 30,
              };
            }
            return {
              text: `${req.displayName}: Use bounded TTL + request coalescing to avoid cache stampede.`,
              promptTokens: 25,
              completionTokens: 30,
            };
          },
        },
      }
    );
    createdSessionIds.push(session.id);
    assert.ok(session.participatingProviders.length >= 2);
    assert.ok(session.judgeResult.judgeProviderId);
  });

  it('8. Cohere works as a normal provider in discovery and ecosystem status', async () => {
    const status = await getPartnerEcosystemStatus();
    const cohere = status.additionalProviders.find((p) => p.providerId === 'cohere');
    assert.ok(cohere, 'Cohere must remain in additionalProviders');
    assert.equal(status.cohereRole, 'additional_provider');
    assert.ok(cohere!.capabilities.includes('retrieval'));
    assert.ok(cohere!.capabilities.includes('embeddings'));
    assert.ok(cohere!.capabilities.includes('reranking'));
    assert.ok(cohere!.capabilities.includes('reasoning'));

    const cohereDisc = await discoverModelsForProvider('cohere', { forceRefresh: true });
    assert.equal(cohereDisc.providerId, 'cohere');
  });

  it('9. Cerebral AI is no longer the exclusive improvement architect while keeping existing endpoints working', async () => {
    const status = await getPartnerEcosystemStatus();
    assert.equal(status.cerebralRole, 'additional_provider');
    assert.equal(status.cerebralIsExclusiveArchitect, false);
    assert.ok(CEREBRAL_IDENTITY.role.toLowerCase().includes('additional'));
    const sysPrompt = buildCerebralSystemPrompt('Health: OK');
    assert.ok(sysPrompt.includes('Gemini'));
    assert.ok(sysPrompt.includes('OpenRouter'));
    assert.ok(sysPrompt.toLowerCase().includes('no longer the exclusive'));

    const cerRes = await fetch(`${baseUrl}/api/owner/cerebral/overview`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(cerRes.status, 200);
  });

  it('10. Central MCY Algorithm retains final decision authority and blocks AI self-approval', () => {
    assert.equal(CENTRAL_ALGORITHM_ID, 'zapp-central-v1');
    const prop = proposeCerebralImprovement({
      title: `No self approval gate ${marker}`,
      category: 'security',
      rootCause: 'Verify no AI/provider can self-approve.',
      proposedBy: 'cerebral',
      actorUserId: adminUserId,
      actorEmail: `${adminUserId}@test.local`,
    });
    createdImprovementIds.push(prop.id);

    assert.throws(
      () =>
        decideCerebralImprovement(
          prop.id,
          { id: 'gemini-partner', email: 'gemini@system', role: 'system', type: 'ai' },
          'approved',
          'Attempted self-approval'
        ),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 403
    );
  });

  it('11. Unified Jarvis communication names MCY Algorithm, Musa, Gemini, and OpenRouter', async () => {
    let seenSystem = '';
    const reply = await handleOwnerChatMessage({
      ownerUserId: adminUserId,
      message: `Hey MCY, quick status update ${marker}`,
      llmOverride: async (system) => {
        seenSystem = system;
        return {
          text: 'All clear, Musa. Gemini and OpenRouter are standing by as my primary partners.',
          provider: 'gemini',
          model: 'gemini-4-neon',
        };
      },
    });
    assert.ok(seenSystem.includes('MCY Algorithm'));
    assert.ok(seenSystem.includes('Gemini'));
    assert.ok(seenSystem.includes('OpenRouter'));
    assert.ok(reply.assistantMessage.content.includes('Musa'));
  });

  it('12. Dynamic discovery excludes deprecated Gemini models and OpenRouter avoids blindly picking max price', async () => {
    process.env.GEMINI_API_KEY = 'test-fake-gemini-key-value-12345';
    const mockFetch = async () =>
      new Response(
        JSON.stringify({
          models: [
            { name: 'models/gemini-1.5-pro', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.0-flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-4-carbon', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-4-neon', supportedGenerationMethods: ['generateContent'] },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    resetModelDiscoveryCache();
    const picked = await selectBestGeminiModel('deep_reasoning', { forceRefresh: true, fetchFn: mockFetch as never });
    assert.equal(picked.modelId, 'gemini-4-carbon');
    assert.equal(DEPRECATED_GEMINI_MODELS.has(picked.modelId), false);

    const nowIso = new Date().toISOString();
    const base: Omit<DiscoveredModelEntry, 'modelId' | 'displayName' | 'inputCostPer1mUsd' | 'outputCostPer1mUsd' | 'contextWindow'> = {
      providerId: 'openrouter',
      capabilityTier: 'coding',
      supportsVision: false,
      supportsAudioVideo: false,
      supportsCoding: true,
      supportsReasoning: true,
      deprecated: false,
      available: true,
      unavailableReason: null,
      source: 'live_api',
      lastDiscoveredAt: nowIso,
    };
    const ranked = rankOpenRouterCandidatesForTier(
      [
        { ...base, modelId: 'ultra/expensive-100usd', displayName: 'Ultra Expensive', contextWindow: 128000, inputCostPer1mUsd: 40, outputCostPer1mUsd: 60 },
        { ...base, modelId: 'balanced/high-value', displayName: 'High Value', contextWindow: 128000, inputCostPer1mUsd: 1.5, outputCostPer1mUsd: 3.0 },
      ],
      'coding'
    );
    assert.equal(ranked[0].modelId, 'balanced/high-value');
  });

  it('13. Isolated sandbox testing and rollback work cleanly with memory tracking', async () => {
    const prop = proposeCerebralImprovement({
      title: `Sandbox rollback check ${marker}`,
      category: 'reliability',
      rootCause: 'Verify isolated test and rollback safety.',
      proposedBy: 'owner',
      actorUserId: adminUserId,
      actorEmail: `${adminUserId}@test.local`,
    });
    createdImprovementIds.push(prop.id);

    const tested = await testImprovementInIsolation(prop.id, {
      actorUserId: adminUserId,
      actorEmail: `${adminUserId}@test.local`,
    });
    assert.equal(tested.status, 'tested');

    const rolledBack = rollbackCerebralImprovement(
      prop.id,
      { id: adminUserId, email: `${adminUserId}@test.local`, role: 'admin', type: 'human_admin' },
      'Verified rollback safety'
    );
    assert.equal(rolledBack.status, 'rolled_back');
  });

  it('14. Owner-only RBAC is strictly enforced across all /api/owner/partners/* endpoints', async () => {
    const unauth = await fetch(`${baseUrl}/api/owner/partners/status`);
    assert.equal(unauth.status, 401);

    const userStatus = await fetch(`${baseUrl}/api/owner/partners/status`, {
      headers: { Authorization: `Bearer ${normalToken}` },
    });
    assert.equal(userStatus.status, 403);

    const userCollab = await fetch(`${baseUrl}/api/owner/partners/collaborate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${normalToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic: 'blocked' }),
    });
    assert.equal(userCollab.status, 403);

    const userCode = await fetch(`${baseUrl}/api/owner/partners/code/read?partner=gemini&path=server/db.ts`, {
      headers: { Authorization: `Bearer ${normalToken}` },
    });
    assert.equal(userCode.status, 403);
  });

  it('15. Missing API keys degrade honestly without fabricating live partner outputs', async () => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    const res = await runPrimaryPartnerCollaboration({
      topic: `Honest fallback check ${marker}`,
      includeCodeContext: true,
    });
    assert.equal(res.gemini.isLiveApi, false);
    assert.equal(res.openrouter.isLiveApi, false);
    assert.ok(res.honestyNotice && res.honestyNotice.includes('nothing was fabricated'));
    assert.ok(res.gemini.modelUsed.includes('grounded-snapshot'));
    assert.ok(res.openrouter.modelUsed.includes('grounded-snapshot'));
  });
});
