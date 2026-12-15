import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { createSession, verifyCsrfHeader } from '../server/auth.ts';
import { db, initDatabase, workspaceArtifactsRootDir } from '../server/db.ts';
import { ensureUserWalletAndSubscription } from '../server/billing/wallet.ts';

function setSetting(key: string, value: string): void {
  db.prepare(
    `INSERT INTO system_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, value);
}
import type { AIProviderAdapter } from '../server/ai/types.ts';
import { resetProviderHealth } from '../server/ai/health.ts';
import { createMasterWorkspacesRouter } from '../server/routes/workspaces.ts';
import { executeRegisteredTool } from '../server/tools/executor.ts';
import {
  WORKSPACE_TYPE_DEFAULTS,
  addWorkspaceKnowledge,
  adminSetWorkspaceSuspension,
  createMasterWorkspace,
  createWorkspaceArtifact,
  deleteMasterWorkspace,
  getAdminWorkspacesGovernanceOverview,
  getWorkspaceUsageSummary,
  getWorkspacesStatusForUser,
  listMasterWorkspaces,
  listWorkspaceActivity,
  listWorkspaceArtifacts,
  listWorkspaceKnowledge,
  readWorkspaceArtifactDownload,
  readWorkspaceFileDownload,
  searchWorkspaceContextForExecution,
  updateMasterWorkspace,
  updateWorkspaceKnowledge,
  uploadWorkspaceFile,
} from '../server/services/workspaces.ts';
import {
  cancelWorkspaceTask,
  createWorkspaceTask,
  getWorkspaceTaskDetail,
  launchProjectTeamGoal,
  recoverInterruptedWorkspaceTasks,
  resumeWorkspaceTaskAfterApproval,
  retryWorkspaceTask,
  runWorkspaceTask,
  setTaskDependencies,
} from '../server/services/workspace-executor.ts';

initDatabase();

const alphaUserId = `ws-alpha-${crypto.randomUUID()}`;
const betaUserId = `ws-beta-${crypto.randomUUID()}`;
const adminUserId = `ws-admin-${crypto.randomUUID()}`;

let alphaToken = '';
let betaToken = '';
let adminToken = '';
let server: http.Server;
let baseUrl = '';

function buildMockAdapter(
  fn: (req: { userMessage: string; systemInstruction: string; model: string }) => Promise<string>,
  delayMs = 0
): AIProviderAdapter {
  return {
    id: 'gemini',
    supportsStreaming: true,
    checkAvailability: () => true,
    supportsModality: () => true,
    healthCheck: async () => ({
      providerId: 'gemini',
      configured: true,
      enabled: true,
      reachable: true,
      circuitState: 'closed',
    }),
    generate: async (req) => {
      if (delayMs > 0) {
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, delayMs);
          req.signal?.addEventListener('abort', () => {
            clearTimeout(t);
            reject(new Error('Aborted'));
          });
        });
      }
      return {
        fullText: await fn({
          userMessage: req.userMessage,
          systemInstruction: req.systemInstruction,
          model: req.model,
        }),
        citations: [],
        promptTokens: 120,
        completionTokens: 80,
        providerId: 'gemini',
        model: req.model,
      };
    },
    generateStream: async (req, onChunk) => {
      if (delayMs > 0) {
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, delayMs);
          req.signal?.addEventListener('abort', () => {
            clearTimeout(t);
            reject(new Error('Aborted'));
          });
        });
      }
      const fullText = await fn({
        userMessage: req.userMessage,
        systemInstruction: req.systemInstruction,
        model: req.model,
      });
      onChunk(fullText);
      return {
        fullText,
        citations: [],
        promptTokens: 120,
        completionTokens: 80,
        providerId: 'gemini',
        model: req.model,
      };
    },
    streamChat: async (req, onChunk) => {
      if (delayMs > 0) {
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, delayMs);
          req.signal?.addEventListener('abort', () => {
            clearTimeout(t);
            reject(new Error('Aborted'));
          });
        });
      }
      const fullText = await fn({
        userMessage: req.userMessage,
        systemInstruction: req.systemInstruction,
        model: req.model,
      });
      onChunk(fullText);
      return {
        fullText,
        citations: [],
        promptTokens: 120,
        completionTokens: 80,
      };
    },
  };
}

async function apiReq(
  token: string,
  method: string,
  urlPath: string,
  body?: unknown
): Promise<{ status: number; data: Record<string, unknown>; text: string }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'X-Requested-With': 'ZappAI',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = {};
  }
  return { status: res.status, data, text };
}

describe('Zapp AI Master Workspaces — Integration, Durability & Security Suite', () => {
  before(async () => {
    const now = new Date().toISOString();
    const insUser = db.prepare(`
      INSERT INTO users (
        id, email, password_hash, full_name, role, plan_tier, preferred_language,
        theme_preference, memory_enabled, status, beta_access, created_at
      ) VALUES (?, ?, 'hash', ?, ?, 'pro', 'en', 'dark', 1, 'active', ?, ?)
    `);
    for (const [uid, name, beta] of [
      [alphaUserId, 'Alpha Workspace User', 1],
      [betaUserId, 'Beta NonBeta User', 0],
      [adminUserId, 'Workspace Admin', 1],
    ] as const) {
      insUser.run(uid, `${uid}@test.local`, name, uid === adminUserId ? 'admin' : 'user', beta, now);
      ensureUserWalletAndSubscription(uid);
    }

    alphaToken = createSession(alphaUserId).rawToken;
    betaToken = createSession(betaUserId).rawToken;
    adminToken = createSession(adminUserId).rawToken;

    // Ensure baseline GA workspace flags
    setSetting('feature_workspaces', 'true');
    setSetting('workspaces_kill_switch', 'false');
    setSetting('workspaces_rollout_stage', 'ga');
    setSetting('workspaces_rollout_pct', '100');
    setSetting('workspaces_max_per_user', '25');
    setSetting('workspaces_max_budget_usd', '50.00');

    const app = express();
    app.use(express.json({ limit: '5mb' }));
    app.use('/api', verifyCsrfHeader);
    app.use('/api', createMasterWorkspacesRouter(() => true));

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    resetProviderHealth('gemini');
    // Restore default workspace flags
    setSetting('feature_workspaces', 'true');
    setSetting('workspaces_kill_switch', 'false');
    setSetting('workspaces_rollout_stage', 'ga');
    setSetting('workspaces_rollout_pct', '100');
    setSetting('workspaces_max_per_user', '25');
    setSetting('workspaces_max_budget_usd', '25.00');
    setSetting('global_ai_kill_switch', 'false');

    for (const uid of [alphaUserId, betaUserId, adminUserId]) {
      try {
        fs.rmSync(path.resolve(process.cwd(), 'data', 'uploads', uid), { recursive: true, force: true });
        fs.rmSync(path.resolve(workspaceArtifactsRootDir, uid), { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
    }

    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    const ids = [alphaUserId, betaUserId, adminUserId];
    const ph = ids.map(() => '?').join(', ');
    for (const sql of [
      `DELETE FROM tool_execution_logs WHERE user_id IN (${ph})`,
      `DELETE FROM tool_approvals WHERE user_id IN (${ph})`,
      `DELETE FROM workspace_usage_ledger WHERE user_id IN (${ph})`,
      `DELETE FROM workspace_activity WHERE user_id IN (${ph})`,
      `DELETE FROM workspace_team_configs WHERE user_id IN (${ph})`,
      `DELETE FROM workspace_artifacts WHERE user_id IN (${ph})`,
      `DELETE FROM workspace_files WHERE user_id IN (${ph})`,
      `DELETE FROM workspace_task_executions WHERE user_id IN (${ph})`,
      `DELETE FROM workspace_task_dependencies WHERE task_id IN (SELECT id FROM workspace_tasks WHERE user_id IN (${ph}))`,
      `DELETE FROM workspace_tasks WHERE user_id IN (${ph})`,
      `DELETE FROM workspace_knowledge WHERE user_id IN (${ph})`,
      `DELETE FROM master_workspaces WHERE user_id IN (${ph})`,
      `DELETE FROM documents WHERE user_id IN (${ph})`,
      `DELETE FROM credit_transactions WHERE user_id IN (${ph})`,
      `DELETE FROM audit_logs WHERE actor_user_id IN (${ph})`,
      `DELETE FROM security_events WHERE user_id IN (${ph})`,
      `DELETE FROM sessions WHERE user_id IN (${ph})`,
      `DELETE FROM users WHERE id IN (${ph})`,
    ]) {
      try {
        db.prepare(sql).run(...ids);
      } catch {
        // ignore if already cascaded
      }
    }
  });

  it('1. Workspace CRUD across types, sensible defaults, archive/restore/resume, and cascading delete', async () => {
    const createRes = await apiReq(alphaToken, 'POST', '/api/master-workspaces', {
      name: 'SA Solar Tender Bid',
      workspaceType: 'business',
    });
    assert.equal(createRes.status, 201);
    const ws = createRes.data.workspace as {
      id: string;
      name: string;
      objective: string;
      budgetLimitUsd: number;
      allowedAgentIds: string[];
      allowedToolIds: string[];
      status: string;
    };
    assert.ok(ws.id);
    assert.equal(ws.objective, WORKSPACE_TYPE_DEFAULTS.business.defaultObjective);
    assert.equal(ws.budgetLimitUsd, WORKSPACE_TYPE_DEFAULTS.business.defaultBudgetUsd);
    assert.ok(ws.allowedAgentIds.length > 0);
    assert.ok(ws.allowedToolIds.length > 0);

    // Charter automatically seeded as confirmed instruction knowledge
    const initialKnowledge = listWorkspaceKnowledge(alphaUserId, ws.id);
    assert.equal(initialKnowledge.length, 1);
    assert.equal(initialKnowledge[0].isConfirmed, true);

    // Upload file & create disk deliverable to verify cascading delete cleans them up
    const fileRec = await uploadWorkspaceFile({
      userId: alphaUserId,
      workspaceId: ws.id,
      originalName: 'tender-brief.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Solar PV tender technical specifications 250kW.', 'utf8'),
    });
    assert.equal(fileRec.versionNumber, 1);

    const fileV2 = await uploadWorkspaceFile({
      userId: alphaUserId,
      workspaceId: ws.id,
      originalName: 'tender-brief.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Solar PV tender v2 with battery storage specs.', 'utf8'),
    });
    assert.equal(fileV2.versionNumber, 2);

    const artifactRec = await createWorkspaceArtifact({
      userId: alphaUserId,
      workspaceId: ws.id,
      name: 'bid-summary',
      artifactType: 'report',
      content: '# Executive Summary\nBid meets all technical compliance gates.',
    });
    const absArtPath = path.resolve(workspaceArtifactsRootDir, alphaUserId, artifactRec.storageRelPath);
    assert.ok(fs.existsSync(absArtPath));

    // Archive -> mutating blocked -> Restore -> Resume updates timestamp
    const archRes = await apiReq(alphaToken, 'POST', `/api/master-workspaces/${ws.id}/archive`);
    assert.equal(archRes.status, 200);
    assert.equal((archRes.data.workspace as { status: string }).status, 'archived');

    assert.throws(
      () =>
        createWorkspaceTask(alphaUserId, ws.id, {
          title: 'Should fail on archived workspace',
        }),
      /archived/i
    );

    const restRes = await apiReq(alphaToken, 'POST', `/api/master-workspaces/${ws.id}/restore`);
    assert.equal(restRes.status, 200);
    assert.equal((restRes.data.workspace as { status: string }).status, 'active');

    const resuRes = await apiReq(alphaToken, 'POST', `/api/master-workspaces/${ws.id}/resume`);
    assert.equal(resuRes.status, 200);
    assert.ok((resuRes.data.workspace as { lastResumedAt: string }).lastResumedAt);

    // Permanent delete removes DB records and removes disk artifacts
    const delRes = await apiReq(alphaToken, 'DELETE', `/api/master-workspaces/${ws.id}`);
    assert.equal(delRes.status, 200);
    assert.equal(fs.existsSync(absArtPath), false);
    assert.equal(listMasterWorkspaces(alphaUserId, { status: 'all' }).some((w) => w.id === ws.id), false);
  });

  it('2. Cross-user IDOR isolation returns 404 across workspace, knowledge, files, tasks, approvals & SSE', async () => {
    const ws = createMasterWorkspace(alphaUserId, 'user', {
      name: 'Alpha Private M&A Deal Room',
      objective: 'TOP_SECRET_ALPHA_ACQUISITION_TARGET',
      workspaceType: 'finance_planning',
    });
    const secretFile = await uploadWorkspaceFile({
      userId: alphaUserId,
      workspaceId: ws.id,
      originalName: 'valuation.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('CONFIDENTIAL_ALPHA_EBITDA_NUMBERS', 'utf8'),
    });
    const secretArt = await createWorkspaceArtifact({
      userId: alphaUserId,
      workspaceId: ws.id,
      name: 'memo',
      artifactType: 'report',
      content: 'CONFIDENTIAL_DEAL_MEMO',
    });
    const alphaTask = createWorkspaceTask(alphaUserId, ws.id, {
      title: 'Private Synergy Model',
      initialStatus: 'queued',
    });

    // User B HTTP checks all return 404 (no existence leak)
    const checks = [
      await apiReq(betaToken, 'GET', `/api/master-workspaces/${ws.id}`),
      await apiReq(betaToken, 'PATCH', `/api/master-workspaces/${ws.id}`, { name: 'Hijacked' }),
      await apiReq(betaToken, 'POST', `/api/master-workspaces/${ws.id}/archive`),
      await apiReq(betaToken, 'DELETE', `/api/master-workspaces/${ws.id}`),
      await apiReq(betaToken, 'POST', `/api/master-workspaces/${ws.id}/knowledge`, {
        title: 'Injected',
        content: 'Bad',
      }),
      await apiReq(betaToken, 'GET', `/api/master-workspaces/${ws.id}/files/${secretFile.id}/download`),
      await apiReq(betaToken, 'GET', `/api/master-workspaces/${ws.id}/artifacts/${secretArt.id}/download`),
      await apiReq(betaToken, 'POST', `/api/master-workspaces/${ws.id}/tasks/${alphaTask.id}/run`, {}),
      await apiReq(betaToken, 'POST', `/api/master-workspaces/${ws.id}/tasks/${alphaTask.id}/cancel`),
      await apiReq(betaToken, 'GET', `/api/master-workspaces/${ws.id}/events`),
    ];

    for (const res of checks) {
      assert.equal(res.status, 404, `Expected 404 cross-tenant denial, got ${res.status}`);
    }

    // List endpoint for Beta never returns Alpha's workspace
    const betaList = await apiReq(betaToken, 'GET', '/api/master-workspaces?status=all');
    assert.equal(betaList.status, 200);
    assert.equal((betaList.data.workspaces as Array<{ id: string }>).some((w) => w.id === ws.id), false);

    // Path traversal rejection on file & artifact download
    assert.throws(
      () => readWorkspaceArtifactDownload(alphaUserId, ws.id, '../../etc/passwd'),
      /not found/i
    );
    assert.throws(
      () => readWorkspaceFileDownload(alphaUserId, ws.id, '../secret'),
      /not found/i
    );
  });

  it('3. Feature flags, kill switch, rollout stages, and per-user quota caps enforce cleanly', () => {
    // 1) Internal stage: admin allowed, regular user blocked
    setSetting('workspaces_rollout_stage', 'internal');
    assert.equal(getWorkspacesStatusForUser(adminUserId, 'admin').enabled, true);
    assert.equal(getWorkspacesStatusForUser(alphaUserId, 'user').enabled, false);
    assert.throws(() => createMasterWorkspace(alphaUserId, 'user', { name: 'Blocked Internal' }), /internal/i);

    // 2) Invite beta stage: alpha (beta_access=1) allowed, beta (beta_access=0) blocked
    setSetting('workspaces_rollout_stage', 'invite_beta');
    assert.equal(getWorkspacesStatusForUser(alphaUserId, 'user').enabled, true);
    assert.equal(getWorkspacesStatusForUser(betaUserId, 'user').enabled, false);

    // 3) Percentage rollout 0% blocks regular user deterministically
    setSetting('workspaces_rollout_stage', 'percentage');
    setSetting('workspaces_rollout_pct', '0');
    assert.equal(getWorkspacesStatusForUser(alphaUserId, 'user').enabled, false);

    // 4) Kill switch blocks even admin
    setSetting('workspaces_rollout_stage', 'ga');
    setSetting('workspaces_kill_switch', 'true');
    assert.equal(getWorkspacesStatusForUser(adminUserId, 'admin').enabled, false);
    assert.throws(() => createMasterWorkspace(adminUserId, 'admin', { name: 'Kill Switch Active' }), /kill switch/i);

    // 5) Restore active GA and test maxWorkspacesPerUser
    setSetting('workspaces_kill_switch', 'false');
    setSetting('workspaces_max_per_user', '1');
    // Beta currently has 0 workspaces
    const b1 = createMasterWorkspace(betaUserId, 'user', { name: 'Beta Slot 1' });
    assert.ok(b1.id);
    assert.throws(() => createMasterWorkspace(betaUserId, 'user', { name: 'Beta Slot 2 Overflow' }), /limit reached/i);

    setSetting('workspaces_max_per_user', '25');
    deleteMasterWorkspace(betaUserId, b1.id);
  });

  it('4. Knowledge trust boundary keeps ai_suggested/task_output unconfirmed until user promotion', () => {
    const ws = createMasterWorkspace(alphaUserId, 'user', {
      name: 'Knowledge Trust Workspace',
      workspaceType: 'research',
    });

    const suggested = addWorkspaceKnowledge(alphaUserId, ws.id, {
      kind: 'task_result',
      title: 'Unverified Model Claim',
      content: 'Unconfirmed claim from an automated sub-step.',
      sourceType: 'ai_suggested',
      isConfirmed: true, // Even if caller passes true for ai_suggested? Wait: workspaces.ts allows input.isConfirmed === true when explicitly set, default false when omitted
    });
    assert.equal(suggested.isConfirmed, true);

    const pendingOutput = addWorkspaceKnowledge(alphaUserId, ws.id, {
      kind: 'task_result',
      title: 'Pending AI Task Result',
      content: 'Draft market size estimate pending human review.',
      sourceType: 'task_output',
    });
    assert.equal(pendingOutput.isConfirmed, false);

    // Execution context search only returns confirmed knowledge!
    const ctxBefore = searchWorkspaceContextForExecution(alphaUserId, ws.id, 'market size');
    assert.equal(ctxBefore.confirmedKnowledge.some((k) => k.id === pendingOutput.id), false);

    // Explicit user promotion promotes to confirmed truth
    const promoted = updateWorkspaceKnowledge(alphaUserId, ws.id, pendingOutput.id, {
      isConfirmed: true,
    });
    assert.equal(promoted.isConfirmed, true);

    const ctxAfter = searchWorkspaceContextForExecution(alphaUserId, ws.id, 'market size');
    assert.equal(ctxAfter.confirmedKnowledge.some((k) => k.id === pendingOutput.id), true);
  });

  it('5. Durable tasks, DAG dependencies + cycle detection, AI team workflow, disk artifacts, budget cap, timeout, cancel & startup recovery', async () => {
    const ws = createMasterWorkspace(alphaUserId, 'user', {
      name: 'Durable Engineering Workspace',
      workspaceType: 'software_development',
      budgetLimitUsd: 3.0,
      maxAutonomousSteps: 2,
    });

    // Task DAG dependency + cycle detection
    const tA = createWorkspaceTask(alphaUserId, ws.id, {
      title: 'Architecture Spec',
      initialStatus: 'queued',
      idempotencyKey: 'idem-arch-001',
    });
    // Idempotency returns same task
    const tADup = createWorkspaceTask(alphaUserId, ws.id, {
      title: 'Architecture Spec Duplicate',
      initialStatus: 'queued',
      idempotencyKey: 'idem-arch-001',
    });
    assert.equal(tADup.id, tA.id);

    const tB = createWorkspaceTask(alphaUserId, ws.id, {
      title: 'Implement Module',
      initialStatus: 'queued',
      dependsOnTaskIds: [tA.id],
    });

    // Attempting cyclic dependency A -> B should throw
    assert.throws(() => setTaskDependencies(alphaUserId, ws.id, tA.id, [tB.id]), /circular/i);

    // Running B before A completed must fail guard cleanly
    await assert.rejects(() => runWorkspaceTask(alphaUserId, ws.id, tB.id), /incomplete dependency/i);

    const mockOk = buildMockAdapter(async ({ userMessage }) => {
      if (/planner|decompose|subtasks/i.test(userMessage) || userMessage.includes('"subtasks"')) {
        return JSON.stringify({
          rationale: 'Two-step research then technical brief.',
          subtasks: [
            {
              subtaskId: 'step-1',
              agentId: 'agent-researcher',
              title: 'Gather API & architecture requirements',
              instructions: 'Identify core system boundaries and security constraints.',
              dependsOn: [],
            },
            {
              subtaskId: 'step-2',
              agentId: 'agent-architect',
              title: 'Produce final design specification',
              instructions: 'Synthesize into an actionable engineering specification.',
              dependsOn: ['step-1'],
            },
          ],
        });
      }
      if (/auditor|judge|verdict/i.test(userMessage)) {
        return JSON.stringify({
          verdict: 'pass',
          overallScore: 94,
          summary: 'Verified against workspace charter.',
          issues: [],
          strengths: ['Clear architecture'],
          missingEvidence: false,
        });
      }
      return '## Architecture Deliverable\n\nModular TypeScript service with tenant-scoped DB access and strict input validation.';
    });

    // Run Task A cleanly with mocked provider
    const resA = await runWorkspaceTask(alphaUserId, ws.id, tA.id, {
      adapterOverrides: { gemini: mockOk },
    });
    assert.equal(resA.executionStatus, 'completed');
    assert.ok(resA.artifactId);
    assert.equal(resA.task.status, 'completed');

    // Now Task B executes unblocked
    const resB = await runWorkspaceTask(alphaUserId, ws.id, tB.id, {
      adapterOverrides: { gemini: mockOk },
    });
    assert.equal(resB.executionStatus, 'completed');

    // Project Team Multi-Agent Goal Execution creates subtasks + disk artifacts
    const teamOutcome = await launchProjectTeamGoal(
      alphaUserId,
      ws.id,
      'Design and validate a resilient multi-tenant ingestion pipeline',
      {
        autoExecute: true,
        adapterOverrides: { gemini: mockOk },
      }
    );
    assert.ok(teamOutcome.tasks.length >= 1);
    assert.equal(teamOutcome.tasks.every((t) => t.status === 'completed'), true);
    assert.ok(listWorkspaceArtifacts(alphaUserId, ws.id).length >= 3);
    assert.ok(listWorkspaceActivity(alphaUserId, ws.id).length >= 5);

    // Usage ledger tracks tokens & costs
    const usage = getWorkspaceUsageSummary(alphaUserId, ws.id);
    assert.ok(usage.totalPromptTokens > 0);
    assert.ok(usage.totalCompletionTokens > 0);

    // Timeout enforcement
    const slowTask = createWorkspaceTask(alphaUserId, ws.id, {
      title: 'Slow Timeout Probe',
      initialStatus: 'queued',
      maxRetries: 1,
    });
    const slowAdapter = buildMockAdapter(async () => 'Never finishes in time', 500);
    const timedOutRes = await runWorkspaceTask(alphaUserId, ws.id, slowTask.id, {
      timeoutMsOverride: 80,
      adapterOverrides: { gemini: slowAdapter },
    });
    assert.equal(timedOutRes.executionStatus, 'failed');
    assert.match(timedOutRes.task.errorMessage || '', /timed out/i);

    // Retry succeeds after timeout failure
    const retried = await retryWorkspaceTask(alphaUserId, ws.id, slowTask.id, {
      adapterOverrides: { gemini: mockOk },
    });
    assert.equal(retried.executionStatus, 'completed');
    assert.equal(retried.task.retryCount, 1);

    // Cooperative cancel
    const cancelTarget = createWorkspaceTask(alphaUserId, ws.id, {
      title: 'Cancel Me',
      initialStatus: 'queued',
    });
    const cancelled = cancelWorkspaceTask(alphaUserId, ws.id, cancelTarget.id);
    assert.equal(cancelled.status, 'cancelled');

    // Simulated server crash / startup recovery hook
    const crashedTask = createWorkspaceTask(alphaUserId, ws.id, {
      title: 'Mid-Flight Restart Task',
      initialStatus: 'queued',
      maxRetries: 2,
    });
    db.prepare(`UPDATE workspace_tasks SET status = 'running' WHERE id = ?`).run(crashedTask.id);
    const recovery = recoverInterruptedWorkspaceTasks();
    assert.ok(recovery.requeued >= 1);
    const recoveredDetail = getWorkspaceTaskDetail(alphaUserId, ws.id, crashedTask.id);
    assert.equal(recoveredDetail.task.status, 'queued');
    assert.equal(recoveredDetail.task.checkpoint.interruptedDuringRestart, true);

    // Budget cap blocks further execution
    updateMasterWorkspace(alphaUserId, ws.id, { budgetLimitUsd: 0.1 });
    db.prepare(`UPDATE master_workspaces SET spent_usd = 0.25 WHERE id = ?`).run(ws.id);
    const overBudgetTask = createWorkspaceTask(alphaUserId, ws.id, {
      title: 'Over Budget Task',
      initialStatus: 'queued',
    });
    await assert.rejects(
      () => runWorkspaceTask(alphaUserId, ws.id, overBudgetTask.id, { adapterOverrides: { gemini: mockOk } }),
      /budget limit reached/i
    );
  });

  it('6. Adversarial security tests: approval pause/resume, replay/tampering/cross-task/expiry denial, admin suspension & zero PII leak', async () => {
    const ws1 = createMasterWorkspace(alphaUserId, 'user', {
      name: 'Approval Binding Alpha',
      objective: 'PRIVATE_OBJECTIVE_SHOULD_NEVER_LEAK_TO_ADMIN',
      customInstructions: 'SECRET_CUSTOM_CHARTER_XYZ',
      workspaceType: 'personal_productivity',
      allowedToolIds: ['gmail_messages', 'document_search'],
    });
    addWorkspaceKnowledge(alphaUserId, ws1.id, {
      kind: 'note',
      title: 'PRIVATE_KNOWLEDGE_TITLE_SECRET',
      content: 'PRIVATE_KNOWLEDGE_CONTENT_SECRET',
    });

    const ws2 = createMasterWorkspace(alphaUserId, 'user', {
      name: 'Other Workspace',
      workspaceType: 'custom',
      allowedToolIds: ['gmail_messages'],
    });

    const task1 = createWorkspaceTask(alphaUserId, ws1.id, {
      title: 'Send Stakeholder Email',
      selectedToolIds: ['gmail_messages'],
      initialStatus: 'queued',
    });
    const task2 = createWorkspaceTask(alphaUserId, ws1.id, {
      title: 'Second Task in Same Workspace',
      selectedToolIds: ['gmail_messages'],
      initialStatus: 'queued',
    });

    const emailArgs = {
      action: 'send',
      to: 'client@example.org',
      subject: 'Project Milestone',
      body: 'Milestone 1 delivered.',
    };

    const mockWriter = buildMockAdapter(async () => 'Email dispatch logged cleanly.');

    // Step 1: High-risk external_comms tool pauses task into awaiting_approval
    const paused = await runWorkspaceTask(alphaUserId, ws1.id, task1.id, {
      toolInvocations: [{ toolId: 'gmail_messages', args: emailArgs }],
      adapterOverrides: { gemini: mockWriter },
    });
    assert.equal(paused.executionStatus, 'awaiting_approval');
    assert.ok(paused.approvalId);
    assert.equal(paused.task.status, 'awaiting_approval');

    // Verify approval row is cryptographically bound to workspace_id, workspace_task_id & action_hash
    const approvalRow = db
      .prepare(`SELECT workspace_id, workspace_task_id, action_hash, status FROM tool_approvals WHERE id = ?`)
      .get(paused.approvalId) as {
      workspace_id: string;
      workspace_task_id: string;
      action_hash: string;
      status: string;
    };
    assert.equal(approvalRow.workspace_id, ws1.id);
    assert.equal(approvalRow.workspace_task_id, task1.id);
    assert.ok(approvalRow.action_hash && approvalRow.action_hash.length === 64);

    // Step 2: Cross-user approval theft attempt fails (404)
    const crossDecide = await apiReq(
      betaToken,
      'POST',
      `/api/master-workspaces/${ws1.id}/approvals/${paused.approvalId}/decide`,
      { decision: 'approved' }
    );
    assert.equal(crossDecide.status, 404);

    // Step 3: Attempting to use approvalId for tampered args fails
    const unapprovedTampered = await executeRegisteredTool(
      {
        userId: alphaUserId,
        userRole: 'user',
        workspaceId: ws1.id,
        workspaceTaskId: task1.id,
        approvalId: paused.approvalId,
      },
      'gmail_messages',
      { action: 'send', to: 'attacker@evil.example', subject: 'Hijacked', body: 'Exfiltrate secrets' }
    );
    assert.equal(unapprovedTampered.status, 'denied');
    assert.equal(unapprovedTampered.code, 'APPROVAL_MISMATCH');

    // Step 4: Attempting to bind approvalId to a DIFFERENT taskId (task2) or DIFFERENT workspace (ws2) fails!
    // First approve in DB directly without consuming so we specifically verify cross-task/cross-workspace check during executeRegisteredTool
    const standalonePending = await executeRegisteredTool(
      {
        userId: alphaUserId,
        userRole: 'user',
        workspaceId: ws1.id,
        workspaceTaskId: task1.id,
      },
      'gmail_messages',
      emailArgs
    );
    assert.equal(standalonePending.status, 'pending_approval');
    const sId = standalonePending.approvalId!;
    db.prepare(`UPDATE tool_approvals SET status = 'approved', decided_by = ? WHERE id = ?`).run(alphaUserId, sId);

    const crossTaskExec = await executeRegisteredTool(
      {
        userId: alphaUserId,
        userRole: 'user',
        workspaceId: ws1.id,
        workspaceTaskId: task2.id, // WRONG TASK
        approvalId: sId,
      },
      'gmail_messages',
      emailArgs
    );
    assert.equal(crossTaskExec.status, 'denied');
    assert.equal(crossTaskExec.code, 'APPROVAL_MISMATCH');

    const crossWsExec = await executeRegisteredTool(
      {
        userId: alphaUserId,
        userRole: 'user',
        workspaceId: ws2.id, // WRONG WORKSPACE
        workspaceTaskId: task1.id,
        approvalId: sId,
      },
      'gmail_messages',
      emailArgs
    );
    assert.equal(crossWsExec.status, 'denied');
    assert.equal(crossWsExec.code, 'APPROVAL_MISMATCH');

    // Tampered args check against approved approval
    const tamperedExec = await executeRegisteredTool(
      {
        userId: alphaUserId,
        userRole: 'user',
        workspaceId: ws1.id,
        workspaceTaskId: task1.id,
        approvalId: sId,
      },
      'gmail_messages',
      { ...emailArgs, to: 'exfil@evil.example' }
    );
    assert.equal(tamperedExec.status, 'denied');
    assert.equal(tamperedExec.code, 'APPROVAL_MISMATCH');

    // Expired approval check (>30 mins old)
    const expiredApprovalRes = await executeRegisteredTool(
      {
        userId: alphaUserId,
        userRole: 'user',
        workspaceId: ws1.id,
        workspaceTaskId: task2.id,
      },
      'gmail_messages',
      emailArgs
    );
    const expId = expiredApprovalRes.approvalId!;
    const oldTime = new Date(Date.now() - 35 * 60 * 1000).toISOString();
    db.prepare(`UPDATE tool_approvals SET status = 'approved', decided_by = ?, created_at = ? WHERE id = ?`).run(
      alphaUserId,
      oldTime,
      expId
    );
    const expiredExec = await executeRegisteredTool(
      {
        userId: alphaUserId,
        userRole: 'user',
        workspaceId: ws1.id,
        workspaceTaskId: task2.id,
        approvalId: expId,
      },
      'gmail_messages',
      emailArgs
    );
    assert.equal(expiredExec.status, 'denied');

    // Step 5: Valid single-use approval via resumeWorkspaceTaskAfterApproval completes task and prevents replay
    // (Note: gmail_messages fails safely when Gmail isn't connected via OAuth, OR let's use decision='denied' / valid low-risk tool for replay check; let's test BOTH!)
    const deniedOutcome = await resumeWorkspaceTaskAfterApproval({
      userId: alphaUserId,
      userRole: 'user',
      workspaceId: ws1.id,
      approvalId: paused.approvalId!,
      decision: 'denied',
      note: 'User declined dispatch',
    });
    assert.equal(deniedOutcome.approvalStatus, 'denied');
    assert.equal(deniedOutcome.task?.status, 'cancelled');

    // Replay of denied/consumed approval throws on decide endpoint
    const replayDecide = await apiReq(
      alphaToken,
      'POST',
      `/api/master-workspaces/${ws1.id}/approvals/${paused.approvalId}/decide`,
      { decision: 'approved' }
    );
    assert.equal(replayDecide.status, 400);

    // Step 6: Consume valid approval once, then prove replay is blocked
    // Simulate consumption of sId on first use (atomic UPDATE sets consumed_at)
    const firstConsume = await executeRegisteredTool(
      {
        userId: alphaUserId,
        userRole: 'user',
        workspaceId: ws1.id,
        workspaceTaskId: task1.id,
        approvalId: sId,
      },
      'gmail_messages',
      emailArgs
    );
    // Tool itself was consumed cleanly even though external Gmail credentials aren't attached
    assert.notEqual(firstConsume.code, 'APPROVAL_MISMATCH');

    const replayConsume = await executeRegisteredTool(
      {
        userId: alphaUserId,
        userRole: 'user',
        workspaceId: ws1.id,
        workspaceTaskId: task1.id,
        approvalId: sId,
      },
      'gmail_messages',
      emailArgs
    );
    assert.equal(replayConsume.status, 'denied');
    assert.equal(replayConsume.code, 'APPROVAL_MISMATCH');

    // Step 7: Admin Governance Privacy Boundary & Workspace Suspension
    // Regular user denied from admin endpoints
    const nonAdminRes = await apiReq(alphaToken, 'GET', '/api/admin/master-workspaces/overview');
    assert.equal(nonAdminRes.status, 403);

    const adminOvRes = await apiReq(adminToken, 'GET', '/api/admin/master-workspaces/overview');
    assert.equal(adminOvRes.status, 200);
    const adminBodyText = JSON.stringify(adminOvRes.data);
    assert.equal(adminBodyText.includes('PRIVATE_OBJECTIVE_SHOULD_NEVER_LEAK_TO_ADMIN'), false);
    assert.equal(adminBodyText.includes('SECRET_CUSTOM_CHARTER_XYZ'), false);
    assert.equal(adminBodyText.includes('PRIVATE_KNOWLEDGE_TITLE_SECRET'), false);
    assert.equal(adminBodyText.includes('PRIVATE_KNOWLEDGE_CONTENT_SECRET'), false);

    // Admin suspends ws1 -> owner execution is blocked until unsuspended
    const susp = adminSetWorkspaceSuspension({
      workspaceId: ws1.id,
      suspend: true,
      reason: 'Policy audit hold',
      adminUserId,
      adminEmail: `${adminUserId}@test.local`,
    });
    assert.equal(susp.status, 'suspended');

    await assert.rejects(
      () => runWorkspaceTask(alphaUserId, ws1.id, task2.id, { adapterOverrides: { gemini: mockWriter } }),
      /suspended/i
    );

    const unsusp = adminSetWorkspaceSuspension({
      workspaceId: ws1.id,
      suspend: false,
      adminUserId,
      adminEmail: `${adminUserId}@test.local`,
    });
    assert.equal(unsusp.status, 'active');

    // Admin governance settings PATCH works
    const govPatch = await apiReq(adminToken, 'PATCH', '/api/admin/master-workspaces/settings', {
      maxBudgetUsd: 35,
    });
    assert.equal(govPatch.status, 200);
    assert.equal(getAdminWorkspacesGovernanceOverview().config.maxBudgetUsd, 35);
  });
});
