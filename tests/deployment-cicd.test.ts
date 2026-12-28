import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { createSession } from '../server/auth.ts';
import { db } from '../server/db.ts';
import { healthCheckMiddleware } from '../server/health.ts';
import { createOwnerRouter } from '../server/routes/owner.ts';
import {
  getDeploymentStatusPayload,
  listSchemaMigrations,
  recordDeploymentEvent,
  runDeepHealthCheck,
  validateEnvironmentConfig,
} from '../server/services/deployment.ts';

describe('Automated Deployment, Health Monitoring & CI/CD Suite', () => {
  const userId = `dep-user-${crypto.randomUUID().slice(0, 8)}`;
  const adminId = `dep-admin-${crypto.randomUUID().slice(0, 8)}`;
  const testCommitTag = `testsha-${crypto.randomUUID().slice(0, 8)}`;
  let userToken = '';
  let adminToken = '';
  let server: http.Server;
  let baseUrl = '';
  const createdDeploymentIds: string[] = [];

  const noLimit = () => true;

  before(async () => {
    const now = new Date().toISOString();
    const insertUser = db.prepare(`
      INSERT INTO users (id, email, password_hash, full_name, role, plan_tier, preferred_language, theme_preference, memory_enabled, status, created_at)
      VALUES (?, ?, 'hash', ?, ?, 'pro', 'en', 'dark', 1, 'active', ?)
    `);
    insertUser.run(userId, `${userId}@test.local`, 'Ordinary User', 'user', now);
    insertUser.run(adminId, `${adminId}@test.local`, 'MCY Owner Admin', 'admin', now);

    userToken = createSession(userId).rawToken;
    adminToken = createSession(adminId).rawToken;

    const app = express();
    app.use(healthCheckMiddleware);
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
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const id of createdDeploymentIds) {
      db.prepare('DELETE FROM zapp_deployments WHERE id = ?').run(id);
    }
    db.prepare('DELETE FROM zapp_deployments WHERE commit_sha = ?').run(testCommitTag);
    db.prepare('DELETE FROM sessions WHERE user_id IN (?, ?)').run(userId, adminId);
    db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(userId, adminId);
  });

  it('validates required vs optional env vars without leaking secret values', () => {
    const prevGemini = process.env.GEMINI_API_KEY;
    const prevSession = process.env.SESSION_SECRET;
    const prevAppUrl = process.env.APP_URL;
    const sentinel = 'super-secret-value-do-not-leak-12345';
    try {
      process.env.GEMINI_API_KEY = sentinel;
      delete process.env.SESSION_SECRET;
      process.env.APP_URL = 'MY_APP_URL';

      const prod = validateEnvironmentConfig('production');
      assert.equal(prod.ok, false);
      assert.ok(prod.requiredMissing.includes('SESSION_SECRET'));
      assert.ok(prod.requiredMissing.includes('APP_URL'));
      assert.ok(!prod.requiredMissing.includes('GEMINI_API_KEY'));

      const serialized = JSON.stringify(prod);
      assert.ok(!serialized.includes(sentinel), 'Validator must never expose secret values');

      const dev = validateEnvironmentConfig('development');
      assert.equal(dev.ok, true);
      assert.deepEqual(dev.requiredMissing, []);
    } finally {
      if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevGemini;
      if (prevSession === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSession;
      if (prevAppUrl === undefined) delete process.env.APP_URL;
      else process.env.APP_URL = prevAppUrl;
    }
  });

  it('runs real deep health checks covering SQLite WAL, ZKN, Central Algorithm, storage, and runtime', () => {
    const report = runDeepHealthCheck();
    assert.equal(report.checks.database.ok, true);
    assert.equal(report.checks.database.integrity, 'ok');
    assert.ok(report.checks.database.journalMode.toLowerCase() === 'wal' || report.checks.database.journalMode.length > 0);
    assert.equal(report.checks.centralAlgorithm.ok, true);
    assert.equal(report.checks.centralAlgorithm.algorithmId, 'zapp-central-v1');
    assert.ok(report.checks.centralAlgorithm.profilesCount >= 4);
    assert.equal(report.checks.storage.ok, true);
    assert.equal(report.checks.storage.dataDirWritable, true);
    assert.equal(report.checks.runtime.ok, true);
    assert.ok(report.checks.knowledgeNetwork.connectorsSeeded > 0);
    assert.equal(report.ok, true);
  });

  it('serves fast /healthz liveness and sanitized deep /readyz + /api/health readiness', async () => {
    const liveRes = await fetch(`${baseUrl}/healthz`);
    assert.equal(liveRes.status, 200);
    const liveBody = (await liveRes.json()) as Record<string, unknown>;
    assert.equal(liveBody.ok, true);

    for (const ep of ['/readyz', '/api/health']) {
      const res = await fetch(`${baseUrl}${ep}`);
      assert.equal(res.status, 200, `${ep} should return 200 when critical subsystems are healthy`);
      const body = (await res.json()) as {
        ok: boolean;
        checks: Record<string, unknown>;
      };
      assert.equal(body.ok, true);
      assert.ok(body.checks.database);
      assert.ok(body.checks.knowledgeNetwork);
      assert.ok(body.checks.centralAlgorithm);
      assert.ok(body.checks.storage);
      assert.equal(typeof body.checks.aiConfigured, 'boolean');
      // Ensure no provider pools, env var names, or secrets leak publicly
      assert.equal((body as Record<string, unknown>).aiProviders, undefined);
      assert.equal((body as Record<string, unknown>).environmentValidation, undefined);
      const raw = JSON.stringify(body);
      assert.ok(!raw.includes('SESSION_SECRET'));
      assert.ok(!raw.includes('GEMINI_API_KEY'));
    }
  });

  it('records deployments, failed deploys, and rollbacks and surfaces schema migration history', async () => {
    const migrations = listSchemaMigrations();
    assert.ok(
      migrations.some((m) => m.version === '2026-12-28-zkn-cicd-v1' && m.backwardCompatible),
      'Expected baseline backward-compatible migration record'
    );

    const deployRec = recordDeploymentEvent({
      commitSha: testCommitTag,
      versionTag: '1.0.0-test',
      environment: 'staging',
      action: 'deploy',
      status: 'failed',
      notes: 'Simulated health check timeout with fake key sk-test1234567890abcdef1234567890',
      deployedBy: 'unit-test',
    });
    createdDeploymentIds.push(deployRec.id);
    assert.ok(!deployRec.notes.includes('sk-test1234567890abcdef1234567890'));

    const rollbackRec = recordDeploymentEvent({
      commitSha: `${testCommitTag}-prev`,
      versionTag: '0.9.9-test',
      environment: 'staging',
      action: 'rollback',
      status: 'rolled_back',
      previousCommitSha: testCommitTag,
      notes: 'Restored previous image tag preserving SQLite',
      deployedBy: 'unit-test',
    });
    createdDeploymentIds.push(rollbackRec.id);

    const payload = await getDeploymentStatusPayload();
    assert.ok(payload.failedDeployments.some((d) => d.id === deployRec.id));
    assert.ok(payload.rollbackHistory.some((d) => d.id === rollbackRec.id));
    assert.equal(payload.dependencies.lockfilePresent, true);
    assert.ok(Array.isArray(payload.dependencies.scientificTools));
  });

  it('enforces strict HTTP RBAC (401 unauth, 403 ordinary user, 200/201 admin) on deployment endpoints', async () => {
    const unauth = await fetch(`${baseUrl}/api/owner/deployment/status`);
    assert.equal(unauth.status, 401);

    const userStatus = await fetch(`${baseUrl}/api/owner/deployment/status`, {
      headers: { Authorization: `Bearer ${userToken}` },
    });
    assert.equal(userStatus.status, 403);

    const userHealth = await fetch(`${baseUrl}/api/owner/deployment/health`, {
      headers: { Authorization: `Bearer ${userToken}` },
    });
    assert.equal(userHealth.status, 403);

    const userPost = await fetch(`${baseUrl}/api/owner/deployment/record`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${userToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ commitSha: testCommitTag, versionTag: 'blocked' }),
    });
    assert.equal(userPost.status, 403);

    const adminStatus = await fetch(`${baseUrl}/api/owner/deployment/status`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(adminStatus.status, 200);
    const adminBody = (await adminStatus.json()) as { currentRelease: { commitSha: string }; health: { ok: boolean } };
    assert.ok(adminBody.currentRelease.commitSha);
    assert.equal(adminBody.health.ok, true);

    const adminHealth = await fetch(`${baseUrl}/api/owner/deployment/health`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(adminHealth.status, 200);

    const adminPost = await fetch(`${baseUrl}/api/owner/deployment/record`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        commitSha: testCommitTag,
        versionTag: '1.0.1-admin',
        environment: 'staging',
        action: 'validation',
        status: 'healthy',
      }),
    });
    assert.equal(adminPost.status, 201);
    const postBody = (await adminPost.json()) as { record: { id: string } };
    createdDeploymentIds.push(postBody.record.id);
  });

  it('ships valid CI/CD workflows, Dependabot config, Python manifests, and deployment scripts', () => {
    const requiredFiles = [
      '.github/workflows/ci.yml',
      '.github/workflows/deploy-aws.yml',
      '.github/dependabot.yml',
      'requirements.txt',
      'requirements-ml-cpu.txt',
      'requirements-dev.txt',
      'deploy/setup-python-venv.sh',
      'deploy/verify-dependencies.mjs',
      'deploy/verify-env.mjs',
      'deploy/backup-sqlite.sh',
      'deploy/deploy-aws.sh',
      'deploy/rollback-aws.sh',
      'deploy/health-check.mjs',
      'deploy/generate-artifact-manifest.mjs',
      'docs/AWS_CICD_DEPLOYMENT.md',
    ];
    for (const rel of requiredFiles) {
      assert.equal(fs.existsSync(path.resolve(process.cwd(), rel)), true, `Missing ${rel}`);
    }

    const ci = fs.readFileSync(path.resolve(process.cwd(), '.github/workflows/ci.yml'), 'utf8');
    assert.ok(ci.includes('permissions:'));
    assert.ok(ci.includes('contents: read'));
    assert.ok(ci.includes('bun install --frozen-lockfile'));
    assert.ok(ci.includes('security-audit-ci.mjs'));
    assert.ok(ci.includes('verify-dependencies.mjs'));

    const deploy = fs.readFileSync(path.resolve(process.cwd(), '.github/workflows/deploy-aws.yml'), 'utf8');
    assert.ok(deploy.includes('workflow_run:'));
    assert.ok(deploy.includes('CI Verification'));
    assert.ok(deploy.includes("vars.AWS_AUTO_DEPLOY == 'true'"));
    assert.ok(deploy.includes('id-token: write'));
    assert.ok(deploy.includes('rollback-aws.sh'));
    assert.ok(deploy.includes('jq -cn'));

    const envOut = execFileSync('node', ['deploy/verify-env.mjs', '--mode=ci'], { encoding: 'utf8' });
    const envJson = JSON.parse(envOut) as { ok: boolean; mode: string };
    assert.equal(envJson.ok, true);
    assert.equal(envJson.mode, 'ci');

    const depRaw = execFileSync('node', ['deploy/verify-dependencies.mjs', '--strict-node', '--json'], { encoding: 'utf8' });
    const depJson = JSON.parse(depRaw) as {
      ok: boolean;
      node: { majorSupported: boolean; missingCorePackages: string[]; lockfile: string };
      python: { version: string; usingVirtualEnv: boolean };
    };
    assert.equal(depJson.ok, true);
    assert.equal(depJson.node.majorSupported, true);
    assert.equal(depJson.node.missingCorePackages.length, 0);
    assert.equal(depJson.node.lockfile, 'bun.lock');
    assert.equal(typeof depJson.python.version, 'string');
    assert.equal(typeof depJson.python.usingVirtualEnv, 'boolean');
  });
});
