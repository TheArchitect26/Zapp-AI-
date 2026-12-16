import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { db, initDatabase } from '../server/db.ts';
import { buildUnifiedIdentityPrompt } from '../server/ai/identity.ts';
import { classifyRequest } from '../server/ai/classifier.ts';
import {
  isModelHealthy,
  isProviderHealthy,
  recordProviderFailure,
  resetProviderHealth,
} from '../server/ai/health.ts';
import {
  discoverOpenRouterModels,
  isOpenRouterModelEligibleForRouting,
  markOpenRouterModelDeprecated,
  resetOpenRouterDiscoveryCache,
} from '../server/ai/providers/openrouter-discovery.ts';
import { runRoutedAIGenerate, selectRoutingPlan } from '../server/ai/router.ts';
import { OrderedVoiceStreamCoordinator, SpeechSentenceBuffer } from '../server/ai/streaming.ts';
import {
  ProviderRateLimitError,
  ProviderUnavailableError,
  type AIProviderAdapter,
  type ProviderConfig,
} from '../server/ai/types.ts';
import { getConversationHistoryWithSummary } from '../server/services/memory-service.ts';
import {
  deleteStructuredProfile,
  getStructuredProfile,
  patchStructuredProfile,
} from '../server/services/profile-service.ts';
import { analyzeInteractionProfileNow } from '../server/workers/profile-analyzer.ts';
import { listAuditLogs, recordAuditLog } from '../server/services/audit-service.ts';
import {
  IntegrationHookError,
  invokeIntegrationHook,
  upsertIntegrationHook,
} from '../server/services/integration-service.ts';
import { VoiceNotConfiguredError, VoiceSynthesisError } from '../server/services/voice-service.ts';

initDatabase();

const testUserId = `test-user-${crypto.randomUUID()}`;
const secondUserId = `test-user-2-${crypto.randomUUID()}`;
const testConvId = `test-conv-${crypto.randomUUID()}`;
const createdHookIds: string[] = [];

function createMockAdapter(
  id: AIProviderAdapter['id'],
  impl: (model: string) => Promise<string>
): AIProviderAdapter {
  return {
    id,
    supportsStreaming: true,
    checkAvailability: () => true,
    supportsModality: () => true,
    healthCheck: async (prov: ProviderConfig) => ({
      providerId: id,
      configured: Boolean(prov),
      enabled: true,
      reachable: true,
      circuitState: 'closed',
    }),
    generate: async (req) => {
      const text = await impl(req.model);
      return { fullText: text, citations: [], promptTokens: 20, completionTokens: 15, providerId: id, model: req.model };
    },
    generateStream: async (req, onChunk) => {
      const text = await impl(req.model);
      onChunk(text);
      return { fullText: text, citations: [], promptTokens: 20, completionTokens: 15 };
    },
    streamChat: async (req, onChunk) => {
      const text = await impl(req.model);
      onChunk(text);
      return { fullText: text, citations: [], promptTokens: 20, completionTokens: 15 };
    },
  };
}

