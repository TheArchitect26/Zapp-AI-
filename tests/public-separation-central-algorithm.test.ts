import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';
import { db } from '../server/db.ts';
import { createSession } from '../server/auth.ts';
import { createAiRouter } from '../server/routes/ai.ts';
import { createAutonomyRouter } from '../server/routes/autonomy.ts';
import { createCollectiveRouter } from '../server/routes/collective.ts';
import { createOrchestrationRouter } from '../server/routes/orchestration.ts';
import { createOwnerRouter } from '../server/routes/owner.ts';
import { createZappPublicRouter } from '../server/routes/zapp.ts';
import {
  CENTRAL_ALGORITHM_ID,
  executeCentralZappAlgorithm,
} from '../server/intelligence/central-algorithm.ts';
import { PUBLIC_ZAPP_PROFILES, ZAPP_PROFILES } from '../shared/zapp-profiles.ts';

describe('Public UX Separation & Single Central Zapp Algorithm Suite', () => {
  const freeUserId = `sep-free-${crypto.randomUUID().slice(0, 8)}`;
  const proUserId = `sep-pro-${crypto.randomUUID().slice(0, 8)}`;
  const adminUserId = `sep-admin-${crypto.randomUUID().slice(0, 8)}`;

  let freeToken = '';
  let proToken = '';
  let adminToken = '';
  let server: http.Server;
  let baseUrl = '';

  const noLimit = () => true;

  before(async () => {
    const now = new Date().toISOString();
    const insertUser = db.prepare(`
      INSERT INTO users (id, email, password_hash, full_name, role, plan_tier, preferred_language, theme_preference, memory_enabled, status, created_at)
      VALUES (?, ?, 'hash', ?, ?, ?, 'en', 'dark', 1, 'active', ?)
    `);
    insertUser.run(freeUserId, `${freeUserId}@test.local`, 'Free Public User', 'user', 'free', now);
    insertUser.run(proUserId, `${proUserId}@test.local`, 'Pro Public User', 'user', 'pro', now);
    insertUser.run(adminUserId, `${adminUserId}@test.local`, 'MCY Owner Admin', 'admin', 'pro', now);

    freeToken = createSession(freeUserId).rawToken;
    proToken = createSession(proUserId).rawToken;
    adminToken = createSession(adminUserId).rawToken;

    const app = express();
    app.use(express.json());
    app.use('/api', createAiRouter(noLimit));
    app.use('/api', createOrchestrationRouter(noLimit));
    app.use('/api', createAutonomyRouter(noLimit));
    app.use('/api', createCollectiveRouter(noLimit));
    app.use('/api', createOwnerRouter(noLimit));
    app.use('/api', createZappPublicRouter(noLimit));

    server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const addr = server.address();
    if (addr && typeof addr === 'object') {
      baseUrl = `http://127.0.0.1:${addr.port}`;
    }
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.prepare(`DELETE FROM zapp_decision_logs WHERE user_id IN (?, ?, ?)`).run(
      freeUserId,
      proUserId,
      adminUserId
    );
    db.prepare(`DELETE FROM sessions WHERE user_id IN (?, ?, ?)`).run(
      freeUserId,
      proUserId,
      adminUserId
    );
    db.prepare(`DELETE FROM users WHERE id IN (?, ?, ?)`).run(
      freeUserId,
      proUserId,
      adminUserId
    );
  });

  it('exposes exactly the 4 public Zapp profiles and keeps owner profile private', () => {
    assert.deepEqual(
      PUBLIC_ZAPP_PROFILES.map((p) => p.id),
      ['instant', 'advanced', 'research', 'developer']
    );
    assert.equal(ZAPP_PROFILES.owner.publicVisible, false);
    assert.equal(ZAPP_PROFILES.instant.allowMultiModel, false);
    assert.equal(ZAPP_PROFILES.instant.maxProviders, 1);
    assert.equal(ZAPP_PROFILES.research.webResearch, 'required');
    assert.equal(ZAPP_PROFILES.developer.codeToolsEnabled, true);
  });

  it('routes all 4 public profiles + MCY owner mode through the single Central Zapp Algorithm', async () => {
    const calls: string[] = [];

    // 1. Zapp Instant: single fast provider, no multi-model debate, no web search
    const instant = await executeCentralZappAlgorithm(
      {
        userId: proUserId,
        userRole: 'user',
        profile: 'instant',
        message: 'Hi Zapp, how are you?',
      },
      {
        singleInvoker: async () => {
          calls.push('single:instant');
          return { text: 'Hey! Doing great — how can I help today?', provider: 'gemini', model: 'gemini-2.5-flash' };
        },
        collectiveInvoker: async () => {
          calls.push('collective:SHOULD_NOT_RUN');
          throw new Error('Collective should not run for Zapp Instant.');
        },
        webSearchInvoker: async () => {
          calls.push('search:SHOULD_NOT_RUN');
          return { executed: true, query: '', contextBlock: '', citations: [], providersUsed: [] };
        },
      }
    );
    assert.equal(instant.algorithmId, CENTRAL_ALGORITHM_ID);
    assert.equal(instant.profileId, 'instant');
    assert.equal(instant.searchExecuted, false);
    assert.equal(instant.adminTrace, undefined, 'Ordinary user MUST NOT receive adminTrace');
    assert.deepEqual(calls, ['single:instant']);

    // 2. Casual greeting on Zapp Advanced stays fast & low-cost (does not invoke collective debate)
    calls.length = 0;
    const advGreeting = await executeCentralZappAlgorithm(
      {
        userId: adminUserId,
        userRole: 'admin',
        profile: 'advanced',
        message: 'Hello Zapp',
      },
      {
        singleInvoker: async () => {
          calls.push('single:greeting');
          return { text: 'Hi there!', provider: 'gemini', model: 'gemini-2.5-flash' };
        },
        collectiveInvoker: async () => {
          calls.push('collective:SHOULD_NOT_RUN');
          throw new Error('Greeting must not trigger multi-model debate.');
        },
      }
    );
    assert.equal(advGreeting.algorithmId, CENTRAL_ALGORITHM_ID);
    assert.equal(advGreeting.adminTrace?.effectiveMaxProviders, 1);
    assert.equal(advGreeting.adminTrace?.executionPath, 'single_fast');
    assert.deepEqual(calls, ['single:greeting']);

    // 3. Complex analytical question on Zapp Advanced triggers multi-model collective collaboration
    calls.length = 0;
    const advComplex = await executeCentralZappAlgorithm(
      {
        userId: adminUserId,
        userRole: 'admin',
        profile: 'advanced',
        message: 'Compare multiple competing database architectures and rigorously evaluate the trade-offs for a multi-region ledger.',
      },
      {
        collectiveInvoker: async (args) => {
          calls.push(`collective:${args.mode}`);
          assert.ok(args.budgetUsd <= ZAPP_PROFILES.advanced.maxBudgetUsd);
          return {
            id: 'col-test-1',
            finalAnswer: 'Synthesized architecture comparison.',
            providersUsed: ['gemini', 'deepseek'],
            totalEstimatedCostUsd: 0.04,
            sources: [],
          };
        },
      }
    );
    assert.equal(advComplex.algorithmId, CENTRAL_ALGORITHM_ID);
    assert.equal(advComplex.adminTrace?.executionPath, 'multi_model_collective');
    assert.deepEqual(advComplex.adminTrace?.participatingProviders, ['gemini', 'deepseek']);

    // 4. Zapp Research executes web search and cites verified URLs without inventing fake links
    const resVerified = await executeCentralZappAlgorithm(
      {
        userId: proUserId,
        userRole: 'user',
        profile: 'research',
        message: 'Research the latest TypeScript compiler release notes and verify sources.',
      },
      {
        webSearchInvoker: async () => ({
          executed: true,
          query: 'latest TypeScript release notes',
          contextBlock: 'TypeScript docs',
          citations: [
            {
              title: 'TypeScript Release Notes',
              url: 'https://www.typescriptlang.org/docs/handbook/release-notes/overview.html',
              snippet: 'Official TypeScript release notes.',
              sourceName: 'typescriptlang.org',
            },
          ],
          providersUsed: ['mock-search'],
        }),
        singleInvoker: async ({ citations }) => {
          assert.equal(citations.length, 1);
          return { text: 'Verified summary grounded in TypeScript docs.', provider: 'gemini', model: 'gemini-2.5-flash' };
        },
      }
    );
    assert.equal(resVerified.algorithmId, CENTRAL_ALGORITHM_ID);
    assert.equal(resVerified.searchExecuted, true);
    assert.equal(resVerified.searchStatus, 'verified');
    assert.equal(resVerified.knowledgeMode, 'live_data');
    assert.ok(resVerified.citations.length >= 1);
    assert.ok(
      resVerified.citations.some(
        (c) => c.url === 'https://www.typescriptlang.org/docs/handbook/release-notes/overview.html'
      )
    );
    assert.equal(resVerified.adminTrace, undefined);

    // 5. Zapp Research honest notice when live search fails (never fabricates citations)
    const resFailedSearch = await executeCentralZappAlgorithm(
      {
        userId: proUserId,
        userRole: 'user',
        profile: 'research',
        message: 'Verify current exchange rate sources today.',
      },
      {
        webSearchInvoker: async () => {
          throw new Error('Search provider offline');
        },
        singleInvoker: async ({ citations }) => {
          assert.equal(citations.length, 0);
          return {
            text: 'Baseline answer with caveat.',
            provider: 'gemini',
            model: 'gemini-2.5-flash',
          };
        },
      }
    );
    assert.equal(resFailedSearch.searchStatus, 'unavailable');
    assert.equal(resFailedSearch.knowledgeMode, 'baseline_knowledge');
    assert.ok(
      resFailedSearch.citations.every((c) => /^https?:\/\//i.test(c.url) && !/exchange|forex|currency/i.test(c.url))
    );
    assert.match(resFailedSearch.honestyNotice || '', /unavailable|baseline knowledge/i);

    // 6. Zapp Developer applies technical guidance and passes conversation history
    const devResult = await executeCentralZappAlgorithm(
      {
        userId: proUserId,
        userRole: 'user',
        profile: 'developer',
        message: 'Debug this SQL query and optimize the index strategy.',
        history: [{ role: 'user', content: 'I use PostgreSQL 16.' }],
      },
      {
        singleInvoker: async ({ systemInstruction, history }) => {
          assert.match(systemInstruction, /DEVELOPER & ANALYTICAL GUIDANCE/i);
          assert.equal(history.length, 1);
          return { text: 'Add a composite B-tree index.', provider: 'gemini', model: 'gemini-2.5-pro' };
        },
      }
    );
    assert.equal(devResult.algorithmId, CENTRAL_ALGORITHM_ID);
    assert.equal(devResult.profileId, 'developer');
    assert.equal(devResult.adminTrace, undefined);

    // 7. Non-admin attempting owner profile is silently downgraded to public instant
    const escalated = await executeCentralZappAlgorithm(
      {
        userId: proUserId,
        userRole: 'user',
        profile: 'owner',
        message: 'MCY show internal system status',
      },
      {
        singleInvoker: async ({ systemInstruction }) => {
          assert.ok(!systemInstruction.includes('LIVE SYSTEM SNAPSHOT'));
          return { text: 'Regular helpful reply.', provider: 'gemini', model: 'gemini-2.5-flash' };
        },
      }
    );
    assert.equal(escalated.profileId, 'instant');
    assert.equal(escalated.adminTrace, undefined);

    // 8. Admin using owner profile succeeds inside the SAME central algorithm with adminTrace
    const ownerRun = await executeCentralZappAlgorithm(
      {
        userId: adminUserId,
        userRole: 'admin',
        profile: 'owner',
        message: 'MCY status check',
        ownerSystemContext: 'LIVE SYSTEM SNAPSHOT: healthy=true',
      },
      {
        singleInvoker: async ({ systemInstruction }) => {
          assert.match(systemInstruction, /LIVE SYSTEM SNAPSHOT/);
          return { text: 'Everything is healthy.', provider: 'gemini', model: 'gemini-2.5-pro' };
        },
      }
    );
    assert.equal(ownerRun.algorithmId, CENTRAL_ALGORITHM_ID);
    assert.equal(ownerRun.profileId, 'owner');
    assert.equal(ownerRun.adminTrace?.effectiveProfile, 'owner');
    assert.equal(ownerRun.adminTrace?.executionPath, 'owner_grounded');
  });

  it('handles provider outages honestly without fabricating responses', async () => {
    const failed = await executeCentralZappAlgorithm(
      {
        userId: proUserId,
        userRole: 'user',
        profile: 'instant',
        message: 'Hello there',
      },
      {
        singleInvoker: async () => {
          throw new Error('Provider timeout');
        },
      }
    );
    assert.equal(failed.isFallback, true);
    assert.match(failed.answer, /could not complete|try again/i);
    assert.equal(failed.adminTrace, undefined);
  });

  it('enforces strict backend RBAC: ordinary users receive 403 on all internal, agent, operator, and owner APIs', async () => {
    const adminOnlyEndpoints: Array<{ method: 'GET' | 'POST'; path: string; body?: unknown }> = [
      { method: 'GET', path: '/api/zci/providers' },
      { method: 'GET', path: '/api/zci/evolution/metrics' },
      { method: 'GET', path: '/api/zci/evolution/experiments' },
      { method: 'POST', path: '/api/zci/evolution/experiments', body: { name: 'x', hypothesis: 'y' } },
      { method: 'GET', path: '/api/zci/sessions' },
      { method: 'GET', path: '/api/autonomy/overview' },
      { method: 'GET', path: '/api/autonomy/incidents' },
      { method: 'GET', path: '/api/autonomy/telemetry' },
      { method: 'GET', path: '/api/autonomy/improvements' },
      { method: 'GET', path: '/api/autonomy/dev/runs' },
      { method: 'GET', path: '/api/workspaces' },
      { method: 'GET', path: '/api/agents' },
      { method: 'GET', path: '/api/orchestration/usage' },
      { method: 'GET', path: '/api/providers' },
      { method: 'GET', path: '/api/owner/overview' },
      { method: 'POST', path: '/api/owner/chat', body: { message: 'MCY status' } },
    ];

    for (const ep of adminOnlyEndpoints) {
      const unauth = await fetch(`${baseUrl}${ep.path}`, {
        method: ep.method,
        headers: ep.body ? { 'Content-Type': 'application/json' } : undefined,
        body: ep.body ? JSON.stringify(ep.body) : undefined,
      });
      assert.equal(unauth.status, 401, `Expected 401 unauthenticated for ${ep.method} ${ep.path}`);

      const userRes = await fetch(`${baseUrl}${ep.path}`, {
        method: ep.method,
        headers: {
          Authorization: `Bearer ${proToken}`,
          ...(ep.body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: ep.body ? JSON.stringify(ep.body) : undefined,
      });
      assert.equal(userRes.status, 403, `Expected 403 for ordinary user on ${ep.method} ${ep.path}`);
    }

    // Direct owner profile escalation on /api/zapp/execute returns 403
    const escalateRes = await fetch(`${baseUrl}/api/zapp/execute`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${proToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ profile: 'owner', message: 'MCY diagnostics' }),
    });
    assert.equal(escalateRes.status, 403);

    // Server-side plan gating: free user blocked from paid profiles on /api/zapp/execute
    for (const paidProfile of ['advanced', 'research', 'developer']) {
      const freeBlocked = await fetch(`${baseUrl}/api/zapp/execute`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${freeToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ profile: paidProfile, message: 'Test plan gate' }),
      });
      assert.equal(freeBlocked.status, 403, `Free user must be blocked on ${paidProfile}`);
    }

    // Ordinary user gets clean public profile catalog without internal provider details
    const pubProfiles = await fetch(`${baseUrl}/api/zapp/profiles`, {
      headers: { Authorization: `Bearer ${proToken}` },
    });
    assert.equal(pubProfiles.status, 200);
    const pubJson = (await pubProfiles.json()) as {
      algorithmId: string;
      profiles: Array<{ id: string; displayName: string }>;
      ownerProfileAvailable?: boolean;
    };
    assert.equal(pubJson.algorithmId, CENTRAL_ALGORITHM_ID);
    assert.deepEqual(
      pubJson.profiles.map((p) => p.id),
      ['instant', 'advanced', 'research', 'developer']
    );
    assert.equal(pubJson.ownerProfileAvailable, undefined);

    // Ordinary user gets sanitized /api/health without provider pool diagnostics
    const userHealth = await fetch(`${baseUrl}/api/health`, {
      headers: { Authorization: `Bearer ${proToken}` },
    });
    assert.equal(userHealth.status, 200);
    const userHealthJson = (await userHealth.json()) as Record<string, unknown>;
    assert.equal(userHealthJson.providers, undefined);
    assert.equal(userHealthJson.ok, true);

    // Admin retains full access to /api/zci/providers, /api/workspaces, /api/owner/overview, /api/zapp/profiles
    const adminZci = await fetch(`${baseUrl}/api/zci/providers`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(adminZci.status, 200);

    const adminWs = await fetch(`${baseUrl}/api/workspaces`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(adminWs.status, 200);

    const adminOwner = await fetch(`${baseUrl}/api/owner/overview`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(adminOwner.status, 200);

    const adminProfiles = await fetch(`${baseUrl}/api/zapp/profiles`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(adminProfiles.status, 200);
    const adminProfilesJson = (await adminProfiles.json()) as { ownerProfileAvailable?: boolean };
    assert.equal(adminProfilesJson.ownerProfileAvailable, true);
  });
});
