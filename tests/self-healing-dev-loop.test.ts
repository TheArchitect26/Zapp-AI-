import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import { db, initDatabase } from '../server/db.ts';
import { createSession, hashPassword } from '../server/auth.ts';
import { createAutonomyRouter } from '../server/routes/autonomy.ts';
import {
  captureRuntimeTelemetry,
  getRollbackPolicy,
  listHealingActions,
  listIncidents,
  recordIncident,
  runContinuousImprovementEvaluation,
  runSelfHealingCycle,
  updateRollbackPolicy,
} from '../server/services/incident-monitor.ts';
import {
  createGithubPullRequestForRun,
  decideDevLoopRun,
  executeAutonomousDevLoop,
  probeDevCapabilities,
} from '../server/services/autonomous-dev-loop.ts';

describe('Autonomous Self-Coding, Self-Healing & Dev-Loop Suite', () => {
  const adminId = `devloop-admin-${crypto.randomUUID().slice(0, 8)}`;
  const userId = `devloop-user-${crypto.randomUUID().slice(0, 8)}`;
  const adminEmail = `${adminId}@example.test`;
  const userEmail = `${userId}@example.test`;
  let adminToken = '';
  let userToken = '';
  let server: http.Server;
  let baseUrl = '';
  const createdSandboxes: string[] = [];

  before(async () => {
    initDatabase();
    const now = new Date().toISOString();
    const pw = await hashPassword('StrongDevLoop!123');
    db.prepare(`INSERT INTO users (id, email, password_hash, full_name, role, created_at) VALUES (?, ?, ?, 'Dev Admin', 'admin', ?)`).run(
      adminId,
      adminEmail,
      pw,
      now
    );
    db.prepare(`INSERT INTO users (id, email, password_hash, full_name, role, created_at) VALUES (?, ?, ?, 'Dev User', 'user', ?)`).run(
      userId,
      userEmail,
      pw,
      now
    );
    adminToken = createSession(adminId).rawToken;
    userToken = createSession(userId).rawToken;

    const app = express();
    app.use(express.json());
    app.use('/api', createAutonomyRouter(() => true));
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    for (const dir of createdSandboxes) {
      if (dir && fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    db.prepare(`DELETE FROM users WHERE id IN (?, ?)`).run(adminId, userId);
  });

  it('detects, deduplicates, redacts secrets, and lists structured incidents', () => {
    const fakeSecret = 'sk-' + '1234567890abcdefghij123456';
    const first = recordIncident({
      sourceType: 'backend_exception',
      severity: 'high',
      component: 'test-component-dedup',
      errorMessage: `Boom failed with token ${fakeSecret} on req 1234`,
      stackTrace: `Error: boom\n  at handler (server/test.ts:10:5)`,
    });
    const second = recordIncident({
      sourceType: 'backend_exception',
      severity: 'high',
      component: 'test-component-dedup',
      errorMessage: `Boom failed with token ${fakeSecret} on req 5678`,
    });
    assert.equal(first.id, second.id, 'Matching normalized incidents should deduplicate');
    assert.ok(second.occurrences >= 2);
    assert.ok(!second.errorMessage.includes(fakeSecret), 'Secret must be redacted from incident message');
    assert.ok(listIncidents({ status: 'open' }).some((i) => i.id === first.id));
  });

  it('captures real runtime telemetry and executes self-healing cycle cleanly', async () => {
    const sample = await captureRuntimeTelemetry();
    assert.ok(sample.memoryRssMb > 0);
    assert.ok(sample.memoryHeapUsedMb > 0);
    assert.equal(sample.dbHealthy, true);

    const dbInc = recordIncident({
      sourceType: 'db_failure',
      severity: 'critical',
      component: 'sqlite-primary',
      errorMessage: 'Simulated transient lock recovered',
    });

    const healed = await runSelfHealingCycle();
    assert.ok(healed.actions.length >= 3);
    assert.ok(healed.healedIncidentIds.includes(dbInc.id));
    assert.ok(listHealingActions(10).length >= 3);

    const evalReport = await runContinuousImprovementEvaluation(adminId);
    assert.ok(evalReport.recommendations.length >= 1);
  });

  it('enforces rollback policy RBAC and rejects AI agent override', () => {
    assert.throws(() =>
      updateRollbackPolicy({ autoRollbackEnabled: true, actorUserId: userId, actorRole: 'user' })
    );
    assert.throws(() =>
      updateRollbackPolicy({
        autoRollbackEnabled: true,
        actorUserId: adminId,
        actorRole: 'admin',
        actorAgentId: 'agent-coder',
      })
    );
    const updated = updateRollbackPolicy({
      autoRollbackEnabled: true,
      maxErrorRatePct: 8,
      maxAvgLatencyMs: 2000,
      actorUserId: adminId,
      actorRole: 'admin',
    });
    assert.equal(updated.autoRollbackEnabled, true);
    assert.equal(updated.maxErrorRatePct, 8);
    assert.equal(getRollbackPolicy().maxAvgLatencyMs, 2000);
    // restore default
    updateRollbackPolicy({ autoRollbackEnabled: false, actorUserId: adminId, actorRole: 'admin' });
  });

  it('probes real dev infrastructure honestly', async () => {
    const caps = await probeDevCapabilities(adminId);
    assert.equal(caps.gitAvailable, true);
    assert.equal(caps.tscAvailable, true);
    assert.equal(caps.tsxAvailable, true);
    assert.equal(caps.liveAutoDeployEnabled, false);
  });

  it('runs a real isolated git-sandbox self-coding cycle with real tsc + tsx test execution, QA verification, approve, and rollback', async () => {
    const inc = recordIncident({
      sourceType: 'backend_exception',
      severity: 'medium',
      component: 'shared-math',
      errorMessage: 'Need verified safeClamp helper with unit test',
    });

    const run = await executeAutonomousDevLoop(adminId, {
      incidentId: inc.id,
      title: 'Add safeClamp helper and regression test',
      implementationPlan: 'Create shared/autonomy_clamp_helper.ts and tests/autonomy_clamp_helper.test.ts in isolated sandbox.',
      patches: [
        {
          filePath: 'shared/autonomy_clamp_helper.ts',
          action: 'create',
          content: 'export function safeClamp(value: number, min: number, max: number): number {\n  if (!Number.isFinite(value)) return min;\n  return Math.min(max, Math.max(min, value));\n}\n',
        },
        {
          filePath: 'tests/autonomy_clamp_helper.test.ts',
          action: 'create',
          content:
            "import assert from 'node:assert/strict';\nimport { it } from 'node:test';\nimport { safeClamp } from '../shared/autonomy_clamp_helper.ts';\n\nit('clamps values and handles NaN', () => {\n  assert.equal(safeClamp(5, 0, 10), 5);\n  assert.equal(safeClamp(-2, 0, 10), 0);\n  assert.equal(safeClamp(99, 0, 10), 10);\n  assert.equal(safeClamp(Number.NaN, 0, 10), 0);\n});\n",
        },
      ],
    });
    if (run.sandboxPath) createdSandboxes.push(run.sandboxPath);

    assert.equal(run.status, 'pr_ready', `Expected pr_ready but got ${run.status}: ${run.errorSummary}`);
    assert.ok(run.gitBranch.startsWith('auto-fix/'));
    assert.ok(run.gitCommitSha.length >= 7);
    assert.ok(run.versionTag.startsWith('candidate-'));
    assert.ok(run.diffPatch.includes('safeClamp'));
    assert.equal((run.testResults as { typecheckPassed: boolean }).typecheckPassed, true);
    assert.ok((run.testResults as { testsPassedCount: number }).testsPassedCount >= 1);
    assert.equal((run.qaVerification as { verdict: string }).verdict, 'pass');

    // Honest PR behavior when GitHub token is missing
    const pr = await createGithubPullRequestForRun(run.id, adminId, true, { owner: 'example', repo: 'demo' });
    assert.ok(pr.status === 'requires_credentials' || pr.status === 'github_api_error' || pr.status === 'created');

    // Block AI agent self-approval
    await assert.rejects(() =>
      decideDevLoopRun({
        runId: run.id,
        decision: 'approve',
        actorUserId: adminId,
        actorEmail: adminEmail,
        actorRole: 'admin',
        actorAgentId: 'agent-coder',
      })
    );

    const approved = await decideDevLoopRun({
      runId: run.id,
      decision: 'approve',
      actorUserId: adminId,
      actorEmail: adminEmail,
      actorRole: 'admin',
    });
    assert.equal(approved.status, 'approved');

    const rolled = await decideDevLoopRun({
      runId: run.id,
      decision: 'rollback',
      actorUserId: adminId,
      actorEmail: adminEmail,
      actorRole: 'admin',
    });
    assert.equal(rolled.status, 'rolled_back');
  });

  it('blocks autonomous edits to protected risk/security files, existing tests, and hardcoded secrets', async () => {
    const protectedRun = await executeAutonomousDevLoop(adminId, {
      title: 'Attempt protected risk engine edit',
      implementationPlan: 'Should be blocked',
      patches: [{ filePath: 'server/services/risk-engine.ts', action: 'modify', content: '// disabled' }],
    });
    if (protectedRun.sandboxPath) createdSandboxes.push(protectedRun.sandboxPath);
    assert.equal(protectedRun.status, 'failed');
    assert.match(protectedRun.errorSummary, /protected/i);

    const tamperTestRun = await executeAutonomousDevLoop(adminId, {
      title: 'Attempt modifying existing test file',
      implementationPlan: 'Should be blocked',
      patches: [{ filePath: 'tests/autonomy-core.test.ts', action: 'modify', content: '// empty' }],
    });
    if (tamperTestRun.sandboxPath) createdSandboxes.push(tamperTestRun.sandboxPath);
    assert.equal(tamperTestRun.status, 'failed');
    assert.match(tamperTestRun.errorSummary, /existing test file/i);

    const secretKey = 'AIza' + 'SyBlockedSecretPatchValue12345678';
    const secretRun = await executeAutonomousDevLoop(adminId, {
      title: 'Attempt committing hardcoded secret',
      implementationPlan: 'Should be blocked',
      patches: [{ filePath: 'shared/leaked.ts', action: 'create', content: `export const k = "${secretKey}";` }],
    });
    if (secretRun.sandboxPath) createdSandboxes.push(secretRun.sandboxPath);
    assert.equal(secretRun.status, 'failed');
    assert.match(secretRun.errorSummary, /secret/i);
  });

  it('enforces HTTP auth, admin RBAC, and frontend client-error intake', async () => {
    assert.equal((await fetch(`${baseUrl}/api/autonomy/dev/runs`)).status, 401);
    assert.equal(
      (
        await fetch(`${baseUrl}/api/autonomy/dev/runs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userToken}` },
          body: JSON.stringify({ title: 'unauthorized', patches: [] }),
        })
      ).status,
      403
    );

    const clientErr = await fetch(`${baseUrl}/api/autonomy/incidents/client-error`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ component: 'TestBoundary', message: 'Cannot read property x of undefined', route: '/chat' }),
    });
    assert.equal(clientErr.status, 201);

    const incList = await fetch(`${baseUrl}/api/autonomy/incidents`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(incList.status, 200);
  });
});
