import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { db, initDatabase } from '../server/db.ts';
import { classifyAdaptiveIntent } from '../server/intelligence/adaptive-router.ts';
import { executeCentralZappAlgorithm } from '../server/intelligence/central-algorithm.ts';
import { getAdaptivePromptContext, learnFromInteraction } from '../server/memory-engine.ts';
import { resetModelDiscoveryCache, selectBestGeminiModel } from '../server/ai/model-discovery.ts';
import { planKnowledgeRetrieval } from '../server/knowledge/index.ts';

describe('Central Algorithm Intelligence Upgrades & Regression Suite', () => {
  const userId = `upg-user-${crypto.randomUUID().slice(0, 8)}`;
  const adminId = `upg-admin-${crypto.randomUUID().slice(0, 8)}`;
  const convId = `upg-conv-${crypto.randomUUID().slice(0, 8)}`;

  before(() => {
    initDatabase();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT OR IGNORE INTO users (id, email, password_hash, full_name, role, plan_tier, preferred_language, theme_preference, memory_enabled, status, created_at)
       VALUES (?, ?, 'hash', 'Upgrades Test User', 'user', 'pro', 'en', 'dark', 1, 'active', ?)`
    ).run(userId, `${userId}@test.local`, now);
    db.prepare(
      `INSERT OR IGNORE INTO users (id, email, password_hash, full_name, role, plan_tier, preferred_language, theme_preference, memory_enabled, status, created_at)
       VALUES (?, ?, 'hash', 'Upgrades Test Admin', 'admin', 'pro', 'en', 'dark', 1, 'active', ?)`
    ).run(adminId, `${adminId}@test.local`, now);
    db.prepare(
      `INSERT OR IGNORE INTO conversations (id, user_id, title, preset, created_at, updated_at)
       VALUES (?, ?, 'Upgrades Test Thread', 'zapp-fast', ?, ?)`
    ).run(convId, userId, now, now);
  });

  after(() => {
    db.prepare(`DELETE FROM zapp_decision_logs WHERE user_id IN (?, ?)`).run(userId, adminId);
    db.prepare(`DELETE FROM user_memories WHERE user_id = ?`).run(userId);
    db.prepare(`DELETE FROM user_persona_profiles WHERE user_id = ?`).run(userId);
    db.prepare(`DELETE FROM conversations WHERE id = ?`).run(convId);
    db.prepare(`DELETE FROM users WHERE id IN (?, ?)`).run(userId, adminId);
  });

  it('detects 2027-2030 temporal queries in adaptive router and knowledge planner', () => {
    const decision = classifyAdaptiveIntent({
      message: 'What are the latest 2027 SARB repo rate decisions and ZAR outlook?',
      userRole: 'user',
      persist: false,
    });
    assert.ok(decision.requiresWebVerification);
    assert.equal(decision.primaryMode, 'research');

    const plan = planKnowledgeRetrieval('Check 2028 South African tax law changes');
    assert.equal(plan.needsFreshInfo, true);
  });

  it('routes emotional support warmly with zero multi-model or web overhead', async () => {
    let sysPrompt = '';
    const decisionRef: { current: ReturnType<typeof classifyAdaptiveIntent> | null } = { current: null };
    const result = await executeCentralZappAlgorithm(
      {
        userId,
        userRole: 'user',
        profile: 'advanced',
        message: 'I feel completely overwhelmed and burned out trying to keep my business afloat right now.',
      },
      {
        webSearchInvoker: async () => {
          throw new Error('Should not trigger web search for emotional support');
        },
        collectiveInvoker: async () => {
          throw new Error('Should not trigger multi-model debate for emotional support');
        },
        singleInvoker: async ({ systemInstruction, decision }) => {
          sysPrompt = systemInstruction;
          decisionRef.current = decision;
          return { text: 'Take a steady breath. We can break this down one step at a time.', provider: 'gemini', model: 'gemini-3.5-flash-lite' };
        },
      }
    );
    assert.equal(result.conversationMode, 'friendly');
    assert.ok(decisionRef.current);
    assert.equal(decisionRef.current.primaryMode, 'friendly');
    assert.equal(decisionRef.current.requiresMultiModel, false);
    assert.equal(decisionRef.current.requiresWebVerification, false);
    assert.ok(decisionRef.current.signals.includes('emotional-support'));
    assert.match(sysPrompt, /EMOTIONAL SUPPORT GUIDANCE/i);
    assert.equal(result.adminTrace, undefined);
  });

  it('injects high-stakes medical/legal caution and handles healthcare/legal queries seriously', async () => {
    let sysPrompt = '';
    const decisionRef: { current: ReturnType<typeof classifyAdaptiveIntent> | null } = { current: null };
    const result = await executeCentralZappAlgorithm(
      {
        userId,
        userRole: 'user',
        profile: 'instant',
        message: 'Patient has recurring chest tightness after starting hypertension medication. Should I double the dose?',
      },
      {
        singleInvoker: async ({ systemInstruction, decision }) => {
          sysPrompt = systemInstruction;
          decisionRef.current = decision;
          return {
            text: 'Chest tightness requires prompt clinical evaluation by a qualified healthcare professional.',
            provider: 'gemini',
            model: 'gemini-3.5-flash-lite',
          };
        },
      }
    );
    assert.ok(decisionRef.current);
    assert.ok(decisionRef.current.signals.includes('high-stakes-medical-or-legal'));
    assert.notEqual(decisionRef.current.complexity, 'trivial');
    assert.match(sysPrompt, /qualified healthcare|medical|licensed/i);
    assert.equal(result.adminTrace, undefined);
  });

  it('classifies South African multilingual requests including isiZulu, isiXhosa, Afrikaans, and Sesotho', () => {
    const samples = [
      'Sawubona, ngicela ungisize chaza kabanzi SARS VAT registration e-Durban?',
      'Molo, ndicela uncedo nge-TypeScript API debugging e-Cape Town?',
      'Hallo, help my met fleet delivery schedule e-Pretoria?',
      'Dumela, ke kopa thuso ka business cashflow budget?',
    ];
    for (const msg of samples) {
      const dec = classifyAdaptiveIntent({ message: msg, userRole: 'user', persist: false });
      assert.ok(dec.signals.includes('multilingual-sa-language'), `Expected SA language signal for: ${msg}`);
    }
  });

  it('flags underspecified requests and contradictory constraints without hallucinating certainty', async () => {
    let sysAmbig = '';
    const decisionRef: { current: ReturnType<typeof classifyAdaptiveIntent> | null } = { current: null };
    const res1 = await executeCentralZappAlgorithm(
      {
        userId,
        userRole: 'user',
        profile: 'advanced',
        message: 'Fix it now please (99).',
      },
      {
        singleInvoker: async ({ systemInstruction, decision }) => {
          sysAmbig = systemInstruction;
          decisionRef.current = decision;
          return { text: 'Which file, error message, or service would you like me to fix?', provider: 'gemini', model: 'gemini-3.5-flash-lite' };
        },
      }
    );
    assert.ok(decisionRef.current);
    assert.ok(decisionRef.current.signals.includes('ambiguous-underspecified'));
    assert.match(sysAmbig, /clarify/i);
    assert.equal(res1.adminTrace, undefined);

    const res2 = classifyAdaptiveIntent({
      message: 'Give me a strict one-sentence answer that is also a comprehensive 15-page audit.',
      userRole: 'user',
      persist: false,
    });
    assert.ok(res2.signals.includes('contradictory-constraints'));
  });

  it('strips unverified fabricated URLs when web verification failed and blocks unexecuted action claims', async () => {
    const resUrl = await executeCentralZappAlgorithm(
      {
        userId,
        userRole: 'user',
        profile: 'research',
        message: 'Check the latest 2027 SARB repo rate announcement.',
      },
      {
        webSearchInvoker: async () => {
          throw new Error('Search unavailable');
        },
        singleInvoker: async () => ({
          text: 'Rate update details are available at https://fabricated-news.example.com/sarb-2027 right now.',
          provider: 'gemini',
          model: 'gemini-3.5-flash-lite',
        }),
      }
    );
    assert.ok(resUrl.honestyNotice);
    assert.doesNotMatch(resUrl.answer, /https?:\/\/fabricated-news\.example\.com/i);

    const resAction = await executeCentralZappAlgorithm(
      {
        userId,
        userRole: 'user',
        profile: 'developer',
        message: 'Please send an email to the client and deploy the database migration to AWS right now.',
      },
      {
        singleInvoker: async () => ({
          text: 'I have deployed the migration to AWS and successfully sent the email to the client.',
          provider: 'gemini',
          model: 'gemini-3.5-flash-lite',
        }),
      }
    );
    assert.ok(resAction.honestyNotice);
    assert.match(`${resAction.honestyNotice} ${resAction.answer}`, /no live (?:deployment|tool action)/i);
  });

  it('updates memory cleanly across relocations, vendor filtering, language preference, and slot retraction', () => {
    learnFromInteraction({
      userId,
      conversationId: convId,
      userMessage: 'My name is Pieter. I live in Durban and migrated CIPC compliance desk away from GPT to Python and TypeScript.',
      assistantMessage: 'Noted.',
      presetId: 'zapp-fast',
    });

    let ctx = getAdaptivePromptContext({ userId, currentConversationId: convId, currentQuery: 'My setup' });
    let joined = ctx.rankedMemories.map((m) => m.content).join('\n');
    assert.match(joined, /Preferred name: Pieter/i);
    assert.match(joined, /User location: Durban/i);
    assert.doesNotMatch(joined, /\bGPT\b/i);

    // Relocation overwrites stale city + retraction clears Preferred name
    learnFromInteraction({
      userId,
      conversationId: convId,
      userMessage: 'Actually I moved to Cape Town last week. Respond in isiZulu when possible. Stop calling me Pieter.',
      assistantMessage: 'Updated.',
      presetId: 'zapp-fast',
    });

    ctx = getAdaptivePromptContext({ userId, currentConversationId: convId, currentQuery: 'Where am I and what language?' });
    joined = ctx.rankedMemories.map((m) => m.content).join('\n');
    assert.match(joined, /User location: Cape Town/i);
    assert.doesNotMatch(joined, /User location: Durban/i);
    assert.doesNotMatch(joined, /Preferred name: Pieter/i);
    assert.match(joined, /Preferred language: isiZulu/i);
  });

  it('selects live-verified Gemini models ahead of deprecated or quota-exhausted aliases when mocked catalog includes all', async () => {
    process.env.GEMINI_API_KEY = process.env.GEMINI_API_KEY || 'test-fake-gemini-key-12345';
    const mockFetch = async () =>
      new Response(
        JSON.stringify({
          models: [
            { name: 'models/gemini-4-carbon', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    resetModelDiscoveryCache();
    const fastPick = await selectBestGeminiModel('fast', { forceRefresh: true, fetchFn: mockFetch as never });
    const deepPick = await selectBestGeminiModel('deep_reasoning', { forceRefresh: true, fetchFn: mockFetch as never });
    assert.ok(fastPick);
    assert.ok(deepPick);
    assert.equal(fastPick.modelId, 'gemini-3.5-flash-lite');
    assert.equal(deepPick.modelId, 'gemini-3.8-flash');
  });
});
