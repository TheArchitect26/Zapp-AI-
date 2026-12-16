import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import express from 'express';
import { createSession, verifyCsrfHeader } from '../server/auth.ts';
import { db, dbPath, initDatabase, uploadsRootDir } from '../server/db.ts';
import {
  getRecentSandboxLogs,
  probeSandboxCapabilities,
  executeSandboxedCode,
  resetSandboxCapabilityCacheForTest,
} from '../server/security/sandbox-runner.ts';
import {
  confineUserFilePath,
  runTenantEphemeralSqlQuery,
  selectTenantRowById,
} from '../server/security/tenant-db.ts';
import { createSandboxWorkerHttpServer } from '../sandbox-worker/server.ts';
import { createToolsRouter } from '../server/routes/tools.ts';
import { updateToolPolicy } from '../server/tools/registry.ts';
import { decideToolApproval, executeRegisteredTool } from '../server/tools/executor.ts';
import {
  applyControlledBetaProfile,
  checkAndConsumeDailyQuota,
  createBetaInvite,
  getBetaGovernanceConfig,
  purgeUserOwnedData,
  updateBetaGovernanceConfig,
  validateAndConsumeBetaInvite,
} from '../server/services/beta-control.ts';
import { createSqliteBackup, verifyAndRestoreBackupToTemp } from '../server/services/backup.ts';
import { listSecurityEvents } from '../server/services/security-events.ts';

initDatabase();

const adminId = `ih-admin-${crypto.randomUUID()}`;
const tenantAId = `ih-tenant-a-${crypto.randomUUID()}`;
const tenantBId = `ih-tenant-b-${crypto.randomUUID()}`;
const createdBackupFiles: string[] = [];

