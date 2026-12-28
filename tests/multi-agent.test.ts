import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import http from 'http';
import express from 'express';
import { createSession, verifyCsrfHeader } from '../server/auth.ts';
import { db, initDatabase } from '../server/db.ts';
import { resetProviderHealth } from '../server/ai/health.ts';
import type { AIProviderAdapter, ProviderConfig } from '../server/ai/types.ts';
import {
  createCustomAgent,
  createWorkspaceForUser,
  deleteWorkspaceForUser,
  duplicateWorkspaceForUser,
  getWorkspaceByIdForUser,
  listAgentsForUser,
  listWorkspacesForUser,
  updateWorkspaceForUser,
} from '../server/agents/registry.ts';
import { planOrchestrationTask } from '../server/agents/planner.ts';
import {
  getOrchestrationRunSnapshot,
  runMultiAgentOrchestration,
} from '../server/agents/orchestrator.ts';
import { createOrchestrationRouter } from '../server/routes/orchestration.ts';
import { classifyRequest } from '../server/ai/classifier.ts';
import type { OrchestrationSseEventName } from '../shared/orchestration.ts';

initDatabase();

const userAId = `ma-user-a-${crypto.randomUUID()}`;
const userBId = `ma-user-b-${crypto.randomUUID()}`;
const convAId = `ma-conv-a-${crypto.randomUUID()}`;
let tokenA = '';
let tokenB = '';
let server: http.Server;
let baseUrl = '';

function createDelayedMockAdapter(
  id: AIProviderAdapter['id'],
  handler: (req: { userMessage: string; systemInstruction: string; model: string; signal?: AbortSignal }) => Promise<string>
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
      const text = await handler({
        userMessage: req.userMessage,
        systemInstruction: req.systemInstruction,
        model: req.model,
        signal: req.signal,
      });
      return {
        fullText: text,
        citations: [],
        promptTokens: 60,
        completionTokens: 45,
        providerId: id,
        model: req.model,
      };
    },
    generateStream: async (req, onChunk) => {
      const text = await handler({
        userMessage: req.userMessage,
        systemInstruction: req.systemInstruction,
        model: req.model,
        signal: req.signal,
      });
      onChunk(text);
      return {
        fullText: text,
        citations: [],
        promptTokens: 60,
        completionTokens: 45,
      };
    },
    streamChat: async (req, onChunk) => {
      const text = await handler({
        userMessage: req.userMessage,
        systemInstruction: req.systemInstruction,
        model: req.model,
        signal: req.signal,
      });
      onChunk(text);
      return {
        fullText: text,
        citations: [],
        promptTokens: 60,
        completionTokens: 45,
      };
    },
  };
}

