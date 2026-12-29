import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import express from 'express';
import { db } from '../server/db.ts';
import { anthropicProvider } from '../server/ai/providers/anthropic.ts';
import { createOpenAICompatibleProvider } from '../server/ai/providers/openai-compatible.ts';
import { validateEnvironmentConfig } from '../server/services/deployment.ts';
import { executeCentralZappAlgorithm, CENTRAL_ALGORITHM_ID } from '../server/intelligence/central-algorithm.ts';
import { handleOwnerChatMessage } from '../server/intelligence/owner-assistant.ts';
import {
  computeLatencyMetrics,
  ensureTelemetryTable,
  percentile,
  recordProviderTelemetry,
} from '../server/intelligence/telemetry.ts';
import {
  createAndVerifyBackup,
  createSqliteBackup,
  isBackupEncryptionConfigured,
  pruneOldBackups,
  verifyAndRestoreBackupToTemp,
} from '../server/services/backup.ts';
import { createWhatsAppWebhookRouter } from '../server/routes/whatsapp.ts';
import { verifyWebhookChallenge } from '../server/whatsapp/security.ts';
import {
  computeCalibrationStats,
  recordCalibrationOutcome,
} from '../server/intelligence/calibration.ts';
import {
  searchResearchIndex,
  syncResearchIndexFromKnowledgeNetwork,
} from '../server/intelligence/research-index.ts';
import { getIndependentSystemScorecard } from '../server/intelligence/scorecard.ts';
import { createOwnerRouter } from '../server/routes/owner.ts';
import { ensureConnectorRegistrySeeded } from '../server/knowledge/connectors.ts';

const TEST_TAG = `ext-repair-${crypto.randomBytes(4).toString('hex')}`;
const createdBackupIds: string[] = [];
const createdOwnerMsgIds: string[] = [];
const createdCalIds: string[] = [];
const createdLatencyProviders: string[] = [];
const createdResearchUrls: string[] = [];
const createdZknDocIds: string[] = [];
const origEnv = {
  BACKUP_ENCRYPTION_KEY: process.env.BACKUP_ENCRYPTION_KEY,
  WHATSAPP_APP_SECRET: process.env.WHATSAPP_APP_SECRET,
  WHATSAPP_VERIFY_TOKEN: process.env.WHATSAPP_VERIFY_TOKEN,
};

function startTestServer(app: express.Express): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function stopTestServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

function makeRawBodyApp(dispatchMock?: { calls: number }): express.Express {
  const app = express();
  app.use(
    express.json({
      verify: (req, _res, buf) => {
        const r = req as express.Request & { rawBodyBuffer?: Buffer; rawBody?: string };
        r.rawBodyBuffer = buf;
        r.rawBody = buf.toString('utf8');
      },
    })
  );
  app.use(
    '/api/whatsapp',
    createWhatsAppWebhookRouter(
      () => true,
      {
        dispatchFn: () => {
          if (dispatchMock) dispatchMock.calls += 1;
          return { acceptedMessages: 1, updatedStatuses: 0 };
        },
      }
    )
  );
  return app;
}