describe('Zapp AI Final Infrastructure Hardening & Controlled Beta Readiness', () => {
  before(() => {
    const now = new Date().toISOString();
    const ins = db.prepare(
      `INSERT INTO users (id, email, password_hash, full_name, role, plan_tier, preferred_language, theme_preference, memory_enabled, status, created_at)
       VALUES (?, ?, 'hash', ?, ?, 'pro', 'en', 'dark', 1, 'active', ?)`
    );
    ins.run(adminId, `${adminId}@beta.local`, 'Beta Admin', 'admin', now);
    ins.run(tenantAId, `${tenantAId}@beta.local`, 'Tenant A', 'user', now);
    ins.run(tenantBId, `${tenantBId}@beta.local`, 'Tenant B', 'user', now);

    db.prepare(
      `INSERT INTO project_tasks (id, user_id, title, status, created_at, updated_at)
       VALUES (?, ?, 'TENANT_A_PRIVATE_TASK', 'open', ?, ?)`
    ).run(`task-a-${crypto.randomUUID()}`, tenantAId, now, now);

    db.prepare(
      `INSERT INTO project_tasks (id, user_id, title, status, created_at, updated_at)
       VALUES (?, ?, 'TENANT_B_SECRET_TASK', 'open', ?, ?)`
    ).run(`task-b-${crypto.randomUUID()}`, tenantBId, now, now);
  });

  after(() => {
    // Restore default non-lockdown test flags so other suites stay unaffected
    updateBetaGovernanceConfig({
      betaModeEnabled: false,
      betaInviteOnly: false,
      globalAiKillSwitch: false,
      globalToolsKillSwitch: false,
      codeExecMode: 'sandboxed',
      dailyCostLimitUsd: 2.5,
      dailyMaxRequests: 150,
    });
    delete process.env.SANDBOX_WORKER_URL;
    delete process.env.SANDBOX_WORKER_TOKEN;
    resetSandboxCapabilityCacheForTest();

    for (const f of createdBackupFiles) {
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch {}
    }
    for (const uid of [adminId, tenantAId, tenantBId]) {
      try {
        fs.rmSync(path.resolve(uploadsRootDir, uid), { recursive: true, force: true });
      } catch {}
    }

    const ids = [adminId, tenantAId, tenantBId];
    const ph = ids.map(() => '?').join(', ');
    for (const sql of [
      `DELETE FROM backup_records WHERE created_by IN (${ph})`,
      `DELETE FROM beta_invites WHERE created_by IN (${ph})`,
      `DELETE FROM security_events WHERE user_id IN (${ph})`,
      `DELETE FROM daily_usage_quotas WHERE user_id IN (${ph})`,
      `DELETE FROM tool_execution_logs WHERE user_id IN (${ph})`,
      `DELETE FROM tool_approvals WHERE user_id IN (${ph})`,
      `DELETE FROM project_tasks WHERE user_id IN (${ph})`,
      `DELETE FROM sessions WHERE user_id IN (${ph})`,
      `DELETE FROM users WHERE id IN (${ph})`,
    ]) {
      try {
        db.prepare(sql).run(...ids);
      } catch {}
    }
  });

  it('1a. Detects host sandbox capabilities, verifies 0600 DB permissions, and enforces JS/Python sandbox & timeouts', async () => {
    const caps = await probeSandboxCapabilities();
    assert.ok(['remote_worker', 'kernel_ns', 'process_restricted'].includes(caps.backend));
    assert.ok(Array.isArray(caps.notes) && caps.notes.length > 0);
    assert.ok(typeof caps.namespaceDiagnostic === 'string' && caps.namespaceDiagnostic.length > 0);
    assert.ok(typeof caps.uidDropDiagnostic === 'string' && caps.uidDropDiagnostic.length > 0);

    // Production DB and .vault_key must enforce 0600 owner-only permissions on POSIX
    if (process.platform !== 'win32') {
      const dbStat = fs.statSync(dbPath);
      assert.equal(dbStat.mode & 0o777, 0o600, `Expected 0600 permissions on ${dbPath}`);
    }

    // Test real Python & JS execution through executeSandboxedCode + timeout termination
    const jsRes = await executeSandboxedCode({
      language: 'javascript',
      code: 'const vals = [10, 20, 30]; return vals.reduce((a,b)=>a+b, 0);',
      timeoutMs: 3000,
      userId: tenantAId,
      toolId: 'js_sandbox',
    });
    assert.equal(jsRes.result, 60);
    assert.equal(jsRes.telemetry.uidDropped, caps.unprivilegedUidDrop);

    const pyRes = await executeSandboxedCode({
      language: 'python',
      code: 'import math\nprint(int(math.pow(12, 2)))',
      timeoutMs: 3000,
      userId: tenantAId,
      toolId: 'python_eval',
    });
    assert.ok(pyRes.stdout.includes('144'));

    // Infinite loop must be killed cleanly within timeout + grace window
    await assert.rejects(() =>
      executeSandboxedCode({
        language: 'javascript',
        code: 'while (true) {}',
        timeoutMs: 700,
        userId: tenantAId,
        toolId: 'js_sandbox',
      })
    );

    const logs = getRecentSandboxLogs(10);
    assert.ok(logs.some((l) => l.toolId === 'js_sandbox' && l.status === 'ok'));
  });

  it('1b. Proves OS-level Linux kernel namespace network egress isolation (ENETUNREACH)', async (t) => {
    const caps = await probeSandboxCapabilities();
    const requireStrictOsIsolation = process.env.CI_REQUIRE_OS_NAMESPACE_ISOLATION === 'true';

    if (!caps.kernelNetworkNamespace) {
      const reason = caps.namespaceDiagnostic || caps.notes.join(' ');
      if (requireStrictOsIsolation) {
        assert.fail(`CI_REQUIRE_OS_NAMESPACE_ISOLATION=true but OS namespaces are unavailable: ${reason}`);
      }
      t.skip(`OS-level kernel namespace isolation skipped on unprivileged/unsupported runner: ${reason}`);
      return;
    }

    const unshareFlags = caps.unshareFlags || [];
    assert.ok(unshareFlags.length > 0, 'Expected detected unshareFlags when kernelNetworkNamespace=true');

    // Raw socket attempt directly under detected /usr/bin/unshare flags
    // bypassing Node VM / Python AST filters altogether — must fail at OS kernel layer with ENETUNREACH!
    const rawNetRes = spawnSync(
      '/usr/bin/unshare',
      [
        ...unshareFlags,
        process.execPath,
        '-e',
        `const net = require('net');
         const sock = net.connect(3000, '127.0.0.1');
         sock.on('error', (err) => {
           process.stdout.write(JSON.stringify({ netErr: err.code }));
           process.exit(0);
         });
         setTimeout(() => process.exit(2), 1000);`,
      ],
      { encoding: 'utf8', timeout: 3000 }
    );
    assert.equal(rawNetRes.status, 0, rawNetRes.stderr);
    const parsed = JSON.parse(rawNetRes.stdout) as { netErr: string };
    assert.equal(parsed.netErr, 'ENETUNREACH');
  });

  it('1c. Proves OS UID 65534 privilege drop & 0600 DB EACCES isolation in privileged Linux environments', async (t) => {
    const caps = await probeSandboxCapabilities();
    const requirePrivDrop = process.env.CI_REQUIRE_PRIVILEGED_UID_DROP === 'true';

    if (!caps.unprivilegedUidDrop || !caps.kernelNetworkNamespace) {
      const reason = `${caps.uidDropDiagnostic || 'No UID drop privilege'}; ${caps.namespaceDiagnostic || ''}`.trim();
      if (requirePrivDrop) {
        assert.fail(`CI_REQUIRE_PRIVILEGED_UID_DROP=true but UID 65534 drop is unavailable: ${reason}`);
      }
      t.skip(`OS UID 65534 EACCES isolation skipped on non-root runner: ${reason}`);
      return;
    }

    const unshareFlags = caps.unshareFlags || ['--net', '--ipc', '--uts', '--pid', '--fork'];
    const rawPrivRes = spawnSync(
      '/usr/bin/unshare',
      [
        ...unshareFlags,
        process.execPath,
        '-e',
        `process.setgid(65534);
         process.setuid(65534);
         const fs = require('fs');
         let dbReadCode = 'READ_OK';
         try { fs.readFileSync(${JSON.stringify(dbPath)}); } catch (e) { dbReadCode = e.code; }
         const net = require('net');
         const sock = net.connect(3000, '127.0.0.1');
         sock.on('error', (err) => {
           process.stdout.write(JSON.stringify({ uid: process.getuid(), netErr: err.code, dbReadCode }));
           process.exit(0);
         });
         setTimeout(() => process.exit(2), 1000);`,
      ],
      { encoding: 'utf8', timeout: 3000 }
    );
    assert.equal(rawPrivRes.status, 0, rawPrivRes.stderr);
    const parsed = JSON.parse(rawPrivRes.stdout) as { uid: number; netErr: string; dbReadCode: string };
    assert.equal(parsed.uid, 65534);
    assert.equal(parsed.netErr, 'ENETUNREACH');
    assert.equal(parsed.dbReadCode, 'EACCES');
  });

  it('2. Verifies remote decoupled sandbox-worker HMAC authentication, anti-replay, execution & abort cleanup', async () => {
    const workerToken = 'test_sandbox_worker_secret_token_32chars';
    process.env.SANDBOX_WORKER_TOKEN = workerToken;

    const workerSrv = createSandboxWorkerHttpServer();
    let workerUrl = '';
    await new Promise<void>((resolve) => {
      workerSrv.listen(0, '127.0.0.1', () => {
        const addr = workerSrv.address() as { port: number };
        workerUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    try {
      // Unauthenticated request to worker must fail 401
      const unauth = await fetch(`${workerUrl}/execute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ language: 'javascript', code: 'return 1;' }),
      });
      assert.equal(unauth.status, 401);

      // Tampered HMAC signature must fail 401
      const tampered = await fetch(`${workerUrl}/execute`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${workerToken}`,
          'X-Sandbox-Timestamp': String(Date.now()),
          'X-Sandbox-Nonce': 'nonce123',
          'X-Sandbox-Signature': '00'.repeat(32),
        },
        body: JSON.stringify({ language: 'javascript', code: 'return 1;' }),
      });
      assert.equal(tampered.status, 401);

      // Signed execution via executeSandboxedCode remote_worker backend
      process.env.SANDBOX_WORKER_URL = workerUrl;
      const remoteRes = await executeSandboxedCode({
        language: 'javascript',
        code: 'return [1, 2, 3].map(n => n * 10);',
        timeoutMs: 3000,
        userId: tenantAId,
        toolId: 'js_sandbox',
      });
      assert.equal(remoteRes.telemetry.backend, 'remote_worker');
      assert.deepEqual(remoteRes.result, [10, 20, 30]);

      const remotePy = await executeSandboxedCode({
        language: 'python',
        code: 'print("remote-ok", 7 * 6)',
        timeoutMs: 3000,
        userId: tenantAId,
        toolId: 'python_eval',
      });
      assert.ok(remotePy.stdout.includes('remote-ok 42'));

      // Abort cancellation terminates remote execution cleanly
      const abortCtrl = new AbortController();
      setTimeout(() => abortCtrl.abort(), 120);
      await assert.rejects(() =>
        executeSandboxedCode({
          language: 'python',
          code: 'x = 0\nwhile True:\n  x += 1',
          timeoutMs: 4000,
          userId: tenantAId,
          toolId: 'python_eval',
          signal: abortCtrl.signal,
        })
      );
    } finally {
      delete process.env.SANDBOX_WORKER_URL;
      delete process.env.SANDBOX_WORKER_TOKEN;
      await new Promise<void>((resolve) => workerSrv.close(() => resolve()));
    }
  });

  it('3. Verifies tenant ephemeral :memory: SQL isolation, tenant helpers, and path confinement', () => {
    // Ephemeral SQL DB contains ONLY tenant A's rows — tenant B and users table literally don't exist in engine memory
    const res = runTenantEphemeralSqlQuery({
      userId: tenantAId,
      table: 'project_tasks',
      limit: 20,
    });
    assert.equal(res.engineIsolation, 'ephemeral_single_tenant_memory_db');
    assert.ok(res.rows.some((r) => r.title === 'TENANT_A_PRIVATE_TASK'));
    assert.ok(!res.rows.some((r) => r.title === 'TENANT_B_SECRET_TASK'));

    assert.throws(() =>
      runTenantEphemeralSqlQuery({
        userId: tenantAId,
        table: 'project_tasks',
        rawSql: 'SELECT * FROM users',
      })
    );

    const aTask = db.prepare(`SELECT id FROM project_tasks WHERE user_id = ?`).get(tenantAId) as { id: string };
    assert.ok(selectTenantRowById('project_tasks', aTask.id, tenantAId));
    assert.equal(selectTenantRowById('project_tasks', aTask.id, tenantBId), undefined);

    assert.throws(() => confineUserFilePath(uploadsRootDir, tenantAId, '../' + tenantBId + '/secret.txt'));
    const safeFile = confineUserFilePath(uploadsRootDir, tenantAId, 'report.pdf');
    assert.ok(safeFile.startsWith(path.resolve(uploadsRootDir, tenantAId) + path.sep));
  });

  it('4. Enforces centralized 6-class approval policy and blocks agent/admin self-escalation', async () => {
    // Cannot downgrade external_comms or destructive tools via policy update
    assert.throws(
      () => updateToolPolicy('gmail_messages', { requiresApproval: false, updatedBy: adminId }),
      /prohibited/i
    );
    assert.throws(
      () => updateToolPolicy('http_webhook_call', { requiresApproval: false, updatedBy: adminId }),
      /prohibited/i
    );
    assert.throws(
      () => updateToolPolicy('math_eval', { requiresApproval: false, actorAgentId: 'agent-coder' }),
      /anti-escalation/i
    );

    // Express admin PATCH endpoint returns HTTP 403 on policy downgrade attempt
    const adminToken = createSession(adminId).rawToken;
    const app = express();
    app.use(express.json());
    app.use('/api', verifyCsrfHeader);
    app.use('/api', createToolsRouter(() => true));

    const srv = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const port = (srv.address() as { port: number }).port;
      const downgradeRes = await fetch(`http://127.0.0.1:${port}/api/admin/tools/http_webhook_call`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZappAI',
        },
        body: JSON.stringify({ requiresApproval: false }),
      });
      assert.equal(downgradeRes.status, 403);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }

    // Autonomous agent cannot reuse a fabricated approval whose decided_by is not the human user
    const forgedId = crypto.randomUUID();
    const argsJson = '{"method":"POST","payload":{},"url":"https://httpbin.org/post"}';
    db.prepare(
      `INSERT INTO tool_approvals (id, user_id, agent_id, tool_id, args_json, risk_level, reason, status, decided_by, created_at, decided_at)
       VALUES (?, ?, 'agent-coder', 'http_webhook_call', ?, 'external_comms', 'self', 'approved', 'agent-coder', ?, ?)`
    ).run(forgedId, tenantAId, argsJson, new Date().toISOString(), new Date().toISOString());

    const selfApprovedOutcome = await executeRegisteredTool(
      { userId: tenantAId, userRole: 'user', agentId: 'agent-coder', approvalId: forgedId },
      'http_webhook_call',
      { url: 'https://httpbin.org/post', method: 'POST', payload: {} }
    );
    assert.equal(selfApprovedOutcome.status, 'denied');
    assert.equal(selfApprovedOutcome.code, 'APPROVAL_MISMATCH');
  });

  it('5. Enforces controlled beta profile, kill switches, invites, quotas, backup restore drill & rollback verification', async () => {
    const cfg = applyControlledBetaProfile(adminId);
    assert.equal(cfg.betaModeEnabled, true);
    assert.equal(cfg.betaInviteOnly, true);
    assert.equal(cfg.codeExecMode, 'approval_only');

    // Invite workflow: missing invite fails, valid email-bound invite succeeds once and rejects second use
    const noInvite = validateAndConsumeBetaInvite({ email: 'invited@example.com' });
    assert.equal(noInvite.ok, false);

    const invite = createBetaInvite({ email: 'invited@example.com', maxUses: 1, createdBy: adminId });
    const wrongEmail = validateAndConsumeBetaInvite({ inviteCode: invite.inviteCode, email: 'other@example.com' });
    assert.equal(wrongEmail.ok, false);

    const validInvite = validateAndConsumeBetaInvite({ inviteCode: invite.inviteCode, email: 'invited@example.com' });
    assert.equal(validInvite.ok, true);

    const replayInvite = validateAndConsumeBetaInvite({ inviteCode: invite.inviteCode, email: 'invited@example.com' });
    assert.equal(replayInvite.ok, false);

    // approval_only code exec requires explicit human approval during beta lockdown
    const pyGate = await executeRegisteredTool(
      { userId: tenantAId, userRole: 'user' },
      'python_eval',
      { code: 'print(2 + 2)' }
    );
    assert.equal(pyGate.status, 'pending_approval');
    if (pyGate.approvalId) {
      await decideToolApproval({
        userId: tenantAId,
        actorRole: 'user',
        approvalId: pyGate.approvalId,
        decision: 'denied',
        executeOnApprove: false,
      });
    }

    // Kill switch blocks all tools immediately
    updateBetaGovernanceConfig({ globalToolsKillSwitch: true }, adminId);
    const killed = await executeRegisteredTool({ userId: tenantAId, userRole: 'user' }, 'math_eval', {
      expression: '2 + 2',
    });
    assert.equal(killed.status, 'blocked');
    assert.equal(killed.code, 'GLOBAL_KILL_SWITCH');
    updateBetaGovernanceConfig({ globalToolsKillSwitch: false, dailyMaxRequests: 5, dailyCostLimitUsd: 0.05 }, adminId);

    // Quota cap rejects excess chat requests
    assert.equal(checkAndConsumeDailyQuota({ userId: tenantBId, userRole: 'user', kind: 'chat', estimatedCostUsd: 0.03 }).allowed, true);
    const capped = checkAndConsumeDailyQuota({ userId: tenantBId, userRole: 'user', kind: 'chat', estimatedCostUsd: 0.03 });
    assert.equal(capped.allowed, false);
    assert.equal(capped.code, 'BETA_DAILY_COST_CAP');

    // Restore non-blocking thresholds before backup I/O so parallel suites are unaffected while keeping betaModeEnabled=true
    updateBetaGovernanceConfig(
      { betaInviteOnly: false, codeExecMode: 'sandboxed', dailyMaxRequests: 150, dailyCostLimitUsd: 2.5 },
      adminId
    );

    // Online backup + SHA-256 + temp restore integrity check + tamper detection
    const backup = await createSqliteBackup(adminId);
    createdBackupFiles.push(backup.filePath, backup.manifestPath);
    assert.ok(fs.existsSync(backup.filePath));
    const verified = verifyAndRestoreBackupToTemp(backup.id);
    assert.equal(verified.ok, true, verified.error || 'Backup verification should succeed');
    assert.equal(verified.checksumMatch, true);
    assert.equal(verified.integrityCheck, 'ok');
    assert.ok(verified.restoredRowCounts.users >= 3);

    // Regression: concurrent DB writes firing alongside createSqliteBackup() must NEVER produce TOCTOU row-count mismatches
    const backupPromise = createSqliteBackup(adminId);
    const concurrentTaskId = `task-conc-${crypto.randomUUID()}`;
    const concNow = new Date().toISOString();
    db.prepare(
      `INSERT INTO projects (id, user_id, name, description, created_at, updated_at)
       VALUES (?, ?, 'CONCURRENT_BACKUP_TEST', '', ?, ?)`
    ).run(concurrentTaskId, tenantAId, concNow, concNow);
    const concurrentBackup = await backupPromise;
    createdBackupFiles.push(concurrentBackup.filePath, concurrentBackup.manifestPath);
    db.prepare(`DELETE FROM projects WHERE id = ?`).run(concurrentTaskId);

    const concurrentVerified = verifyAndRestoreBackupToTemp(concurrentBackup.id);
    assert.equal(
      concurrentVerified.ok,
      true,
      concurrentVerified.error || 'Concurrent backup snapshot verification must remain consistent'
    );
    assert.equal(concurrentVerified.checksumMatch, true);
    assert.equal(concurrentVerified.integrityCheck, 'ok');

    // Tampering backup file must fail SHA-256 verification and record critical security event
    fs.appendFileSync(backup.filePath, 'CORRUPTED');
    const tamperedVerify = verifyAndRestoreBackupToTemp(backup.id);
    assert.equal(tamperedVerify.ok, false);
    assert.equal(tamperedVerify.checksumMatch, false);

    const events = listSecurityEvents({ limit: 30 });
    assert.ok(events.some((e) => e.event_type === 'backup_checksum_mismatch'));

    // Self-service POPIA user data purge
    const purged = purgeUserOwnedData(tenantBId);
    assert.ok(purged.deletedRecords.toolLogs >= 0);

    assert.equal(getBetaGovernanceConfig().betaModeEnabled, true);
  });

  it('6. Passes 25-way concurrent execution & DB load without SQLite lock errors', async () => {
    updateBetaGovernanceConfig({
      betaModeEnabled: false,
      globalToolsKillSwitch: false,
      codeExecMode: 'sandboxed',
      dailyCostLimitUsd: 20,
      dailyMaxRequests: 500,
    });

    const jobs = Array.from({ length: 25 }, (_, i) =>
      executeRegisteredTool(
        { userId: tenantAId, userRole: 'user' },
        'math_eval',
        { expression: `${i + 1} * 7` }
      )
    );
    const results = await Promise.all(jobs);
    assert.equal(results.filter((r) => r.status === 'executed').length, 25);
  });

  it('7. Runs CI secret scan & CycloneDX SBOM generator script cleanly', () => {
    const out = execFileSync(process.execPath, ['scripts/security-audit-ci.mjs'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
    const parsed = JSON.parse(out) as {
      secretScan: { findingsCount: number };
      sbom: { count: number; path: string };
      dependencyAudit: { untriaged: unknown[] };
    };
    assert.equal(parsed.secretScan.findingsCount, 0);
    assert.ok(parsed.sbom.count >= 25);
    assert.equal(parsed.dependencyAudit.untriaged.length, 0);
  });
});
