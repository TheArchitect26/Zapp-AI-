import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import http from 'http';
import express from 'express';
import { createSession, verifyCsrfHeader } from '../server/auth.ts';
import { db, initDatabase } from '../server/db.ts';
import { classifyRequest } from '../server/ai/classifier.ts';
import { resetProviderHealth } from '../server/ai/health.ts';
import type { AIProviderAdapter, ChatTurnInput, ProviderConfig } from '../server/ai/types.ts';
import {
  listRunsForConversation,
  runMultiAgentOrchestration,
} from '../server/agents/orchestrator.ts';
import {
  createCustomAgent,
  createWorkspaceForUser,
  deleteWorkspaceForUser,
  getWorkspaceByIdForUser,
  listAgentsForUser,
  listWorkspacesForUser,
} from '../server/agents/registry.ts';
import { estimateRequestCredits, getPlanById, calculateActualCredits } from '../server/billing/config.ts';
import {
  activateVerifiedSubscription,
  getUserCreditSummary,
  refundReservationAtomic,
  reserveCreditsAtomic,
  settleReservationAtomic,
} from '../server/billing/wallet.ts';
import { createAiRouter } from '../server/routes/ai.ts';
import { createOrchestrationRouter } from '../server/routes/orchestration.ts';
import { createToolsRouter } from '../server/routes/tools.ts';
import { getModelCapabilities, getProviderCatalog } from '../server/ai/registry.ts';
import { runRoutedAIChat } from '../server/ai/router.ts';
import { ProviderRateLimitError } from '../server/ai/types.ts';
import { applyAdminCreditAdjustment } from '../server/billing/wallet.ts';
import type { OrchestrationMode, OrchestrationSseEventName, ReviewMode } from '../shared/orchestration.ts';
import type { PresetId } from '../server/types.ts';

initDatabase();

const proUserId = `e2e-pro-${crypto.randomUUID()}`;
const freeUserId = `e2e-free-${crypto.randomUUID()}`;
const zeroCreditUserId = `e2e-zero-${crypto.randomUUID()}`;
const adminUserId = `e2e-admin-${crypto.randomUUID()}`;
const convSharedId = `e2e-conv-${crypto.randomUUID()}`;

let proToken = '';
let freeToken = '';
let zeroToken = '';
let adminToken = '';
let server: http.Server;
let baseUrl = '';

function createSpecialistAwareMockAdapter(
  id: AIProviderAdapter['id'],
  onInvoke?: (info: { systemInstruction: string; userMessage: string; model: string }) => void
): AIProviderAdapter {
  const respond = async (req: { userMessage: string; systemInstruction: string; model: string }) => {
    onInvoke?.({ systemInstruction: req.systemInstruction, userMessage: req.userMessage, model: req.model });

    if (req.systemInstruction.includes('Architect coordinator')) {
      if (req.userMessage.includes('Research & Intelligence')) {
        return JSON.stringify({
          subtasks: [
            { id: 'r1', title: 'Statutory Evidence Verification', description: 'Verify statutory clauses.', agentId: 'agent-researcher', dependsOn: [], priority: 1 },
            { id: 'r2', title: 'Quantitative Impact Analysis', description: 'Quantify operational metrics.', agentId: 'agent-analyst', dependsOn: [], priority: 2 },
          ],
        });
      }
      if (req.userMessage.includes('Business & Entrepreneurship')) {
        return JSON.stringify({
          subtasks: [
            { id: 'b1', title: 'Commercial & Regulatory Strategy', description: 'Build SA GTM & compliance roadmap.', agentId: 'agent-business', dependsOn: [], priority: 1 },
            { id: 'b2', title: 'ZAR Unit Economics Model', description: 'Verify margins, VAT, and Paystack fees.', agentId: 'agent-analyst', dependsOn: ['b1'], priority: 2 },
            { id: 'b3', title: 'Market Benchmark Check', description: 'Confirm factual baseline.', agentId: 'agent-researcher', dependsOn: ['b1'], priority: 3 },
          ],
        });
      }
      return JSON.stringify({
        subtasks: [
          { id: 's1', title: 'Core Implementation', description: 'Design secure TypeScript implementation.', agentId: 'agent-coder', dependsOn: [], priority: 1 },
          { id: 's2', title: 'Throughput & Cost Analysis', description: 'Quantify resource and latency targets.', agentId: 'agent-analyst', dependsOn: [], priority: 2 },
        ],
      });
    }

    if (req.systemInstruction.includes('Quality Assurance Judge')) {
      return JSON.stringify({
        verdict: 'pass',
        overallScore: 94,
        criteria: [
          { criterion: 'Completeness', score: 94, note: 'All prompt constraints satisfied.' },
          { criterion: 'Factual & Security Discipline', score: 95, note: 'Zero fabricated claims detected.' },
        ],
        issues: [],
        revisionTargets: [],
        summary: 'Verified specialist deliverables across all evaluation criteria.',
      });
    }

    if (req.systemInstruction.includes('SYNTHESIS PROTOCOL')) {
      return `Synthesized Answer (${req.model}): Consolidated verified specialist findings cleanly.`;
    }

    // Echo deterministic role-specific output based on active specialist instructions
    if (req.systemInstruction.includes('Planner & Coordinator')) {
      return '[Architect] Microservice DAG: Gateway -> Idempotency Store -> Ledger Worker -> Audit Sink.';
    }
    if (req.systemInstruction.includes('Evidence & Fact Verification')) {
      return '[Research Agent] Verified POPIA Section 19 safeguard duties and CIPC beneficial ownership cadence.';
    }
    if (req.systemInstruction.includes('Software Engineer & Debugger')) {
      return '[Coding Agent] Verified Express HMAC middleware with crypto.timingSafeEqual and atomic transaction guard.';
    }
    if (req.systemInstruction.includes('Strategy, Finance & Compliance')) {
      return '[Business Agent] R499/mo SA B2B SaaS unit model with Paystack fees and CIPC/SARS milestones.';
    }
    if (req.systemInstruction.includes('Communication & Learning Designer')) {
      return '[Creative Agent] Vivid founder welcome narrative tailored for South African operators.';
    }
    if (req.systemInstruction.includes('Quantitative & Systems Analyst')) {
      return '[Data Analyst] Net margin after 15% VAT and 2.9% + R1 Paystack fee calculated cleanly in ZAR.';
    }
    if (req.systemInstruction.includes('Independent Quality & Risk Judge')) {
      return '[Auditor] Identified hardcoded secret & timing attack risks with remediation checklist.';
    }
    if (req.systemInstruction.includes('South African Privacy Counsel')) {
      return '[POPIA Custom Agent] Operator security safeguards verified under POPIA Sections 19-22.';
    }
    return `Specialist output for ${req.userMessage.slice(0, 40)}`;
  };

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
      const text = await respond(req);
      return {
        fullText: text,
        citations: id === 'gemini' ? [{ title: 'SARS Guide', url: 'https://www.sars.gov.za' }] : [],
        searchExecuted: req.enableSearch,
        promptTokens: 110,
        completionTokens: 85,
        providerId: id,
        model: req.model,
      };
    },
    generateStream: async (req, onChunk) => {
      const text = await respond(req);
      onChunk(text.slice(0, Math.ceil(text.length / 2)));
      onChunk(text.slice(Math.ceil(text.length / 2)));
      return {
        fullText: text,
        citations: id === 'gemini' ? [{ title: 'SARS Guide', url: 'https://www.sars.gov.za' }] : [],
        searchExecuted: req.enableSearch,
        promptTokens: 110,
        completionTokens: 85,
      };
    },
    streamChat: async (req, onChunk) => {
      const text = await respond(req);
      onChunk(text);
      return {
        fullText: text,
        citations: [],
        searchExecuted: req.enableSearch,
        promptTokens: 110,
        completionTokens: 85,
      };
    },
  };
}