describe('External Engineering Repair — Independent Regression Suite', () => {
  before(() => {
    ensureTelemetryTable();
    ensureConnectorRegistrySeeded();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT OR IGNORE INTO users (id, email, password_hash, full_name, role, created_at)
       VALUES (?, ?, 'not-a-login-hash', 'Test Admin', 'admin', ?)`
    ).run(TEST_TAG, `${TEST_TAG}@example.invalid`, now);
  });

  after(() => {
    // Restore env vars
    if (origEnv.BACKUP_ENCRYPTION_KEY === undefined) delete process.env.BACKUP_ENCRYPTION_KEY;
    else process.env.BACKUP_ENCRYPTION_KEY = origEnv.BACKUP_ENCRYPTION_KEY;
    if (origEnv.WHATSAPP_APP_SECRET === undefined) delete process.env.WHATSAPP_APP_SECRET;
    else process.env.WHATSAPP_APP_SECRET = origEnv.WHATSAPP_APP_SECRET;
    if (origEnv.WHATSAPP_VERIFY_TOKEN === undefined) delete process.env.WHATSAPP_VERIFY_TOKEN;
    else process.env.WHATSAPP_VERIFY_TOKEN = origEnv.WHATSAPP_VERIFY_TOKEN;

    // Clean up test backup files and records
    for (const id of createdBackupIds) {
      try {
        const row = db
          .prepare(`SELECT file_path, manifest_path FROM backup_records WHERE id = ?`)
          .get(id) as { file_path: string; manifest_path: string } | undefined;
        if (row?.file_path) fs.rmSync(row.file_path, { force: true });
        if (row?.manifest_path) fs.rmSync(row.manifest_path, { force: true });
        db.prepare(`DELETE FROM backup_records WHERE id = ?`).run(id);
      } catch {
        // cleanup
      }
    }

    for (const id of createdOwnerMsgIds) {
      try {
        db.prepare(`DELETE FROM zapp_owner_messages WHERE id = ?`).run(id);
      } catch {
        // cleanup
      }
    }

    for (const id of createdCalIds) {
      try {
        db.prepare(`DELETE FROM zapp_calibration_outcomes WHERE id = ?`).run(id);
      } catch {
        // cleanup
      }
    }

    for (const prov of createdLatencyProviders) {
      try {
        db.prepare(`DELETE FROM zapp_latency_events WHERE provider_id = ?`).run(prov);
      } catch {
        // cleanup
      }
    }

    for (const url of createdResearchUrls) {
      try {
        db.prepare(`DELETE FROM zapp_research_index WHERE source_url = ?`).run(url);
      } catch {
        // cleanup
      }
    }

    for (const id of createdZknDocIds) {
      try {
        db.prepare(`DELETE FROM zkn_documents WHERE id = ?`).run(id);
      } catch {
        // cleanup
      }
    }

    // Remove test-generated security/error/incident artifacts
    try {
      db.prepare(`DELETE FROM zapp_owner_messages WHERE owner_user_id = ?`).run(TEST_TAG);
      db.prepare(`DELETE FROM zapp_decision_logs WHERE user_id = ?`).run(TEST_TAG);
      db.prepare(`DELETE FROM security_events WHERE resource_id IN (${createdBackupIds.map(() => '?').join(',') || "''"})`).run(
        ...createdBackupIds
      );
      db.prepare(`DELETE FROM security_events WHERE event_type LIKE 'whatsapp_webhook_%' AND ip_address IN ('127.0.0.1','::1','::ffff:127.0.0.1')`).run();
      db.prepare(`DELETE FROM error_logs WHERE source IN ('whatsapp-webhook-auth','whatsapp-webhook-verify')`).run();
      db.prepare(`DELETE FROM system_incidents WHERE component IN ('backup-service','backup-scheduler')`).run();
      db.prepare(`DELETE FROM users WHERE id = ?`).run(TEST_TAG);
    } catch {
      // cleanup
    }
  });

  // 1. GREETING & ROUTING REGRESSION TESTS
  it('routes greetings and casual owner chat to single_fast/owner_grounded without status dumps', async () => {
    const greetings = ['Hi', "Let's chat normal", 'Hey MCY, how are you?'];
    for (const msg of greetings) {
      const res = await executeCentralZappAlgorithm(
        {
          userId: TEST_TAG,
          userRole: 'admin',
          profile: 'owner',
          message: msg,
        },
        {
          singleInvoker: async () => ({
            text: 'Hey Musa — doing great! What is on your mind?',
            provider: 'gemini',
            model: 'gemini-4-hydrogen',
          }),
        }
      );
      assert.equal(res.algorithmId, CENTRAL_ALGORITHM_ID);
      assert.equal(res.isFallback, false);
      assert.equal(res.adminTrace?.executionPath, 'owner_grounded');
      assert.equal(res.adminTrace?.effectiveMaxProviders, 1);
      assert.equal(res.adminTrace?.providerUsed, 'gemini');
    }

    // Fallback reply on casual greeting must NOT dump full bulleted system briefing
    const fallbackCasual = await handleOwnerChatMessage({
      ownerUserId: TEST_TAG,
      message: 'Hi',
      llmOverride: async () => {
        throw new Error('simulated quota limit');
      },
    });
    createdOwnerMsgIds.push(fallbackCasual.ownerMessage.id, fallbackCasual.assistantMessage.id);
    assert.ok(!fallbackCasual.assistantMessage.content.includes('AI Brain Ecosystem'));
    assert.ok(!fallbackCasual.assistantMessage.content.includes('Algorithm Audit:'));
    assert.equal(
      fallbackCasual.assistantMessage.evidenceRefs.filter((r) => r.epistemic === 'verified_fact').length,
      0
    );

    // Explicit status request SHOULD return grounded live snapshot facts
    const fallbackStatus = await handleOwnerChatMessage({
      ownerUserId: TEST_TAG,
      message: 'Give me a full status briefing and audit report',
      llmOverride: async () => {
        throw new Error('simulated quota limit');
      },
    });
    createdOwnerMsgIds.push(fallbackStatus.ownerMessage.id, fallbackStatus.assistantMessage.id);
    assert.ok(fallbackStatus.assistantMessage.content.includes('AI Brain Ecosystem'));
    assert.ok(fallbackStatus.assistantMessage.content.includes('Latest Algorithm Audit'));
    assert.ok(fallbackStatus.assistantMessage.evidenceRefs.length >= 2);

    // Technical question mentioning 'backup' must NOT dump full status briefing on fallback
    const fallbackTech = await handleOwnerChatMessage({
      ownerUserId: TEST_TAG,
      message: 'Spot the race condition: we call db.backup(file) then count rows on the live DB.',
      llmOverride: async () => {
        throw new Error('simulated quota limit');
      },
    });
    createdOwnerMsgIds.push(fallbackTech.ownerMessage.id, fallbackTech.assistantMessage.id);
    assert.ok(!fallbackTech.assistantMessage.content.includes('AI Brain Ecosystem'));

    // Empty collective response (0 participating providers) MUST fall through to Path B
    const colFallthrough = await executeCentralZappAlgorithm(
      {
        userId: TEST_TAG,
        userRole: 'admin',
        profile: 'owner',
        message: 'Analyze the trade-offs between horizontal sharding and read replicas in high-throughput systems.',
      },
      {
        collectiveInvoker: async () => ({
          id: 'empty-col-test',
          finalAnswer: 'No AI provider was able to answer this request.\n\n**Unavailable Providers:**',
          providersUsed: [],
          totalEstimatedCostUsd: 0,
          sources: [],
        }),
        singleInvoker: async () => ({
          text: 'Read replicas scale read-heavy workloads cleanly; sharding splits write bottlenecks.',
          provider: 'gemini',
          model: 'gemini-3.5-flash-lite',
        }),
      }
    );
    assert.equal(colFallthrough.isFallback, false);
    assert.equal(colFallthrough.adminTrace?.executionPath, 'owner_grounded');
    assert.ok(!/^no ai provider was able to answer/i.test(colFallthrough.answer));
  });

  // 2. LATENCY TELEMETRY & P50/P95/P99 TESTS
  it('computes accurate percentiles and records real provider latency, retries, errors, and legacy transparency', async () => {
    assert.equal(percentile([], 50), null);
    assert.equal(percentile([42], 95), 42);
    assert.equal(percentile([10, 20, 30, 40, 50], 50), 30);
    assert.equal(percentile([10, 20, 30, 40, 50], 95), 48);

    const provId = `test-lat-${TEST_TAG}`;
    createdLatencyProviders.push(provId);

    const samples = [12, 24, 38, 65, 190];
    for (const ms of samples) {
      const id = recordProviderTelemetry({
        source: 'central_algorithm',
        providerId: provId,
        modelId: 'test-model',
        taskTier: 'fast',
        status: 'success',
        retryCount: ms === 190 ? 1 : 0,
        providerLatencyMs: ms,
        orchestrationLatencyMs: ms + 5,
      });
      assert.ok(id);
    }
    recordProviderTelemetry({
      source: 'central_algorithm',
      providerId: provId,
      modelId: 'test-model',
      taskTier: 'fast',
      status: 'error',
      retryCount: 1,
      providerLatencyMs: 80,
      errorSummary: 'Simulated upstream 502',
    });

    const report = computeLatencyMetrics({ providerId: provId, limit: 100 });
    assert.equal(report.totalAttempts, 6);
    assert.equal(report.successCount, 5);
    assert.equal(report.errorCount, 1);
    assert.equal(report.totalRetries, 2);
    assert.ok(report.providerLatency.p50Ms !== null && report.providerLatency.p50Ms > 0);
    assert.ok(report.providerLatency.p95Ms !== null && report.providerLatency.p95Ms >= report.providerLatency.p50Ms);
    assert.ok(report.providerLatency.p99Ms !== null && report.providerLatency.p99Ms >= report.providerLatency.p95Ms);
    assert.equal(report.orchestrationLatency.sampleCount, 5);
    assert.ok(report.byProvider.length === 1 && report.byProvider[0].providerId === provId);
    assert.ok(report.dataIntegrityNote.length > 0);

    // Verify Central Algorithm records real >0ms measured elapsed time on singleInvoker delay
    const delayedProv = `test-delay-${TEST_TAG}`;
    createdLatencyProviders.push(delayedProv);
    await executeCentralZappAlgorithm(
      { userId: TEST_TAG, userRole: 'user', profile: 'instant', message: 'What is 2+2?' },
      {
        singleInvoker: async () => {
          await new Promise((r) => setTimeout(r, 25));
          return { text: '4', provider: delayedProv, model: 'delay-model' };
        },
      }
    );
    const delayReport = computeLatencyMetrics({ providerId: delayedProv, limit: 10 });
    assert.equal(delayReport.totalAttempts, 1);
    assert.ok((delayReport.providerLatency.minMs ?? 0) >= 20);
  });

  // 3. ENCRYPTED, INTEGRITY-CHECKED, RESTORE-VERIFIED BACKUP TESTS
  it('creates AES-256-GCM encrypted backup, verifies isolated restore, rejects tampering, and prunes safely', async () => {
    process.env.BACKUP_ENCRYPTION_KEY = `test-backup-key-${crypto.randomBytes(16).toString('hex')}`;
    assert.equal(isBackupEncryptionConfigured(), true);

    const run = await createAndVerifyBackup(`test:${TEST_TAG}`);
    createdBackupIds.push(run.backup.id);

    assert.equal(run.backup.encrypted, true);
    assert.ok(run.backup.filePath.endsWith('.db.enc'));
    assert.equal(run.verification.ok, true);
    assert.equal(run.verification.encrypted, true);
    assert.equal(run.verification.checksumMatch, true);
    assert.equal(run.verification.integrityCheck, 'ok');
    assert.equal(run.backup.verificationStatus, 'verified');
    assert.ok(Object.keys(run.verification.restoredRowCounts).includes('zkn_sources'));

    // Tamper ciphertext byte on a separate backup copy and verify it fails closed
    const tamperBkp = await createSqliteBackup(`test-tamper:${TEST_TAG}`);
    createdBackupIds.push(tamperBkp.id);
    const bytes = fs.readFileSync(tamperBkp.filePath);
    bytes[bytes.length - 1] ^= 0xff;
    fs.writeFileSync(tamperBkp.filePath, bytes);
    const failedVerify = verifyAndRestoreBackupToTemp(tamperBkp.id);
    assert.equal(failedVerify.ok, false);
    assert.equal(failedVerify.checksumMatch, false);

    // Retention pruning should preserve verified backups safely when retainCount >= 1
    const pruned = pruneOldBackups({ retainCount: 100, retainDays: 365 });
    assert.ok(pruned.keptCount >= 1);
  });

  // 4. WHATSAPP WEBHOOK SECURITY TESTS (FAIL-CLOSED, NO AUTH BYPASS)
  it('enforces strict WhatsApp challenge validation, raw-bytes HMAC-SHA256, fail-closed missing rawBody, and payload schema', async () => {
    // Direct unit checks on challenge control-char guard
    const ctrlChallenge = verifyWebhookChallenge({
      mode: 'subscribe',
      verifyToken: 'tok',
      challenge: 'abc\r\nX-Injected: 1',
      expectedVerifyToken: 'tok',
    });
    assert.equal(ctrlChallenge.ok, false);
    assert.equal(ctrlChallenge.statusCode, 400);

    // Unconfigured secrets -> 503
    delete process.env.WHATSAPP_VERIFY_TOKEN;
    delete process.env.WHATSAPP_APP_SECRET;
    const uncfgApp = makeRawBodyApp();
    const s1 = await startTestServer(uncfgApp);
    try {
      const rGet = await fetch(`${s1.baseUrl}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=x&hub.challenge=123`);
      assert.equal(rGet.status, 503);
      const rPost = await fetch(`${s1.baseUrl}/api/whatsapp/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': 'sha256=' + 'a'.repeat(64) },
        body: JSON.stringify({ object: 'whatsapp_business_account', entry: [] }),
      });
      assert.equal(rPost.status, 503);
    } finally {
      await stopTestServer(s1.server);
    }

    // Configured secrets
    process.env.WHATSAPP_VERIFY_TOKEN = 'test-verify-tok-123';
    process.env.WHATSAPP_APP_SECRET = 'test-app-secret-456';
    const dispatchStats = { calls: 0 };
    const cfgApp = makeRawBodyApp(dispatchStats);
    const s2 = await startTestServer(cfgApp);
    try {
      const okChallenge = await fetch(
        `${s2.baseUrl}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=test-verify-tok-123&hub.challenge=ok_99`
      );
      assert.equal(okChallenge.status, 200);
      assert.equal(await okChallenge.text(), 'ok_99');

      const badChallenge = await fetch(
        `${s2.baseUrl}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=ok_99`
      );
      assert.equal(badChallenge.status, 403);

      // Missing signature -> 401
      const noSig = await fetch(`${s2.baseUrl}/api/whatsapp/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ object: 'whatsapp_business_account', entry: [] }),
      });
      assert.equal(noSig.status, 401);

      // Valid HMAC over whitespace-formatted raw JSON bytes -> 200
      const prettyRaw = '{\n  "object": "whatsapp_business_account",\n  "entry": []\n}';
      const goodHmac = crypto
        .createHmac('sha256', process.env.WHATSAPP_APP_SECRET)
        .update(prettyRaw)
        .digest('hex');
      const okPost = await fetch(`${s2.baseUrl}/api/whatsapp/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Hub-Signature-256': `sha256=${goodHmac}`,
        },
        body: prettyRaw,
      });
      assert.equal(okPost.status, 200);
      assert.equal(dispatchStats.calls, 1);

      // Tampered payload with old signature -> 401
      const badPost = await fetch(`${s2.baseUrl}/api/whatsapp/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Hub-Signature-256': `sha256=${goodHmac}`,
        },
        body: JSON.stringify({ object: 'whatsapp_business_account', entry: [] }),
      });
      assert.equal(badPost.status, 401);

      // Valid HMAC with invalid schema (missing entry array) -> 400
      const badSchemaRaw = JSON.stringify({ object: 'whatsapp_business_account' });
      const badSchemaHmac = crypto
        .createHmac('sha256', process.env.WHATSAPP_APP_SECRET)
        .update(badSchemaRaw)
        .digest('hex');
      const badSchema = await fetch(`${s2.baseUrl}/api/whatsapp/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Hub-Signature-256': `sha256=${badSchemaHmac}`,
        },
        body: badSchemaRaw,
      });
      assert.equal(badSchema.status, 400);
    } finally {
      await stopTestServer(s2.server);
    }

    // Missing rawBodyBuffer/rawBody MUST fail closed (400) instead of falling back to JSON.stringify(req.body)
    const noRawApp = express();
    noRawApp.use(express.json());
    noRawApp.use('/api/whatsapp', createWhatsAppWebhookRouter(() => true));
    const s3 = await startTestServer(noRawApp);
    try {
      const payload = JSON.stringify({ object: 'whatsapp_business_account', entry: [] });
      const sig = crypto.createHmac('sha256', process.env.WHATSAPP_APP_SECRET).update(payload).digest('hex');
      const r = await fetch(`${s3.baseUrl}/api/whatsapp/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': `sha256=${sig}` },
        body: payload,
      });
      assert.equal(r.status, 400);
    } finally {
      await stopTestServer(s3.server);
    }
  });

  // 5. CALIBRATION PIPELINE TESTS
  it('separates objective vs subjective calibration evidence and requires >=3 objective outcomes', () => {
    const provId = `cal-prov-${TEST_TAG}`;
    // 2 objective + 3 subjective -> must STILL be uncalibrated!
    for (let i = 0; i < 2; i++) {
      createdCalIds.push(
        recordCalibrationOutcome({
          providerId: provId,
          taskType: 'coding',
          evidenceType: 'verified_test',
          predictedProbability: 0.8,
          actualOutcome: 1,
        }).id
      );
    }
    for (let i = 0; i < 3; i++) {
      createdCalIds.push(
        recordCalibrationOutcome({
          providerId: provId,
          taskType: 'coding',
          evidenceType: 'user_feedback',
          predictedProbability: 0.9,
          actualOutcome: 1,
        }).id
      );
    }
    const pre = computeCalibrationStats({ providerId: provId, taskType: 'coding' })[0];
    assert.equal(pre.calibrated, false);
    assert.equal(pre.basis, 'insufficient_data');
    assert.equal(pre.objectiveCount, 2);
    assert.equal(pre.opinionCount, 3);

    // 3rd objective outcome -> now calibrated
    createdCalIds.push(
      recordCalibrationOutcome({
        providerId: provId,
        taskType: 'coding',
        evidenceType: 'benchmark',
        predictedProbability: 0.8,
        actualOutcome: 1,
      }).id
    );
    const post = computeCalibrationStats({ providerId: provId, taskType: 'coding' })[0];
    assert.equal(post.calibrated, true);
    assert.equal(post.basis, 'bayesian_empirical');
    assert.ok(post.posteriorMean !== null && post.brierScore !== null);
  });

  // 6. ZKN -> RESEARCH INDEX BRIDGE TEST
  it('bridges zkn_documents into zapp_research_index without duplicating connectors or fabricating records', () => {
    const docId = `zkn-doc-${TEST_TAG}`;
    const docUrl = `https://arxiv.org/abs/2501.${crypto.randomInt(10000, 99999)}`;
    createdZknDocIds.push(docId);
    createdResearchUrls.push(docUrl);

    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO zkn_documents (
        id, connector_id, external_id, content_hash, domain, title, author_or_publisher,
        original_url, published_at, updated_at, retrieved_at, last_checked_at,
        source_type, trust_score, licence_class, licence_id, reuse_policy,
        attribution_text, summary, excerpt, freshness_status, is_unverified_community
      ) VALUES (?, 'arxiv', ?, ?, 'machine_learning', 'Test Calibration Study', 'arXiv', ?, ?, ?, ?, ?, 'academic_paper', 0.85, 'open_access', 'CC-BY-4.0', 'summary_with_attribution', 'arXiv attribution', 'Empirical study summary', 'excerpt', 'fresh', 0)`
    ).run(docId, docId, crypto.randomBytes(8).toString('hex'), docUrl, now, now, now, now);

    const res = syncResearchIndexFromKnowledgeNetwork();
    assert.equal(res.connectorsRegistered, 16);
    assert.ok(res.syncedCount >= 1);

    const matches = searchResearchIndex({ query: 'Test Calibration Study', limit: 5 });
    assert.ok(matches.some((m) => m.sourceUrl === docUrl && m.verifiedBy === 'zkn:arxiv'));
  });

  // 7. INDEPENDENT 7-DIMENSION SYSTEM SCORECARD TEST
  it('exposes all 7 independent scorecard dimensions honestly', () => {
    const card = getIndependentSystemScorecard();
    const keys = Object.keys(card.dimensions);
    assert.deepEqual(keys.sort(), [
      'engineeringReliability',
      'intelligencePerformance',
      'operationalEfficiency',
      'predictionAccuracy',
      'providerPerformance',
      'researchQuality',
      'security',
    ]);
    assert.equal(card.dimensions.researchQuality.registeredZknConnectors, 16);
    assert.ok(card.methodologyNote.includes('ground truth'));
  });

  // 8. RBAC ENFORCEMENT ON NEW OWNER ENDPOINTS
  it('blocks unauthenticated access to new owner telemetry, scorecard, backup, and ZKN-sync endpoints', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api', createOwnerRouter(() => true));
    const { server, baseUrl } = await startTestServer(app);
    try {
      const checks: Array<[string, string]> = [
        ['GET', '/api/owner/telemetry/latency'],
        ['GET', '/api/owner/scorecard'],
        ['GET', '/api/owner/backups'],
        ['POST', '/api/owner/backups/run'],
        ['POST', '/api/owner/research/sync-zkn'],
      ];
      for (const [method, urlPath] of checks) {
        const res = await fetch(`${baseUrl}${urlPath}`, { method });
        assert.ok(
          res.status === 401 || res.status === 403,
          `Expected 401/403 for ${method} ${urlPath}, got ${res.status}`
        );
      }
    } finally {
      await stopTestServer(server);
    }
  });

  // 9. PRE-PRODUCTION AUDIT REPAIRS (ADAPTER GUARDS & ENV COVERAGE)
  it('enforces Anthropic empty-stream & timeout guards, OpenAI-compat stream_options fallback, and complete env validation', async () => {
    const origFetch = globalThis.fetch;
    const origAnthropic = process.env.ANTHROPIC_API_KEY;
    const origMistral = process.env.MISTRAL_API_KEY;
    try {
      process.env.ANTHROPIC_API_KEY = 'test-anthropic-key';
      process.env.MISTRAL_API_KEY = 'test-mistral-key';

      // Anthropic: empty SSE stream MUST throw instead of returning empty text silently
      globalThis.fetch = (async () =>
        new Response('data: {"type":"message_stop"}\n\n', {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        })) as typeof fetch;

      await assert.rejects(
        () =>
          anthropicProvider.streamChat(
            {
              provider: {
                id: 'anthropic',
                display_name: 'Anthropic Claude',
                env_var_name: 'ANTHROPIC_API_KEY',
                base_url: 'https://api.anthropic.com/v1',
                is_enabled: 1,
                priority: 7,
                available_models_json: '["claude-3-5-haiku-latest"]',
                updated_at: new Date().toISOString(),
              },
              model: 'claude-3-5-haiku-latest',
              thinkingLevel: 'LOW',
              enableSearch: false,
              systemInstruction: 'System',
              history: [],
              userMessage: 'Hello',
              userId: TEST_TAG,
              attachments: [],
              timeoutMs: 2000,
            },
            () => {}
          ),
        /Empty response stream/i
      );

      // OpenAI-compatible (e.g. Mistral): 400 mentioning stream_options retries automatically without stream_options
      let seenBodies: Array<Record<string, unknown>> = [];
      globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
        const parsed = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        seenBodies.push(parsed);
        if (seenBodies.length === 1) {
          return new Response(JSON.stringify({ error: { message: 'Unknown field: stream_options' } }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(
          'data: {"choices":[{"delta":{"content":"Fallback OK"}}]}\n\ndata: [DONE]\n\n',
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
        );
      }) as typeof fetch;

      const mistralAdapter = createOpenAICompatibleProvider('mistral');
      const streamRes = await mistralAdapter.streamChat(
        {
          provider: {
            id: 'mistral',
            display_name: 'Mistral AI',
            env_var_name: 'MISTRAL_API_KEY',
            base_url: 'https://api.mistral.ai/v1',
            is_enabled: 1,
            priority: 13,
            available_models_json: '["mistral-small-latest"]',
            updated_at: new Date().toISOString(),
          },
          model: 'mistral-small-latest',
          thinkingLevel: 'LOW',
          enableSearch: false,
          systemInstruction: 'System',
          history: [],
          userMessage: 'Hi',
          userId: TEST_TAG,
          attachments: [],
          timeoutMs: 2000,
        },
        () => {}
      );
      assert.equal(streamRes.fullText, 'Fallback OK');
      assert.equal(seenBodies.length, 2);
      assert.ok('stream_options' in seenBodies[0]!);
      assert.ok(!('stream_options' in seenBodies[1]!));

      // Verify deployment env validation includes backup key + all registered provider keys
      const envReport = validateEnvironmentConfig('development');
      const envNames = new Set(envReport.items.map((i) => i.name));
      for (const expected of [
        'BACKUP_ENCRYPTION_KEY',
        'CLOUDFLARE_API_TOKEN',
        'CLOUDFLARE_ACCOUNT_ID',
        'COHERE_API_KEY',
        'MISTRAL_API_KEY',
        'WHATSAPP_APP_SECRET',
      ]) {
        assert.ok(envNames.has(expected), `Expected ENV_SPEC to cover ${expected}`);
      }

      const verifyOut = execFileSync('node', ['deploy/verify-env.mjs', '--mode=ci'], {
        encoding: 'utf8',
        env: {
          ...process.env,
          CLOUDFLARE_API_TOKEN: 'cf-tok-present',
          CLOUDFLARE_ACCOUNT_ID: '',
          WHATSAPP_ACCESS_TOKEN: 'wa-tok-present',
          WHATSAPP_APP_SECRET: '',
        },
      });
      const verifyJson = JSON.parse(verifyOut) as { warnings: string[] };
      assert.ok(verifyJson.warnings.some((w) => w.includes('CLOUDFLARE_ACCOUNT_ID')));
      assert.ok(verifyJson.warnings.some((w) => w.includes('WHATSAPP_APP_SECRET')));
    } finally {
      globalThis.fetch = origFetch;
      if (origAnthropic === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = origAnthropic;
      if (origMistral === undefined) delete process.env.MISTRAL_API_KEY;
      else process.env.MISTRAL_API_KEY = origMistral;
    }
  });
});
