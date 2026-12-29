import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import express from 'express';
import { createSession } from '../server/auth.ts';
import {
  db,
  dbPath,
  getDatabaseInitStatus,
  initDatabase,
  seedKnowledgeConnectors,
} from '../server/db.ts';
import { healthCheckMiddleware } from '../server/health.ts';
import { createOwnerRouter } from '../server/routes/owner.ts';
import {
  getDeploymentStatusPayload,
  listSchemaMigrations,
  recordDeploymentEvent,
  runDeepHealthCheck,
  validateEnvironmentConfig,
} from '../server/services/deployment.ts';
import { KNOWLEDGE_CONNECTORS } from '../shared/zkn-connectors.ts';
import os from 'node:os';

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
    initDatabase();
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
    assert.equal(report.checks.knowledgeNetwork.dbPath, dbPath);
    assert.equal(report.checks.knowledgeNetwork.seedStatus, 'ok');
    assert.equal(report.checks.knowledgeNetwork.connectorsRegistered, KNOWLEDGE_CONNECTORS.length);
    assert.equal(report.checks.knowledgeNetwork.connectorsSeeded, KNOWLEDGE_CONNECTORS.length);
    assert.equal(report.checks.knowledgeNetwork.connectorsMissing.length, 0);
    assert.equal(report.checks.knowledgeNetwork.connectorsEnabled, KNOWLEDGE_CONNECTORS.length);
    assert.equal(
      report.checks.knowledgeNetwork.connectorsAuthRequired,
      KNOWLEDGE_CONNECTORS.filter((c) => c.authRequired).length
    );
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
        checks: Record<string, Record<string, unknown>>;
      };
      assert.equal(body.ok, true);
      assert.ok(body.checks.database);
      assert.ok(body.checks.knowledgeNetwork);
      assert.equal(body.checks.knowledgeNetwork.seedStatus, 'ok');
      assert.equal(body.checks.knowledgeNetwork.connectorsRegistered, KNOWLEDGE_CONNECTORS.length);
      assert.equal(body.checks.knowledgeNetwork.connectorsSeeded, KNOWLEDGE_CONNECTORS.length);
      assert.equal(body.checks.knowledgeNetwork.dbPath, undefined, `${ep} must not leak filesystem dbPath publicly`);
      assert.ok(body.checks.centralAlgorithm);
      assert.ok(body.checks.storage);
      assert.equal(typeof body.checks.aiConfigured, 'boolean');
      // Ensure no provider pools, env var names, or secrets leak publicly
      assert.equal((body as Record<string, unknown>).aiProviders, undefined);
      assert.equal((body as Record<string, unknown>).environmentValidation, undefined);
      const raw = JSON.stringify(body);
      assert.ok(!raw.includes('SESSION_SECRET'));
      assert.ok(!raw.includes('GEMINI_API_KEY'));
      assert.ok(!raw.includes(dbPath));
    }
  });

  it('seeds all 16 ZKN connectors on a fresh SQLite database after migrations, idempotently across restarts', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zapp-zkn-fresh-'));
    try {
      const script = `
        import assert from 'node:assert/strict';
        import { db, dbPath, getDatabaseInitStatus, initDatabase, seedKnowledgeConnectors } from '${process.cwd()}/server/db.ts';
        import { ensureConnectorRegistrySeeded, listKnowledgeConnectors } from '${process.cwd()}/server/knowledge/connectors.ts';
        import { runDeepHealthCheck } from '${process.cwd()}/server/services/deployment.ts';
        import { KNOWLEDGE_CONNECTORS } from '${process.cwd()}/shared/zkn-connectors.ts';

        // 1. Fresh DB initialisation
        initDatabase();
        const initStatus = getDatabaseInitStatus();
        assert.equal(initStatus.initialized, true);
        assert.equal(initStatus.lastInitError, null);
        assert.equal(initStatus.zknSeed?.ok, true);

        // 2. Migration finished & recorded before/with seeding
        const migrations = db.prepare('SELECT version FROM zapp_schema_migrations').all().map((r) => r.version);
        assert.ok(migrations.includes('2026-12-28-zkn-cicd-v1'));
        assert.ok(migrations.includes('2026-12-28-zkn-connectors-seed-v1'));

        // 3. All 16 connectors persisted accurately
        assert.equal(KNOWLEDGE_CONNECTORS.length, 16);
        const rows = db.prepare('SELECT id, enabled, auth_required, cursor_token FROM zkn_sources ORDER BY id ASC').all();
        assert.equal(rows.length, 16);
        const seededIds = new Set(rows.map((r) => r.id));
        for (const def of KNOWLEDGE_CONNECTORS) {
          assert.ok(seededIds.has(def.id), 'Missing connector ' + def.id);
        }

        // 4. Health check reads the exact same database path and reports full breakdown
        const healthy = runDeepHealthCheck();
        assert.equal(healthy.ok, true);
        assert.equal(healthy.checks.knowledgeNetwork.dbPath, dbPath);
        assert.equal(healthy.checks.knowledgeNetwork.connectorsRegistered, 16);
        assert.equal(healthy.checks.knowledgeNetwork.connectorsSeeded, 16);
        assert.equal(healthy.checks.knowledgeNetwork.connectorsEnabled, 16);
        assert.equal(healthy.checks.knowledgeNetwork.connectorsAuthRequired, 1);
        assert.equal(healthy.checks.knowledgeNetwork.seedStatus, 'ok');

        // 5. Simulated restart preserves runtime state and creates zero duplicates
        db.prepare("UPDATE zkn_sources SET enabled = 0, cursor_token = 'cursor-keep' WHERE id = 'arxiv'").run();
        initDatabase();
        const again = ensureConnectorRegistrySeeded();
        assert.equal(again.ok, true);
        assert.equal(again.seededCount, 16);
        assert.equal(again.enabledCount, 15);
        const arxiv = db.prepare("SELECT enabled, cursor_token FROM zkn_sources WHERE id = 'arxiv'").get();
        assert.equal(arxiv.enabled, 0);
        assert.equal(arxiv.cursor_token, 'cursor-keep');
        const listAfter = listKnowledgeConnectors();
        assert.equal(listAfter.length, 16);

        // Verify disabled connector is reflected honestly in health check
        const withDisabled = runDeepHealthCheck();
        assert.equal(withDisabled.ok, true);
        assert.equal(withDisabled.checks.knowledgeNetwork.connectorsEnabled, 15);

        // 6. Partial seed produces honest unhealthy readiness
        db.prepare("DELETE FROM zkn_sources WHERE id = 'nvd'").run();
        const partial = runDeepHealthCheck();
        assert.equal(partial.ok, false);
        assert.equal(partial.status, 'error');
        assert.equal(partial.checks.knowledgeNetwork.ok, false);
        assert.equal(partial.checks.knowledgeNetwork.seedStatus, 'partial');
        assert.equal(partial.checks.knowledgeNetwork.connectorsSeeded, 15);
        assert.deepEqual(partial.checks.knowledgeNetwork.connectorsMissing, ['nvd']);

        // 7. Missing seed produces honest unhealthy readiness
        db.prepare('DELETE FROM zkn_sources').run();
        const missing = runDeepHealthCheck();
        assert.equal(missing.ok, false);
        assert.equal(missing.status, 'error');
        assert.equal(missing.checks.knowledgeNetwork.ok, false);
        assert.equal(missing.checks.knowledgeNetwork.seedStatus, 'missing');
        assert.equal(missing.checks.knowledgeNetwork.connectorsSeeded, 0);

        // 8. Re-seeding restores healthy status cleanly
        seedKnowledgeConnectors();
        const restored = runDeepHealthCheck();
        assert.equal(restored.ok, true);
        assert.equal(restored.checks.knowledgeNetwork.connectorsSeeded, 16);

        console.log('FRESH_DB_OK');
      `;
      const out = execFileSync('npx', ['tsx', '-e', script], { cwd: tmpDir, encoding: 'utf8' });
      assert.ok(out.includes('FRESH_DB_OK'), `Unexpected output: ${out}`);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('safely handles concurrent multi-process initialization on a fresh DB without duplicates or SQLITE_BUSY failures', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zapp-zkn-concurrent-'));
    const execFileAsync = promisify(execFile);
    try {
      const workerScript = `
        import assert from 'node:assert/strict';
        import { db, initDatabase } from '${process.cwd()}/server/db.ts';
        import { listKnowledgeConnectors } from '${process.cwd()}/server/knowledge/connectors.ts';
        import { runDeepHealthCheck } from '${process.cwd()}/server/services/deployment.ts';

        initDatabase();
        const list = listKnowledgeConnectors();
        assert.equal(list.length, 16);
        const health = runDeepHealthCheck();
        assert.equal(health.ok, true);
        assert.equal(health.checks.knowledgeNetwork.seedStatus, 'ok');
        assert.equal(health.checks.knowledgeNetwork.connectorsRegistered, 16);
        assert.equal(health.checks.knowledgeNetwork.connectorsSeeded, 16);
        const cnt = db.prepare('SELECT COUNT(*) AS cnt FROM zkn_sources').get();
        assert.equal(cnt.cnt, 16);
        console.log('WORKER_OK');
      `;
      const results = await Promise.all(
        Array.from({ length: 6 }, () =>
          execFileAsync('npx', ['tsx', '-e', workerScript], { cwd: tmpDir, encoding: 'utf8' })
        )
      );
      for (const res of results) {
        assert.ok(res.stdout.includes('WORKER_OK'), `Worker did not complete cleanly: ${res.stdout} ${res.stderr}`);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('distinguishes initializing, healthy, config_error, missing, failed, and db_unavailable readiness states accurately', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zapp-zkn-fail-'));
    try {
      const script = `
        import assert from 'node:assert/strict';
        import express from '${process.cwd()}/node_modules/express/index.js';
        import { db, initDatabase, seedKnowledgeConnectors } from '${process.cwd()}/server/db.ts';
        import { healthCheckMiddleware } from '${process.cwd()}/server/health.ts';
        import { runDeepHealthCheck } from '${process.cwd()}/server/services/deployment.ts';

        (async () => {
          const app = express();
          app.use(healthCheckMiddleware);
          const srv = app.listen(0);
          await new Promise((r) => srv.once('listening', r));
          const port = srv.address().port;

          // 1. Before initDatabase() finishes on a fresh DB -> initializing (503)
          const preRes = await fetch('http://127.0.0.1:' + port + '/readyz');
          assert.equal(preRes.status, 503);
          const preBody = await preRes.json();
          assert.equal(preBody.ok, false);
          assert.equal(preBody.checks.knowledgeNetwork.seedStatus, 'initializing');

          // 2. Initialize DB cleanly -> ok (200, 16/16 seeded)
          initDatabase();
          const okRes = await fetch('http://127.0.0.1:' + port + '/readyz');
          assert.equal(okRes.status, 200);
          const okBody = await okRes.json();
          assert.equal(okBody.ok, true);
          assert.equal(okBody.checks.knowledgeNetwork.seedStatus, 'ok');
          assert.equal(okBody.checks.knowledgeNetwork.connectorsSeeded, 16);
          assert.equal(okBody.checks.knowledgeNetwork.configErrorsCount, 0);

          // 3. Genuine connector configuration error (invalid non-HTTPS endpoint + unreplaced placeholder secret)
          const prevGh = process.env.GITHUB_TOKEN;
          process.env.GITHUB_TOKEN = 'MY_GITHUB_TOKEN';
          db.prepare("UPDATE zkn_sources SET base_endpoint = 'http://insecure.local' WHERE id = 'arxiv'").run();
          const cfgReport = runDeepHealthCheck();
          assert.equal(cfgReport.ok, false);
          assert.equal(cfgReport.checks.knowledgeNetwork.seedStatus, 'config_error');
          assert.ok((cfgReport.checks.knowledgeNetwork.connectorsConfigErrors || []).length >= 2);

          const cfgRes = await fetch('http://127.0.0.1:' + port + '/readyz');
          assert.equal(cfgRes.status, 503);
          const cfgBody = await cfgRes.json();
          assert.equal(cfgBody.ok, false);
          assert.equal(cfgBody.checks.knowledgeNetwork.seedStatus, 'config_error');
          assert.ok(cfgBody.checks.knowledgeNetwork.configErrorsCount >= 2);

          if (prevGh === undefined) delete process.env.GITHUB_TOKEN;
          else process.env.GITHUB_TOKEN = prevGh;
          seedKnowledgeConnectors();

          // 4. Wipe zkn_sources -> missing (503)
          db.prepare('DELETE FROM zkn_sources').run();
          for (const ep of ['/readyz', '/api/health']) {
            const res = await fetch('http://127.0.0.1:' + port + ep);
            assert.equal(res.status, 503, ep + ' must return 503 when zkn_sources is empty');
            const body = await res.json();
            assert.equal(body.ok, false);
            assert.equal(body.status, 'error');
            assert.equal(body.checks.knowledgeNetwork.ok, false);
            assert.equal(body.checks.knowledgeNetwork.seedStatus, 'missing');
            assert.equal(body.checks.knowledgeNetwork.connectorsSeeded, 0);
          }

          // Liveness stays 200 so orchestrators distinguish alive vs ready
          const live = await fetch('http://127.0.0.1:' + port + '/healthz');
          assert.equal(live.status, 200);

          // 5. Dropped table / failed seed -> seed throws and reports failed (503)
          db.exec('DROP TABLE zkn_sources');
          let threw = false;
          try {
            seedKnowledgeConnectors();
          } catch {
            threw = true;
          }
          assert.equal(threw, true, 'Failed seed operation must throw instead of failing silently');

          const failedReady = await fetch('http://127.0.0.1:' + port + '/readyz');
          assert.equal(failedReady.status, 503);
          const failedBody = await failedReady.json();
          assert.equal(failedBody.ok, false);
          assert.equal(failedBody.checks.knowledgeNetwork.seedStatus, 'failed');

          // 6. Database closed / unavailable -> db_unavailable (503)
          db.close();
          const downReady = await fetch('http://127.0.0.1:' + port + '/readyz');
          assert.equal(downReady.status, 503);
          const downBody = await downReady.json();
          assert.equal(downBody.ok, false);
          assert.equal(downBody.checks.database.ok, false);
          assert.equal(downBody.checks.knowledgeNetwork.seedStatus, 'db_unavailable');

          await new Promise((r) => srv.close(r));
          console.log('SEED_FAIL_503_OK');
        })().catch((err) => {
          console.error(err);
          process.exit(1);
        });
      `;
      const out = execFileSync('npx', ['tsx', '-e', script], { cwd: tmpDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      assert.ok(out.includes('SEED_FAIL_503_OK'), `Unexpected output: ${out}`);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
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