describe('Zapp AI Full-App & Every-Agent End-to-End Simulation Suite', () => {
  before(async () => {
    const now = new Date().toISOString();
    for (const [id, email, name, role, tier] of [
      [proUserId, `${proUserId}@test.local`, 'E2E Pro User', 'user', 'pro'],
      [freeUserId, `${freeUserId}@test.local`, 'E2E Free User', 'user', 'free'],
      [zeroCreditUserId, `${zeroCreditUserId}@test.local`, 'E2E Zero Credits', 'user', 'free'],
      [adminUserId, `${adminUserId}@test.local`, 'E2E Admin User', 'admin', 'pro'],
    ] as const) {
      db.prepare(`
        INSERT INTO users (id, email, password_hash, full_name, role, plan_tier, preferred_language, theme_preference, memory_enabled, status, created_at)
        VALUES (?, ?, 'hash', ?, ?, ?, 'en', 'dark', 1, 'active', ?)
      `).run(id, email, name, role, tier, now);
    }

    activateVerifiedSubscription({
      userId: proUserId,
      planId: 'pro',
      reason: 'E2E simulation pro setup',
    });

    // Zero out free user credits for zeroCreditUserId
    getUserCreditSummary(zeroCreditUserId);
    db.prepare(`UPDATE credit_wallets SET monthly_credits_remaining = 0, topup_credits_remaining = 0 WHERE user_id = ?`).run(
      zeroCreditUserId
    );

    db.prepare(`
      INSERT INTO conversations (id, user_id, workspace_id, orchestration_mode, title, preset, research_enabled, created_at, updated_at)
      VALUES (?, ?, 'ws-general-intelligence', 'auto', 'E2E Multi-Switch Thread', 'zapp-fast', 0, ?, ?)
    `).run(convSharedId, proUserId, now, now);

    proToken = createSession(proUserId).rawToken;
    freeToken = createSession(freeUserId).rawToken;
    zeroToken = createSession(zeroCreditUserId).rawToken;
    adminToken = createSession(adminUserId).rawToken;

    const app = express();
    app.use(express.json());
    app.use('/api', verifyCsrfHeader);
    app.use('/api/ai', createAiRouter(() => true));
    app.use('/api', createOrchestrationRouter(() => true));
    app.use('/api', createToolsRouter(() => true));

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  after(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    for (const p of ['gemini', 'deepseek', 'grok', 'openrouter', 'groq', 'cloudflare', 'cohere', 'mistral'] as const) {
      resetProviderHealth(p);
    }
    const ids = [proUserId, freeUserId, zeroCreditUserId, adminUserId];
    for (const tbl of [
      'tool_execution_logs',
      'tool_approvals',
      'agent_executions',
      'orchestration_runs',
      'shared_context_entries',
      'agent_workspaces',
      'agent_definitions',
      'routing_events',
      'usage_logs',
      'error_logs',
      'credit_ledger',
      'credit_reservations',
      'credit_transactions',
      'credit_wallets',
      'subscription_history',
      'user_subscriptions',
      'messages',
      'conversations',
      'sessions',
    ]) {
      try {
        db.prepare(`DELETE FROM ${tbl} WHERE user_id IN (?, ?, ?, ?)`).run(...ids);
      } catch {}
    }
    try {
      db.prepare(`DELETE FROM admin_audit_logs WHERE actor_user_id IN (?, ?, ?, ?)`).run(...ids);
    } catch {}
    try {
      db.prepare(`DELETE FROM users WHERE id IN (?, ?, ?, ?)`).run(...ids);
    } catch {}
  });

  it('asks EVERY ONE of the 7 seeded specialist agents plus 1 custom agent and verifies role-specific execution', async () => {
    const seenSystems: string[] = [];
    const mock = createSpecialistAwareMockAdapter('gemini', ({ systemInstruction }) => {
      seenSystems.push(systemInstruction);
    });
    const overrides = { gemini: mock, deepseek: mock, grok: mock, openrouter: mock, groq: mock };

    const customAgent = createCustomAgent(proUserId, {
      name: 'POPIA Privacy Specialist',
      role: 'South African Privacy Counsel',
      systemInstructions: 'Verify POPIA Sections 19-22 operator safeguards and breach notice rules.',
      capabilities: ['research'],
    });

    const targets = [
      { agentId: 'agent-architect', expectedMarker: '[Architect]', prompt: 'Design a 3-tier payroll DAG architecture.' },
      { agentId: 'agent-researcher', expectedMarker: '[Research Agent]', prompt: 'Verify POPIA Section 19 safeguard obligations.' },
      { agentId: 'agent-coder', expectedMarker: '[Coding Agent]', prompt: 'Write a timingSafeEqual HMAC webhook verifier in TypeScript.' },
      { agentId: 'agent-business', expectedMarker: '[Business Agent]', prompt: 'Draft an SA B2B SaaS go-to-market strategy.' },
      { agentId: 'agent-creative', expectedMarker: '[Creative Agent]', prompt: 'Write a crisp welcome script for South African founders.' },
      { agentId: 'agent-analyst', expectedMarker: '[Data Analyst]', prompt: 'Calculate net margin in ZAR after 15% VAT and Paystack fees.' },
      { agentId: 'agent-auditor', expectedMarker: '[Auditor]', prompt: 'Audit hardcoded JWT secret and timing check vulnerabilities.' },
      { agentId: customAgent.id, expectedMarker: '[POPIA Custom Agent]', prompt: 'Check POPIA operator safeguards.' },
    ];

    for (const target of targets) {
      const ws = createWorkspaceForUser(proUserId, {
        name: `Test Single ${target.agentId}`,
        activeAgentIds: [target.agentId],
        defaultMode: 'single',
        reviewMode: 'none',
        limits: { maxAgents: 1, maxConcurrentCalls: 1, maxBudgetUsd: 0.15, maxReviews: 0 },
      });

      const chunks: string[] = [];
      const classification = classifyRequest({
        presetId: 'zapp-fast',
        userMessage: target.prompt,
        history: [],
        systemInstruction: 'You are Zapp AI.',
        attachments: [],
        webResearchRequested: false,
      });

      const res = await runMultiAgentOrchestration({
        userId: proUserId,
        conversationId: convSharedId,
        planTier: 'pro',
        presetId: 'zapp-fast',
        workspaceId: ws.id,
        orchestrationMode: 'single',
        baseSystemInstruction: 'You are Zapp AI.',
        saDomains: [],
        history: [],
        userMessage: target.prompt,
        attachments: [],
        classification,
        webResearchRequested: false,
        adapterOverrides: overrides,
        onMeta: () => {},
        onChunk: (txt) => chunks.push(txt),
      });

      assert.equal(res.snapshot.status, 'completed');
      assert.equal(res.snapshot.agents.length, 1);
      assert.equal(res.snapshot.agents[0]?.agentId, target.agentId);
      assert.equal(res.snapshot.agents[0]?.status, 'completed');
      assert.ok(res.fullText.includes(target.expectedMarker), `Expected marker ${target.expectedMarker} in ${res.fullText}`);
      assert.equal(chunks.join(''), res.fullText);

      deleteWorkspaceForUser(proUserId, ws.id);
    }

    assert.ok(seenSystems.some((s) => s.includes('POPIA Sections 19-22')));
  });

  it('exercises ALL 6 preset workspaces, ALL orchestration modes, Judge hybrid/multiple/peer review, and mid-conversation switching', async () => {
    const mock = createSpecialistAwareMockAdapter('gemini');
    const overrides = { gemini: mock, deepseek: mock, grok: mock, openrouter: mock, groq: mock };

    const scenarios: Array<{
      workspaceId: string;
      mode: OrchestrationMode;
      preset: PresetId;
      prompt: string;
      expectedEffectiveMode: Exclude<OrchestrationMode, 'auto'>;
      expectReviewsMin: number;
    }> = [
      {
        workspaceId: 'ws-general-intelligence',
        mode: 'auto',
        preset: 'zapp-fast',
        prompt: 'What are 2 quick CIPC compliance tips?',
        expectedEffectiveMode: 'single',
        expectReviewsMin: 0,
      },
      {
        workspaceId: 'ws-software-engineering',
        mode: 'parallel',
        preset: 'zapp-reason',
        prompt: 'Design a full-stack idempotent Paystack webhook service and TypeScript PostgreSQL ledger update with scaling analysis.',
        expectedEffectiveMode: 'parallel',
        expectReviewsMin: 1,
      },
      {
        workspaceId: 'ws-research-intelligence',
        mode: 'parallel',
        preset: 'zapp-research',
        prompt: 'Compare POPIA Section 19 obligations with SARS record retention rules and quantify audit effort.',
        expectedEffectiveMode: 'parallel',
        expectReviewsMin: 2, // hybrid mode runs Peer Critique + Auditor Judge
      },
      {
        workspaceId: 'ws-business-entrepreneurship',
        mode: 'sequential',
        preset: 'zapp-fast',
        prompt: 'Step by step, build an SA SME SaaS launch roadmap and ZAR unit economics model.',
        expectedEffectiveMode: 'sequential',
        expectReviewsMin: 1,
      },
      {
        workspaceId: 'ws-creative-studio',
        mode: 'auto',
        preset: 'zapp-fast',
        prompt: 'Write a crisp 3-sentence product announcement for Zapp AI in Johannesburg.',
        expectedEffectiveMode: 'single',
        expectReviewsMin: 0,
      },
      {
        workspaceId: 'ws-education',
        mode: 'auto',
        preset: 'zapp-vision',
        prompt: 'Explain compound interest clearly step by step with a worked ZAR example for matric learners.',
        expectedEffectiveMode: 'single',
        expectReviewsMin: 0,
      },
    ];

    const history: ChatTurnInput[] = [];
    const emittedEventSets: Set<OrchestrationSseEventName>[] = [];

    for (const s of scenarios) {
      const events = new Set<OrchestrationSseEventName>();
      const classification = classifyRequest({
        presetId: s.preset,
        userMessage: s.prompt,
        history,
        systemInstruction: 'You are Zapp AI.',
        attachments: [],
        webResearchRequested: s.preset === 'zapp-research',
      });

      const res = await runMultiAgentOrchestration({
        userId: proUserId,
        conversationId: convSharedId,
        planTier: 'pro',
        presetId: s.preset,
        workspaceId: s.workspaceId,
        orchestrationMode: s.mode,
        baseSystemInstruction: 'You are Zapp AI.',
        saDomains: [],
        history: [...history],
        userMessage: s.prompt,
        attachments: [],
        classification,
        webResearchRequested: s.preset === 'zapp-research',
        adapterOverrides: overrides,
        onOrchestrationEvent: (evt) => events.add(evt),
        onMeta: () => {},
        onChunk: () => {},
      });

      assert.equal(res.snapshot.workspaceId, s.workspaceId);
      assert.equal(res.snapshot.effectiveMode, s.expectedEffectiveMode, `${s.workspaceId} mode mismatch`);
      assert.equal(res.snapshot.status, 'completed');
      assert.ok(
        res.snapshot.reviews.length >= s.expectReviewsMin,
        `Expected >= ${s.expectReviewsMin} reviews for ${s.workspaceId}, got ${res.snapshot.reviews.length}`
      );
      assert.ok(res.fullText.length > 20);
      assert.ok(events.has('task_completed'));

      history.push({ role: 'user', content: s.prompt }, { role: 'assistant', content: res.fullText });
      emittedEventSets.push(events);
    }

    // Also explicitly verify 'peer' and 'multiple' Judge modes
    for (const reviewMode of ['peer', 'multiple'] as ReviewMode[]) {
      const customWs = createWorkspaceForUser(proUserId, {
        name: `Judge ${reviewMode} Workspace`,
        activeAgentIds: ['agent-architect', 'agent-coder', 'agent-analyst', 'agent-researcher', 'agent-auditor'],
        defaultMode: 'parallel',
        reviewMode,
        limits: { maxAgents: 2, maxConcurrentCalls: 2, maxBudgetUsd: 0.3, maxReviews: 1 },
      });

      const cls = classifyRequest({
        presetId: 'zapp-reason',
        userMessage: 'Design an architecture and compare scaling trade-offs for webhook workers.',
        history: [],
        systemInstruction: 'You are Zapp AI.',
        attachments: [],
        webResearchRequested: false,
      });

      const r = await runMultiAgentOrchestration({
        userId: proUserId,
        conversationId: convSharedId,
        planTier: 'pro',
        presetId: 'zapp-reason',
        workspaceId: customWs.id,
        orchestrationMode: 'parallel',
        baseSystemInstruction: 'You are Zapp AI.',
        saDomains: [],
        history: [],
        userMessage: 'Design an architecture and compare scaling trade-offs for webhook workers.',
        attachments: [],
        classification: { ...cls, complexity: 'high' },
        webResearchRequested: false,
        adapterOverrides: overrides,
        onMeta: () => {},
        onChunk: () => {},
      });

      assert.equal(r.snapshot.reviewMode, reviewMode);
      assert.equal(r.snapshot.reviews.length, reviewMode === 'multiple' ? 2 : 1);
      deleteWorkspaceForUser(proUserId, customWs.id);
    }

    // Verify mid-conversation switching persisted all runs in chronological DESC order
    const allConvRuns = listRunsForConversation(proUserId, convSharedId);
    assert.ok(allConvRuns.length >= 16);
    const seenWsIds = new Set(allConvRuns.map((r) => r.workspaceId));
    for (const wsId of [
      'ws-general-intelligence',
      'ws-software-engineering',
      'ws-research-intelligence',
      'ws-business-entrepreneurship',
      'ws-creative-studio',
      'ws-education',
    ]) {
      assert.ok(seenWsIds.has(wsId), `Missing conversation run for preset workspace ${wsId}`);
    }
  });

  it('enforces HTTP auth, CSRF, Free-tier preset plan gating, 402 zero-credit guard, and atomic credit settlement/refund', async () => {
    // 1. HTTP contracts on AI & Orchestration endpoints
    const unauthChat = await fetch(`${baseUrl}/api/ai/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'ZappAI' },
      body: JSON.stringify({ message: 'Hello' }),
    });
    assert.equal(unauthChat.status, 401);

    const noCsrfChat = await fetch(`${baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${proToken}` },
      body: JSON.stringify({ message: 'Hello' }),
    });
    assert.equal(noCsrfChat.status, 403);

    const emptyMsgRes = await fetch(`${baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'ZappAI',
        Authorization: `Bearer ${proToken}`,
      },
      body: JSON.stringify({ message: '   ' }),
    });
    assert.equal(emptyMsgRes.status, 400);
    assert.equal(((await emptyMsgRes.json()) as { code: string }).code, 'EMPTY_MESSAGE');

    // 2. Free-tier user blocked cleanly on restricted presets (zapp-reason, zapp-research, zapp-vision)
    for (const restrictedPreset of ['zapp-reason', 'zapp-research', 'zapp-vision'] as PresetId[]) {
      const restrictedRes = await fetch(`${baseUrl}/api/ai/chat/stream`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZappAI',
          Authorization: `Bearer ${freeToken}`,
        },
        body: JSON.stringify({
          message: 'Test plan restriction',
          preset: restrictedPreset,
          workspaceId: 'ws-general-intelligence',
        }),
      });
      assert.equal(restrictedRes.status, 403, `Expected 403 for free user on ${restrictedPreset}`);
      assert.equal(((await restrictedRes.json()) as { code: string }).code, 'PLAN_RESTRICTED');
    }

    // Free-user credit balance MUST remain intact after blocked attempts
    assert.equal(getUserCreditSummary(freeUserId).totalRemaining, 100);

    // 3. Zero-credit user receives 402 INSUFFICIENT_CREDITS before provider execution
    const zeroRes = await fetch(`${baseUrl}/api/ai/chat/stream`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'ZappAI',
        Authorization: `Bearer ${zeroToken}`,
      },
      body: JSON.stringify({
        message: 'Should fail cleanly with 402',
        preset: 'zapp-fast',
      }),
    });
    assert.equal(zeroRes.status, 402);
    assert.equal(((await zeroRes.json()) as { code: string }).code, 'INSUFFICIENT_CREDITS');

    // 4. Atomic reservation + settlement + full refund verification
    const beforeWallet = getUserCreditSummary(proUserId);
    const proPlan = getPlanById('pro');
    const cls = classifyRequest({
      presetId: 'zapp-reason',
      userMessage: 'Architect resilient settlement service',
      history: [],
      systemInstruction: 'Sys',
      attachments: [],
      webResearchRequested: false,
    });
    const est = estimateRequestCredits({
      plan: proPlan,
      presetId: 'zapp-reason',
      classification: cls,
      promptText: 'Architect resilient settlement service',
      attachmentCount: 0,
      totalDocChars: 0,
      hasVisionAttachment: false,
      hasBinaryDocument: false,
      orchestration: { mode: 'parallel', reviewMode: 'single', maxAgents: 3, complexity: 'high' },
    });

    const reqSettleId = crypto.randomUUID();
    reserveCreditsAtomic({
      userId: proUserId,
      requestId: reqSettleId,
      estimatedCredits: est.estimatedCredits,
      taskCategory: est.taskCategory,
      userVisibleLabel: est.userVisibleLabel,
    });
    const actual = calculateActualCredits({
      providerId: 'gemini',
      modelId: 'gemini-3.1-flash-lite',
      promptTokens: 200,
      completionTokens: 150,
      taskCategory: est.taskCategory,
      hasVisionAttachment: false,
      hasBinaryDocument: false,
      reservedCap: est.estimatedCredits,
    });
    const settled = settleReservationAtomic({
      requestId: reqSettleId,
      userId: proUserId,
      actualCredits: actual.actualCredits,
      actualCostUsd: actual.actualCostUsd,
      userVisibleLabel: est.userVisibleLabel,
    });
    assert.equal(settled.summary.totalRemaining, beforeWallet.totalRemaining - settled.chargedCredits);

    const reqRefundId = crypto.randomUUID();
    reserveCreditsAtomic({
      userId: proUserId,
      requestId: reqRefundId,
      estimatedCredits: est.estimatedCredits,
      taskCategory: est.taskCategory,
      userVisibleLabel: est.userVisibleLabel,
    });
    const refundedResult = refundReservationAtomic({
      requestId: reqRefundId,
      userId: proUserId,
      reason: 'Simulated upstream outage refund',
    });
    assert.equal(refundedResult.summary.totalRemaining, settled.summary.totalRemaining);

    // 5. Ordinary user (proToken) is strictly blocked (403) from internal /api/workspaces while admin retains full access
    const nonAdminWsRes = await fetch(`${baseUrl}/api/workspaces`, {
      headers: { Authorization: `Bearer ${proToken}` },
    });
    assert.equal(nonAdminWsRes.status, 403);

    const wsHttpRes = await fetch(`${baseUrl}/api/workspaces`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(wsHttpRes.status, 200);
    const wsHttpJson = (await wsHttpRes.json()) as {
      workspaces: Array<{ id: string }>;
      agents: Array<{ id: string }>;
    };
    assert.ok(listWorkspacesForUser(proUserId).length >= 6);
    assert.ok(listAgentsForUser(proUserId).length >= 7);
    assert.ok(wsHttpJson.workspaces.length >= 6);
    assert.ok(wsHttpJson.agents.length >= 7);
    assert.equal(getWorkspaceByIdForUser(proUserId, null).id, 'ws-general-intelligence');

    // 6. Ordinary user blocked (403) from internal orchestration run logs
    const convRunsRes = await fetch(`${baseUrl}/api/conversations/${convSharedId}/runs`, {
      headers: { Authorization: `Bearer ${proToken}` },
    });
    assert.equal(convRunsRes.status, 403);
  });

  it('supports consensus mode, forces Judge review on consensus even if reviewMode is none, and triggers revision when Judge detects conflict/insufficient agreement', async () => {
    const consensusWs = createWorkspaceForUser(proUserId, {
      name: 'Consensus Cross-Check Workspace',
      activeAgentIds: ['agent-architect', 'agent-researcher', 'agent-analyst', 'agent-auditor'],
      defaultMode: 'consensus',
      reviewMode: 'none',
      limits: { maxAgents: 3, maxConcurrentCalls: 3, maxBudgetUsd: 0.4, maxReviews: 0 },
    });

    assert.equal(consensusWs.defaultMode, 'consensus');

    let judgeInvocationCount = 0;
    const conflictAdapter: AIProviderAdapter = {
      ...createSpecialistAwareMockAdapter('gemini'),
      generateStream: async (req, onChunk) => {
        let text = '';
        if (req.systemInstruction.includes('Architect coordinator')) {
          text = JSON.stringify({
            subtasks: [
              { id: 'c1', title: 'Independent Architecture Assessment', description: 'Evaluate scaling topology.', agentId: 'agent-architect', dependsOn: [], priority: 1 },
              { id: 'c2', title: 'Independent Evidence Check', description: 'Verify compliance figures.', agentId: 'agent-researcher', dependsOn: [], priority: 2 },
            ],
          });
        } else if (req.systemInstruction.includes('Quality Assurance Judge')) {
          judgeInvocationCount += 1;
          if (judgeInvocationCount === 1) {
            // Sloppy verdict='pass' WITH conflictsDetected & agreementIsInsufficient=true -> Judge MUST coerce to 'revise'
            text = JSON.stringify({
              verdict: 'pass',
              overallScore: 82,
              criteria: [{ criterion: 'Evidence & Consistency', score: 62, note: 'Agents disagreed on retention period.' }],
              issues: ['Missing primary source citation for retention term.'],
              conflictsDetected: ['Architect assumed 3 years; Researcher noted 5 years under SARS TAA.'],
              evidenceGaps: ['Verify SARS Tax Administration Act retention citation.'],
              agreementIsInsufficient: true,
              revisionTargets: [{ agentId: 'agent-architect', instruction: 'Align retention duration to SARS 5-year rule.' }],
              summary: 'Conflict detected; agreement alone is insufficient without statutory citation.',
            });
          } else {
            text = JSON.stringify({
              verdict: 'pass',
              overallScore: 95,
              criteria: [{ criterion: 'Evidence & Consistency', score: 95, note: 'Conflict resolved cleanly.' }],
              issues: [],
              conflictsDetected: [],
              evidenceGaps: [],
              agreementIsInsufficient: false,
              revisionTargets: [],
              summary: 'Revised specialist deliverables resolved statutory conflict.',
            });
          }
        } else if (req.systemInstruction.includes('SYNTHESIS PROTOCOL')) {
          text = 'Consensus Synthesis: Reconciled 5-year SARS retention standard across specialist outputs.';
        } else {
          text = `[Specialist Round ${judgeInvocationCount + 1}] Response for ${req.userMessage.slice(0, 50)}`;
        }
        onChunk(text);
        return { fullText: text, citations: [], searchExecuted: false, promptTokens: 90, completionTokens: 60 };
      },
    };

    const cls = classifyRequest({
      presetId: 'zapp-reason',
      userMessage: 'Cross-check SARS retention periods and webhook worker architecture via consensus.',
      history: [],
      systemInstruction: 'You are Zapp AI.',
      attachments: [],
      webResearchRequested: false,
    });

    const result = await runMultiAgentOrchestration({
      userId: proUserId,
      conversationId: convSharedId,
      planTier: 'pro',
      presetId: 'zapp-reason',
      workspaceId: consensusWs.id,
      orchestrationMode: 'consensus',
      baseSystemInstruction: 'You are Zapp AI.',
      saDomains: [],
      history: [],
      userMessage: 'Cross-check SARS retention periods and webhook worker architecture via consensus.',
      attachments: [],
      classification: { ...cls, complexity: 'high' },
      webResearchRequested: false,
      adapterOverrides: {
        gemini: conflictAdapter,
        deepseek: conflictAdapter,
        grok: conflictAdapter,
        openrouter: conflictAdapter,
        groq: conflictAdapter,
      },
      onMeta: () => {},
      onChunk: () => {},
    });

    assert.equal(result.snapshot.effectiveMode, 'consensus');
    assert.equal(result.snapshot.status, 'completed');
    assert.ok(result.snapshot.reviews.length >= 2, 'Expected initial conflict review + post-revision pass review');
    assert.equal(result.snapshot.reviews[0]?.verdict, 'revise');
    assert.equal(result.snapshot.reviews[0]?.agreementIsInsufficient, true);
    assert.ok((result.snapshot.reviews[0]?.conflictsDetected?.length || 0) > 0);
    assert.equal(result.snapshot.reviews[1]?.verdict, 'pass');
    assert.ok(result.fullText.includes('Consensus Synthesis'));

    deleteWorkspaceForUser(proUserId, consensusWs.id);
  });

  it('exposes Cloudflare, Cohere, and Mistral capabilities, validates CLOUDFLARE_ACCOUNT_ID gating, streams via router, and executes failover cleanly', async () => {
    const prevCfToken = process.env.CLOUDFLARE_API_TOKEN;
    const prevCfAccount = process.env.CLOUDFLARE_ACCOUNT_ID;
    const prevCohere = process.env.COHERE_API_KEY;
    const prevMistral = process.env.MISTRAL_API_KEY;

    try {
      process.env.CLOUDFLARE_API_TOKEN = 'test-cf-token-123';
      delete process.env.CLOUDFLARE_ACCOUNT_ID;
      process.env.COHERE_API_KEY = 'test-cohere-key-123';
      process.env.MISTRAL_API_KEY = 'test-mistral-key-123';

      const partialCatalog = getProviderCatalog();
      assert.equal(partialCatalog.find((p) => p.id === 'cloudflare')?.configured, false, 'Cloudflare requires both token and account ID');
      assert.equal(partialCatalog.find((p) => p.id === 'cohere')?.configured, true);
      assert.equal(partialCatalog.find((p) => p.id === 'mistral')?.configured, true);

      // Verify HTTP /api/admin/providers/cloudflare/test rejects cleanly when CLOUDFLARE_ACCOUNT_ID is missing
      const cfTestRes = await fetch(`${baseUrl}/api/admin/providers/cloudflare/test`, {
        method: 'POST',
        headers: { 'X-Requested-With': 'ZappAI', Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(cfTestRes.status, 400);

      process.env.CLOUDFLARE_ACCOUNT_ID = 'cf-account-xyz';
      const fullCatalog = getProviderCatalog();
      assert.equal(fullCatalog.find((p) => p.id === 'cloudflare')?.configured, true);

      const caps = getModelCapabilities();
      for (const providerId of ['cloudflare', 'cohere', 'mistral'] as const) {
        assert.ok(caps.some((m) => m.provider_id === providerId), `Expected seeded capabilities for ${providerId}`);
        let doneProvider = '';
        const streamed: string[] = [];
        const mockAdapter = createSpecialistAwareMockAdapter(providerId);
        await runRoutedAIChat({
          userId: proUserId,
          planTier: 'pro',
          presetId: 'zapp-fast',
          preferredProvider: providerId,
          bypassInFlightLock: true,
          systemInstruction: 'You are Zapp AI.',
          saDomains: [],
          history: [],
          userMessage: `Smoke prompt for ${providerId}`,
          attachments: [],
          webResearchRequested: false,
          adapterOverrides: { [providerId]: mockAdapter },
          callbacks: {
            onMeta: () => {},
            onChunk: (txt) => streamed.push(txt),
            onDone: (res) => {
              doneProvider = res.provider;
            },
          },
        });
        assert.equal(doneProvider, providerId);
        assert.ok(streamed.join('').length > 0);
      }

      // Automatic failover: Cohere hits 429 rate limit -> fails over seamlessly to Mistral mock adapter
      let failoverTarget = '';
      const failingCohere: AIProviderAdapter = {
        ...createSpecialistAwareMockAdapter('cohere'),
        generateStream: async () => {
          throw new ProviderRateLimitError('cohere', 'Rate limited upstream', 429, false);
        },
      };
      const workingMistral = createSpecialistAwareMockAdapter('mistral');
      await runRoutedAIChat({
        userId: proUserId,
        planTier: 'pro',
        presetId: 'zapp-fast',
        preferredProvider: 'cohere',
        bypassInFlightLock: true,
        systemInstruction: 'You are Zapp AI.',
        saDomains: [],
        history: [],
        userMessage: 'Failover resilience check',
        attachments: [],
        webResearchRequested: false,
        adapterOverrides: { cohere: failingCohere, mistral: workingMistral },
        callbacks: {
          onMeta: () => {},
          onChunk: () => {},
          onDone: (res) => {
            failoverTarget = res.provider;
          },
        },
      });
      assert.notEqual(failoverTarget, 'cohere');
      assert.ok(failoverTarget.length > 0);
    } finally {
      resetProviderHealth('cloudflare');
      resetProviderHealth('cohere');
      resetProviderHealth('mistral');
      if (prevCfToken === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
      else process.env.CLOUDFLARE_API_TOKEN = prevCfToken;
      if (prevCfAccount === undefined) delete process.env.CLOUDFLARE_ACCOUNT_ID;
      else process.env.CLOUDFLARE_ACCOUNT_ID = prevCfAccount;
      if (prevCohere === undefined) delete process.env.COHERE_API_KEY;
      else process.env.COHERE_API_KEY = prevCohere;
      if (prevMistral === undefined) delete process.env.MISTRAL_API_KEY;
      else process.env.MISTRAL_API_KEY = prevMistral;
    }
  });

  it('exercises mounted unified tools API (math_eval, js_sandbox, data_analyze, SSRF block, approval workflow), routing simulation, and admin credit allocation', async () => {
    // 1. Tool catalog HTTP endpoint (proves createToolsRouter is mounted)
    const catRes = await fetch(`${baseUrl}/api/tools/catalog`, {
      headers: { Authorization: `Bearer ${proToken}` },
    });
    assert.equal(catRes.status, 200);
    const catJson = (await catRes.json()) as { tools: Array<{ id: string }> };
    assert.ok(catJson.tools.some((t) => t.id === 'math_eval'));
    assert.ok(catJson.tools.some((t) => t.id === 'js_sandbox'));
    assert.ok(catJson.tools.some((t) => t.id === 'http_webhook_call'));

    // 2. Direct sandboxed execution: math_eval, js_sandbox, data_analyze
    const mathRes = await fetch(`${baseUrl}/api/tools/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'ZappAI', Authorization: `Bearer ${proToken}` },
      body: JSON.stringify({ toolId: 'math_eval', args: { expression: 'round(150000 * 0.15) + 4200' } }),
    });
    assert.equal(mathRes.status, 200);
    const mathBody = (await mathRes.json()) as { outcome: { status: string; data: { result: number } } };
    assert.equal(mathBody.outcome.status, 'executed');
    assert.equal(mathBody.outcome.data.result, 26700);

    const jsRes = await fetch(`${baseUrl}/api/tools/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'ZappAI', Authorization: `Bearer ${proToken}` },
      body: JSON.stringify({ toolId: 'js_sandbox', args: { code: 'const x = 6 * 7; return { answer: x };' } }),
    });
    assert.equal(jsRes.status, 200);
    const jsBody = (await jsRes.json()) as { outcome: { status: string; data: { result: { answer: number } } } };
    assert.equal(jsBody.outcome.status, 'executed');
    assert.equal(jsBody.outcome.data.result.answer, 42);

    const dataRes = await fetch(`${baseUrl}/api/tools/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'ZappAI', Authorization: `Bearer ${proToken}` },
      body: JSON.stringify({ toolId: 'data_analyze', args: { data: 'Month,Revenue\nJan,10000\nFeb,25000' } }),
    });
    assert.equal(dataRes.status, 200);
    const dataBody = (await dataRes.json()) as {
      outcome: { status: string; data: { rowCount: number; numericSummary: { Revenue?: { sum: number } } } };
    };
    assert.equal(dataBody.outcome.status, 'executed');
    assert.equal(dataBody.outcome.data.rowCount, 2);
    assert.equal(dataBody.outcome.data.numericSummary.Revenue?.sum, 35000);

    // 3. SSRF prevention on web_fetch targeting cloud metadata IP
    const ssrfRes = await fetch(`${baseUrl}/api/tools/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'ZappAI', Authorization: `Bearer ${proToken}` },
      body: JSON.stringify({ toolId: 'web_fetch', args: { url: 'http://169.254.169.254/latest/meta-data/' } }),
    });
    assert.equal(ssrfRes.status, 400);
    const ssrfBody = (await ssrfRes.json()) as { outcome: { status: string } };
    assert.equal(ssrfBody.outcome.status, 'blocked');

    // 4. Approval queue workflow on external webhook tool
    const webhookRes = await fetch(`${baseUrl}/api/tools/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'ZappAI', Authorization: `Bearer ${proToken}` },
      body: JSON.stringify({
        toolId: 'http_webhook_call',
        args: { url: 'https://example.com/webhook', method: 'POST', payload: { ping: true } },
      }),
    });
    assert.equal(webhookRes.status, 202);
    const webhookBody = (await webhookRes.json()) as { outcome: { status: string; approvalId: string } };
    assert.equal(webhookBody.outcome.status, 'pending_approval');
    assert.ok(webhookBody.outcome.approvalId);

    const decideRes = await fetch(`${baseUrl}/api/tools/approvals/${webhookBody.outcome.approvalId}/decide`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'ZappAI', Authorization: `Bearer ${proToken}` },
      body: JSON.stringify({ decision: 'denied', note: 'Simulation denied outbound test webhook.' }),
    });
    assert.equal(decideRes.status, 200);
    const decideBody = (await decideRes.json()) as { approval: { status: string } };
    assert.equal(decideBody.approval.status, 'denied');

    // 5. Admin routing simulator endpoint (RBAC enforced)
    const nonAdminSimRes = await fetch(`${baseUrl}/api/admin/routing/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'ZappAI', Authorization: `Bearer ${proToken}` },
      body: JSON.stringify({ prompt: 'Write TypeScript code', preset: 'zapp-reason' }),
    });
    assert.equal(nonAdminSimRes.status, 403);

    const adminSimRes = await fetch(`${baseUrl}/api/admin/routing/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'ZappAI', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ prompt: 'Write TypeScript code', preset: 'zapp-reason' }),
    });
    assert.equal(adminSimRes.status, 200);
    const adminSimJson = (await adminSimRes.json()) as {
      winningCandidate: { providerId: string; modelId: string };
      candidatesEvaluated: unknown[];
    };
    assert.ok(adminSimJson.winningCandidate.providerId);
    assert.ok(Array.isArray(adminSimJson.candidatesEvaluated));

    // 6. Admin credit allocation to user
    const beforeFree = getUserCreditSummary(freeUserId);
    const adjusted = applyAdminCreditAdjustment({
      userId: freeUserId,
      transactionType: 'promo_credit',
      bucket: 'topup',
      amount: 250,
      reason: 'E2E Admin credit grant test',
      adminId: adminUserId,
    });
    assert.equal(adjusted.topupRemaining, beforeFree.topupRemaining + 250);
    assert.equal(adjusted.totalRemaining, beforeFree.totalRemaining + 250);
  });
});
