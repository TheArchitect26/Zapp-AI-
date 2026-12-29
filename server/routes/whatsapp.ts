import { Router, type Request } from 'express';
import { requireAdmin, requireAuth, type AuthenticatedRequest } from '../auth.ts';
import { db } from '../db.ts';
import { logSystemError } from '../ai-engine.ts';
import { recordAuditLog } from '../services/audit-service.ts';
import { recordSecurityEvent } from '../services/security-events.ts';
import { createWhatsAppClient, WhatsAppApiError, WhatsAppNotConfiguredError } from '../whatsapp/client.ts';
import { getWhatsAppConfig, getWhatsAppPublicStatus, normalizeWaId } from '../whatsapp/config.ts';
import {
  createWhatsAppLinkCode,
  getWhatsAppStatusForUser,
  setWhatsAppBlocked,
  setWhatsAppLanguagePreference,
  setWhatsAppVoicePreference,
  unlinkWhatsAppForUser,
  WhatsAppLinkError,
} from '../whatsapp/identity.ts';
import { dispatchWhatsAppWebhookPayload, type ProcessInboundDeps } from '../whatsapp/processor.ts';
import {
  maskWaId,
  redactWhatsAppSecrets,
  verifyWebhookChallenge,
  verifyWhatsAppWebhookSignature,
} from '../whatsapp/security.ts';

type RawBodyRequest = Request & { rawBody?: string; rawBodyBuffer?: Buffer };

export function createWhatsAppWebhookRouter(
  checkRateLimit: (key: string, maxRequests: number, windowMs: number) => boolean,
  options?: {
    dispatchFn?: typeof dispatchWhatsAppWebhookPayload;
    deps?: ProcessInboundDeps;
  }
): Router {
  const router = Router();
  const dispatch = options?.dispatchFn || dispatchWhatsAppWebhookPayload;

  /**
   * Meta WhatsApp Cloud API Webhook Challenge Verification
   * GET /api/whatsapp/webhook
   */
  router.get('/webhook', (req, res) => {
    const cfg = getWhatsAppConfig();
    const mode = typeof req.query['hub.mode'] === 'string' ? req.query['hub.mode'] : undefined;
    const token =
      typeof req.query['hub.verify_token'] === 'string' ? req.query['hub.verify_token'] : undefined;
    const challenge =
      typeof req.query['hub.challenge'] === 'string' ? req.query['hub.challenge'] : undefined;

    const result = verifyWebhookChallenge({
      mode,
      verifyToken: token,
      challenge,
      expectedVerifyToken: cfg.verifyToken,
    });

    if (!result.ok) {
      logSystemError({
        source: 'whatsapp-webhook-verify',
        errorCode: `HTTP_${result.statusCode}`,
        message: result.body,
      });
      recordSecurityEvent({
        severity: result.statusCode === 403 ? 'high' : 'warning',
        eventType: 'whatsapp_webhook_verify_failed',
        resourceType: 'whatsapp_webhook',
        ipAddress: req.ip || 'unknown',
        details: { statusCode: result.statusCode, reason: result.body },
      });
      res.status(result.statusCode).type('text/plain').send(result.body);
      return;
    }

    res.status(200).type('text/plain').send(result.body);
  });

  /**
   * Meta WhatsApp Cloud API Incoming Messages & Delivery Statuses
   * POST /api/whatsapp/webhook
   */
  router.post('/webhook', (req, res) => {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(`wa-webhook:${ip}`, 240, 60 * 1000)) {
      res.status(429).json({ error: 'Webhook rate limit exceeded.' });
      return;
    }

    const cfg = getWhatsAppConfig();
    const rawReq = req as RawBodyRequest;
    const rawPayload: Buffer | string | null = Buffer.isBuffer(rawReq.rawBodyBuffer)
      ? rawReq.rawBodyBuffer
      : typeof rawReq.rawBody === 'string'
      ? rawReq.rawBody
      : null;

    if (rawPayload === null) {
      recordSecurityEvent({
        severity: 'high',
        eventType: 'whatsapp_webhook_missing_raw_body',
        resourceType: 'whatsapp_webhook',
        ipAddress: ip,
        details: { reason: 'Raw HTTP request bytes unavailable; failing closed instead of re-serializing JSON.' },
      });
      res.status(400).json({ error: 'Raw webhook payload bytes unavailable for signature verification.' });
      return;
    }

    const signatureHeader =
      typeof req.headers['x-hub-signature-256'] === 'string'
        ? req.headers['x-hub-signature-256']
        : undefined;

    const sigCheck = verifyWhatsAppWebhookSignature({
      rawBody: rawPayload,
      signatureHeader,
      appSecret: cfg.appSecret,
    });

    if (!sigCheck.valid) {
      const statusCode =
        sigCheck.reason && sigCheck.reason.includes('not configured') ? 503 : 401;
      logSystemError({
        source: 'whatsapp-webhook-auth',
        errorCode: 'WEBHOOK_SIGNATURE',
        message: sigCheck.reason || 'Webhook signature verification failed.',
      });
      recordSecurityEvent({
        severity: statusCode === 503 ? 'warning' : 'high',
        eventType: statusCode === 503 ? 'whatsapp_webhook_unconfigured' : 'whatsapp_webhook_signature_failed',
        resourceType: 'whatsapp_webhook',
        ipAddress: ip,
        details: {
          statusCode,
          reason: sigCheck.reason || 'Webhook signature verification failed.',
          hasSignatureHeader: Boolean(signatureHeader),
        },
      });
      res.status(statusCode).json({ error: sigCheck.reason || 'Invalid webhook signature.' });
      return;
    }

    const payload = req.body as { object?: unknown; entry?: unknown } | undefined;
    if (
      !payload ||
      typeof payload !== 'object' ||
      payload.object !== 'whatsapp_business_account' ||
      !Array.isArray(payload.entry) ||
      payload.entry.length > 100
    ) {
      recordSecurityEvent({
        severity: 'info',
        eventType: 'whatsapp_webhook_invalid_payload',
        resourceType: 'whatsapp_webhook',
        ipAddress: ip,
        details: {
          objectType: typeof payload?.object === 'string' ? payload.object.slice(0, 40) : typeof payload?.object,
          hasEntryArray: Array.isArray(payload?.entry),
        },
      });
      res.status(400).json({ error: 'Unsupported or malformed WhatsApp webhook payload.' });
      return;
    }

    const accepted = dispatch(payload, options?.deps);
    res.status(200).json({
      status: 'EVENT_RECEIVED',
      acceptedMessages: accepted.acceptedMessages,
      updatedStatuses: accepted.updatedStatuses,
    });
  });

  return router;
}

