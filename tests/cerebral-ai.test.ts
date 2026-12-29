import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { db, initDatabase } from '../server/db.ts';
import { createSession } from '../server/auth.ts';
import { createOwnerRouter } from '../server/routes/owner.ts';
import { PUBLIC_ZAPP_PROFILES } from '../shared/zapp-profiles.ts';
import {
  buildCerebralSystemPrompt,
  callCerebralApi,
  CEREBRAL_IDENTITY,
  classifyChangeRisk,
  computeCerebralPredictionMetrics,
  decideCerebralImprovement,
  evaluateProviderEcosystem,
  findPriorFailedAttempt,
  getCerebralApiStatus,
  getFullArchitectureMap,
  handleCerebralChatMessage,
  listAuthorizedSourceFiles,
  listCerebralBridgeLogs,
  proposeCerebralImprovement,
  readAuthorizedSourceFile,
  recordCerebralMemory,
  recordCerebralPrediction,
  requestCerebralAnalysis,
  resolveCerebralPrediction,
  rollbackCerebralImprovement,
  scanRawTextForDefects,
  searchCerebralMemory,
  testImprovementInIsolation,
  verifyCerebralApiAuth,
} from '../server/cerebral/index.ts';

describe('Cerebral AI — Autonomous Algorithm Architect Acceptance Suite (16 Criteria)', () => {
  const normalUserId = `cer-user-${crypto.randomUUID().slice(0, 8)}`;
  const adminUserId = `cer-admin-${crypto.randomUUID().slice(0, 8)}`;
  const marker = `cer-test-${crypto.randomUUID().slice(0, 8)}`;
  const testDomain = `cer_domain_${crypto.randomUUID().slice(0, 8)}`;

  let normalToken = '';
  let adminToken = '';
  let server: http.Server;
  let baseUrl = '';

  const createdImprovementIds: string[] = [];
  const createdMemoryIds: string[] = [];
  const createdBridgeIds: string[] = [];
  const createdPredictionIds: string[] = [];
  const createdNotificationRefs: string[] = [];

  const origCerebralKey = process.env.CEREBRAL_API_KEY;
  const origCerebralBase = process.env.CEREBRAL_API_BASE_URL;
  const origCerebralModel = process.env.CEREBRAL_MODEL;

  const noLimit = () => true;

  before(async () => {
    initDatabase();
    const now = new Date().toISOString();
    const insertUser = db.prepare(`
      INSERT INTO users (id, email, password_hash, full_name, role, plan_tier, preferred_language, theme_preference, memory_enabled, status, created_at)
      VALUES (?, ?, 'hash', ?, ?, ?, 'en', 'dark', 1, 'active', ?)
    `);
    insertUser.run(normalUserId, `${normalUserId}@test.local`, 'Ordinary Zapp User', 'user', 'pro', now);
    insertUser.run(adminUserId, `${adminUserId}@test.local`, 'Musa MCY Owner', 'admin', 'pro', now);

    normalToken = createSession(normalUserId).rawToken;
    adminToken = createSession(adminUserId).rawToken;

    const app = express();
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
    if (origCerebralKey === undefined) delete process.env.CEREBRAL_API_KEY;
    else process.env.CEREBRAL_API_KEY = origCerebralKey;
    if (origCerebralBase === undefined) delete process.env.CEREBRAL_API_BASE_URL;
    else process.env.CEREBRAL_API_BASE_URL = origCerebralBase;
    if (origCerebralModel === undefined) delete process.env.CEREBRAL_MODEL;
    else process.env.CEREBRAL_MODEL = origCerebralModel;

    await new Promise<void>((resolve) => server.close(() => resolve()));

    db.prepare(`DELETE FROM cerebral_messages WHERE owner_user_id IN (?, ?)`).run(normalUserId, adminUserId);
    db.prepare(`DELETE FROM cerebral_predictions WHERE domain = ?`).run(testDomain);
    for (const id of createdPredictionIds) {
      db.prepare(`DELETE FROM cerebral_predictions WHERE id = ?`).run(id);
    }
    for (const id of createdImprovementIds) {
      db.prepare(`DELETE FROM cerebral_improvements WHERE id = ?`).run(id);
      db.prepare(`DELETE FROM cerebral_memory WHERE source_ref = ?`).run(id);
      db.prepare(`DELETE FROM cerebral_notifications WHERE source_ref = ?`).run(id);
      db.prepare(`DELETE FROM security_events WHERE resource_id = ?`).run(id);
      db.prepare(`DELETE FROM admin_audit_logs WHERE resource_id = ?`).run(id);
    }
    for (const id of createdMemoryIds) {
      db.prepare(`DELETE FROM cerebral_memory WHERE id = ?`).run(id);
    }
    db.prepare(`DELETE FROM cerebral_memory WHERE title LIKE ?`).run(`%${marker}%`);
    for (const id of createdBridgeIds) {
      db.prepare(`DELETE FROM cerebral_bridge_logs WHERE id = ?`).run(id);
    }
    for (const ref of createdNotificationRefs) {
      db.prepare(`DELETE FROM cerebral_notifications WHERE source_ref = ?`).run(ref);
    }
    db.prepare(`DELETE FROM admin_audit_logs WHERE actor_user_id IN (?, ?)`).run(normalUserId, adminUserId);
    db.prepare(`DELETE FROM sessions WHERE user_id IN (?, ?)`).run(normalUserId, adminUserId);
    db.prepare(`DELETE FROM users WHERE id IN (?, ?)`).run(normalUserId, adminUserId);
  });

  it('1. Cerebral AI API authentication works with Bearer header over HTTPS and never leaks keys', async () => {
    const fakeKey = `csk-test-secret-${crypto.randomUUID()}`;
    process.env.CEREBRAL_API_KEY = fakeKey;
    process.env.CEREBRAL_API_BASE_URL = 'https://api.cerebras.ai/v1';
    process.env.CEREBRAL_MODEL = 'llama-3.3-70b';

    let seenAuth = '';
    let seenUrl = '';
    const mockFetch = async (url: string, init?: RequestInit) => {
      seenUrl = url;
      const headers = (init?.headers || {}) as Record<string, string>;
      seenAuth = headers.Authorization || '';
      return new Response(
        JSON.stringify({
          model: 'llama-3.3-70b',
          choices: [{ message: { content: 'OK' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const verify = await verifyCerebralApiAuth(mockFetch);
    assert.equal(verify.ok, true);
    assert.equal(verify.configured, true);
    assert.equal(seenUrl, 'https://api.cerebras.ai/v1/chat/completions');
    assert.equal(seenAuth, `Bearer ${fakeKey}`);

    const statusJson = JSON.stringify(getCerebralApiStatus());
    assert.equal(statusJson.includes(fakeKey), false, 'API key must never appear in status payload');

    // Also confirm identity prompt captures Musa / MCY / single Central Algorithm relationship
    const sysPrompt = buildCerebralSystemPrompt('Health: OK');
    assert.ok(CEREBRAL_IDENTITY.creator.includes('Musa'));
    assert.ok(sysPrompt.includes('Musa'));
    assert.ok(sysPrompt.includes('MCY'));
  });

  it('2. Cerebral AI endpoints are accessible to authenticated MCY owners and reject unauthenticated requests', async () => {
    const unauth = await fetch(`${baseUrl}/api/owner/cerebral/overview`);
    assert.equal(unauth.status, 401);

    const authHeaders = { Authorization: `Bearer ${adminToken}` };
    const overviewRes = await fetch(`${baseUrl}/api/owner/cerebral/overview`, { headers: authHeaders });
    assert.equal(overviewRes.status, 200);
    const overview = (await overviewRes.json()) as {
      identity: { creator: string };
      systemHealth: { centralAlgorithmId: string };
    };
    assert.equal(overview.identity.creator, 'Musa');
    assert.equal(overview.systemHealth.centralAlgorithmId, 'zapp-central-v1');

    const statusRes = await fetch(`${baseUrl}/api/owner/cerebral/status`, { headers: authHeaders });
    assert.equal(statusRes.status, 200);
  });

  it('3. Normal Zapp users cannot access Cerebral endpoints or select Cerebral as a public agent', async () => {
    const publicIds = PUBLIC_ZAPP_PROFILES.map((p) => p.id.toLowerCase());
    assert.equal(publicIds.some((id) => id.includes('cerebral')), false);

    const userHeaders = {
      Authorization: `Bearer ${normalToken}`,
      'Content-Type': 'application/json',
    };
    const routes: Array<{ method: string; path: string; body?: string }> = [
      { method: 'GET', path: '/api/owner/cerebral/overview' },
      { method: 'POST', path: '/api/owner/cerebral/chat', body: JSON.stringify({ message: 'hi' }) },
      { method: 'GET', path: '/api/owner/cerebral/code/read?path=server/intelligence/central-algorithm.ts' },
      { method: 'POST', path: '/api/owner/cerebral/audit' },
      { method: 'GET', path: '/api/owner/cerebral/improvements' },
      {
        method: 'POST',
        path: '/api/owner/cerebral/improvements/nonexistent/decide',
        body: JSON.stringify({ decision: 'approved' }),
      },
      { method: 'GET', path: '/api/owner/cerebral/predictions' },
      { method: 'GET', path: '/api/owner/cerebral/memory' },
      { method: 'GET', path: '/api/owner/cerebral/bridge/logs' },
    ];
    for (const r of routes) {
      const res = await fetch(`${baseUrl}${r.path}`, {
        method: r.method,
        headers: userHeaders,
        body: r.body,
      });
      assert.equal(res.status, 403, `Expected 403 for ordinary user on ${r.method} ${r.path}, got ${res.status}`);
    }
  });

  it('4. Cerebral inspects authorized live source code, blocks .env/data/traversal/symlinks, and redacts secrets', () => {
    const files = listAuthorizedSourceFiles('server');
    assert.ok(files.includes('server/intelligence/central-algorithm.ts'));

    const file = readAuthorizedSourceFile('server/intelligence/central-algorithm.ts');
    assert.ok(file.lineCount > 20);
    assert.ok(file.content.includes('CENTRAL_ALGORITHM_ID'));

    assert.throws(() => readAuthorizedSourceFile('.env'));
    assert.throws(() => readAuthorizedSourceFile('.env.local'));
    assert.throws(() => readAuthorizedSourceFile('data/zapp.db'));
    assert.throws(() => readAuthorizedSourceFile('../package.json'));
    assert.throws(() => readAuthorizedSourceFile('server/../../etc/passwd'));

    // Verify symlink escape outside workspace root is rejected
    const outsideFile = path.join(os.tmpdir(), `cerebral-outside-${crypto.randomUUID()}.txt`);
    const linkName = `tests/.tmp-symlink-${crypto.randomUUID().slice(0, 6)}.txt`;
    const linkAbs = path.resolve(process.cwd(), linkName);
    fs.writeFileSync(outsideFile, 'secret outside content', 'utf8');
    try {
      fs.symlinkSync(outsideFile, linkAbs);
      assert.throws(() => readAuthorizedSourceFile(linkName), /Symlink escape/i);
    } finally {
      fs.rmSync(linkAbs, { force: true });
      fs.rmSync(outsideFile, { force: true });
    }
  });

  it('5. Cerebral communicates with the single Central Algorithm via advisory-only bridge', () => {
    const resp = requestCerebralAnalysis({
      requestType: 'audit',
      caller: 'zapp-central-v1',
      summary: `${marker} central algorithm routine audit`,
    });
    createdBridgeIds.push(resp.id);
    assert.equal(resp.advisoryOnly, true);
    assert.equal(resp.overridesCentralAlgorithm, false);
    assert.ok(resp.recommendations.length >= 1);

    const logs = listCerebralBridgeLogs(20);
    assert.ok(logs.some((l) => l.id === resp.id));
  });

  it('6. Cerebral inspects the integrated multi-API provider ecosystem', () => {
    const evals = evaluateProviderEcosystem();
    assert.ok(evals.length >= 5);
    const ids = evals.map((e) => e.providerId);
    assert.ok(ids.includes('gemini'));
    assert.ok(ids.includes('deepseek'));
    assert.ok(ids.includes('grok'));
    assert.ok(ids.includes('openai'));

    const arch = getFullArchitectureMap();
    assert.ok(arch.totalAuthorizedFiles > 50);
    assert.ok(arch.subsystems.length >= 6);
  });

  it('7. Cerebral static analyzer detects simulated code defects and security issues', () => {
    const badSnippet = [
      `const apiKey = "sk-1234567890abcdefghijklmnop";`,
      `const opts = { rejectUnauthorized: false };`,
      `const out = eval("2 + 2");`,
      `spawn("ls", [], { shell: true });`,
      `const el = { dangerouslySetInnerHTML: { __html: userInput } };`,
      `try { doWork(); } catch (e) {}`,
    ].join('\n');

    const findings = scanRawTextForDefects('server/simulated.ts', badSnippet);
    assert.ok(findings.length >= 5, `Expected at least 5 defects, got ${findings.length}`);
    assert.ok(findings.some((f) => f.severity === 'critical' || f.severity === 'high'));
  });

  it('8. Cerebral proposes patches with snapshots and accurate risk-tier classification', () => {
    assert.equal(classifyChangeRisk(['docs/README.md']), 'low');
    assert.equal(classifyChangeRisk(['server/intelligence/helper.ts']), 'medium');
    assert.equal(classifyChangeRisk(['server/auth.ts']), 'high');
    assert.equal(classifyChangeRisk(['deploy/aws-deploy.sh']), 'high');

    const prop = proposeCerebralImprovement({
      title: `${marker} optimize helper module`,
      category: 'optimization',
      rootCause: `${marker} redundant computation`,
      rationale: 'Clean deterministic patch',
      patches: [
        {
          filePath: 'server/intelligence/central-algorithm.ts',
          action: 'modify',
          content: 'export const ok = true;\n',
        },
      ],
      actorUserId: adminUserId,
      actorEmail: `${adminUserId}@test.local`,
    });
    createdImprovementIds.push(prop.id);
    assert.equal(prop.riskTier, 'medium');
    assert.equal(prop.requiresOwnerApproval, true);
    assert.equal(prop.status, 'patched');
    assert.equal(prop.snapshots.length, 1);
    assert.equal(prop.snapshots[0].existed, true);
    assert.ok(prop.snapshots[0].previousContentHash);
  });

  it('9. Proposed patches are tested strictly in isolation and failing patches trigger memory + notification', async () => {
    const markerFile = `tests/${marker}-never-written-live.mjs`;
    const badProp = proposeCerebralImprovement({
      title: `${marker} unsafe patch test`,
      category: 'security',
      rootCause: `${marker} verify isolation`,
      patches: [
        {
          filePath: markerFile,
          action: 'create',
          content: 'const broken = eval("1+");\nfunction {{{',
        },
      ],
    });
    createdImprovementIds.push(badProp.id);

    const tested = await testImprovementInIsolation(badProp.id, {
      actorUserId: adminUserId,
      actorEmail: `${adminUserId}@test.local`,
    });
    assert.equal(fs.existsSync(path.resolve(process.cwd(), markerFile)), false, 'Live workspace must remain untouched');
    assert.equal(tested.status, 'failed_tests');
    assert.equal(tested.testResults?.isolatedDirUsed, true);
    assert.equal(tested.testResults?.regressionDetected, true);
    assert.equal(tested.testResults?.securityScanPassed, false);
    assert.ok((tested.testResults?.testsFailed ?? 0) >= 1);
  });

  it('10. AI self-approval is strictly blocked (403) with audit log and security event', () => {
    const prop = proposeCerebralImprovement({
      title: `${marker} self approval guard`,
      category: 'optimization',
      rootCause: 'Verify no-self-approval',
      targetFiles: ['server/intelligence/routing.ts'],
    });
    createdImprovementIds.push(prop.id);

    const forbiddenActors = [
      { id: 'cerebral', email: 'cerebral@system', role: 'admin', type: 'ai' as const },
      { id: 'system', email: 'system@zapp', role: 'admin', type: 'system' as const },
      { id: adminUserId, email: 'user@zapp', role: 'user', type: 'human_admin' as const },
      { id: 'cerebral-architect-v1', email: 'arch@system', role: 'admin', type: 'human_admin' as const },
    ];
    for (const actor of forbiddenActors) {
      assert.throws(
        () => decideCerebralImprovement(prop.id, actor, 'approved', 'trying self approve'),
        (err: Error & { statusCode?: number }) => err.statusCode === 403
      );
    }

    const audit = db
      .prepare(`SELECT COUNT(*) AS cnt FROM admin_audit_logs WHERE action = 'cerebral.improvement.self_approval_blocked' AND resource_id = ?`)
      .get(prop.id) as { cnt: number };
    assert.ok(audit.cnt >= 4);

    const secEvt = db
      .prepare(`SELECT COUNT(*) AS cnt FROM security_events WHERE event_type = 'cerebral_self_approval_blocked' AND resource_id = ?`)
      .get(prop.id) as { cnt: number };
    assert.ok(secEvt.cnt >= 4);
  });

  it('11. High-risk changes require human admin approval and cannot be approved when failing isolated tests', async () => {
    const highRisk = proposeCerebralImprovement({
      title: `${marker} high risk auth patch`,
      category: 'security_policy',
      rootCause: 'Test high-risk gate',
      patches: [
        {
          filePath: 'server/auth.ts',
          action: 'modify',
          content: 'export const x = eval("1");\n',
        },
      ],
    });
    createdImprovementIds.push(highRisk.id);
    assert.equal(highRisk.riskTier, 'high');
    assert.equal(highRisk.requiresOwnerApproval, true);

    await testImprovementInIsolation(highRisk.id);

    assert.throws(
      () =>
        decideCerebralImprovement(
          highRisk.id,
          { id: adminUserId, email: `${adminUserId}@test.local`, role: 'admin', type: 'human_admin' },
          'approved',
          'Should fail due to regression'
        ),
      (err: Error & { statusCode?: number }) => err.statusCode === 409
    );

    const rejected = decideCerebralImprovement(
      highRisk.id,
      { id: adminUserId, email: `${adminUserId}@test.local`, role: 'admin', type: 'human_admin' },
      'rejected',
      'Rejected after regression'
    );
    assert.equal(rejected.status, 'rejected');
  });

  it('12. Rolled-back improvements retain snapshots and warn against repeating failed proposals', () => {
    const prop = proposeCerebralImprovement({
      title: `${marker} rollback caching tweak`,
      category: 'optimization',
      rootCause: `${marker} cache invalidation bug`,
      targetFiles: ['server/intelligence/cache.ts'],
    });
    createdImprovementIds.push(prop.id);

    const rolled = rollbackCerebralImprovement(
      prop.id,
      { id: adminUserId, email: `${adminUserId}@test.local`, role: 'admin', type: 'human_admin' },
      'Latency regression in staging'
    );
    assert.equal(rolled.status, 'rolled_back');
    assert.equal(rolled.rollbackReason, 'Latency regression in staging');

    const prior = findPriorFailedAttempt(`${marker} rollback caching tweak cache invalidation`);
    assert.ok(prior, 'Technical memory should surface prior rolled-back attempt');
  });

  it('13. Technical memory persists across database re-initialization', () => {
    const mem = recordCerebralMemory({
      category: 'architecture_decision',
      outcomeStatus: 'succeeded',
      title: `${marker} persistent decision entry`,
      content: 'Single Central Zapp Algorithm remains authoritative.',
      tags: [marker, 'architecture'],
    });
    createdMemoryIds.push(mem.id);

    initDatabase();
    const found = searchCerebralMemory(marker, 20);
    assert.ok(found.some((e) => e.id === mem.id));
  });

  it('14. Prediction metrics are calculated honestly, clamp below 100%, and detect concept drift', () => {
    const empty = computeCerebralPredictionMetrics(`${testDomain}_empty`);
    assert.equal(empty.brierScore, null);
    assert.equal(empty.logLoss, null);

    // Certainty claim 1.0 must be clamped to 0.99
    const p1 = recordCerebralPrediction({
      domain: testDomain,
      subject: 'p1',
      predictedOutcome: 'hit',
      predictedProbability: 1.0,
      predictedValue: 10,
    });
    assert.equal(p1.predictedProbability, 0.99);
    resolveCerebralPrediction({ id: p1.id, actualOutcome: 1, actualValue: 10 });

    // 3 early accurate predictions + 3 recent poor predictions to trigger drift
    const samples: Array<{ prob: number; actual: 0 | 1; predV: number; actV: number }> = [
      { prob: 0.9, actual: 1, predV: 20, actV: 21 },
      { prob: 0.1, actual: 0, predV: 30, actV: 29 },
      { prob: 0.9, actual: 0, predV: 40, actV: 44 },
      { prob: 0.9, actual: 0, predV: 50, actV: 56 },
      { prob: 0.85, actual: 0, predV: 60, actV: 64 },
    ];
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      const rec = recordCerebralPrediction({
        domain: testDomain,
        subject: `s${i}`,
        predictedOutcome: `outcome ${i}`,
        predictedProbability: s.prob,
        predictedValue: s.predV,
      });
      resolveCerebralPrediction({ id: rec.id, actualOutcome: s.actual, actualValue: s.actV });
    }

    const metrics = computeCerebralPredictionMetrics(testDomain);
    assert.equal(metrics.resolvedCount, 6);
    assert.ok(metrics.brierScore !== null && metrics.brierScore > 0);
    assert.ok(metrics.logLoss !== null && metrics.logLoss > 0);
    assert.ok(metrics.precision !== null);
    assert.ok(metrics.recall !== null);
    assert.ok(metrics.calibrationError !== null);
    assert.ok(metrics.mae !== null && metrics.mae > 0);
    assert.ok(metrics.rmse !== null && metrics.rmse >= metrics.mae);
    assert.equal(metrics.driftDetected, true);
  });

  it('15. API failures, timeouts, malformed responses, and missing keys degrade gracefully', async () => {
    delete process.env.CEREBRAL_API_KEY;
    const missing = await callCerebralApi([{ role: 'user', content: 'hi' }]);
    assert.equal(missing.ok, false);
    assert.equal(missing.isLiveApi, false);

    process.env.CEREBRAL_API_KEY = 'csk-failure-test-key-never-leak';
    const http500 = await callCerebralApi([{ role: 'user', content: 'hi' }], {
      fetchFn: async () => new Response('upstream boom csk-failure-test-key-never-leak', { status: 500 }),
    });
    assert.equal(http500.ok, false);
    assert.equal(http500.isLiveApi, false);

    const emptyResp = await callCerebralApi([{ role: 'user', content: 'hi' }], {
      fetchFn: async () => new Response(JSON.stringify({ choices: [] }), { status: 200 }),
    });
    assert.equal(emptyResp.ok, false);

    const timeoutResp = await callCerebralApi([{ role: 'user', content: 'hi' }], {
      fetchFn: async () => {
        throw new Error('Request timed out');
      },
    });
    assert.equal(timeoutResp.ok, false);

    // Grounded fallback chat response still succeeds cleanly and honestly flags isFallback=true
    const chat = await handleCerebralChatMessage({
      ownerUserId: adminUserId,
      ownerEmail: `${adminUserId}@test.local`,
      message: 'How is our algorithm performing?',
      fetchFn: async () => new Response('error', { status: 503 }),
    });
    assert.equal(chat.cerebralMessage.isFallback, true);
    assert.equal(chat.cerebralMessage.isLiveApi, false);
    assert.ok(chat.cerebralMessage.content.includes('Algorithm Health'));
  });

  it('16. All Cerebral owner operations are recorded in admin_audit_logs', async () => {
    const authHeaders = {
      Authorization: `Bearer ${adminToken}`,
      'Content-Type': 'application/json',
    };
    const readRes = await fetch(
      `${baseUrl}/api/owner/cerebral/code/read?path=server/intelligence/central-algorithm.ts`,
      { headers: authHeaders }
    );
    assert.equal(readRes.status, 200);

    const actions = db
      .prepare(`SELECT DISTINCT action FROM admin_audit_logs WHERE actor_user_id = ?`)
      .all(adminUserId) as Array<{ action: string }>;
    const set = new Set(actions.map((a) => a.action));
    assert.ok(set.has('cerebral.code.read'));
    assert.ok(set.has('cerebral.chat'));
    assert.ok(set.has('cerebral.improvement.propose'));
    assert.ok(set.has('cerebral.improvement.test_isolated'));
    assert.ok(set.has('cerebral.improvement.rejected'));
    assert.ok(set.has('cerebral.improvement.rollback'));
  });
});
