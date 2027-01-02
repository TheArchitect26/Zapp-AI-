import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { createSession, verifyCsrfHeader } from '../server/auth.ts';
import { db, initDatabase } from '../server/db.ts';
import { createAiRouter } from '../server/routes/ai.ts';
import { createZappPublicRouter } from '../server/routes/zapp.ts';

initDatabase();

describe('UI Redesign, Edit-and-Resend, Profile Separation & Android Alignment Tests', () => {
  const ownerUserId = `uiredesign-owner-${crypto.randomUUID().slice(0, 8)}`;
  const otherUserId = `uiredesign-other-${crypto.randomUUID().slice(0, 8)}`;
  const adminUserId = `uiredesign-admin-${crypto.randomUUID().slice(0, 8)}`;
  let ownerToken = '';
  let otherToken = '';
  let adminToken = '';
  let server: http.Server;
  let baseUrl = '';
  let seededConvId = '';
  let userMsg1Id = '';
  let assistantMsg1Id = '';
  let userMsg2Id = '';
  let assistantMsg2Id = '';

  const noLimit = () => true;

  before(async () => {
    const now = new Date().toISOString();
    const insertUser = db.prepare(`
      INSERT INTO users (id, email, password_hash, full_name, role, plan_tier, preferred_language, theme_preference, memory_enabled, status, created_at)
      VALUES (?, ?, 'hash', ?, ?, 'pro', 'en', 'dark', 1, 'active', ?)
    `);
    insertUser.run(ownerUserId, `${ownerUserId}@test.local`, 'Owner Tester', 'user', now);
    insertUser.run(otherUserId, `${otherUserId}@test.local`, 'Other Tester', 'user', now);
    insertUser.run(adminUserId, `${adminUserId}@test.local`, 'Admin Tester', 'admin', now);

    ownerToken = createSession(ownerUserId).rawToken;
    otherToken = createSession(otherUserId).rawToken;
    adminToken = createSession(adminUserId).rawToken;

    seededConvId = crypto.randomUUID();
    userMsg1Id = crypto.randomUUID();
    assistantMsg1Id = crypto.randomUUID();
    userMsg2Id = crypto.randomUUID();
    assistantMsg2Id = crypto.randomUUID();

    db.prepare(`
      INSERT INTO conversations (id, user_id, title, preset, research_enabled, is_pinned, is_archived, created_at, updated_at)
      VALUES (?, ?, 'Original Conversation Title', 'zapp-fast', 0, 0, 0, ?, ?)
    `).run(seededConvId, ownerUserId, now, now);

    const insertMsg = db.prepare(`
      INSERT INTO messages (id, conversation_id, user_id, role, content, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    insertMsg.run(userMsg1Id, seededConvId, ownerUserId, 'user', 'First prompt', '2027-01-01T08:00:00.000Z');
    insertMsg.run(assistantMsg1Id, seededConvId, ownerUserId, 'assistant', 'First answer', '2027-01-01T08:00:05.000Z');
    insertMsg.run(userMsg2Id, seededConvId, ownerUserId, 'user', 'Second prompt', '2027-01-01T08:01:00.000Z');
    insertMsg.run(assistantMsg2Id, seededConvId, ownerUserId, 'assistant', 'Second answer', '2027-01-01T08:01:05.000Z');

    const app = express();
    app.use(express.json());
    app.use('/api', verifyCsrfHeader);
    app.use('/api', createAiRouter(noLimit));
    app.use('/api', createZappPublicRouter(noLimit));

    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const addr = server.address();
    if (addr && typeof addr === 'object') {
      baseUrl = `http://127.0.0.1:${addr.port}`;
    }
  });

  after(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    db.prepare(`DELETE FROM messages WHERE conversation_id = ?`).run(seededConvId);
    db.prepare(`DELETE FROM conversations WHERE id = ?`).run(seededConvId);
    db.prepare(`DELETE FROM user_memories WHERE user_id IN (?, ?, ?)`).run(ownerUserId, otherUserId, adminUserId);
    db.prepare(`DELETE FROM sessions WHERE user_id IN (?, ?, ?)`).run(ownerUserId, otherUserId, adminUserId);
    db.prepare(`DELETE FROM users WHERE id IN (?, ?, ?)`).run(ownerUserId, otherUserId, adminUserId);
  });

  it('rejects editMessageId requests missing conversationId, empty message, assistant role, or cross-user ownership', async () => {
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${ownerToken}`,
      'X-Requested-With': 'ZappAI',
    };

    const missingConvRes = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ message: 'Edited text', editMessageId: userMsg1Id }),
    });
    assert.equal(missingConvRes.status, 400);

    const emptyMsgRes = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ conversationId: seededConvId, message: '   ', editMessageId: userMsg1Id }),
    });
    assert.equal(emptyMsgRes.status, 400);

    const assistantTargetRes = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ conversationId: seededConvId, message: 'Edited text', editMessageId: assistantMsg1Id }),
    });
    assert.equal(assistantTargetRes.status, 404);

    const crossUserRes = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${otherToken}`,
        'X-Requested-With': 'ZappAI',
      },
      body: JSON.stringify({ conversationId: seededConvId, message: 'Hijack', editMessageId: userMsg1Id }),
    });
    assert.equal(crossUserRes.status, 404);
  });

  it('supports ordered message rowid truncation semantics when editing an earlier user prompt', () => {
    const target = db
      .prepare(`SELECT rowid, id FROM messages WHERE id = ? AND conversation_id = ? AND user_id = ? AND role = 'user'`)
      .get(userMsg1Id, seededConvId, ownerUserId) as { rowid: number; id: string } | undefined;
    assert.ok(target);

    const trailingCount = (
      db
        .prepare(`SELECT COUNT(*) as cnt FROM messages WHERE conversation_id = ? AND user_id = ? AND rowid >= ?`)
        .get(seededConvId, ownerUserId, target.rowid) as { cnt: number }
    ).cnt;
    assert.equal(trailingCount, 4);

    const afterTargetCount = (
      db
        .prepare(`SELECT COUNT(*) as cnt FROM messages WHERE conversation_id = ? AND user_id = ? AND rowid > ?`)
        .get(seededConvId, ownerUserId, target.rowid) as { cnt: number }
    ).cnt;
    assert.equal(afterTargetCount, 3);
  });

  it('keeps /api/providers admin-only while returning only the 4 public Zapp profiles on /api/zapp/profiles', async () => {
    const profilesRes = await fetch(`${baseUrl}/api/zapp/profiles`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(profilesRes.status, 200);
    const profilesBody = (await profilesRes.json()) as {
      algorithmId: string;
      profiles: Array<{ id: string }>;
      ownerProfileAvailable?: boolean;
    };
    assert.deepEqual(
      profilesBody.profiles.map((p) => p.id),
      ['instant', 'advanced', 'research', 'developer']
    );
    assert.equal(profilesBody.ownerProfileAvailable, undefined);

    const userProviders = await fetch(`${baseUrl}/api/providers`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(userProviders.status, 403);

    const adminProviders = await fetch(`${baseUrl}/api/providers`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(adminProviders.status, 200);
    const adminBody = (await adminProviders.json()) as { providers: Array<{ id: string }> };
    assert.ok(Array.isArray(adminBody.providers) && adminBody.providers.length > 0);
  });

  it('verifies Android manifest, Capacitor config, dark theme colors, and HTML responsive viewport alignment', () => {
    const root = path.resolve(process.cwd());
    const indexHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    assert.match(indexHtml, /interactive-widget=resizes-content/);
    assert.match(indexHtml, /viewport-fit=cover/);

    const manifestXml = fs.readFileSync(
      path.join(root, 'android/app/src/main/AndroidManifest.xml'),
      'utf8'
    );
    assert.match(manifestXml, /android:windowSoftInputMode="adjustResize"/);
    assert.match(manifestXml, /android\.permission\.RECORD_AUDIO/);

    const colorsXml = fs.readFileSync(
      path.join(root, 'android/app/src/main/res/values/colors.xml'),
      'utf8'
    );
    assert.match(colorsXml, /#09090B/);
    assert.match(colorsXml, /#1F6FFF/);

    const stylesXml = fs.readFileSync(
      path.join(root, 'android/app/src/main/res/values/styles.xml'),
      'utf8'
    );
    assert.match(stylesXml, /zappBackgroundDark/);
    assert.match(stylesXml, /android:statusBarColor/);

    const capConfig = fs.readFileSync(path.join(root, 'capacitor.config.ts'), 'utf8');
    assert.match(capConfig, /backgroundColor:\s*'#09090B'/);
  });
});
