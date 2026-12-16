import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'crypto';
import http from 'http';
import Database from 'better-sqlite3';
import express from 'express';
import { createSession, verifyCsrfHeader } from '../server/auth.ts';
import { db, dbPath, initDatabase, withSqliteBusyRetry } from '../server/db.ts';
import { createWhatsAppUserRouter, createWhatsAppWebhookRouter } from '../server/routes/whatsapp.ts';
import {
  ensureWhatsAppCompatibleAudio,
  generateWhatsAppVoiceReply,
  transcribeWhatsAppAudio,
  verifyWhatsAppAudioMagicBytes,
} from '../server/whatsapp/audio.ts';
import { createWhatsAppClient, splitWhatsAppText } from '../server/whatsapp/client.ts';
import { isWithin24HourWindow, normalizeWaId } from '../server/whatsapp/config.ts';
import {
  createWhatsAppLinkCode,
  getWhatsAppStatusForUser,
  redeemWhatsAppLinkCode,
  resolveOrCreateWhatsAppUser,
} from '../server/whatsapp/identity.ts';
import {
  parseWhatsAppWebhookPayload,
  processIncomingWhatsAppMessage,
} from '../server/whatsapp/processor.ts';
import {
  validateWhatsAppMediaUrl,
  verifyWebhookChallenge,
  verifyWhatsAppWebhookSignature,
} from '../server/whatsapp/security.ts';
import type { SafeUser } from '../server/types.ts';

initDatabase();

const webUserA = `wa-web-a-${crypto.randomUUID()}`;
const webUserB = `wa-web-b-${crypto.randomUUID()}`;
const adminUserId = `wa-admin-${crypto.randomUUID()}`;
const testWaIdA = '27820001111';
const testWaIdB = '27820002222';
const trackedMsgIds: string[] = [];
const envBackup: Record<string, string | undefined> = {};

let tokenUserA = '';
let tokenUserB = '';
let tokenAdmin = '';
let server: http.Server;
let baseUrl = '';

function signMetaPayload(raw: string, secret: string): string {
  return `sha256=${crypto.createHmac('sha256', secret).update(raw, 'utf8').digest('hex')}`;
}

