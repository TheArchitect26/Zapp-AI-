import crypto from 'crypto';
import { Router } from 'express';
import { requireAdmin, requireAuth, type AuthenticatedRequest } from '../auth.ts';
import { db } from '../db.ts';
import { validateExternalProviderUrl } from '../ai/registry.ts';
import { listAuditLogs, recordAuditLog } from '../services/audit-service.ts';
import {
  IntegrationHookError,
  invokeIntegrationHook,
  listIntegrationHooksForUser,
  triggerWebhookDelivery,
  upsertIntegrationHook,
} from '../services/integration-service.ts';

export function createIntegrationsRouter(
  checkRateLimit: (key: string, maxRequests: number, windowMs: number) => boolean
): Router {
  const router = Router();

  // ==================== USER / STAFF HOOK ACCESS ====================

  router.get('/integrations/hooks', requireAuth, (req: AuthenticatedRequest, res) => {
    const hooks = listIntegrationHooksForUser(req.user!.role);
    res.json({ hooks });
  });

  router.post('/integrations/hooks/:hookKey/invoke', requireAuth, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (!checkRateLimit(`hook-invoke:${user.id}`, 20, 60 * 1000)) {
      res.status(429).json({ error: 'Too many integration requests. Please wait a minute.' });
      return;
    }

    const body = (req.body || {}) as {
      consentGranted?: boolean;
      payload?: Record<string, unknown>;
    };

    try {
      const result = await invokeIntegrationHook({
        hookKey: String(req.params.hookKey || ''),
        actor: { id: user.id, email: user.email, role: user.role },
        ipAddress: req.ip,
        consentGranted: Boolean(body.consentGranted),
        payload: body.payload && typeof body.payload === 'object' ? body.payload : {},
      });
      res.json(result);
    } catch (err) {
      if (err instanceof IntegrationHookError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(500).json({ error: 'Unable to invoke integration hook.' });
    }
  });

  // ==================== ADMIN HOOK MANAGEMENT ====================

  router.get('/admin/hooks', requireAdmin, (_req: AuthenticatedRequest, res) => {
    const hooks = listIntegrationHooksForUser('admin');
    const recentDeliveries = db
      .prepare(`SELECT * FROM integration_delivery_logs ORDER BY created_at DESC LIMIT 40`)
      .all();
    res.json({ hooks, recentDeliveries });
  });

  router.post('/admin/hooks', requireAdmin, (req: AuthenticatedRequest, res) => {
    const body = (req.body || {}) as {
      hook_key?: string;
      name?: string;
      description?: string;
      target_url?: string;
      auth_header_name?: string;
      env_secret_name?: string;
      signing_secret_env?: string;
      allowed_roles?: Array<'admin' | 'user'>;
      requires_consent?: boolean;
      is_enabled?: boolean;
      timeout_ms?: number;
    };

    try {
      const hook = upsertIntegrationHook({
        hook_key: String(body.hook_key || ''),
        name: String(body.name || ''),
        description: body.description,
        target_url: String(body.target_url || ''),
        auth_header_name: body.auth_header_name,
        env_secret_name: body.env_secret_name,
        signing_secret_env: body.signing_secret_env,
        allowed_roles: body.allowed_roles,
        requires_consent: body.requires_consent,
        is_enabled: body.is_enabled,
        timeout_ms: body.timeout_ms,
      });

      recordAuditLog({
        actorUserId: req.user!.id,
        actorEmail: req.user!.email,
        actorRole: req.user!.role,
        action: 'admin.hook.create',
        resourceType: 'integration_hook',
        resourceId: hook.hook_key,
        ipAddress: req.ip,
        details: { is_enabled: Boolean(hook.is_enabled), requires_consent: Boolean(hook.requires_consent) },
      });

      res.status(201).json({ hook });
    } catch (err) {
      if (err instanceof IntegrationHookError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to save integration hook.' });
    }
  });

  router.patch('/admin/hooks/:id', requireAdmin, (req: AuthenticatedRequest, res) => {
    const existing = db
      .prepare(`SELECT * FROM integration_hooks WHERE id = ?`)
      .get(req.params.id) as { hook_key: string; name: string; target_url: string } | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Integration hook not found.' });
      return;
    }

    const body = (req.body || {}) as {
      name?: string;
      description?: string;
      target_url?: string;
      auth_header_name?: string;
      env_secret_name?: string;
      signing_secret_env?: string;
      allowed_roles?: Array<'admin' | 'user'>;
      requires_consent?: boolean;
      is_enabled?: boolean;
      timeout_ms?: number;
    };

    try {
      const hook = upsertIntegrationHook({
        id: String(req.params.id),
        hook_key: existing.hook_key,
        name: body.name ?? existing.name,
        description: body.description,
        target_url: body.target_url ?? existing.target_url,
        auth_header_name: body.auth_header_name,
        env_secret_name: body.env_secret_name,
        signing_secret_env: body.signing_secret_env,
        allowed_roles: body.allowed_roles,
        requires_consent: body.requires_consent,
        is_enabled: body.is_enabled,
        timeout_ms: body.timeout_ms,
      });

      recordAuditLog({
        actorUserId: req.user!.id,
        actorEmail: req.user!.email,
        actorRole: req.user!.role,
        action: 'admin.hook.update',
        resourceType: 'integration_hook',
        resourceId: hook.hook_key,
        ipAddress: req.ip,
        details: { is_enabled: Boolean(hook.is_enabled), requires_consent: Boolean(hook.requires_consent) },
      });

      res.json({ hook });
    } catch (err) {
      if (err instanceof IntegrationHookError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update integration hook.' });
    }
  });

  router.delete('/admin/hooks/:id', requireAdmin, (req: AuthenticatedRequest, res) => {
    const existing = db.prepare(`SELECT hook_key FROM integration_hooks WHERE id = ?`).get(req.params.id) as
      | { hook_key: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Integration hook not found.' });
      return;
    }
    db.prepare(`DELETE FROM integration_hooks WHERE id = ?`).run(req.params.id);
    recordAuditLog({
      actorUserId: req.user!.id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'admin.hook.delete',
      resourceType: 'integration_hook',
      resourceId: existing.hook_key,
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  });

  // ==================== ADMIN OUTBOUND WEBHOOKS ====================

  router.get('/admin/webhooks', requireAdmin, (_req, res) => {
    const rows = db.prepare(`SELECT * FROM webhook_endpoints ORDER BY created_at DESC`).all() as Array<{
      id: string;
      name: string;
      url: string;
      events_json: string;
      secret_env_var: string;
      is_enabled: number;
      last_status: number | null;
      last_triggered_at: string | null;
      created_at: string;
      updated_at: string;
    }>;
    res.json({
      webhooks: rows.map((r) => ({
        ...r,
        events: JSON.parse(r.events_json || '[]') as string[],
        is_enabled: Boolean(r.is_enabled),
      })),
    });
  });

  router.post('/admin/webhooks', requireAdmin, (req: AuthenticatedRequest, res) => {
    const body = (req.body || {}) as {
      name?: string;
      url?: string;
      events?: string[];
      secret_env_var?: string;
      is_enabled?: boolean;
    };

    const name = String(body.name || '').trim().slice(0, 80);
    if (name.length < 2) {
      res.status(400).json({ error: 'Webhook name must be 2-80 characters.' });
      return;
    }

    let safeUrl = '';
    try {
      safeUrl = validateExternalProviderUrl(String(body.url || ''));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid HTTPS webhook URL.' });
      return;
    }

    const events = Array.isArray(body.events) && body.events.length > 0
      ? body.events.map((e) => String(e).trim()).filter(Boolean).slice(0, 12)
      : ['integration.invoked'];
    const secretEnvVar = String(body.secret_env_var || 'MCY_WEBHOOK_SECRET').trim().slice(0, 64);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    db.prepare(`
      INSERT INTO webhook_endpoints (id, name, url, events_json, secret_env_var, is_enabled, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, name, safeUrl, JSON.stringify(events), secretEnvVar, body.is_enabled === false ? 0 : 1, now, now);

    recordAuditLog({
      actorUserId: req.user!.id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'admin.webhook.create',
      resourceType: 'webhook_endpoint',
      resourceId: id,
      ipAddress: req.ip,
      details: { name, events },
    });

    const created = db.prepare(`SELECT * FROM webhook_endpoints WHERE id = ?`).get(id);
    res.status(201).json({ webhook: created });
  });

  router.patch('/admin/webhooks/:id', requireAdmin, (req: AuthenticatedRequest, res) => {
    const existing = db.prepare(`SELECT * FROM webhook_endpoints WHERE id = ?`).get(req.params.id) as
      | { id: string; name: string; url: string; events_json: string; secret_env_var: string; is_enabled: number }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Webhook endpoint not found.' });
      return;
    }

    const body = (req.body || {}) as {
      name?: string;
      url?: string;
      events?: string[];
      secret_env_var?: string;
      is_enabled?: boolean;
    };

    let safeUrl = existing.url;
    if (body.url !== undefined) {
      try {
        safeUrl = validateExternalProviderUrl(String(body.url));
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid HTTPS webhook URL.' });
        return;
      }
    }

    const name = body.name !== undefined ? String(body.name).trim().slice(0, 80) || existing.name : existing.name;
    const eventsJson = Array.isArray(body.events)
      ? JSON.stringify(body.events.map((e) => String(e).trim()).filter(Boolean).slice(0, 12))
      : existing.events_json;
    const secretEnvVar = body.secret_env_var !== undefined
      ? String(body.secret_env_var).trim().slice(0, 64)
      : existing.secret_env_var;
    const isEnabled = body.is_enabled !== undefined ? (body.is_enabled ? 1 : 0) : existing.is_enabled;

    db.prepare(`
      UPDATE webhook_endpoints
      SET name = ?, url = ?, events_json = ?, secret_env_var = ?, is_enabled = ?, updated_at = ?
      WHERE id = ?
    `).run(name, safeUrl, eventsJson, secretEnvVar, isEnabled, new Date().toISOString(), existing.id);

    recordAuditLog({
      actorUserId: req.user!.id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'admin.webhook.update',
      resourceType: 'webhook_endpoint',
      resourceId: existing.id,
      ipAddress: req.ip,
      details: { is_enabled: Boolean(isEnabled) },
    });

    const updated = db.prepare(`SELECT * FROM webhook_endpoints WHERE id = ?`).get(existing.id);
    res.json({ webhook: updated });
  });

  router.delete('/admin/webhooks/:id', requireAdmin, (req: AuthenticatedRequest, res) => {
    const result = db.prepare(`DELETE FROM webhook_endpoints WHERE id = ?`).run(req.params.id);
    if (result.changes === 0) {
      res.status(404).json({ error: 'Webhook endpoint not found.' });
      return;
    }
    recordAuditLog({
      actorUserId: req.user!.id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'admin.webhook.delete',
      resourceType: 'webhook_endpoint',
      resourceId: String(req.params.id),
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  });

  router.post('/admin/webhooks/:id/test', requireAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      const delivery = await triggerWebhookDelivery({
        webhookId: String(req.params.id),
        event: 'zapp.webhook.test',
        payload: { message: 'Zapp AI MCY webhook verification ping' },
        actorUserId: req.user!.id,
      });

      recordAuditLog({
        actorUserId: req.user!.id,
        actorEmail: req.user!.email,
        actorRole: req.user!.role,
        action: 'admin.webhook.test',
        resourceType: 'webhook_endpoint',
        resourceId: String(req.params.id),
        ipAddress: req.ip,
        status: delivery.ok ? 'success' : 'failed',
        details: { statusCode: delivery.statusCode, latencyMs: delivery.latencyMs },
      });

      res.json(delivery);
    } catch (err) {
      if (err instanceof IntegrationHookError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(500).json({ error: 'Unable to test webhook endpoint.' });
    }
  });

  // ==================== ADMIN AUDIT LOGS ====================

  router.get('/admin/audit-logs', requireAdmin, (req: AuthenticatedRequest, res) => {
    const result = listAuditLogs({
      action: req.query.action ? String(req.query.action) : undefined,
      resourceType: req.query.resourceType ? String(req.query.resourceType) : undefined,
      status: req.query.status ? String(req.query.status) : undefined,
      actorUserId: req.query.actorUserId ? String(req.query.actorUserId) : undefined,
      limit: req.query.limit ? Number(req.query.limit) : 50,
      offset: req.query.offset ? Number(req.query.offset) : 0,
    });
    res.json(result);
  });

  return router;
}