describe('Zapp AI Multi-Provider Orchestration & Phase 3 Suite', () => {
  before(() => {
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO users (id, email, password_hash, full_name, role, plan_tier, preferred_language, theme_preference, memory_enabled, status, created_at)
      VALUES (?, ?, 'hash', 'Test Primary', 'user', 'pro', 'en', 'dark', 1, 'active', ?)
    `).run(testUserId, `${testUserId}@test.local`, now);

    db.prepare(`
      INSERT INTO users (id, email, password_hash, full_name, role, plan_tier, preferred_language, theme_preference, memory_enabled, status, created_at)
      VALUES (?, ?, 'hash', 'Test Secondary', 'user', 'free', 'en', 'dark', 1, 'active', ?)
    `).run(secondUserId, `${secondUserId}@test.local`, now);

    db.prepare(`
      INSERT INTO conversations (id, user_id, title, preset, research_enabled, created_at, updated_at)
      VALUES (?, ?, 'Orchestration Test Thread', 'zapp-fast', 0, ?, ?)
    `).run(testConvId, testUserId, now, now);
  });

  after(() => {
    resetOpenRouterDiscoveryCache();
    resetProviderHealth('gemini');
    resetProviderHealth('deepseek');
    resetProviderHealth('grok');
    resetProviderHealth('openrouter');
    for (const hid of createdHookIds) {
      db.prepare(`DELETE FROM integration_hooks WHERE id = ?`).run(hid);
    }
    db.prepare(`DELETE FROM integration_delivery_logs WHERE user_id IN (?, ?)`).run(testUserId, secondUserId);
    db.prepare(`DELETE FROM admin_audit_logs WHERE actor_user_id IN (?, ?)`).run(testUserId, secondUserId);
    db.prepare(`DELETE FROM routing_events WHERE user_id IN (?, ?)`).run(testUserId, secondUserId);
    db.prepare(`DELETE FROM usage_logs WHERE user_id IN (?, ?)`).run(testUserId, secondUserId);
    db.prepare(`DELETE FROM error_logs WHERE user_id IN (?, ?)`).run(testUserId, secondUserId);
    db.prepare(`DELETE FROM users WHERE id IN (?, ?)`).run(testUserId, secondUserId);
  });

  it('routes coding tasks to DeepSeek on paid tier and educational tasks to Gemini', () => {
    const mockOverrides: Partial<Record<AIProviderAdapter['id'], AIProviderAdapter>> = {
      gemini: createMockAdapter('gemini', async () => 'Gemini response'),
      deepseek: createMockAdapter('deepseek', async () => 'DeepSeek response'),
      grok: createMockAdapter('grok', async () => 'Grok response'),
      openrouter: createMockAdapter('openrouter', async () => 'OpenRouter response'),
    };

    const codingClassification = classifyRequest({
      presetId: 'zapp-reason',
      userMessage: 'Debug this TypeScript async PostgreSQL SQL query function and fix the RaceCondition bug.',
      history: [],
      systemInstruction: 'System',
      attachments: [],
      webResearchRequested: false,
    });
    assert.equal(codingClassification.taskType, 'coding');

    const codingPlan = selectRoutingPlan({
      presetId: 'zapp-reason',
      classification: codingClassification,
      planTier: 'pro',
      adapterOverrides: mockOverrides,
    });
    assert.equal(codingPlan.candidates[0]?.provider.id, 'deepseek');

    const studyClassification = classifyRequest({
      presetId: 'zapp-fast',
      userMessage: 'Explain this NQF textbook study concept on cell biology in clear steps for my exam.',
      history: [],
      systemInstruction: 'System',
      attachments: [],
      webResearchRequested: false,
    });
    assert.ok(studyClassification.signals.includes('educational-study'));

    const studyPlan = selectRoutingPlan({
      presetId: 'zapp-fast',
      classification: studyClassification,
      planTier: 'pro',
      adapterOverrides: mockOverrides,
    });
    assert.equal(studyPlan.candidates[0]?.provider.id, 'gemini');
    // Gemini primary must retain OpenRouter as immediate fallback when available
    assert.equal(studyPlan.candidates[1]?.provider.id, 'openrouter');
  });

  it('routes fast general chat to Grok on paid tier when configured and openrouter/free on free tier', () => {
    const mockOverrides: Partial<Record<AIProviderAdapter['id'], AIProviderAdapter>> = {
      gemini: createMockAdapter('gemini', async () => 'Gemini response'),
      grok: createMockAdapter('grok', async () => 'Grok response'),
      openrouter: createMockAdapter('openrouter', async () => 'OpenRouter response'),
    };

    const fastClassification = classifyRequest({
      presetId: 'zapp-fast',
      userMessage: 'Hey, what is the capital of Brazil?',
      history: [],
      systemInstruction: 'System',
      attachments: [],
      webResearchRequested: false,
    });
    assert.equal(fastClassification.taskType, 'conversational');

    const paidPlan = selectRoutingPlan({
      presetId: 'zapp-fast',
      classification: fastClassification,
      planTier: 'pro',
      adapterOverrides: mockOverrides,
    });
    assert.equal(paidPlan.candidates[0]?.provider.id, 'grok');

    const freePlan = selectRoutingPlan({
      presetId: 'zapp-fast',
      classification: fastClassification,
      planTier: 'free',
      adapterOverrides: mockOverrides,
    });
    assert.equal(freePlan.candidates[0]?.provider.id, 'openrouter');
    assert.equal(freePlan.candidates[0]?.isFreeEligible, true);
  });

  it('verifies OpenRouter live free-model pricing, deprecation cooldowns, and ALLOW_PAID_FALLBACK blocking', async () => {
    resetOpenRouterDiscoveryCache();
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            data: [
              { id: 'openrouter/free', name: 'OpenRouter Free', context_length: 128000, pricing: { prompt: '0', completion: '0' } },
              { id: 'qwen/qwen-2.5-coder:free', name: 'Qwen Coder Free', context_length: 32768, pricing: { prompt: '0', completion: '0' } },
              // Model with ":free" name whose price became non-zero MUST NOT be assumed free!
              { id: 'vendor/formerly-free:free', name: 'Formerly Free', context_length: 64000, pricing: { prompt: '0.000001', completion: '0.000002' } },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;

      const discovered = await discoverOpenRouterModels({ forceRefresh: true });
      assert.equal(discovered.freeModels.some((m) => m.id === 'qwen/qwen-2.5-coder:free'), true);
      assert.equal(discovered.freeModels.some((m) => m.id === 'vendor/formerly-free:free'), false);

      const formerlyFreeBlocked = isOpenRouterModelEligibleForRouting({
        modelId: 'vendor/formerly-free:free',
        dbPromptCost: 0,
        dbCompletionCost: 0,
        allowPaidFallback: false,
        discoveredModels: discovered.models,
      });
      assert.equal(formerlyFreeBlocked.eligible, false);
      assert.equal(formerlyFreeBlocked.verifiedFree, false);

      const formerlyFreeWithPaidAllowed = isOpenRouterModelEligibleForRouting({
        modelId: 'vendor/formerly-free:free',
        dbPromptCost: 0,
        dbCompletionCost: 0,
        allowPaidFallback: true,
        discoveredModels: discovered.models,
      });
      assert.equal(formerlyFreeWithPaidAllowed.eligible, true);
      assert.equal(formerlyFreeWithPaidAllowed.verifiedFree, false);

      markOpenRouterModelDeprecated('qwen/qwen-2.5-coder:free');
      const deprecatedCheck = isOpenRouterModelEligibleForRouting({
        modelId: 'qwen/qwen-2.5-coder:free',
        dbPromptCost: 0,
        dbCompletionCost: 0,
        allowPaidFallback: true,
        discoveredModels: discovered.models,
      });
      assert.equal(deprecatedCheck.eligible, false);
      assert.equal(deprecatedCheck.reason, 'model-deprecated-cooldown');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('automatically fails over when primary provider exhausts quota and returns error when all fail', async () => {
    resetProviderHealth('gemini');
    resetProviderHealth('openrouter');
    resetProviderHealth('groq');

    const result = await runRoutedAIGenerate({
      userId: testUserId,
      planTier: 'free',
      presetId: 'zapp-vision',
      systemInstruction: 'You are Zapp AI',
      saDomains: [],
      history: [],
      userMessage: 'Explain this diagram concisely',
      attachments: [],
      webResearchRequested: true,
      adapterOverrides: {
        gemini: createMockAdapter('gemini', async () => {
          throw new ProviderRateLimitError('gemini', 'Quota exhausted', 429, true);
        }),
        openrouter: createMockAdapter('openrouter', async () => 'Recovered cleanly via OpenRouter fallback.'),
      },
    });
    assert.equal(result.provider, 'openrouter');
    assert.match(result.fullText, /Recovered cleanly/);

    resetProviderHealth('gemini');
    resetProviderHealth('openrouter');

    await assert.rejects(
      async () =>
        runRoutedAIGenerate({
          userId: testUserId,
          planTier: 'free',
          presetId: 'zapp-fast',
          systemInstruction: 'You are Zapp AI',
          saDomains: [],
          history: [],
          userMessage: 'Test total failure behavior',
          attachments: [],
          webResearchRequested: false,
          adapterOverrides: {
            openrouter: createMockAdapter('openrouter', async () => {
              throw new ProviderUnavailableError('openrouter', 'Service unavailable', 503);
            }),
            groq: createMockAdapter('groq', async () => {
              throw new ProviderUnavailableError('groq', 'Upstream timeout', 504);
            }),
            gemini: createMockAdapter('gemini', async () => {
              throw new ProviderUnavailableError('gemini', 'Downstream outage', 503);
            }),
          },
        }),
      /unavailable|timeout|outage/i
    );
  });

  it('persists structured user profile, preserves explicit fields against weak inference, and injects unified identity', () => {
    const patched = patchStructuredProfile(testUserId, {
      knowledge_level: 'advanced',
      preferred_explanation_style: 'architecture_first',
      communication_preferences: { tone: 'direct', detail: 'concise', avoid_emojis: true },
      goals: ['Launch MCY enterprise SaaS'],
    });
    assert.equal(patched.knowledge_level, 'advanced');
    assert.equal(patched.explicit_preferences.knowledge_level, 'advanced');

    // Run post-interaction analyzer with beginner signal — explicit 'advanced' MUST remain untouched
    const analyzed = analyzeInteractionProfileNow({
      userId: testUserId,
      conversationId: testConvId,
      userMessage: 'Explain like a beginner, I am preparing for my CIPC annual returns and SARS filing.',
      assistantMessage: 'Here is a crisp checklist for CIPC and SARS.',
      presetId: 'zapp-fast',
      voiceUsed: true,
    });
    assert.equal(analyzed.profileUpdated, true);

    const afterAnalysis = getStructuredProfile(testUserId);
    assert.equal(afterAnalysis.knowledge_level, 'advanced');
    assert.equal(afterAnalysis.preferred_explanation_style, 'architecture_first');
    assert.equal(afterAnalysis.communication_preferences.voice_enabled, true);
    assert.ok(afterAnalysis.goals.length >= 1);

    const unifiedPrompt = buildUnifiedIdentityPrompt({
      userId: testUserId,
      preferredLanguage: 'en',
      userRole: 'user',
      memoryEnabled: true,
      conversationId: testConvId,
      userQuery: 'Draft a SARS reminder checklist',
      hasWebSearch: false,
      voiceMode: true,
    });
    assert.match(unifiedPrompt.systemInstruction, /Musa Connect Yield/);
    assert.match(unifiedPrompt.systemInstruction, /VOICE RESPONSE MODE/);
    assert.match(unifiedPrompt.systemInstruction, /Knowledge level: advanced/);

    const cleared = deleteStructuredProfile(testUserId);
    assert.equal(cleared.knowledge_level, 'general');
    assert.equal(Object.keys(cleared.explicit_preferences).length, 0);
  });

  it('summarizes older conversation history and isolates threads strictly per user', () => {
    const insertMsg = db.prepare(`
      INSERT INTO messages (id, conversation_id, user_id, role, content, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (let i = 0; i < 16; i++) {
      const ts = new Date(Date.now() + i * 1000).toISOString();
      insertMsg.run(
        crypto.randomUUID(),
        testConvId,
        testUserId,
        i % 2 === 0 ? 'user' : 'assistant',
        i % 2 === 0 ? `User question number ${i} about tender compliance.` : `Assistant guidance number ${i}.`,
        ts
      );
    }

    const windowed = getConversationHistoryWithSummary({
      userId: testUserId,
      conversationId: testConvId,
      recentLimit: 6,
    });
    assert.equal(windowed.recentHistory.length, 6);
    assert.ok(windowed.summary && windowed.summary.includes('User question number 0'));

    // Secondary user must never read primary user's conversation history or summary
    const isolated = getConversationHistoryWithSummary({
      userId: secondUserId,
      conversationId: testConvId,
      recentLimit: 6,
    });
    assert.equal(isolated.recentHistory.length, 0);
    assert.equal(isolated.summary, null);
  });

  it('chunks LLM tokens into speech segments, streams ordered audio chunks, degrades gracefully on TTS error, and handles cancellation', async () => {
    const splitter = new SpeechSentenceBuffer({ minClauseChars: 20, maxSegmentChars: 120 });
    const segs1 = splitter.push('Hello Thabo, welcome to Zapp AI. ```const x = 1;``` Let us review your plan today.');
    const segs2 = splitter.finish();
    const allSegs = [...segs1, ...segs2];
    assert.equal(allSegs.length, 2);
    assert.ok(!allSegs.some((s) => s.includes('const x')));

    const emittedChunks: number[] = [];
    const coordinator = new OrderedVoiceStreamCoordinator({
      synthesizeFn: async (opts) => {
        // Out-of-order async timing: chunk 0 slower than chunk 1, must STILL emit 0 then 1!
        const delay = opts.text.includes('First') ? 35 : 5;
        await new Promise((r) => setTimeout(r, delay));
        return {
          audioBuffer: Buffer.from(`AUDIO:${opts.text}`),
          mimeType: 'audio/mpeg',
          voiceId: 'voice-test',
          modelId: 'eleven_flash_v2_5',
          latencyMs: delay,
        };
      },
      onAudioChunk: (chunk) => emittedChunks.push(chunk.seq),
      onAudioError: () => assert.fail('Unexpected audio_error'),
    });

    coordinator.pushTextDelta('First sentence is long enough to trigger immediately for audio synthesis. ');
    coordinator.pushTextDelta('Second sentence is also sufficiently long for immediate queueing.');
    await coordinator.finish();
    assert.deepEqual(emittedChunks, [0, 1]);

    // Graceful degradation on unconfigured or failing ElevenLabs
    const errors: string[] = [];
    const degraded = new OrderedVoiceStreamCoordinator({
      synthesizeFn: async () => {
        throw new VoiceNotConfiguredError('Not configured');
      },
      onAudioChunk: () => assert.fail('Should not emit chunk'),
      onAudioError: (err) => errors.push(err.code),
    });
    degraded.pushTextDelta('This sentence triggers TTS once and disables further audio errors gracefully. ');
    degraded.pushTextDelta('This second sentence should be skipped once unconfigured.');
    await degraded.finish();
    assert.deepEqual(errors, ['VOICE_NOT_CONFIGURED']);

    // Cancellation halts pending chunks
    const abortController = new AbortController();
    const cancelledChunks: number[] = [];
    const cancelCoord = new OrderedVoiceStreamCoordinator({
      signal: abortController.signal,
      synthesizeFn: async (opts) => {
        if (opts.signal?.aborted) throw new VoiceSynthesisError('Cancelled', 499);
        return {
          audioBuffer: Buffer.from('ok'),
          mimeType: 'audio/mpeg',
          voiceId: 'v',
          modelId: 'm',
          latencyMs: 1,
        };
      },
      onAudioChunk: (c) => cancelledChunks.push(c.seq),
      onAudioError: () => {},
    });
    abortController.abort();
    cancelCoord.pushTextDelta('Should never synthesize after client abort signal fires cleanly.');
    await cancelCoord.finish();
    assert.equal(cancelledChunks.length, 0);
  });

  it('enforces Phase 3 SSRF protection, POPIA consent, RBAC, data minimisation, HMAC signing, and audit logs', async () => {
    // SSRF blocking
    assert.throws(() =>
      upsertIntegrationHook({
        hook_key: 'bad_ssrf_hook',
        name: 'Bad SSRF Hook',
        target_url: 'http://169.254.169.254/latest/meta-data',
      })
    );

    const hook = upsertIntegrationHook({
      hook_key: `test_cipc_${Date.now().toString(36)}`,
      name: 'Test CIPC Hook',
      target_url: 'https://hooks.mcy.example.co.za/cipc',
      env_secret_name: 'TEST_HOOK_SECRET_KEY',
      signing_secret_env: 'TEST_HOOK_SIGN_SECRET',
      allowed_roles: ['admin'],
      requires_consent: true,
      is_enabled: true,
    });
    createdHookIds.push(hook.id);

    // RBAC denial for regular user on admin-only hook
    await assert.rejects(
      async () =>
        invokeIntegrationHook({
          hookKey: hook.hook_key,
          actor: { id: testUserId, email: 'user@test.local', role: 'user' },
          consentGranted: true,
          payload: { registration_number: '2024/123456/07' },
        }),
      (err: unknown) => err instanceof IntegrationHookError && err.statusCode === 403
    );

    // POPIA consent denial even for admin when consentGranted is false
    await assert.rejects(
      async () =>
        invokeIntegrationHook({
          hookKey: hook.hook_key,
          actor: { id: testUserId, email: 'admin@test.local', role: 'admin' },
          consentGranted: false,
          payload: { registration_number: '2024/123456/07' },
        }),
      (err: unknown) => err instanceof IntegrationHookError && err.code === 'CONSENT_REQUIRED'
    );

    // Enable user role + invoke with mocked fetch + verify HMAC signature & PII minimisation
    upsertIntegrationHook({
      id: hook.id,
      hook_key: hook.hook_key,
      name: hook.name,
      target_url: hook.target_url,
      allowed_roles: ['admin', 'user'],
      requires_consent: true,
      is_enabled: true,
    });

    process.env.TEST_HOOK_SECRET_KEY = 'secret-hook-token-123';
    process.env.TEST_HOOK_SIGN_SECRET = 'signing-secret-xyz';
    const originalFetch = globalThis.fetch;
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> = {};

    try {
      globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
        capturedHeaders = (init?.headers || {}) as Record<string, string>;
        capturedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        return new Response(JSON.stringify({ status: 'In Business', enterpriseNumber: '2024/123456/07' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      const invokeResult = await invokeIntegrationHook({
        hookKey: hook.hook_key,
        actor: { id: testUserId, email: 'user@test.local', role: 'user' },
        consentGranted: true,
        payload: {
          registration_number: '2024/123456/07',
          id_number: '9001015009087',
          password: 'should-be-stripped',
        },
      });

      assert.equal(invokeResult.ok, true);
      assert.equal(capturedHeaders.Authorization, 'Bearer secret-hook-token-123');
      assert.ok(capturedHeaders['X-Zapp-Signature']?.startsWith('sha256='));
      const sentData = (capturedBody.data || {}) as Record<string, unknown>;
      assert.equal(sentData.id_number, undefined);
      assert.equal(sentData.password, undefined);

      // Verify audit logs captured denial & invocation cleanly, and redact secrets
      recordAuditLog({
        actorUserId: testUserId,
        actorEmail: 'user@test.local',
        actorRole: 'admin',
        action: 'test.secret.redaction',
        resourceType: 'system',
        details: { api_key: 'super-secret-value', safeField: 'visible' },
      });

      const audit = listAuditLogs({ actorUserId: testUserId, limit: 10 });
      assert.ok(audit.total >= 2);
      const redactionLog = audit.logs.find((l) => l.action === 'test.secret.redaction');
      assert.equal(redactionLog?.details?.api_key, '[REDACTED]');
      assert.equal(redactionLog?.details?.safeField, 'visible');
    } finally {
      globalThis.fetch = originalFetch;
      delete process.env.TEST_HOOK_SECRET_KEY;
      delete process.env.TEST_HOOK_SIGN_SECRET;
    }

    // Ensure recordProviderFailure doesn't bleed across tests
    recordProviderFailure('grok', 'test cleanup', false);
    resetProviderHealth('grok');
  });

  it('allows admin role full preset access while enforcing free-tier gates, sanitizes visual exports, and preserves tool catalog', async () => {
    const { estimateRequestCredits, getPlanById } = await import('../server/billing/config.ts');
    const { buildCsvBuffer } = await import('../server/export.ts');
    const { ZAPP_TOOLS } = await import('../shared/tools.ts');

    const freePlan = getPlanById('free');
    const classification = classifyRequest({
      presetId: 'zapp-research',
      userMessage: 'Check tender rules',
      history: [],
      systemInstruction: 'System',
      attachments: [],
      webResearchRequested: true,
    });

    const regularCheck = estimateRequestCredits({
      plan: freePlan,
      presetId: 'zapp-research',
      classification,
      promptText: 'Check tender rules',
      attachmentCount: 0,
      totalDocChars: 0,
      hasVisionAttachment: false,
      hasBinaryDocument: false,
      isAdmin: false,
    });
    assert.ok(regularCheck.blockedByPlanReason);

    const adminCheck = estimateRequestCredits({
      plan: freePlan,
      presetId: 'zapp-research',
      classification,
      promptText: 'Check tender rules',
      attachmentCount: 0,
      totalDocChars: 0,
      hasVisionAttachment: false,
      hasBinaryDocument: false,
      isAdmin: true,
    });
    assert.equal(adminCheck.blockedByPlanReason, undefined);

    const csv = buildCsvBuffer({
      format: 'csv',
      sourceType: 'message',
      title: 'Budget',
      markdownContent:
        'Summary line\n\n```zapp-visual\n{"kind":"metrics","title":"Key Figures","items":[{"label":"VAT","value":"15%"}]}\n```\n\n```zapp-actions\n["Next"]\n```',
    }).toString('utf8');
    assert.ok(csv.includes('Key Figures'));
    assert.ok(!csv.includes('zapp-actions'));
    assert.ok(!csv.includes('{"kind"'));

    for (const requiredId of [
      'work-agent',
      'daily-companion',
      'ai-writer',
      'research-assistant',
      'study-coach',
      'tender-compliance',
      'financial-modeller',
      'document-analyst',
      'business-plan-builder',
      'cv-builder',
      'data-analyst',
      'coding-assistant',
    ]) {
      assert.ok(ZAPP_TOOLS.some((t) => t.id === requiredId), `Missing tool ${requiredId}`);
    }
  });

  it('trips provider circuit immediately on 402 insufficient balance without retrying sibling models on that provider', async () => {
    resetProviderHealth('deepseek');
    resetProviderHealth('gemini');
    resetProviderHealth('openrouter');
    resetProviderHealth('grok');

    const deepSeekAttemptedModels: string[] = [];
    const overrides: Partial<Record<AIProviderAdapter['id'], AIProviderAdapter>> = {
      deepseek: createMockAdapter('deepseek', async (model) => {
        deepSeekAttemptedModels.push(model);
        throw new ProviderRateLimitError('deepseek', 'DeepSeek HTTP 402: Insufficient Balance', 402, true);
      }),
      gemini: createMockAdapter('gemini', async () => 'Gemini fallback succeeded.'),
      openrouter: createMockAdapter('openrouter', async () => 'OpenRouter fallback succeeded.'),
      grok: createMockAdapter('grok', async () => 'Grok fallback succeeded.'),
    };

    try {
      const result = await runRoutedAIGenerate({
        userId: testUserId,
        planTier: 'pro',
        presetId: 'zapp-reason',
        systemInstruction: 'You are Zapp AI',
        saDomains: [],
        history: [],
        userMessage: 'Debug this complex TypeScript async PostgreSQL SQL transaction deadlock.',
        attachments: [],
        webResearchRequested: false,
        adapterOverrides: overrides,
      });

      assert.notEqual(result.provider, 'deepseek');
      assert.equal(deepSeekAttemptedModels.length, 1);
      assert.equal(isProviderHealthy('deepseek'), false);

      const nextClassification = classifyRequest({
        presetId: 'zapp-reason',
        userMessage: 'Write another TypeScript async PostgreSQL SQL migration.',
        history: [],
        systemInstruction: 'System',
        attachments: [],
        webResearchRequested: false,
      });
      const nextPlan = selectRoutingPlan({
        presetId: 'zapp-reason',
        classification: nextClassification,
        planTier: 'pro',
        adapterOverrides: overrides,
      });
      assert.equal(
        nextPlan.candidates.some((c) => c.provider.id === 'deepseek'),
        false
      );
    } finally {
      resetProviderHealth('deepseek');
      resetProviderHealth('gemini');
      resetProviderHealth('openrouter');
      resetProviderHealth('grok');
    }
  });

  it('sidelines 404 missing models on non-OpenRouter providers via model cooldown while failing over cleanly', async () => {
    resetProviderHealth('groq');
    resetProviderHealth('openrouter');
    resetProviderHealth('gemini');

    const groqAttemptedModels: string[] = [];
    const overrides: Partial<Record<AIProviderAdapter['id'], AIProviderAdapter>> = {
      groq: createMockAdapter('groq', async (model) => {
        groqAttemptedModels.push(model);
        throw new ProviderUnavailableError(
          'groq',
          `groq HTTP 404: The model '${model}' does not exist or you do not have access to it.`,
          404
        );
      }),
      gemini: createMockAdapter('gemini', async () => 'Gemini failover succeeded.'),
    };

    try {
      const classification = classifyRequest({
        presetId: 'zapp-fast',
        userMessage: 'Give me a concise checklist for daily standup notes.',
        history: [],
        systemInstruction: 'System',
        attachments: [],
        webResearchRequested: false,
      });
      const initialPlan = selectRoutingPlan({
        presetId: 'zapp-fast',
        classification,
        planTier: 'free',
        adapterOverrides: overrides,
      });
      const groqCandidate = initialPlan.candidates.find((c) => c.provider.id === 'groq');
      assert.ok(groqCandidate, 'Expected groq candidate in free-tier zapp-fast plan');

      const result = await runRoutedAIGenerate({
        userId: testUserId,
        planTier: 'free',
        presetId: 'zapp-fast',
        preferredProvider: 'groq',
        preferredModel: groqCandidate.capability.model_id,
        systemInstruction: 'You are Zapp AI',
        saDomains: [],
        history: [],
        userMessage: 'Give me a concise checklist for daily standup notes.',
        attachments: [],
        webResearchRequested: false,
        adapterOverrides: overrides,
      });

      assert.equal(result.provider, 'gemini');
      assert.ok(groqAttemptedModels.includes(groqCandidate.capability.model_id));
      assert.equal(isModelHealthy('groq', groqCandidate.capability.model_id), false);

      const subsequentPlan = selectRoutingPlan({
        presetId: 'zapp-fast',
        classification,
        planTier: 'free',
        adapterOverrides: overrides,
      });
      assert.equal(
        subsequentPlan.candidates.some(
          (c) => c.provider.id === 'groq' && c.capability.model_id === groqCandidate.capability.model_id
        ),
        false
      );
    } finally {
      resetProviderHealth('groq');
      resetProviderHealth('openrouter');
      resetProviderHealth('gemini');
    }
  });

  it('grounds web search turns via live server web search when native search grounding is unavailable or unsupported', async () => {
    resetProviderHealth('openrouter');
    resetProviderHealth('gemini');
    let capturedInstruction = '';

    const openRouterMock: AIProviderAdapter = {
      ...createMockAdapter('openrouter', async () => 'SARB repo rate is 7% according to South African Government News Agency.'),
      generateStream: async (req, onChunk) => {
        capturedInstruction = req.systemInstruction;
        const text = 'SARB repo rate is 7% according to South African Government News Agency.';
        onChunk(text);
        return { fullText: text, citations: [], promptTokens: 40, completionTokens: 20 };
      },
    };

    try {
      const result = await runRoutedAIGenerate({
        userId: testUserId,
        planTier: 'free',
        presetId: 'zapp-fast',
        preferredProvider: 'openrouter',
        systemInstruction: 'You are Zapp AI.',
        saDomains: [],
        history: [],
        userMessage: 'What is the latest South African repo rate?',
        attachments: [],
        webResearchRequested: true,
        adapterOverrides: {
          openrouter: openRouterMock,
        },
        webSearchFn: async () => ({
          executed: true,
          query: 'latest South African repo rate',
          contextBlock: '--- LIVE WEB SEARCH RESULTS ---\n[1] SARB holds repo rate at 7% (SAnews)\nURL: https://www.sanews.gov.za/repo-rate',
          citations: [
            {
              title: 'SARB holds repo rate at 7%',
              url: 'https://www.sanews.gov.za/repo-rate',
              sourceName: 'sanews.gov.za',
              accessedAt: new Date().toISOString(),
              isOfficialSa: true,
            },
          ],
          providersUsed: ['google-news-za'],
        }),
      });

      assert.equal(result.searchExecuted, true);
      assert.equal(result.knowledgeMode, 'live_data');
      assert.equal(result.citations.length, 1);
      assert.equal(result.citations[0]?.url, 'https://www.sanews.gov.za/repo-rate');
      assert.match(capturedInstruction, /LIVE WEB SEARCH RESULTS/);
    } finally {
      resetProviderHealth('openrouter');
      resetProviderHealth('gemini');
    }
  });

  it('allows administrators to allocate top-up and monthly credits to users cleanly with ledger tracking', async () => {
    const { applyAdminCreditAdjustment, getUserCreditSummary } = await import('../server/billing/wallet.ts');
    const before = getUserCreditSummary(secondUserId);

    const afterTopup = applyAdminCreditAdjustment({
      userId: secondUserId,
      transactionType: 'admin_adjustment',
      bucket: 'topup',
      amount: 500,
      reason: 'Administrator credit allocation test',
      adminId: testUserId,
    });
    assert.equal(afterTopup.topupRemaining, before.topupRemaining + 500);
    assert.equal(afterTopup.totalRemaining, before.totalRemaining + 500);

    const afterMonthly = applyAdminCreditAdjustment({
      userId: secondUserId,
      transactionType: 'promo_credit',
      bucket: 'monthly',
      amount: 250,
      reason: 'Bonus monthly allowance test',
      adminId: testUserId,
    });
    assert.equal(afterMonthly.monthlyRemaining, before.monthlyRemaining + 250);
    assert.equal(afterMonthly.totalRemaining, before.totalRemaining + 750);

    // Prevent negative over-deduction
    assert.throws(() =>
      applyAdminCreditAdjustment({
        userId: secondUserId,
        transactionType: 'admin_adjustment',
        bucket: 'topup',
        amount: -999999,
        reason: 'Invalid over-deduction test',
        adminId: testUserId,
      })
    );

    // Concurrent multi-process SQLite contention test (ensures immediate() + retry prevents SQLITE_BUSY_SNAPSHOT)
    const { spawn } = await import('node:child_process');
    const { dbPath } = await import('../server/db.ts');
    const lockScript = `
      const Database = require('better-sqlite3');
      const conn = new Database(${JSON.stringify(dbPath)}, { timeout: 10000 });
      conn.exec('BEGIN IMMEDIATE;');
      console.log('WALLET_LOCKED');
      setTimeout(() => {
        conn.exec('COMMIT;');
        conn.close();
        process.exit(0);
      }, 120);
    `;
    await new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, ['-e', lockScript], { stdio: ['ignore', 'pipe', 'pipe'] });
      let stderrOut = '';
      let triggered = false;
      child.stderr.on('data', (d) => {
        stderrOut += String(d);
      });
      child.stdout.on('data', (d) => {
        if (!triggered && String(d).includes('WALLET_LOCKED')) {
          triggered = true;
          try {
            const underLock = applyAdminCreditAdjustment({
              userId: secondUserId,
              transactionType: 'admin_adjustment',
              bucket: 'topup',
              amount: 50,
              reason: 'Concurrent contention resilience check',
              adminId: testUserId,
            });
            assert.equal(underLock.topupRemaining, before.topupRemaining + 550);
          } catch (err) {
            reject(err);
          }
        }
      });
      child.on('exit', (code) => {
        if (code !== 0) reject(new Error(`Wallet lock script exited ${code}: ${stderrOut}`));
        else if (!triggered) reject(new Error('Wallet lock script did not emit WALLET_LOCKED'));
        else resolve();
      });
    });
  });
});