function buildTextWebhookPayload(opts: { waId: string; messageId: string; text: string; name?: string }) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'waba-test-id',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: '27829990000',
                phone_number_id: 'phone-id-123',
              },
              contacts: [
                {
                  wa_id: opts.waId,
                  profile: { name: opts.name || 'Thabo Mokoena' },
                },
              ],
              messages: [
                {
                  from: opts.waId,
                  id: opts.messageId,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: 'text',
                  text: { body: opts.text },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

describe('Zapp AI WhatsApp Business Cloud API Integration Suite', () => {
  before(async () => {
    for (const k of [
      'WHATSAPP_ACCESS_TOKEN',
      'WHATSAPP_PHONE_NUMBER_ID',
      'WHATSAPP_VERIFY_TOKEN',
      'WHATSAPP_APP_SECRET',
      'WHATSAPP_VOICE_REPLIES_ENABLED',
      'ELEVENLABS_API_KEY',
      'ELEVENLABS_VOICE_ID',
      'GROQ_API_KEY',
    ]) {
      envBackup[k] = process.env[k];
    }

    process.env.WHATSAPP_ACCESS_TOKEN = 'test_wa_token_placeholder_12345';
    process.env.WHATSAPP_PHONE_NUMBER_ID = '1020304050';
    process.env.WHATSAPP_VERIFY_TOKEN = 'zapp-verify-token-test';
    process.env.WHATSAPP_APP_SECRET = 'zapp-app-secret-test-key';
    process.env.WHATSAPP_VOICE_REPLIES_ENABLED = 'true';

    const now = new Date().toISOString();
    for (const [id, role, plan, name] of [
      [webUserA, 'user', 'pro', 'Thabo Web'],
      [webUserB, 'user', 'starter', 'Lerato Web'],
      [adminUserId, 'admin', 'pro', 'MCY Admin'],
    ] as const) {
      db.prepare(`
        INSERT INTO users (id, email, password_hash, full_name, role, plan_tier, preferred_language, theme_preference, memory_enabled, status, created_at)
        VALUES (?, ?, 'hash', ?, ?, ?, 'en', 'dark', 1, 'active', ?)
      `).run(id, `${id}@test.local`, name, role, plan, now);
    }

    tokenUserA = createSession(webUserA).rawToken;
    tokenUserB = createSession(webUserB).rawToken;
    tokenAdmin = createSession(adminUserId).rawToken;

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
      createWhatsAppWebhookRouter(() => true, {
        dispatchFn: (payload) => {
          const parsed = parseWhatsAppWebhookPayload(payload);
          return {
            acceptedMessages: parsed.messages.length,
            updatedStatuses: parsed.statuses.length,
          };
        },
      })
    );
    app.use('/api', verifyCsrfHeader);
    app.use('/api', createWhatsAppUserRouter(() => true));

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
    const waRows = db
      .prepare(`SELECT shadow_user_id FROM whatsapp_users WHERE wa_id IN (?, ?)`)
      .all(testWaIdA, testWaIdB) as Array<{ shadow_user_id: string }>;
    const shadowIds = waRows.map((r) => r.shadow_user_id);

    db.prepare(`DELETE FROM whatsapp_messages WHERE wa_id IN (?, ?)`).run(testWaIdA, testWaIdB);
    db.prepare(`DELETE FROM whatsapp_link_codes WHERE user_id IN (?, ?, ?)`).run(webUserA, webUserB, adminUserId);
    db.prepare(`DELETE FROM whatsapp_users WHERE wa_id IN (?, ?)`).run(testWaIdA, testWaIdB);
    db.prepare(`DELETE FROM admin_audit_logs WHERE actor_user_id IN (?, ?, ?)`).run(webUserA, webUserB, adminUserId);
    for (const uid of [webUserA, webUserB, adminUserId, ...shadowIds]) {
      db.prepare(`DELETE FROM users WHERE id = ?`).run(uid);
    }

    for (const [k, v] of Object.entries(envBackup)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('verifies GET webhook challenge and enforces X-Hub-Signature-256 on POST webhook', async () => {
    const validChallenge = await fetch(
      `${baseUrl}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=zapp-verify-token-test&hub.challenge=11223344`
    );
    assert.equal(validChallenge.status, 200);
    assert.equal(await validChallenge.text(), '11223344');

    const badToken = await fetch(
      `${baseUrl}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=wrong-token&hub.challenge=11223344`
    );
    assert.equal(badToken.status, 403);

    const payload = JSON.stringify(
      buildTextWebhookPayload({ waId: testWaIdA, messageId: 'wamid.sig.1', text: 'Hello Zapp' })
    );

    const unsigned = await fetch(`${baseUrl}/api/whatsapp/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
    });
    assert.equal(unsigned.status, 401);

    const badSig = await fetch(`${baseUrl}/api/whatsapp/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Hub-Signature-256': 'sha256=0000000000000000000000000000000000000000000000000000000000000000',
      },
      body: payload,
    });
    assert.equal(badSig.status, 401);

    const validSig = signMetaPayload(payload, process.env.WHATSAPP_APP_SECRET!);
    const okRes = await fetch(`${baseUrl}/api/whatsapp/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Hub-Signature-256': validSig,
      },
      body: payload,
    });
    assert.equal(okRes.status, 200);
    const okJson = (await okRes.json()) as { status: string; acceptedMessages: number };
    assert.equal(okJson.status, 'EVENT_RECEIVED');
    assert.equal(okJson.acceptedMessages, 1);

    // Direct helper check
    assert.equal(
      verifyWebhookChallenge({
        mode: 'subscribe',
        verifyToken: 'zapp-verify-token-test',
        challenge: 'abc',
        expectedVerifyToken: 'zapp-verify-token-test',
      }).ok,
      true
    );
    assert.equal(
      verifyWhatsAppWebhookSignature({
        rawBody: payload,
        signatureHeader: validSig,
        appSecret: process.env.WHATSAPP_APP_SECRET!,
      }).valid,
      true
    );
  });

  it('processes incoming text, sends Meta reply, retries transient Meta errors, and ignores duplicate wamid', async () => {
    const sentMessages: Array<{ to: string; body: string }> = [];
    let metaAttempts = 0;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const bodyStr = typeof init?.body === 'string' ? init.body : '';
      const parsed = bodyStr ? (JSON.parse(bodyStr) as { status?: string; to?: string; text?: { body?: string } }) : {};

      if (parsed.status === 'read') {
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      if (url.endsWith('/messages')) {
        metaAttempts += 1;
        // Simulate transient Meta 429 rate-limit on first send attempt, succeed on retry
        if (metaAttempts === 1) {
          return new Response(JSON.stringify({ error: { message: 'Rate limit hit', code: 130429 } }), {
            status: 429,
          });
        }
        sentMessages.push({ to: parsed.to || '', body: parsed.text?.body || '' });
        return new Response(JSON.stringify({ messages: [{ id: `wamid.out.${metaAttempts}` }] }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    };

    const client = createWhatsAppClient({ fetchImpl: mockFetch });
    let aiCallCount = 0;
    const msgId = `wamid.inbound.${crypto.randomUUID()}`;
    trackedMsgIds.push(msgId);

    const payload = buildTextWebhookPayload({
      waId: testWaIdA,
      messageId: msgId,
      text: 'Help me draft a CIPC annual return reminder checklist.',
    });
    const parsed = parseWhatsAppWebhookPayload(payload);
    assert.equal(parsed.messages.length, 1);

    const firstResult = await processIncomingWhatsAppMessage(parsed.messages[0], {
      waClient: client,
      executeChatTurnFn: async (input) => {
        aiCallCount += 1;
        assert.equal(input.user.plan_tier, 'free');
        return {
          conversationId: 'conv-wa-test-1',
          messageId: 'msg-1',
          content: '**CIPC Reminder**\n1. Prepare annual return turnover info.\n2. File via CIPC.',
          citations: [],
          knowledgeMode: 'baseline_knowledge',
          searchExecuted: false,
          complianceTriggers: [],
          latencyMs: 120,
          creditsCharged: 1,
          credits: {} as never,
        };
      },
    });

    assert.equal(firstResult.status, 'processed');
    assert.equal(aiCallCount, 1);
    assert.equal(sentMessages.length, 1);
    assert.equal(sentMessages[0].to, testWaIdA);
    assert.ok(sentMessages[0].body.includes('*CIPC Reminder*'));

    // Duplicate delivery of same wamid MUST NOT trigger AI or outbound send again
    const dupResult = await processIncomingWhatsAppMessage(parsed.messages[0], {
      waClient: client,
      executeChatTurnFn: async () => {
        aiCallCount += 99;
        throw new Error('Duplicate message must never call AI');
      },
    });
    assert.equal(dupResult.status, 'duplicate_ignored');
    assert.equal(aiCallCount, 1);
    assert.equal(sentMessages.length, 1);

    // Chunker sanity under Meta's 4096-character limit
    const longChunks = splitWhatsAppText('Word '.repeat(1200));
    assert.ok(longChunks.length >= 2);
    assert.ok(longChunks.every((c) => c.length <= 3900));
  });

  it('enforces user isolation and secure verification-code account linking + unlinking', async () => {
    // Issue code via authenticated HTTP endpoint for User A
    const reqCodeRes = await fetch(`${baseUrl}/api/whatsapp/link/request`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'ZappAI',
        Authorization: `Bearer ${tokenUserA}`,
      },
      body: JSON.stringify({ phoneNumber: testWaIdB }),
    });
    assert.equal(reqCodeRes.status, 200);
    const codeJson = (await reqCodeRes.json()) as { ok: boolean; code: string };
    assert.equal(codeJson.ok, true);
    assert.ok(codeJson.code.includes('-'));

    // Wrong sender cannot hijack a phone-locked code
    assert.throws(
      () =>
        redeemWhatsAppLinkCode({
          waId: testWaIdA,
          rawCode: codeJson.code,
        }),
      /different phone number/i
    );

    // Intended sender redeems LINK <CODE> via WhatsApp command
    const mockSent: string[] = [];
    const client = createWhatsAppClient({
      fetchImpl: async (_url, init) => {
        const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as { text?: { body?: string } }) : {};
        if (body.text?.body) mockSent.push(body.text.body);
        return new Response(JSON.stringify({ messages: [{ id: `wamid.link.${Date.now()}` }] }), { status: 200 });
      },
    });

    const linkCmdMsg = parseWhatsAppWebhookPayload(
      buildTextWebhookPayload({
        waId: testWaIdB,
        messageId: `wamid.linkcmd.${crypto.randomUUID()}`,
        text: `LINK ${codeJson.code}`,
      })
    ).messages[0];

    const linkOutcome = await processIncomingWhatsAppMessage(linkCmdMsg, { waClient: client });
    assert.equal(linkOutcome.status, 'processed');
    assert.ok(mockSent.some((m) => m.includes('securely linked')));

    // Verify WhatsApp sender B now resolves to webUserA ('pro' tier), while sender A stays isolated!
    const resolvedB = resolveOrCreateWhatsAppUser({ waId: testWaIdB });
    const resolvedA = resolveOrCreateWhatsAppUser({ waId: testWaIdA });
    assert.equal(resolvedB.isLinked, true);
    assert.equal(resolvedB.effectiveUser.id, webUserA);
    assert.notEqual(resolvedA.effectiveUser.id, webUserA);

    // User B cannot see User A's linked phone
    const statusBRes = await fetch(`${baseUrl}/api/whatsapp/status`, {
      headers: { Authorization: `Bearer ${tokenUserB}` },
    });
    const statusB = (await statusBRes.json()) as { user: { linked: boolean } };
    assert.equal(statusB.user.linked, false);

    // User A sees masked link & can unlink cleanly
    assert.equal(getWhatsAppStatusForUser(webUserA).linked, true);
    const unlinkRes = await fetch(`${baseUrl}/api/whatsapp/link`, {
      method: 'DELETE',
      headers: {
        'X-Requested-With': 'ZappAI',
        Authorization: `Bearer ${tokenUserA}`,
      },
    });
    assert.equal(unlinkRes.status, 200);
    assert.equal(getWhatsAppStatusForUser(webUserA).linked, false);

    // Admin endpoint enforces RBAC (403 for regular user, 200 for admin)
    const userOverview = await fetch(`${baseUrl}/api/admin/whatsapp/overview`, {
      headers: { Authorization: `Bearer ${tokenUserA}` },
    });
    assert.equal(userOverview.status, 403);
    const adminOverview = await fetch(`${baseUrl}/api/admin/whatsapp/overview`, {
      headers: { Authorization: `Bearer ${tokenAdmin}` },
    });
    assert.equal(adminOverview.status, 200);

    // Verification code lock after expiry
    const quick = createWhatsAppLinkCode({ userId: webUserB });
    db.prepare(`UPDATE whatsapp_link_codes SET expires_at = '2000-01-01T00:00:00.000Z' WHERE user_id = ?`).run(webUserB);
    assert.throws(
      () => redeemWhatsAppLinkCode({ waId: testWaIdB, rawCode: quick.code }),
      /expired/i
    );
  });

  it('processes voice notes (SSRF check, STT, ElevenLabs audio format validation & fallback to text on TTS failure)', async () => {
    // 1. SSRF protection on Meta media URLs
    assert.throws(() => validateWhatsAppMediaUrl('http://127.0.0.1/media'), /HTTPS/i);
    assert.throws(() => validateWhatsAppMediaUrl('https://169.254.169.254/latest/meta-data'), /restricted/i);
    assert.throws(() => validateWhatsAppMediaUrl('https://evil.example.com/audio.ogg'), /Untrusted/i);
    assert.ok(validateWhatsAppMediaUrl('https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=123'));

    // 2. Magic byte check validates MP3 and OGG Opus, rejects WAV unless transcoded
    const fakeMp3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(32, 0x11)]);
    const fakeWav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(32, 0x00)]);
    assert.equal(verifyWhatsAppAudioMagicBytes(fakeMp3, 'audio/mpeg'), true);
    assert.equal(verifyWhatsAppAudioMagicBytes(fakeWav, 'audio/mpeg'), false);
    const verifiedMp3 = await ensureWhatsAppCompatibleAudio({ buffer: fakeMp3, mimeType: 'audio/mpeg' });
    assert.equal(verifiedMp3.mimeType, 'audio/mpeg');
    assert.equal(verifiedMp3.converted, false);

    // 3. Mock Groq Whisper transcription
    process.env.GROQ_API_KEY = 'gsk_test_mock_key_12345';
    const stt = await transcribeWhatsAppAudio({
      buffer: Buffer.from('OggS\x00\x02OpusHeadtestaudio'),
      mimeType: 'audio/ogg; codecs=opus',
      fetchImpl: async () =>
        new Response(JSON.stringify({ text: 'How do I register a Pty Ltd with CIPC?' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    });
    assert.equal(stt.sttProvider, 'groq');
    assert.ok(stt.transcript.includes('CIPC'));

    // 4. ElevenLabs failure gracefully returns { ok: false } and text reply still delivers
    const failedVoice = await generateWhatsAppVoiceReply({
      waId: testWaIdA,
      text: 'Registering via CIPC BizPortal takes one business day.',
      userVoiceOptIn: true,
      synthesizeFn: async () => {
        throw new Error('ElevenLabs 429 quota exceeded');
      },
    });
    assert.equal(failedVoice.ok, false);

    // Opt user into voice replies via SQLite and simulate incoming audio webhook end-to-end with failing ElevenLabs
    resolveOrCreateWhatsAppUser({ waId: testWaIdA });
    db.prepare(`UPDATE whatsapp_users SET voice_replies_enabled = 1 WHERE wa_id = ?`).run(testWaIdA);

    const sentAudioCount = { n: 0 };
    const sentTextReplies: string[] = [];

    const audioMsg = parseWhatsAppWebhookPayload({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba-1',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                messages: [
                  {
                    from: testWaIdA,
                    id: `wamid.voice.${crypto.randomUUID()}`,
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    type: 'audio',
                    audio: { id: 'media-voice-999', mime_type: 'audio/ogg; codecs=opus' },
                  },
                ],
              },
            },
          ],
        },
      ],
    }).messages[0];

    const outcome = await processIncomingWhatsAppMessage(audioMsg, {
      waClient: {
        async sendTextMessage(p) {
          sentTextReplies.push(p.text);
          return { messageIds: ['wamid.fallback.txt'] };
        },
        async uploadMedia() {
          return { id: 'uploaded-mp3-1' };
        },
        async sendAudioMessage() {
          sentAudioCount.n += 1;
          return { messageIds: ['wamid.audio.1'] };
        },
        async sendTemplateMessage() {
          return { messageIds: [] };
        },
        async markMessageAsRead() {},
        async downloadMedia() {
          return {
            buffer: Buffer.from('OggS\x00OpusHeadvoice'),
            mimeType: 'audio/ogg',
            fileSizeBytes: 24,
          };
        },
      },
      transcribeAudioFn: async () => ({
        transcript: 'Summarise POPIA consent rules.',
        sttProvider: 'gemini',
        latencyMs: 50,
      }),
      executeChatTurnFn: async () => ({
        conversationId: 'conv-voice-1',
        messageId: 'msg-v1',
        content: 'POPIA requires clear, purpose-specific consent before sharing personal data.',
        citations: [],
        knowledgeMode: 'baseline_knowledge',
        searchExecuted: false,
        complianceTriggers: [],
        latencyMs: 90,
        creditsCharged: 1,
        credits: {} as never,
      }),
      generateVoiceReplyFn: async () => ({ ok: false, reason: 'Simulated ElevenLabs outage' }),
    });

    assert.equal(outcome.status, 'processed');
    assert.equal(outcome.transcript, 'Summarise POPIA consent rules.');
    assert.equal(outcome.voiceReplySent, false);
    assert.equal(sentAudioCount.n, 0);
    assert.equal(sentTextReplies.length, 1);
    assert.ok(sentTextReplies[0].includes('POPIA requires clear'));

    // Also verify when ElevenLabs succeeds, audio IS uploaded and sent!
    const audioMsg2 = parseWhatsAppWebhookPayload({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba-1',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                messages: [
                  {
                    from: testWaIdA,
                    id: `wamid.voice2.${crypto.randomUUID()}`,
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    type: 'audio',
                    audio: { id: 'media-voice-999', mime_type: 'audio/ogg' },
                  },
                ],
              },
            },
          ],
        },
      ],
    }).messages[0];

    const outcomeAudioOk = await processIncomingWhatsAppMessage(audioMsg2, {
      waClient: {
        async sendTextMessage(p) {
          sentTextReplies.push(p.text);
          return { messageIds: ['wamid.txt.extra'] };
        },
        async uploadMedia() {
          return { id: 'uploaded-mp3-2' };
        },
        async sendAudioMessage() {
          sentAudioCount.n += 1;
          return { messageIds: ['wamid.audio.2'] };
        },
        async sendTemplateMessage() {
          return { messageIds: [] };
        },
        async markMessageAsRead() {},
        async downloadMedia() {
          return {
            buffer: Buffer.from('OggS\x00OpusHeadvoice'),
            mimeType: 'audio/ogg',
            fileSizeBytes: 24,
          };
        },
      },
      transcribeAudioFn: async () => ({
        transcript: 'Quick update on VAT rate.',
        sttProvider: 'gemini',
        latencyMs: 40,
      }),
      executeChatTurnFn: async () => ({
        conversationId: 'conv-voice-1',
        messageId: 'msg-v2',
        content: 'Standard VAT in South Africa is 15%.',
        citations: [],
        knowledgeMode: 'baseline_knowledge',
        searchExecuted: false,
        complianceTriggers: [],
        latencyMs: 80,
        creditsCharged: 1,
        credits: {} as never,
      }),
      generateVoiceReplyFn: async () => ({
        ok: true,
        audioBuffer: fakeMp3,
        mimeType: 'audio/mpeg',
        filename: 'zapp-reply.mp3',
      }),
    });
    assert.equal(outcomeAudioOk.voiceReplySent, true);
    assert.equal(sentAudioCount.n, 1);
  });

  it('enforces Meta 24-hour window helper and E.164 normalization', () => {
    assert.equal(normalizeWaId('+27 82 123 4567'), '27821234567');
    assert.equal(normalizeWaId('123'), null);

    const recent = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const expired = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    assert.equal(isWithin24HourWindow(recent), true);
    assert.equal(isWithin24HourWindow(expired), false);

    // Ensure SafeUser type check imports cleanly
    const checkUser: Partial<SafeUser> = { id: webUserA };
    assert.ok(checkUser.id);
  });

  it('handles 25 concurrent inbound messages from same sender, simultaneous distinct senders, unique constraints, rollback, and SQLITE_BUSY recovery', async () => {
    const prevEnabled = process.env.WHATSAPP_ENABLED;
    process.env.WHATSAPP_ENABLED = 'true';

    const burstSameWaId = '27825550001';
    const multiSenderIds = Array.from({ length: 8 }, (_, idx) => `2782555100${idx}`);
    const lockTestWaId = '27825552001';
    const rollbackWaId = '27825553001';
    const allConcurrencyWaIds = [burstSameWaId, ...multiSenderIds, lockTestWaId, rollbackWaId];

    const fastClient = {
      markMessageAsRead: async () => {},
      sendTextMessage: async () => ({ messageIds: [`wamid.conc.out.${crypto.randomUUID()}`] }),
      uploadMedia: async () => ({ id: 'media-conc' }),
      sendTemplateMessage: async () => ({ messageIds: [] }),
      sendAudioMessage: async () => ({ messageIds: [] }),
      downloadMedia: async () => ({ buffer: Buffer.from(''), mimeType: 'application/octet-stream', fileSizeBytes: 0 }),
    };

    try {
      // 1) Confirm WAL, synchronous, and busy_timeout pragmas
      assert.equal(String(db.pragma('journal_mode', { simple: true })).toLowerCase(), 'wal');
      assert.ok(Number(db.pragma('busy_timeout', { simple: true })) >= 10000);

      // 2) 25 concurrent messages from the SAME WhatsApp sender (mixed commands + AI turns)
      const sameSenderMsgIds: string[] = [];
      const burstResults = await Promise.all(
        Array.from({ length: 25 }, (_, i) => {
          const msgId = `wamid.burst25.${i}.${crypto.randomUUID()}`;
          sameSenderMsgIds.push(msgId);
          return processIncomingWhatsAppMessage(
            {
              messageId: msgId,
              fromWaId: burstSameWaId,
              profileName: 'Concurrent Sender',
              phoneDisplay: '27825550001',
              timestamp: new Date().toISOString(),
              type: i % 5 === 0 ? 'unsupported' : 'text',
              textBody: i % 5 === 0 ? undefined : i % 3 === 0 ? '/help' : `Concurrent message #${i}`,
            },
            {
              waClient: fastClient,
              executeChatTurnFn: async (input) => ({
                conversationId: `conv-burst-${input.user.id}`,
                messageId: `ai-${crypto.randomUUID()}`,
                content: `Reply for ${input.user.id}`,
                citations: [],
                knowledgeMode: 'baseline_knowledge',
                searchExecuted: false,
                complianceTriggers: [],
                latencyMs: 5,
                creditsCharged: 0,
                credits: {} as never,
              }),
            }
          );
        })
      );

      assert.equal(burstResults.length, 25);
      for (const r of burstResults) {
        assert.equal(r.status, 'processed');
      }

      const waUserCount = db
        .prepare(`SELECT COUNT(*) as c FROM whatsapp_users WHERE wa_id = ?`)
        .get(burstSameWaId) as { c: number };
      assert.equal(waUserCount.c, 1);

      const shadowEmailCount = db
        .prepare(`SELECT COUNT(*) as c FROM users WHERE email = ?`)
        .get(`wa_${burstSameWaId}@whatsapp.zapp.local`) as { c: number };
      assert.equal(shadowEmailCount.c, 1);

      for (const id of sameSenderMsgIds) {
        const msgRow = db
          .prepare(`SELECT delivery_status FROM whatsapp_messages WHERE wa_message_id = ?`)
          .get(id) as { delivery_status: string } | undefined;
        assert.equal(msgRow?.delivery_status, 'processed');
      }

      // 3) Multiple different WhatsApp senders arriving simultaneously + tenant isolation
      const multiOutcomes = await Promise.all(
        multiSenderIds.map((senderWa, idx) =>
          processIncomingWhatsAppMessage(
            {
              messageId: `wamid.multi.${idx}.${crypto.randomUUID()}`,
              fromWaId: senderWa,
              profileName: `Sender ${idx}`,
              phoneDisplay: senderWa,
              timestamp: new Date().toISOString(),
              type: 'text',
              textBody: `/help`,
            },
            { waClient: fastClient }
          )
        )
      );
      for (const out of multiOutcomes) {
        assert.equal(out.status, 'processed');
      }

      const resolvedMulti = multiSenderIds.map((wa) => resolveOrCreateWhatsAppUser({ waId: wa }));
      const uniqueEffectiveIds = new Set(resolvedMulti.map((r) => r.effectiveUser.id));
      const uniqueShadowIds = new Set(resolvedMulti.map((r) => r.waUser.shadow_user_id));
      assert.equal(uniqueEffectiveIds.size, multiSenderIds.length);
      assert.equal(uniqueShadowIds.size, multiSenderIds.length);
      for (const r of resolvedMulti) {
        assert.equal(r.isLinked, false);
        assert.notEqual(r.effectiveUser.id, webUserA);
        assert.notEqual(r.effectiveUser.id, webUserB);
      }

      // 4) Simultaneous identity creation + DB unique constraints check
      const burstResolve = await Promise.all(
        Array.from({ length: 10 }, () =>
          Promise.resolve().then(() => resolveOrCreateWhatsAppUser({ waId: burstSameWaId, profileName: 'Concurrent Sender' }))
        )
      );
      assert.equal(new Set(burstResolve.map((r) => r.waUser.shadow_user_id)).size, 1);

      // Direct DB constraint check on duplicate wa_id & duplicate shadow_user_id & duplicate linked_user_id
      const existingShadow = burstResolve[0].waUser.shadow_user_id;
      assert.throws(() => {
        db.prepare(`
          INSERT INTO whatsapp_users (wa_id, shadow_user_id, created_at, updated_at)
          VALUES (?, ?, ?, ?)
        `).run('27825559999', existingShadow, new Date().toISOString(), new Date().toISOString());
      }, /UNIQUE constraint failed/i);

      // 5) Transaction rollback verification on failure during identity creation
      const triggerName = 'trg_test_fail_wa_user_insert';
      try {
        db.exec(`
          CREATE TRIGGER ${triggerName}
          BEFORE INSERT ON whatsapp_users
          WHEN NEW.wa_id = '${rollbackWaId}'
          BEGIN
            SELECT RAISE(ABORT, 'simulated whatsapp_users failure');
          END;
        `);
        assert.throws(
          () => resolveOrCreateWhatsAppUser({ waId: rollbackWaId, profileName: 'Rollback Check' }),
          /simulated whatsapp_users failure/i
        );
        // Must have rolled back users insert completely (no orphaned shadow user row!)
        const orphanedUsers = db
          .prepare(`SELECT COUNT(*) as c FROM users WHERE email = ?`)
          .get(`wa_${rollbackWaId}@whatsapp.zapp.local`) as { c: number };
        assert.equal(orphanedUsers.c, 0);
        const orphanedWa = db
          .prepare(`SELECT COUNT(*) as c FROM whatsapp_users WHERE wa_id = ?`)
          .get(rollbackWaId) as { c: number };
        assert.equal(orphanedWa.c, 0);
      } finally {
        db.exec(`DROP TRIGGER IF EXISTS ${triggerName};`);
      }

      // 6) Bounded SQLITE_BUSY retry unit behavior & non-retryable error transparency
      let busyAttempts = 0;
      const retryDelays: number[] = [];
      const retrySuccess = withSqliteBusyRetry(
        () => {
          busyAttempts += 1;
          if (busyAttempts < 4) {
            const err = new Error('SQLITE_BUSY: database is locked') as Error & { code?: string };
            err.code = 'SQLITE_BUSY';
            throw err;
          }
          return 'recovered-ok';
        },
        {
          maxRetries: 5,
          baseDelayMs: 5,
          maxDelayMs: 25,
          sleepFn: (ms) => retryDelays.push(ms),
        }
      );
      assert.equal(retrySuccess, 'recovered-ok');
      assert.equal(busyAttempts, 4);
      assert.equal(retryDelays.length, 3);

      let exhaustedAttempts = 0;
      assert.throws(
        () =>
          withSqliteBusyRetry(
            () => {
              exhaustedAttempts += 1;
              const err = new Error('SQLITE_BUSY: database is locked') as Error & { code?: string };
              err.code = 'SQLITE_BUSY';
              throw err;
            },
            { maxRetries: 2, baseDelayMs: 2, maxDelayMs: 5, sleepFn: () => {} }
          ),
        /SQLITE_BUSY/
      );
      assert.equal(exhaustedAttempts, 3);

      let nonBusyAttempts = 0;
      assert.throws(
        () =>
          withSqliteBusyRetry(
            () => {
              nonBusyAttempts += 1;
              const err = new Error('SQLITE_CONSTRAINT: UNIQUE constraint failed') as Error & { code?: string };
              err.code = 'SQLITE_CONSTRAINT';
              throw err;
            },
            { maxRetries: 4, baseDelayMs: 2, maxDelayMs: 5, sleepFn: () => {} }
          ),
        /SQLITE_CONSTRAINT/
      );
      assert.equal(nonBusyAttempts, 1);

      // 7) Real multi-process SQLite lock contention test (child process holds IMMEDIATE write lock for 150ms)
      const childScript = `
        const Database = require('better-sqlite3');
        const c = new Database(${JSON.stringify(dbPath)}, { timeout: 10000 });
        c.exec('BEGIN IMMEDIATE;');
        console.log('LOCKED');
        setTimeout(() => {
          c.exec('COMMIT;');
          c.close();
          process.exit(0);
        }, 160);
      `;
      await new Promise<void>((resolve, reject) => {
        const child = spawn(process.execPath, ['-e', childScript], { stdio: ['ignore', 'pipe', 'pipe'] });
        let childStderr = '';
        let started = false;
        child.stderr.on('data', (d) => {
          childStderr += String(d);
        });
        child.stdout.on('data', (d) => {
          if (!started && String(d).includes('LOCKED')) {
            started = true;
            // Parent concurrently executes identity creation & inbound processing while child holds DB lock
            try {
              const lockRes = resolveOrCreateWhatsAppUser({ waId: lockTestWaId, profileName: 'Lock Contention User' });
              assert.equal(lockRes.waUser.wa_id, lockTestWaId);
            } catch (err) {
              reject(err);
            }
          }
        });
        child.on('exit', (code) => {
          if (code !== 0) reject(new Error(`Lock holder exited ${code}: ${childStderr}`));
          else if (!started) reject(new Error('Lock holder failed to signal LOCKED'));
          else resolve();
        });
      });

      const lockMsgId = `wamid.lockmsg.${crypto.randomUUID()}`;
      const lockMsgOutcome = await processIncomingWhatsAppMessage(
        {
          messageId: lockMsgId,
          fromWaId: lockTestWaId,
          profileName: 'Lock Contention User',
          phoneDisplay: lockTestWaId,
          timestamp: new Date().toISOString(),
          type: 'text',
          textBody: '/help',
        },
        { waClient: fastClient }
      );
      assert.equal(lockMsgOutcome.status, 'processed');
      const lockMsgRow = db
        .prepare(`SELECT delivery_status FROM whatsapp_messages WHERE wa_message_id = ?`)
        .get(lockMsgId) as { delivery_status: string } | undefined;
      assert.equal(lockMsgRow?.delivery_status, 'processed');

      // Direct DB constraint check on duplicate linked_user_id (1:1 web-to-WhatsApp binding)
      assert.throws(() => {
        const tempShadow1 = crypto.randomUUID();
        const tempShadow2 = crypto.randomUUID();
        const tempTarget = crypto.randomUUID();
        const now = new Date().toISOString();
        db.transaction(() => {
          for (const uid of [tempShadow1, tempShadow2, tempTarget]) {
            db.prepare(`
              INSERT INTO users (id, email, password_hash, full_name, role, plan_tier, preferred_language, theme_preference, memory_enabled, status, created_at)
              VALUES (?, ?, 'hash', 'Temp', 'user', 'free', 'en', 'dark', 1, 'active', ?)
            `).run(uid, `${uid}@tmp.local`, now);
          }
          db.prepare(`
            INSERT INTO whatsapp_users (wa_id, shadow_user_id, linked_user_id, created_at, updated_at)
            VALUES ('27825558801', ?, ?, ?, ?)
          `).run(tempShadow1, tempTarget, now, now);
          db.prepare(`
            INSERT INTO whatsapp_users (wa_id, shadow_user_id, linked_user_id, created_at, updated_at)
            VALUES ('27825558802', ?, ?, ?, ?)
          `).run(tempShadow2, tempTarget, now, now);
        }).immediate();
      }, /UNIQUE constraint failed/i);

      // 8) True multi-process simultaneous first-time identity creation race (5 parallel OS processes)
      const raceWaId = '27825554001';
      allConcurrencyWaIds.push(raceWaId);
      const raceWorkers = Array.from({ length: 5 }, () =>
        new Promise<string>((resolve, reject) => {
          const workerCode = `
            import { initDatabase } from './server/db.ts';
            import { resolveOrCreateWhatsAppUser } from './server/whatsapp/identity.ts';
            initDatabase();
            const res = resolveOrCreateWhatsAppUser({ waId: ${JSON.stringify(raceWaId)}, profileName: 'MultiProc Race' });
            console.log('SHADOW:' + res.waUser.shadow_user_id);
          `;
          const child = spawn(
            process.execPath,
            ['--import', 'tsx', '--input-type=module', '-e', workerCode],
            { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] }
          );
          let out = '';
          let errOut = '';
          child.stdout.on('data', (d) => {
            out += String(d);
          });
          child.stderr.on('data', (d) => {
            errOut += String(d);
          });
          child.on('exit', (code) => {
            const match = out.match(/SHADOW:([^\r\n]+)/);
            if (code !== 0 || !match) {
              reject(new Error(`Race worker exited ${code}: ${errOut || out}`));
            } else {
              resolve(match[1].trim());
            }
          });
        })
      );
      const workerShadows = await Promise.all(raceWorkers);
      assert.equal(workerShadows.length, 5);
      assert.equal(new Set(workerShadows).size, 1);

      // Direct second connection read sanity check
      const verifyConn = new Database(dbPath, { readonly: true });
      try {
        const countRow = verifyConn
          .prepare(`SELECT COUNT(*) as c FROM whatsapp_users WHERE wa_id = ?`)
          .get(lockTestWaId) as { c: number };
        assert.equal(countRow.c, 1);
        const raceCountRow = verifyConn
          .prepare(`SELECT COUNT(*) as c FROM whatsapp_users WHERE wa_id = ?`)
          .get(raceWaId) as { c: number };
        assert.equal(raceCountRow.c, 1);
      } finally {
        verifyConn.close();
      }
    } finally {
      if (prevEnabled === undefined) delete process.env.WHATSAPP_ENABLED;
      else process.env.WHATSAPP_ENABLED = prevEnabled;

      const placeholders = allConcurrencyWaIds.map(() => '?').join(',');
      const shadowRows = db
        .prepare(`SELECT shadow_user_id FROM whatsapp_users WHERE wa_id IN (${placeholders})`)
        .all(...allConcurrencyWaIds) as Array<{ shadow_user_id: string }>;
      db.prepare(`DELETE FROM whatsapp_messages WHERE wa_id IN (${placeholders})`).run(...allConcurrencyWaIds);
      db.prepare(`DELETE FROM whatsapp_users WHERE wa_id IN (${placeholders})`).run(...allConcurrencyWaIds);
      for (const s of shadowRows) {
        db.prepare(`DELETE FROM users WHERE id = ?`).run(s.shadow_user_id);
      }
    }
  });
});