export function createWhatsAppUserRouter(
  checkRateLimit: (key: string, maxRequests: number, windowMs: number) => boolean
): Router {
  const router = Router();

  router.get('/whatsapp/status', requireAuth, (req: AuthenticatedRequest, res) => {
    const userStatus = getWhatsAppStatusForUser(req.user!.id);
    const serverStatus = getWhatsAppPublicStatus();
    res.json({
      user: userStatus,
      server: serverStatus,
    });
  });

  router.post('/whatsapp/link/request', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (!checkRateLimit(`wa-link-req:${user.id}`, 6, 15 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many WhatsApp link code requests. Please wait a few minutes.' });
      return;
    }

    const body = (req.body || {}) as { phoneNumber?: string };
    try {
      const issued = createWhatsAppLinkCode({
        userId: user.id,
        targetWaId: body.phoneNumber,
      });

      recordAuditLog({
        actorUserId: user.id,
        actorEmail: user.email,
        actorRole: user.role,
        action: 'whatsapp.link_code.request',
        resourceType: 'whatsapp_link_code',
        ipAddress: req.ip,
      });

      res.json({
        ok: true,
        code: issued.code,
        expiresAt: issued.expiresAt,
        instruction: issued.instruction,
      });
    } catch (err) {
      if (err instanceof WhatsAppLinkError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(400).json({ error: 'Unable to issue WhatsApp verification code.' });
    }
  });

  router.patch('/whatsapp/preferences', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const row = db
      .prepare(`SELECT wa_id FROM whatsapp_users WHERE linked_user_id = ?`)
      .get(user.id) as { wa_id: string } | undefined;

    if (!row) {
      res.status(404).json({ error: 'No WhatsApp account is currently linked to your profile.' });
      return;
    }

    const body = (req.body || {}) as { voiceRepliesEnabled?: boolean; preferredLanguage?: string };
    const cfg = getWhatsAppConfig();
    if (body.voiceRepliesEnabled === true && !cfg.voiceRepliesEnabled) {
      res.status(403).json({ error: 'WhatsApp voice replies are currently disabled by administrator policy.' });
      return;
    }

    if (typeof body.voiceRepliesEnabled === 'boolean') {
      setWhatsAppVoicePreference(row.wa_id, body.voiceRepliesEnabled);
    }

    if (
      body.preferredLanguage &&
      ['en', 'zu', 'xh', 'af', 'st', 'tn'].includes(body.preferredLanguage)
    ) {
      setWhatsAppLanguagePreference(
        row.wa_id,
        body.preferredLanguage as 'en' | 'zu' | 'xh' | 'af' | 'st' | 'tn'
      );
    }

    res.json({ ok: true, user: getWhatsAppStatusForUser(user.id) });
  });

  router.delete('/whatsapp/link', requireAuth, (req: AuthenticatedRequest, res) => {
    const removed = unlinkWhatsAppForUser(req.user!.id);
    res.json({ ok: true, unlinked: removed });
  });

  // ==================== ADMIN WHATSAPP MANAGEMENT ====================

  router.get('/admin/whatsapp/overview', requireAdmin, (_req: AuthenticatedRequest, res) => {
    const status = getWhatsAppPublicStatus();
    const counts = db
      .prepare(`
        SELECT
          (SELECT COUNT(*) FROM whatsapp_users) as total_senders,
          (SELECT COUNT(*) FROM whatsapp_users WHERE linked_user_id IS NOT NULL) as linked_senders,
          (SELECT COUNT(*) FROM whatsapp_users WHERE is_blocked = 1) as blocked_senders,
          (SELECT COUNT(*) FROM whatsapp_messages WHERE direction = 'inbound') as inbound_messages,
          (SELECT COUNT(*) FROM whatsapp_messages WHERE direction = 'outbound') as outbound_messages,
          (SELECT COUNT(*) FROM whatsapp_messages WHERE direction = 'outbound' AND voice_used = 1) as voice_replies_sent,
          (SELECT COUNT(*) FROM whatsapp_messages WHERE delivery_status = 'failed') as failed_messages
      `)
      .get() as Record<string, number>;

    const recentSenders = (
      db
        .prepare(`
          SELECT wa_id, profile_name, linked_user_id, voice_replies_enabled, preferred_language, is_blocked, last_inbound_at, last_outbound_at, updated_at
          FROM whatsapp_users
          ORDER BY updated_at DESC
          LIMIT 30
        `)
        .all() as Array<{
          wa_id: string;
          profile_name: string;
          linked_user_id: string | null;
          voice_replies_enabled: number;
          preferred_language: string;
          is_blocked: number;
          last_inbound_at: string | null;
          last_outbound_at: string | null;
          updated_at: string;
        }>
    ).map((u) => ({
      maskedPhone: maskWaId(u.wa_id),
      waIdSuffix: u.wa_id.slice(-4),
      profileName: u.profile_name,
      linked: Boolean(u.linked_user_id),
      voiceRepliesEnabled: Boolean(u.voice_replies_enabled),
      preferredLanguage: u.preferred_language,
      isBlocked: Boolean(u.is_blocked),
      lastInboundAt: u.last_inbound_at,
      lastOutboundAt: u.last_outbound_at,
    }));

    res.json({
      status,
      counts,
      recentSenders,
    });
  });

  router.post('/admin/whatsapp/template-test', requireAdmin, async (req: AuthenticatedRequest, res) => {
    const body = (req.body || {}) as {
      to?: string;
      templateName?: string;
      languageCode?: string;
    };

    const recipient = normalizeWaId(body.to);
    const templateName = String(body.templateName || 'hello_world').trim();
    const languageCode = String(body.languageCode || 'en_US').trim();

    if (!recipient) {
      res.status(400).json({ error: 'Valid E.164 recipient digits required (e.g. 27821234567).' });
      return;
    }
    if (!/^[a-z0-9_]{2,64}$/.test(templateName)) {
      res.status(400).json({ error: 'Invalid Meta WhatsApp template name.' });
      return;
    }

    try {
      const client = createWhatsAppClient();
      const result = await client.sendTemplateMessage({
        to: recipient,
        templateName,
        languageCode,
      });

      recordAuditLog({
        actorUserId: req.user!.id,
        actorEmail: req.user!.email,
        actorRole: req.user!.role,
        action: 'whatsapp.template.send',
        resourceType: 'whatsapp_message',
        resourceId: maskWaId(recipient),
        ipAddress: req.ip,
        details: { templateName, languageCode, messageIds: result.messageIds },
      });

      res.json({ ok: true, messageIds: result.messageIds });
    } catch (err) {
      if (err instanceof WhatsAppNotConfiguredError) {
        res.status(503).json({
          error: err.message,
          code: 'WHATSAPP_NOT_CONFIGURED',
          missingEnvVars: err.missingEnvVars,
        });
        return;
      }
      if (err instanceof WhatsAppApiError) {
        res.status(err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 502).json({
          error: err.message,
          code: err.errorCode || 'WHATSAPP_API_ERROR',
        });
        return;
      }
      res.status(502).json({ error: redactWhatsAppSecrets(err) });
    }
  });

  router.patch('/admin/whatsapp/users/:waId', requireAdmin, (req: AuthenticatedRequest, res) => {
    const waId = normalizeWaId(req.params.waId);
    if (!waId) {
      res.status(400).json({ error: 'Invalid WhatsApp sender ID.' });
      return;
    }
    const existing = db.prepare(`SELECT wa_id FROM whatsapp_users WHERE wa_id = ?`).get(waId);
    if (!existing) {
      res.status(404).json({ error: 'WhatsApp sender not found.' });
      return;
    }

    const body = (req.body || {}) as { isBlocked?: boolean; voiceRepliesEnabled?: boolean };
    if (typeof body.isBlocked === 'boolean') {
      setWhatsAppBlocked(waId, body.isBlocked);
    }
    if (typeof body.voiceRepliesEnabled === 'boolean') {
      setWhatsAppVoicePreference(waId, body.voiceRepliesEnabled);
    }

    recordAuditLog({
      actorUserId: req.user!.id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'whatsapp.user.update',
      resourceType: 'whatsapp_user',
      resourceId: maskWaId(waId),
      ipAddress: req.ip,
      details: {
        ...(typeof body.isBlocked === 'boolean' ? { isBlocked: body.isBlocked } : {}),
        ...(typeof body.voiceRepliesEnabled === 'boolean' ? { voiceRepliesEnabled: body.voiceRepliesEnabled } : {}),
      },
    });

    res.json({ ok: true });
  });

  return router;
}