describe('Zapp AI Multi-Agent Orchestration Platform Suite', () => {
  before(async () => {
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO users (id, email, password_hash, full_name, role, plan_tier, preferred_language, theme_preference, memory_enabled, status, created_at)
      VALUES (?, ?, 'hash', 'Agent Architect A', 'admin', 'pro', 'en', 'dark', 1, 'active', ?)
    `).run(userAId, `${userAId}@test.local`, now);

    db.prepare(`
      INSERT INTO users (id, email, password_hash, full_name, role, plan_tier, preferred_language, theme_preference, memory_enabled, status, created_at)
      VALUES (?, ?, 'hash', 'Agent Tester B', 'user', 'pro', 'en', 'dark', 1, 'active', ?)
    `).run(userBId, `${userBId}@test.local`, now);

    db.prepare(`
      INSERT INTO conversations (id, user_id, title, preset, research_enabled, created_at, updated_at)
      VALUES (?, ?, 'Multi-Agent Test Conv', 'zapp-fast', 0, ?, ?)
    `).run(convAId, userAId, now, now);

    tokenA = createSession(userAId).rawToken;
    tokenB = createSession(userBId).rawToken;

    const app = express();
    app.use(express.json());
    app.use('/api', verifyCsrfHeader);
    app.use('/api', createOrchestrationRouter(() => true));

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
    resetProviderHealth('gemini');
    resetProviderHealth('deepseek');
    resetProviderHealth('grok');
    resetProviderHealth('openrouter');
    db.prepare(`DELETE FROM orchestration_runs WHERE user_id IN (?, ?)`).run(userAId, userBId);
    db.prepare(`DELETE FROM agent_workspaces WHERE user_id IN (?, ?)`).run(userAId, userBId);
    db.prepare(`DELETE FROM agent_definitions WHERE user_id IN (?, ?)`).run(userAId, userBId);
    db.prepare(`DELETE FROM admin_audit_logs WHERE actor_user_id IN (?, ?)`).run(userAId, userBId);
    db.prepare(`DELETE FROM routing_events WHERE user_id IN (?, ?)`).run(userAId, userBId);
    db.prepare(`DELETE FROM usage_logs WHERE user_id IN (?, ?)`).run(userAId, userBId);
    db.prepare(`DELETE FROM error_logs WHERE user_id IN (?, ?)`).run(userAId, userBId);
    db.prepare(`DELETE FROM users WHERE id IN (?, ?)`).run(userAId, userBId);
  });

  it('seeds all 7 specialist agents and 6 preset workspaces, and enforces user isolation on Workspace/Agent CRUD', () => {
    const agents = listAgentsForUser(userAId);
    for (const requiredId of [
      'agent-architect',
      'agent-researcher',
      'agent-coder',
      'agent-business',
      'agent-creative',
      'agent-analyst',
      'agent-auditor',
    ]) {
      assert.ok(agents.some((a) => a.id === requiredId), `Missing seeded agent ${requiredId}`);
    }

    const workspaces = listWorkspacesForUser(userAId);
    for (const requiredWs of [
      'ws-general-intelligence',
      'ws-software-engineering',
      'ws-research-intelligence',
      'ws-business-entrepreneurship',
      'ws-creative-studio',
      'ws-education',
    ]) {
      assert.ok(workspaces.some((w) => w.id === requiredWs), `Missing seeded workspace ${requiredWs}`);
    }

    // Preset workspace cannot be overwritten by regular user
    assert.throws(
      () => updateWorkspaceForUser(userAId, 'ws-general-intelligence', { name: 'Hacked Preset' }, false),
      /cannot be overwritten/i
    );

    // Duplicate & customize
    const duplicated = duplicateWorkspaceForUser(userAId, 'ws-software-engineering', 'My Engineering Squad');
    assert.equal(duplicated.isSystem, false);
    assert.equal(duplicated.userId, userAId);

    const updated = updateWorkspaceForUser(userAId, duplicated.id, {
      defaultMode: 'parallel',
      reviewMode: 'single',
      limits: { maxAgents: 3, maxConcurrentCalls: 2, maxBudgetUsd: 0.15, maxReviews: 1 },
    });
    assert.equal(updated.defaultMode, 'parallel');
    assert.equal(updated.limits.maxAgents, 3);

    // User B cannot see, update, or delete User A's custom workspace
    const userBWorkspaces = listWorkspacesForUser(userBId);
    assert.equal(userBWorkspaces.some((w) => w.id === duplicated.id), false);
    assert.throws(
      () => updateWorkspaceForUser(userBId, duplicated.id, { name: 'Steal' }, false),
      /denied/i
    );
    assert.throws(() => deleteWorkspaceForUser(userBId, duplicated.id), /denied/i);

    // Custom agent creation scoped to User A
    const customAgent = createCustomAgent(userAId, {
      name: 'Compliance Counsel',
      role: 'POPIA & Statutory Advisor',
      systemInstructions: 'Verify South African POPIA and statutory obligations strictly.',
    });
    assert.equal(listAgentsForUser(userAId).some((a) => a.id === customAgent.id), true);
    assert.equal(listAgentsForUser(userBId).some((a) => a.id === customAgent.id), false);

    assert.equal(deleteWorkspaceForUser(userAId, duplicated.id), true);
  });

  it('keeps simple prompts on fast single-agent path and runs real concurrent parallel specialists with cap enforcement', async () => {
    const simpleClassification = classifyRequest({
      presetId: 'zapp-fast',
      userMessage: 'What is 15% VAT on R1,000?',
      history: [],
      systemInstruction: 'System',
      attachments: [],
      webResearchRequested: false,
    });

    const singlePlan = await planOrchestrationTask({
      userId: userAId,
      planTier: 'pro',
      presetId: 'zapp-fast',
      workspace: getWorkspaceByIdForUser(userAId, 'ws-general-intelligence'),
      availableAgents: listAgentsForUser(userAId),
      requestedMode: 'auto',
      userMessage: 'What is 15% VAT on R1,000?',
      history: [],
      attachments: [],
      classification: simpleClassification,
      webResearchRequested: false,
    });
    assert.equal(singlePlan.plan.strategy, 'single');
    assert.equal(singlePlan.usedLlmPlanner, false);
    assert.equal(singlePlan.plan.subtasks.length, 1);

    // Create custom parallel workspace with maxConcurrentCalls = 2 and 3 specialists
    const parallelWs = createWorkspaceForUser(userAId, {
      name: 'Concurrent Spec Team',
      activeAgentIds: ['agent-architect', 'agent-researcher', 'agent-coder', 'agent-analyst', 'agent-auditor'],
      defaultMode: 'parallel',
      reviewMode: 'single',
      limits: { maxAgents: 3, maxConcurrentCalls: 2, maxBudgetUsd: 0.4, maxReviews: 1 },
    });

    let activeConcurrent = 0;
    let maxObservedConcurrent = 0;
    const eventsEmitted: OrchestrationSseEventName[] = [];

    const mockAdapter = createDelayedMockAdapter('gemini', async ({ userMessage, systemInstruction }) => {
      if (systemInstruction.includes('Architect coordinator')) {
        return JSON.stringify({
          subtasks: [
            { id: 't1', title: 'Research Scope', description: 'Verify compliance constraints.', agentId: 'agent-researcher', dependsOn: [], priority: 1 },
            { id: 't2', title: 'Build API Module', description: 'Design TypeScript endpoint.', agentId: 'agent-coder', dependsOn: [], priority: 2 },
            { id: 't3', title: 'Cost & Scaling Analysis', description: 'Estimate latency and throughput.', agentId: 'agent-analyst', dependsOn: [], priority: 3 },
          ],
        });
      }
      if (systemInstruction.includes('Quality Assurance Judge')) {
        return JSON.stringify({
          verdict: 'pass',
          overallScore: 93,
          criteria: [{ criterion: 'Completeness', score: 93, note: 'All 3 workstreams coherent.' }],
          issues: [],
          revisionTargets: [],
          summary: 'Verified clean technical & quantitative alignment.',
        });
      }
      if (systemInstruction.includes('SYNTHESIS PROTOCOL')) {
        return `Unified Solution for "${userMessage.slice(0, 30)}": Research, TypeScript API, and scaling numbers integrated cleanly.`;
      }
      activeConcurrent += 1;
      maxObservedConcurrent = Math.max(maxObservedConcurrent, activeConcurrent);
      await new Promise((r) => setTimeout(r, 40));
      activeConcurrent -= 1;
      return `Completed specialist work cleanly.`;
    });

    const result = await runMultiAgentOrchestration({
      userId: userAId,
      conversationId: convAId,
      planTier: 'pro',
      presetId: 'zapp-fast',
      workspaceId: parallelWs.id,
      orchestrationMode: 'parallel',
      baseSystemInstruction: 'You are Zapp AI.',
      saDomains: [],
      history: [],
      userMessage: 'Design a full-stack payment microservice architecture and compare scaling trade-offs.',
      attachments: [],
      classification: { ...simpleClassification, complexity: 'high', taskType: 'coding' },
      webResearchRequested: false,
      adapterOverrides: {
        gemini: mockAdapter,
        deepseek: mockAdapter,
        grok: mockAdapter,
        openrouter: mockAdapter,
      },
      onOrchestrationEvent: (evt) => eventsEmitted.push(evt),
      onMeta: () => {},
      onChunk: () => {},
    });

    // Verify genuine concurrent execution capped strictly by maxConcurrentCalls = 2
    assert.equal(maxObservedConcurrent, 2);
    assert.equal(result.snapshot.effectiveMode, 'parallel');
    assert.equal(result.snapshot.agents.length, 3);
    assert.equal(result.snapshot.reviews.length, 1);
    assert.equal(result.snapshot.reviews[0].overallScore, 93);
    assert.match(result.fullText, /Unified Solution/);

    for (const expectedEvt of [
      'task_created',
      'task_started',
      'planning_started',
      'plan_completed',
      'agent_assigned',
      'agent_started',
      'agent_completed',
      'review_started',
      'review_completed',
      'synthesis_started',
      'response_chunk',
      'task_completed',
    ] as OrchestrationSseEventName[]) {
      assert.ok(eventsEmitted.includes(expectedEvt), `Missing SSE lifecycle event: ${expectedEvt}`);
    }

    // Strict run snapshot user isolation
    assert.ok(getOrchestrationRunSnapshot(userAId, result.runId));
    assert.equal(getOrchestrationRunSnapshot(userBId, result.runId), null);

    deleteWorkspaceForUser(userAId, parallelWs.id);
  });

  it('executes sequential DAG dependencies in order, passes SharedContext forward, runs Judge revision loops, and tolerates partial failure', async () => {
    const seqWs = createWorkspaceForUser(userAId, {
      name: 'Sequential & Revision Team',
      activeAgentIds: ['agent-architect', 'agent-researcher', 'agent-coder', 'agent-business', 'agent-auditor'],
      defaultMode: 'sequential',
      reviewMode: 'multiple',
      limits: { maxAgents: 3, maxConcurrentCalls: 2, maxBudgetUsd: 0.5, maxReviews: 2 },
    });

    const executionOrder: string[] = [];
    let judgeCallCounter = 0;
    let coderAttempts = 0;

    const seqMock = createDelayedMockAdapter('gemini', async ({ userMessage, systemInstruction }) => {
      if (systemInstruction.includes('Architect coordinator')) {
        return JSON.stringify({
          subtasks: [
            { id: 'step-1', title: 'Step 1 Research', description: 'Gather constraints.', agentId: 'agent-researcher', dependsOn: [], priority: 1 },
            { id: 'step-2', title: 'Step 2 Implementation', description: 'Implement using step-1 context.', agentId: 'agent-coder', dependsOn: ['step-1'], priority: 2 },
            { id: 'step-3', title: 'Step 3 Business', description: 'Optional commercial rollout.', agentId: 'agent-business', dependsOn: ['step-2'], priority: 3 },
          ],
        });
      }
      if (systemInstruction.includes('Quality Assurance Judge')) {
        judgeCallCounter += 1;
        // Round 1 requests revision on agent-coder; Round 2 passes!
        if (judgeCallCounter <= 2 && !userMessage.includes('V2_FIXED_IMPLEMENTATION')) {
          return JSON.stringify({
            verdict: 'revise',
            overallScore: 68,
            criteria: [{ criterion: 'Edge Cases', score: 68, note: 'Missing idempotency guard.' }],
            issues: ['Missing idempotency guard in Step 2'],
            revisionTargets: [{ agentId: 'agent-coder', instruction: 'Add idempotency key validation.' }],
            summary: 'Requires idempotency fix in coding step.',
          });
        }
        return JSON.stringify({
          verdict: 'pass',
          overallScore: 95,
          criteria: [{ criterion: 'Edge Cases', score: 95, note: 'Idempotency verified.' }],
          issues: [],
          revisionTargets: [],
          summary: 'Revision resolved all concerns.',
        });
      }
      if (systemInstruction.includes('SYNTHESIS PROTOCOL')) {
        assert.ok(userMessage.includes('V2_FIXED_IMPLEMENTATION'));
        return 'Final sequential architecture with verified idempotency and partial business fallback.';
      }

      if (systemInstruction.includes('Research Agent')) {
        executionOrder.push('research');
        return 'RESEARCH_ANCHOR_FACT: POPIA Section 19 safeguard required.';
      }
      if (systemInstruction.includes('Coding Agent')) {
        coderAttempts += 1;
        executionOrder.push(`coder-${coderAttempts}`);
        // Verify downstream specialist received SharedContext from Research Agent!
        assert.ok(userMessage.includes('RESEARCH_ANCHOR_FACT'), 'Downstream sequential agent missing upstream context!');
        if (userMessage.includes('TARGETED AUDITOR REVISION REQUEST')) {
          return 'V2_FIXED_IMPLEMENTATION with idempotency keys.';
        }
        return 'Initial implementation draft.';
      }
      if (systemInstruction.includes('Business Agent')) {
        executionOrder.push('business-fail');
        throw new Error('Business provider temporary failure');
      }
      return 'Fallback';
    });

    const classification = classifyRequest({
      presetId: 'zapp-reason',
      userMessage: 'Build POPIA compliant API step by step.',
      history: [],
      systemInstruction: 'System',
      attachments: [],
      webResearchRequested: false,
    });

    const seqRes = await runMultiAgentOrchestration({
      userId: userAId,
      conversationId: convAId,
      planTier: 'pro',
      presetId: 'zapp-reason',
      workspaceId: seqWs.id,
      orchestrationMode: 'sequential',
      baseSystemInstruction: 'You are Zapp AI.',
      saDomains: [],
      history: [],
      userMessage: 'Build POPIA compliant API step by step.',
      attachments: [],
      classification: { ...classification, complexity: 'high' },
      webResearchRequested: false,
      adapterOverrides: {
        gemini: seqMock,
        deepseek: seqMock,
        grok: seqMock,
        openrouter: seqMock,
      },
      onMeta: () => {},
      onChunk: () => {},
    });

    assert.equal(executionOrder[0], 'research');
    assert.equal(executionOrder[1], 'coder-1');
    // Step 3 failed gracefully -> run completes cleanly as 'partial' with verified output!
    assert.equal(seqRes.snapshot.status, 'partial');
    assert.ok(seqRes.snapshot.reviews.length >= 2);
    assert.equal(seqRes.snapshot.reviews[seqRes.snapshot.reviews.length - 1].overallScore, 95);
    assert.match(seqRes.fullText, /Final sequential architecture/);

    deleteWorkspaceForUser(userAId, seqWs.id);
  });

  it('handles AbortSignal cancellation cleanly without hanging and serves HTTP Workspace/Run endpoints safely', async () => {
    const controller = new AbortController();
    const events: string[] = [];

    const slowMock = createDelayedMockAdapter('gemini', async ({ signal }) => {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 120);
        signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(new Error('Generation stopped by user.'));
        }, { once: true });
      });
      return 'Should be cancelled';
    });

    const classification = classifyRequest({
      presetId: 'zapp-fast',
      userMessage: 'Cancel me cleanly',
      history: [],
      systemInstruction: 'System',
      attachments: [],
      webResearchRequested: false,
    });

    setTimeout(() => controller.abort(), 15);
    await assert.rejects(
      async () =>
        runMultiAgentOrchestration({
          userId: userAId,
          conversationId: convAId,
          planTier: 'pro',
          presetId: 'zapp-fast',
          workspaceId: 'ws-general-intelligence',
          orchestrationMode: 'single',
          baseSystemInstruction: 'You are Zapp AI.',
          saDomains: [],
          history: [],
          userMessage: 'Cancel me cleanly',
          attachments: [],
          classification,
          webResearchRequested: false,
          signal: controller.signal,
          adapterOverrides: {
            gemini: slowMock,
            openrouter: slowMock,
            grok: slowMock,
          },
          onOrchestrationEvent: (e) => events.push(e),
          onMeta: () => {},
          onChunk: () => {},
        }),
      /aborted|stopped/i
    );
    assert.ok(events.includes('task_cancelled'));

    // Ordinary non-admin userB is strictly denied (403) from internal workspace & orchestration APIs
    const nonAdminList = await fetch(`${baseUrl}/api/workspaces`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(nonAdminList.status, 403);

    const nonAdminUsage = await fetch(`${baseUrl}/api/orchestration/usage`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(nonAdminUsage.status, 403);

    // Admin HTTP endpoints contract + isolation check
    const listRes = await fetch(`${baseUrl}/api/workspaces`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as { workspaces: Array<{ id: string }>; agents: Array<{ id: string }> };
    assert.ok(listJson.workspaces.length >= 6);
    assert.ok(listJson.agents.length >= 7);

    const createRes = await fetch(`${baseUrl}/api/workspaces`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'ZappAI',
        Authorization: `Bearer ${tokenA}`,
      },
      body: JSON.stringify({
        name: 'HTTP Created Workspace',
        activeAgentIds: ['agent-researcher', 'agent-coder'],
        defaultMode: 'parallel',
        reviewMode: 'single',
      }),
    });
    assert.equal(createRes.status, 201);
    const createdJson = (await createRes.json()) as { workspace: { id: string } };

    // Ordinary user B gets 403 when trying to delete admin A's workspace over HTTP
    const forbiddenDel = await fetch(`${baseUrl}/api/workspaces/${createdJson.workspace.id}`, {
      method: 'DELETE',
      headers: {
        'X-Requested-With': 'ZappAI',
        Authorization: `Bearer ${tokenB}`,
      },
    });
    assert.equal(forbiddenDel.status, 403);

    // Admin A deletes cleanly
    const cleanDel = await fetch(`${baseUrl}/api/workspaces/${createdJson.workspace.id}`, {
      method: 'DELETE',
      headers: {
        'X-Requested-With': 'ZappAI',
        Authorization: `Bearer ${tokenA}`,
      },
    });
    assert.equal(cleanDel.status, 200);

    // Usage endpoint returns real numbers for admin
    const usageRes = await fetch(`${baseUrl}/api/orchestration/usage`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(usageRes.status, 200);
    const usageJson = (await usageRes.json()) as { summary: { totalRuns: number } };
    assert.ok(usageJson.summary.totalRuns >= 2);
  });
});
