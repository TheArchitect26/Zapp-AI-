import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import http from 'http';
import express from 'express';
import { createSession, verifyCsrfHeader } from '../server/auth.ts';
import { db, initDatabase } from '../server/db.ts';
import { createAiRouter } from '../server/routes/ai.ts';
import { createIntegrationsRouter } from '../server/routes/integrations.ts';

initDatabase();

const regularUserId = `http-user-${crypto.randomUUID()}`;
const adminUserId = `http-admin-${crypto.randomUUID()}`;
let regularToken = '';
let adminToken = '';
let server: http.Server;
let baseUrl = '';

describe('AI & Phase 3 HTTP Endpoints Security & Contract Tests', () => {
  before(async () => {
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO users (id, email, password_hash, full_name, role, plan_tier, preferred_language, theme_preference, memory_enabled, status, created_at)
      VALUES (?, ?, 'hash', 'HTTP Regular', 'user', 'free', 'en', 'dark', 1, 'active', ?)
    `).run(regularUserId, `${regularUserId}@test.local`, now);

    db.prepare(`
      INSERT INTO users (id, email, password_hash, full_name, role, plan_tier, preferred_language, theme_preference, memory_enabled, status, created_at)
      VALUES (?, ?, 'hash', 'HTTP Admin', 'admin', 'pro', 'en', 'dark', 1, 'active', ?)
    `).run(adminUserId, `${adminUserId}@test.local`, now);

    regularToken = createSession(regularUserId).rawToken;
    adminToken = createSession(adminUserId).rawToken;

    const app = express();
    app.use(express.json());
    app.use('/api', verifyCsrfHeader);
    app.use('/api/ai', createAiRouter(() => true));
    app.use('/api', createIntegrationsRouter(() => true));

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
    db.prepare(`DELETE FROM admin_audit_logs WHERE actor_user_id IN (?, ?)`).run(regularUserId, adminUserId);
    db.prepare(`DELETE FROM users WHERE id IN (?, ?)`).run(regularUserId, adminUserId);
  });

  it('rejects unauthenticated requests on /api/ai/* and /api/admin/audit-logs and enforces CSRF on mutations', async () => {
    const unauthProviders = await fetch(`${baseUrl}/api/ai/providers`);
    assert.equal(unauthProviders.status, 401);

    const unauthAudit = await fetch(`${baseUrl}/api/admin/audit-logs`);
    assert.equal(unauthAudit.status, 401);

    const noCsrfPatch = await fetch(`${baseUrl}/api/ai/profile`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${regularToken}`,
      },
      body: JSON.stringify({ knowledge_level: 'intermediate' }),
    });
    assert.equal(noCsrfPatch.status, 403);
  });

  it('returns sanitized /api/ai/providers and /api/ai/health without leaking API keys', async () => {
    // Ordinary users are blocked from internal provider pool diagnostics
    const userProvRes = await fetch(`${baseUrl}/api/ai/providers`, {
      headers: { Authorization: `Bearer ${regularToken}` },
    });
    assert.equal(userProvRes.status, 403);

    const userHealthRes = await fetch(`${baseUrl}/api/ai/health`, {
      headers: { Authorization: `Bearer ${regularToken}` },
    });
    assert.equal(userHealthRes.status, 200);
    const userHealthJson = (await userHealthRes.json()) as { ok: boolean; providers?: unknown };
    assert.equal(userHealthJson.ok, true);
    assert.equal(userHealthJson.providers, undefined);

    // Admins retain full sanitized provider pool and health visibility without leaking keys
    const provRes = await fetch(`${baseUrl}/api/ai/providers`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(provRes.status, 200);
    const provJson = (await provRes.json()) as {
      providers: Array<{ id: string }>;
      voice: { configured: boolean };
    };
    assert.ok(provJson.providers.some((p) => p.id === 'grok'));
    assert.ok(provJson.providers.some((p) => p.id === 'openrouter'));
    assert.equal(JSON.stringify(provJson).includes('AIza'), false);

    const healthRes = await fetch(`${baseUrl}/api/ai/health`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as { ok: boolean; providers: Array<{ provider_id: string }> };
    assert.equal(healthJson.ok, true);
    assert.ok(healthJson.providers.length >= 5);
  });

  it('supports GET, PATCH, DELETE /api/ai/profile with strict auth & user isolation', async () => {
    const patchRes = await fetch(`${baseUrl}/api/ai/profile`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'ZappAI',
        Authorization: `Bearer ${regularToken}`,
      },
      body: JSON.stringify({
        learning_topics: ['Tax Compliance', 'TypeScript'],
        knowledge_level: 'intermediate',
        goals: ['Automate invoicing'],
      }),
    });
    assert.equal(patchRes.status, 200);
    const patched = (await patchRes.json()) as { profile: { knowledge_level: string; learning_topics: string[] } };
    assert.equal(patched.profile.knowledge_level, 'intermediate');
    assert.deepEqual(patched.profile.learning_topics, ['Tax Compliance', 'TypeScript']);

    // Admin has separate isolated profile
    const adminProfileRes = await fetch(`${baseUrl}/api/ai/profile`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const adminProfile = (await adminProfileRes.json()) as { profile: { knowledge_level: string } };
    assert.equal(adminProfile.profile.knowledge_level, 'general');

    const delRes = await fetch(`${baseUrl}/api/ai/profile`, {
      method: 'DELETE',
      headers: {
        'X-Requested-With': 'ZappAI',
        Authorization: `Bearer ${regularToken}`,
      },
    });
    assert.equal(delRes.status, 200);
    const deleted = (await delRes.json()) as { profile: { knowledge_level: string } };
    assert.equal(deleted.profile.knowledge_level, 'general');
  });

  it('validates /api/ai/voice cleanly when unconfigured or invalid and enforces admin RBAC on /api/admin/audit-logs', async () => {
    const origKey = process.env.ELEVENLABS_API_KEY;
    delete process.env.ELEVENLABS_API_KEY;

    try {
      const voiceRes = await fetch(`${baseUrl}/api/ai/voice`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZappAI',
          Authorization: `Bearer ${regularToken}`,
        },
        body: JSON.stringify({ text: 'Sawubona, welcome to Zapp AI.' }),
      });
      assert.equal(voiceRes.status, 503);
      const voiceErr = (await voiceRes.json()) as { code: string };
      assert.equal(voiceErr.code, 'VOICE_NOT_CONFIGURED');
    } finally {
      if (origKey !== undefined) process.env.ELEVENLABS_API_KEY = origKey;
    }

    const userAuditRes = await fetch(`${baseUrl}/api/admin/audit-logs`, {
      headers: { Authorization: `Bearer ${regularToken}` },
    });
    assert.equal(userAuditRes.status, 403);

    const adminAuditRes = await fetch(`${baseUrl}/api/admin/audit-logs`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(adminAuditRes.status, 200);
    const auditBody = (await adminAuditRes.json()) as { logs: Array<{ action: string }>; total: number };
    assert.ok(auditBody.total >= 2);
  });
});
