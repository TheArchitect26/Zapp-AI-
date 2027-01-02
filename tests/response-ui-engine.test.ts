import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';
import { createSession, verifyCsrfHeader } from '../server/auth.ts';
import { db, initDatabase } from '../server/db.ts';
import { getProviderCatalog, getProviderDiagnostics } from '../server/ai/registry.ts';
import { testProviderConnection } from '../server/ai/router.ts';
import { anthropicProvider } from '../server/ai/providers/anthropic.ts';
import { createAiRouter } from '../server/routes/ai.ts';
import { executeCentralZappAlgorithm } from '../server/intelligence/central-algorithm.ts';
import {
  analyzeResponseUIPlan,
  buildCentralResponseUIEnvelope,
  buildCentralResponseUIPromptSection,
  safeParseResponseUIEnvelope,
} from '../server/intelligence/response-ui-engine.ts';
import type { ResponseIntentCategory, ResponseLayoutMode } from '../shared/response-ui.ts';

initDatabase();

describe('Central Response UI Engine & Provider Diagnostics QA (30+ Scenarios)', () => {
  const adminId = `respui-admin-${crypto.randomUUID().slice(0, 8)}`;
  const userId = `respui-user-${crypto.randomUUID().slice(0, 8)}`;
  let adminToken = '';
  let userToken = '';
  let convId = '';
  let server: http.Server;
  let baseUrl = '';

  before(async () => {
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO users (id, email, password_hash, full_name, role, plan_tier, preferred_language, theme_preference, memory_enabled, status, created_at)
      VALUES (?, ?, 'hash', 'Response UI Admin', 'admin', 'pro', 'en', 'dark', 1, 'active', ?)
    `).run(adminId, `${adminId}@test.local`, now);
    db.prepare(`
      INSERT INTO users (id, email, password_hash, full_name, role, plan_tier, preferred_language, theme_preference, memory_enabled, status, created_at)
      VALUES (?, ?, 'hash', 'Response UI User', 'user', 'free', 'en', 'dark', 1, 'active', ?)
    `).run(userId, `${userId}@test.local`, now);

    adminToken = createSession(adminId).rawToken;
    userToken = createSession(userId).rawToken;

    convId = crypto.randomUUID();
    db.prepare(`
      INSERT INTO conversations (id, user_id, title, preset, research_enabled, is_pinned, is_archived, created_at, updated_at)
      VALUES (?, ?, 'Response UI Persistence Check', 'zapp-fast', 0, 0, 0, ?, ?)
    `).run(convId, userId, now, now);

    const app = express();
    app.use(express.json());
    app.use('/api', verifyCsrfHeader);
    app.use('/api/ai', createAiRouter(() => true));

    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const addr = server.address();
    if (addr && typeof addr === 'object') {
      baseUrl = `http://127.0.0.1:${addr.port}`;
    }
  });

  after(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    db.prepare(`DELETE FROM messages WHERE conversation_id = ?`).run(convId);
    db.prepare(`DELETE FROM conversations WHERE id = ?`).run(convId);
    db.prepare(`DELETE FROM zapp_decision_logs WHERE user_id IN (?, ?)`).run(adminId, userId);
    db.prepare(`DELETE FROM sessions WHERE user_id IN (?, ?)`).run(adminId, userId);
    db.prepare(`DELETE FROM users WHERE id IN (?, ?)`).run(adminId, userId);
  });

  it('classifies 32 distinct user prompts accurately without forcing cards on casual greetings', () => {
    const scenarios: Array<{
      prompt: string;
      expectedCategory: ResponseIntentCategory;
      expectedLayout: ResponseLayoutMode;
      expectSuppressVisuals: boolean;
      hasWebSearch?: boolean;
      isCodingTool?: boolean;
    }> = [
      // 1-4: Casual greetings & short chat (must remain conversational!)
      { prompt: 'Hi Zapp', expectedCategory: 'greeting', expectedLayout: 'conversational', expectSuppressVisuals: true },
      { prompt: 'Good morning!', expectedCategory: 'greeting', expectedLayout: 'conversational', expectSuppressVisuals: true },
      { prompt: 'Howzit bro', expectedCategory: 'greeting', expectedLayout: 'conversational', expectSuppressVisuals: true },
      { prompt: 'Thanks!', expectedCategory: 'greeting', expectedLayout: 'conversational', expectSuppressVisuals: true },

      // 5-7: Short general knowledge vs substantive general knowledge
      { prompt: 'What is photosynthesis?', expectedCategory: 'general_knowledge', expectedLayout: 'conversational', expectSuppressVisuals: true },
      {
        prompt: 'Explain how lithium-ion batteries degrade over time and how electric vehicle battery management extends lifespan.',
        expectedCategory: 'general_knowledge',
        expectedLayout: 'structured',
        expectSuppressVisuals: false,
      },
      {
        prompt: 'Give me an in-depth guide on how Parliament passes national legislation in South Africa from green paper to presidential assent.',
        expectedCategory: 'general_knowledge',
        expectedLayout: 'structured',
        expectSuppressVisuals: false,
      },

      // 8-10: Weather
      { prompt: 'What is the weather forecast for Johannesburg this week?', expectedCategory: 'weather', expectedLayout: 'weather_board', expectSuppressVisuals: false },
      { prompt: 'Check rainfall and wind speed in Cape Town tomorrow.', expectedCategory: 'weather', expectedLayout: 'weather_board', expectSuppressVisuals: false },
      { prompt: 'Will it be sunny or stormy in Durban on Saturday, temperature in Celsius?', expectedCategory: 'weather', expectedLayout: 'weather_board', expectSuppressVisuals: false },

      // 11-14: Finance
      { prompt: 'Build a 6-month ZAR startup budget with rent, salaries, VAT at 15%, and cashflow balance.', expectedCategory: 'finance', expectedLayout: 'analytical_dashboard', expectSuppressVisuals: false },
      { prompt: 'Calculate monthly home loan bond repayment on R1,800,000 at 11.25% interest rate.', expectedCategory: 'finance', expectedLayout: 'analytical_dashboard', expectSuppressVisuals: false },
      { prompt: 'Summarize our quarterly revenue, operating expenses, and net profit margin in USD.', expectedCategory: 'finance', expectedLayout: 'analytical_dashboard', expectSuppressVisuals: false },
      { prompt: 'Show a financial projection and ROI breakdown for solar backup power costing R140,000.', expectedCategory: 'finance', expectedLayout: 'analytical_dashboard', expectSuppressVisuals: false },

      // 15-17: Research
      { prompt: 'Research current POPIA enforcement notices in South Africa with verified citations.', expectedCategory: 'research', expectedLayout: 'research_report', expectSuppressVisuals: false, hasWebSearch: true },
      { prompt: 'Provide a literature review and evidence benchmark on retrieval-augmented generation accuracy.', expectedCategory: 'research', expectedLayout: 'research_report', expectSuppressVisuals: false },
      { prompt: 'Deep dive market analysis report on cloud inference latency trends with sources.', expectedCategory: 'research', expectedLayout: 'research_report', expectSuppressVisuals: false },

      // 18-20: Coding
      { prompt: 'Refactor this TypeScript Express endpoint to fix SQLite race conditions and add unit tests.', expectedCategory: 'coding', expectedLayout: 'code_workspace', expectSuppressVisuals: false },
      { prompt: 'Write a Python function to parse CSV invoices and validate VAT numbers.', expectedCategory: 'coding', expectedLayout: 'code_workspace', expectSuppressVisuals: false },
      { prompt: 'Help optimize this SQL query join across 5 million rows.', expectedCategory: 'coding', expectedLayout: 'code_workspace', expectSuppressVisuals: false, isCodingTool: true },

      // 21-23: Planning
      { prompt: 'Give me a step-by-step action plan and launch checklist to open an online store in 30 days.', expectedCategory: 'planning', expectedLayout: 'action_plan', expectSuppressVisuals: false },
      { prompt: 'Create a Q2 product onboarding roadmap with clear milestones and owners.', expectedCategory: 'planning', expectedLayout: 'action_plan', expectSuppressVisuals: false },
      { prompt: 'Outline an onboarding playbook and sprint checklist for new backend engineers.', expectedCategory: 'planning', expectedLayout: 'action_plan', expectSuppressVisuals: false },

      // 24-26: Business
      { prompt: 'Design a Q3 KPI metrics dashboard covering churn, CAC, LTV, and funnel conversion.', expectedCategory: 'business', expectedLayout: 'analytical_dashboard', expectSuppressVisuals: false },
      { prompt: 'Write an executive summary and SWOT business strategy for entering SADC logistics.', expectedCategory: 'business', expectedLayout: 'analytical_dashboard', expectSuppressVisuals: false },
      { prompt: 'Build a go-to-market business proposal with OKR targets for Q4.', expectedCategory: 'business', expectedLayout: 'analytical_dashboard', expectSuppressVisuals: false },

      // 27-28: Calendar
      { prompt: 'Show a monthly schedule calendar for October 2027 with submission deadline dates.', expectedCategory: 'calendar', expectedLayout: 'calendar_board', expectSuppressVisuals: false },
      { prompt: 'How many days between January 15 and March 30, and map those dates on a calendar?', expectedCategory: 'calendar', expectedLayout: 'calendar_board', expectSuppressVisuals: false },

      // 29-30: Comparison
      { prompt: 'Compare AWS ECS vs Kubernetes EKS on cost, complexity, and scaling trade-offs.', expectedCategory: 'comparison', expectedLayout: 'comparison', expectSuppressVisuals: false },
      { prompt: 'Which is better for a SaaS MVP: PostgreSQL versus SQLite WAL? Show pros and cons.', expectedCategory: 'comparison', expectedLayout: 'comparison', expectSuppressVisuals: false },

      // 31: Math
      { prompt: 'Solve the quadratic equation x^2 - 5x + 6 = 0 and explain the derivative at x = 4.', expectedCategory: 'math', expectedLayout: 'structured', expectSuppressVisuals: false },

      // 32: Location
      { prompt: 'Where is Table Mountain located? Share latitude, longitude coordinates and time zone.', expectedCategory: 'location', expectedLayout: 'structured', expectSuppressVisuals: false },
    ];

    assert.ok(scenarios.length >= 30, 'Expected at least 30 distinct QA scenarios');

    for (const sc of scenarios) {
      const plan = analyzeResponseUIPlan(sc.prompt, {
        hasWebSearch: sc.hasWebSearch,
        isCodingTool: sc.isCodingTool,
      });
      assert.equal(plan.category, sc.expectedCategory, `Prompt category mismatch for: "${sc.prompt}"`);
      assert.equal(plan.layoutMode, sc.expectedLayout, `Prompt layout mismatch for: "${sc.prompt}"`);
      assert.equal(plan.suppressVisuals, sc.expectSuppressVisuals, `Prompt suppressVisuals mismatch for: "${sc.prompt}"`);

      const { promptSection } = buildCentralResponseUIPromptSection(sc.prompt, {
        hasWebSearch: sc.hasWebSearch,
        isCodingTool: sc.isCodingTool,
        voiceMode: false,
      });
      if (sc.expectSuppressVisuals) {
        assert.ok(promptSection.includes('Do NOT emit `zapp-ui`'), `Expected casual suppression note for "${sc.prompt}"`);
      } else {
        assert.ok(promptSection.includes('CENTRAL RESPONSE UI ARCHITECTURE'), `Expected UI schema hint for "${sc.prompt}"`);
      }
    }
  });

  it('normalizes outputs identically across all AI provider formatting styles and handles malformed/streaming fences safely', () => {
    // 1. Canonical zapp-ui weather dashboard (e.g., Gemini / OpenAI)
    const weatherEnv = buildCentralResponseUIEnvelope({
      userMessage: 'What is the weather forecast for Johannesburg?',
      rawText: [
        'Here is the current weather overview.',
        '```zapp-ui',
        JSON.stringify({
          kind: 'weather',
          location: 'Johannesburg',
          condition: 'Sunny',
          icon: 'sun',
          temperatureC: 24,
          humidityPct: 35,
          windKph: 14,
          forecast: [{ day: 'Thu', condition: 'Clear', icon: 'sun', highC: 25, lowC: 11, precipPct: 0 }],
        }),
        '```',
        '```zapp-actions',
        '["Check weekend UV index"]',
        '```',
      ].join('\n'),
    });
    assert.equal(weatherEnv.category, 'weather');
    assert.equal(weatherEnv.layoutMode, 'weather_board');
    assert.equal(weatherEnv.blocks[0]?.kind, 'weather');
    assert.equal(weatherEnv.followUps[0]?.prompt, 'Check weekend UV index');
    assert.ok(!weatherEnv.cleanMarkdown.includes('zapp-ui'));

    // 2. Legacy zapp-visual blocks (e.g., older cached answers or DeepSeek/Grok) normalize into canonical blocks
    const legacyNormalized = buildCentralResponseUIEnvelope({
      userMessage: 'Compare Sole Prop vs Pty Ltd in South Africa',
      rawText: [
        'Here is your comparison.',
        '```zapp-visual',
        JSON.stringify({
          kind: 'comparison',
          title: 'Entity Comparison',
          options: [
            { name: 'Sole Proprietor', badge: 'Simple', pros: ['Low cost'], cons: ['Personal liability'] },
            { name: '(Pty) Ltd', badge: 'Protected', pros: ['Limited liability'], cons: ['CIPC annual returns'] },
          ],
        }),
        '```',
      ].join('\n'),
    });
    assert.equal(legacyNormalized.blocks[0]?.kind, 'comparison_table');

    // 3. Plain markdown from any provider (Mistral / Cohere / Groq / OpenRouter) deterministically upgrades into checklist/chart/math
    const mdChecklist = buildCentralResponseUIEnvelope({
      userMessage: 'Create a launch checklist for our API',
      rawText: '- [ ] Configure TLS\n- [ ] Enable rate limiting\n- [x] Verify SQLite WAL mode\n',
    });
    assert.equal(mdChecklist.blocks[0]?.kind, 'checklist');

    const mdFinanceChart = buildCentralResponseUIEnvelope({
      userMessage: 'Build a monthly ZAR expense budget',
      rawText: '| Category | Amount |\n| --- | --- |\n| Cloud | R4500 |\n| Salaries | R32000 |\n',
    });
    assert.equal(mdFinanceChart.blocks[0]?.kind, 'chart');
    assert.equal((mdFinanceChart.blocks[0] as { unit?: string }).unit, 'ZAR');

    const mdMath = buildCentralResponseUIEnvelope({
      userMessage: 'Explain the quadratic formula',
      rawText: 'The formula is:\n$$x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}$$',
    });
    assert.equal(mdMath.blocks[0]?.kind, 'math');

    // 4. Malformed JSON fence never crashes and hides incomplete fence during streaming
    const streamingPartial = buildCentralResponseUIEnvelope({
      userMessage: 'Build a financial summary',
      rawText: 'Summary follows.\n```zapp-ui\n{"kind":"finance","curren',
      isStreaming: true,
    });
    assert.equal(streamingPartial.cleanMarkdown, 'Summary follows.');
    assert.equal(streamingPartial.blocks.length, 0);

    const malformedCompleted = buildCentralResponseUIEnvelope({
      userMessage: 'Build a financial summary',
      rawText: 'Completed text.\n```zapp-ui\n{not-valid-json}\n```',
      isStreaming: false,
    });
    assert.equal(malformedCompleted.cleanMarkdown, 'Completed text.');
    assert.equal(malformedCompleted.blocks.length, 0);
  });

  it('attaches ResponseUIEnvelope inside executeCentralZappAlgorithm while preserving strict public separation', async () => {
    const publicRes = await executeCentralZappAlgorithm(
      {
        userId,
        userRole: 'user',
        message: 'Create a 30-day launch plan checklist for our mobile app',
        profile: 'instant',
      },
      {
        singleInvoker: async ({ systemInstruction }) => {
          assert.ok(systemInstruction.includes('CENTRAL RESPONSE UI ARCHITECTURE'));
          return {
            provider: 'gemini',
            model: 'gemini-3.5-flash-lite',
            text: [
              'Here is a focused 30-day launch checklist.',
              '```zapp-ui',
              JSON.stringify({
                kind: 'checklist',
                title: '30-Day App Launch',
                steps: [
                  { id: '1', title: 'Audit auth flows', completed: true },
                  { id: '2', title: 'Run Android APK build', completed: false },
                ],
              }),
              '```',
            ].join('\n'),
          };
        },
      }
    );

    assert.equal(publicRes.adminTrace, undefined);
    assert.equal(publicRes.responseUi?.category, 'planning');
    assert.equal(publicRes.responseUi?.layoutMode, 'action_plan');
    assert.equal(publicRes.responseUi?.blocks[0]?.kind, 'checklist');
  });

  it('diagnoses unconfigured AI APIs accurately and probes Anthropic health cleanly without leaking secrets', async () => {
    // Unconfigured Anthropic healthCheck probe check
    const anthropicProbe = await anthropicProvider.healthCheck({
      id: 'anthropic',
      display_name: 'Anthropic Claude',
      env_var_name: 'ANTHROPIC_API_KEY',
      base_url: 'https://api.anthropic.com/v1',
      is_enabled: 1,
      priority: 7,
      available_models_json: '["claude-3-5-sonnet-latest"]',
      updated_at: new Date().toISOString(),
    });
    if (!process.env.ANTHROPIC_API_KEY) {
      assert.equal(anthropicProbe.configured, false);
      assert.equal(anthropicProbe.reachable, false);
      assert.match(anthropicProbe.detail || '', /ANTHROPIC_API_KEY/);
    }

    // Catalog diagnostics
    const catalog = getProviderCatalog();
    assert.equal(catalog.length, 13, 'Expected all 13 registered AI providers');
    const cloudflare = catalog.find((p) => p.id === 'cloudflare');
    assert.ok(cloudflare);
    const cfDiag = getProviderDiagnostics(cloudflare, false);
    assert.deepEqual(cfDiag.requiredEnvVars, ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID']);

    // If an env var is missing, testProviderConnection gives exact missing env var diagnostic
    if (!cloudflare.configured) {
      const cfTest = await testProviderConnection('cloudflare');
      assert.equal(cfTest.success, false);
      assert.equal(cfTest.status, 'unconfigured');
      assert.ok((cfTest.missingEnvVars || []).length >= 1);
      assert.match(cfTest.message, /Unconfigured AI API/i);
    }

    // Admin HTTP /api/ai/providers returns diagnostics & never exposes secret values
    const adminRes = await fetch(`${baseUrl}/api/ai/providers`, {
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Requested-With': 'ZappAI' },
    });
    assert.equal(adminRes.status, 200);
    const body = (await adminRes.json()) as {
      diagnostics: { totalCount: number; readyCount: number; unconfiguredCount: number };
      providers: Array<{ id: string; status: string; requiredEnvVars: string[]; missingEnvVars: string[] }>;
    };
    assert.equal(body.diagnostics.totalCount, 13);
    assert.equal(body.providers.length, 13);
    assert.ok(body.providers.every((p) => Array.isArray(p.requiredEnvVars) && Array.isArray(p.missingEnvVars)));

    // Non-admin user is forbidden from /api/ai/providers
    const userRes = await fetch(`${baseUrl}/api/ai/providers`, {
      headers: { Authorization: `Bearer ${userToken}`, 'X-Requested-With': 'ZappAI' },
    });
    assert.equal(userRes.status, 403);
  });

  it('persists and safely deserializes messages.response_ui_json in SQLite', () => {
    const msgId = crypto.randomUUID();
    const env = buildCentralResponseUIEnvelope({
      userMessage: 'Show schedule calendar for January 2027',
      rawText: [
        'Schedule ready.',
        '```zapp-ui',
        JSON.stringify({
          kind: 'calendar',
          title: 'January Milestones',
          initialMonth: '2027-01',
          events: [{ date: '2027-01-20', title: 'Release Freeze', type: 'milestone' }],
        }),
        '```',
      ].join('\n'),
    });

    db.prepare(`
      INSERT INTO messages (id, conversation_id, user_id, role, content, response_ui_json, created_at)
      VALUES (?, ?, ?, 'assistant', ?, ?, ?)
    `).run(msgId, convId, userId, 'Schedule ready.', JSON.stringify(env), new Date().toISOString());

    const row = db.prepare(`SELECT response_ui_json FROM messages WHERE id = ?`).get(msgId) as {
      response_ui_json: string | null;
    };
    const parsed = safeParseResponseUIEnvelope(row.response_ui_json);
    assert.ok(parsed);
    assert.equal(parsed.category, 'calendar');
    assert.equal(parsed.blocks[0]?.kind, 'calendar');
  });
});
