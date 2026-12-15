import crypto from 'crypto';
import { db } from '../db.ts';
import { sanitizeErrorMessage, validateExternalProviderUrl } from '../ai/registry.ts';
import { safeFetchHttps } from '../tools/security.ts';
import { recordAuditLog } from './audit-service.ts';

export interface IntegrationHookRecord {
  id: string;
  hook_key: string;
  name: string;
  description: string;
  target_url: string;
  auth_header_name: string;
  env_secret_name: string;
  signing_secret_env: string;
  allowed_roles_json: string;
  requires_consent: number;
  is_enabled: number;
  timeout_ms: number;
  created_at: string;
  updated_at: string;
}

export interface WebhookEndpointRecord {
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
}

const HOOK_KEY_RE = /^[a-z][a-z0-9_]{2,48}$/;
const DISALLOWED_PII_FIELDS_RE = /^(id_number|sa_id|passport|password|pin|bank_account|card_number|salary|health_status)$/i;

export class IntegrationHookError extends Error {
  statusCode: number;
  code: string;
  constructor(message: string, statusCode = 400, code = 'INTEGRATION_ERROR') {
    super(message);
    this.name = 'IntegrationHookError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

function getEnvSecret(varName: string): string {
  const clean = varName.trim();
  if (!clean || !/^[A-Z][A-Z0-9_]{2,64}$/.test(clean)) return '';
  const val = (process.env[clean] || '').trim();
  if (!val || val.startsWith('MY_')) return '';
  return val;
}

function signWebhookPayload(secret: string, timestamp: string, rawBody: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');
}

function minimizePayload(payload: Record<string, unknown>, hookKey: string): Record<string, unknown> {
  const allowedByHook: Record<string, Set<string>> = {
    cipc_status_lookup: new Set(['registration_number', 'enterprise_name']),
    mcy_client_lookup: new Set(['client_ref', 'account_code']),
    mcy_project_task_push: new Set(['project_id', 'task_title', 'due_date', 'owner_label', 'status']),
  };

  const explicitAllowlist = allowedByHook[hookKey];
  const out: Record<string, unknown> = {};

  for (const [k, v] of Object.entries(payload)) {
    if (DISALLOWED_PII_FIELDS_RE.test(k)) continue;
    if (explicitAllowlist && !explicitAllowlist.has(k)) continue;
    if (typeof v === 'string') {
      out[k] = v.trim().slice(0, 200);
    } else if (typeof v === 'number' || typeof v === 'boolean') {
      out[k] = v;
    }
  }

  return out;
}

function recordDeliveryLog(params: {
  hookKey?: string | null;
  webhookId?: string | null;
  userId?: string | null;
  direction?: 'outbound' | 'inbound';
  statusCode?: number | null;
  success: boolean;
  latencyMs: number;
  errorMessage?: string | null;
}): void {
  db.prepare(`
    INSERT INTO integration_delivery_logs (
      id, hook_key, webhook_id, user_id, direction, status_code, success, latency_ms, error_message, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(),
    params.hookKey || null,
    params.webhookId || null,
    params.userId || null,
    params.direction || 'outbound',
    params.statusCode ?? null,
    params.success ? 1 : 0,
    params.latencyMs,
    params.errorMessage ? params.errorMessage.slice(0, 320) : null,
    new Date().toISOString()
  );
}

export function listIntegrationHooksForUser(role: 'admin' | 'user'): Array<{
  id: string;
  hook_key: string;
  name: string;
  description: string;
  requires_consent: boolean;
  is_enabled: boolean;
  configured: boolean;
  allowed_roles: string[];
  target_url?: string;
  auth_header_name?: string;
  env_secret_name?: string;
  signing_secret_env?: string;
  timeout_ms: number;
}> {
  const rows = db
    .prepare(`SELECT * FROM integration_hooks ORDER BY created_at ASC`)
    .all() as IntegrationHookRecord[];

  return rows
    .filter((row) => {
      if (role === 'admin') return true;
      const roles = JSON.parse(row.allowed_roles_json || '["admin"]') as string[];
      return Boolean(row.is_enabled) && roles.includes(role);
    })
    .map((row) => {
      const roles = JSON.parse(row.allowed_roles_json || '["admin"]') as string[];
      const configured = Boolean(row.target_url && row.target_url.trim().length > 0);
      const base = {
        id: row.id,
        hook_key: row.hook_key,
        name: row.name,
        description: row.description,
        requires_consent: Boolean(row.requires_consent),
        is_enabled: Boolean(row.is_enabled),
        configured,
        allowed_roles: roles,
        timeout_ms: row.timeout_ms,
      };
      if (role !== 'admin') return base;
      return {
        ...base,
        target_url: row.target_url,
        auth_header_name: row.auth_header_name,
        env_secret_name: row.env_secret_name,
        signing_secret_env: row.signing_secret_env,
        api_key_present: row.env_secret_name ? Boolean(getEnvSecret(row.env_secret_name)) : false,
      };
    });
}

export function upsertIntegrationHook(params: {
  id?: string;
  hook_key: string;
  name: string;
  description?: string;
  target_url: string;
  auth_header_name?: string;
  env_secret_name?: string;
  signing_secret_env?: string;
  allowed_roles?: Array<'admin' | 'user'>;
  requires_consent?: boolean;
  is_enabled?: boolean;
  timeout_ms?: number;
}): IntegrationHookRecord {
  const hookKey = params.hook_key.trim().toLowerCase();
  if (!HOOK_KEY_RE.test(hookKey)) {
    throw new IntegrationHookError('Hook key must use 3-49 lowercase letters, numbers, or underscores.', 400, 'INVALID_HOOK_KEY');
  }
  const cleanName = params.name.trim().slice(0, 80);
  if (cleanName.length < 2) {
    throw new IntegrationHookError('Hook name must be at least 2 characters.', 400, 'INVALID_NAME');
  }

  const trimmedUrl = params.target_url.trim();
  const safeUrl = trimmedUrl ? validateExternalProviderUrl(trimmedUrl) : '';
  const roles = Array.isArray(params.allowed_roles) && params.allowed_roles.length > 0
    ? params.allowed_roles.filter((r) => r === 'admin' || r === 'user')
    : ['admin'];
  const timeoutMs = Math.max(1000, Math.min(30000, Number(params.timeout_ms || 8000)));
  const now = new Date().toISOString();

  if (params.id) {
    const existing = db.prepare(`SELECT * FROM integration_hooks WHERE id = ?`).get(params.id) as IntegrationHookRecord | undefined;
    if (!existing) {
      throw new IntegrationHookError('Integration hook not found.', 404, 'HOOK_NOT_FOUND');
    }
    db.prepare(`
      UPDATE integration_hooks
      SET name = ?, description = ?, target_url = ?, auth_header_name = ?, env_secret_name = ?,
          signing_secret_env = ?, allowed_roles_json = ?, requires_consent = ?, is_enabled = ?,
          timeout_ms = ?, updated_at = ?
      WHERE id = ?
    `).run(
      cleanName,
      (params.description ?? existing.description).slice(0, 300),
      safeUrl,
      (params.auth_header_name || existing.auth_header_name || 'Authorization').trim().slice(0, 48),
      (params.env_secret_name ?? existing.env_secret_name).trim().slice(0, 64),
      (params.signing_secret_env ?? existing.signing_secret_env).trim().slice(0, 64),
      JSON.stringify(roles),
      params.requires_consent !== undefined ? (params.requires_consent ? 1 : 0) : existing.requires_consent,
      params.is_enabled !== undefined ? (params.is_enabled ? 1 : 0) : existing.is_enabled,
      timeoutMs,
      now,
      existing.id
    );
    return db.prepare(`SELECT * FROM integration_hooks WHERE id = ?`).get(existing.id) as IntegrationHookRecord;
  }

  const id = crypto.randomUUID();
  db.prepare(`
    INSERT INTO integration_hooks (
      id, hook_key, name, description, target_url, auth_header_name, env_secret_name, signing_secret_env,
      allowed_roles_json, requires_consent, is_enabled, timeout_ms, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    hookKey,
    cleanName,
    (params.description || '').slice(0, 300),
    safeUrl,
    (params.auth_header_name || 'Authorization').trim().slice(0, 48),
    (params.env_secret_name || '').trim().slice(0, 64),
    (params.signing_secret_env || 'MCY_HOOK_SIGNING_SECRET').trim().slice(0, 64),
    JSON.stringify(roles),
    params.requires_consent === false ? 0 : 1,
    params.is_enabled ? 1 : 0,
    timeoutMs,
    now,
    now
  );
  return db.prepare(`SELECT * FROM integration_hooks WHERE id = ?`).get(id) as IntegrationHookRecord;
}

export async function invokeIntegrationHook(params: {
  hookKey: string;
  actor: { id: string; email: string; role: 'admin' | 'user' };
  ipAddress?: string | null;
  consentGranted?: boolean;
  payload?: Record<string, unknown>;
}): Promise<{
  ok: boolean;
  hookKey: string;
  statusCode: number;
  latencyMs: number;
  data: unknown;
}> {
  const hook = db
    .prepare(`SELECT * FROM integration_hooks WHERE hook_key = ?`)
    .get(params.hookKey.trim().toLowerCase()) as IntegrationHookRecord | undefined;

  if (!hook) {
    throw new IntegrationHookError('Integration hook not found.', 404, 'HOOK_NOT_FOUND');
  }

  const allowedRoles = JSON.parse(hook.allowed_roles_json || '["admin"]') as string[];
  if (params.actor.role !== 'admin' && !allowedRoles.includes(params.actor.role)) {
    recordAuditLog({
      actorUserId: params.actor.id,
      actorEmail: params.actor.email,
      actorRole: params.actor.role,
      action: 'integration.hook.invoke',
      resourceType: 'integration_hook',
      resourceId: hook.hook_key,
      ipAddress: params.ipAddress,
      status: 'denied',
      details: { reason: 'role_not_permitted' },
    });
    throw new IntegrationHookError('Your account role is not authorised to run this integration hook.', 403, 'HOOK_FORBIDDEN');
  }

  if (!hook.is_enabled) {
    throw new IntegrationHookError('This MCY integration hook is currently disabled by an administrator.', 403, 'HOOK_DISABLED');
  }

  if (!hook.target_url || !hook.target_url.trim()) {
    throw new IntegrationHookError(
      'This integration hook does not have a live HTTPS endpoint configured yet.',
      503,
      'HOOK_NOT_CONFIGURED'
    );
  }

  if (hook.requires_consent && !params.consentGranted) {
    recordAuditLog({
      actorUserId: params.actor.id,
      actorEmail: params.actor.email,
      actorRole: params.actor.role,
      action: 'integration.hook.invoke',
      resourceType: 'integration_hook',
      resourceId: hook.hook_key,
      ipAddress: params.ipAddress,
      status: 'denied',
      details: { reason: 'popia_consent_required' },
    });
    throw new IntegrationHookError(
      'POPIA consent confirmation is required before sharing minimal enquiry fields with this integration.',
      400,
      'CONSENT_REQUIRED'
    );
  }

  const safeUrl = validateExternalProviderUrl(hook.target_url);
  const minimized = minimizePayload(params.payload || {}, hook.hook_key);
  const bodyObj = {
    hookKey: hook.hook_key,
    requestedAt: new Date().toISOString(),
    data: minimized,
  };
  const rawBody = JSON.stringify(bodyObj);
  const timestamp = String(Math.floor(Date.now() / 1000));

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'ZappAI-MCY-Hook/1.0',
    'X-Zapp-Hook': hook.hook_key,
    'X-Zapp-Timestamp': timestamp,
  };

  if (hook.env_secret_name) {
    const apiKey = getEnvSecret(hook.env_secret_name);
    if (!apiKey) {
      throw new IntegrationHookError(
        `Server credential ${hook.env_secret_name} is not configured on the backend.`,
        503,
        'HOOK_SECRET_MISSING'
      );
    }
    const headerName = hook.auth_header_name || 'Authorization';
    headers[headerName] = headerName.toLowerCase() === 'authorization' && !apiKey.startsWith('Bearer ')
      ? `Bearer ${apiKey}`
      : apiKey;
  }

  if (hook.signing_secret_env) {
    const signSecret = getEnvSecret(hook.signing_secret_env);
    if (signSecret) {
      headers['X-Zapp-Signature'] = `sha256=${signWebhookPayload(signSecret, timestamp, rawBody)}`;
    }
  }

  const startedAt = Date.now();
  try {
    const timeoutMs = Math.max(1000, Math.min(30000, hook.timeout_ms || 8000));
    const res = await safeFetchHttps(
      safeUrl,
      {
        method: 'POST',
        headers,
        body: rawBody,
      },
      undefined,
      timeoutMs,
      { maxRedirects: 0 }
    );
    const latencyMs = Date.now() - startedAt;
    const textBody = await res.text();
    let parsedData: unknown = null;
    try {
      parsedData = textBody ? JSON.parse(textBody) : null;
    } catch {
      parsedData = { raw: textBody.slice(0, 500) };
    }

    recordDeliveryLog({
      hookKey: hook.hook_key,
      userId: params.actor.id,
      statusCode: res.status,
      success: res.ok,
      latencyMs,
      errorMessage: res.ok ? null : `HTTP ${res.status}`,
    });

    recordAuditLog({
      actorUserId: params.actor.id,
      actorEmail: params.actor.email,
      actorRole: params.actor.role,
      action: 'integration.hook.invoke',
      resourceType: 'integration_hook',
      resourceId: hook.hook_key,
      ipAddress: params.ipAddress,
      status: res.ok ? 'success' : 'failed',
      details: { statusCode: res.status, latencyMs, payloadKeys: Object.keys(minimized) },
    });

    if (!res.ok) {
      throw new IntegrationHookError(
        `The external MCY integration returned HTTP ${res.status}. Please retry or contact an MCY administrator.`,
        502,
        'UPSTREAM_HOOK_FAILED'
      );
    }

    return {
      ok: true,
      hookKey: hook.hook_key,
      statusCode: res.status,
      latencyMs,
      data: parsedData,
    };
  } catch (err) {
    if (err instanceof IntegrationHookError) throw err;
    const latencyMs = Date.now() - startedAt;
    const msg = sanitizeErrorMessage(err);
    recordDeliveryLog({
      hookKey: hook.hook_key,
      userId: params.actor.id,
      statusCode: null,
      success: false,
      latencyMs,
      errorMessage: msg,
    });
    recordAuditLog({
      actorUserId: params.actor.id,
      actorEmail: params.actor.email,
      actorRole: params.actor.role,
      action: 'integration.hook.invoke',
      resourceType: 'integration_hook',
      resourceId: hook.hook_key,
      ipAddress: params.ipAddress,
      status: 'failed',
      details: { error: msg, latencyMs },
    });
    throw new IntegrationHookError(
      'Unable to reach the MCY integration service right now. Please try again later.',
      502,
      'UPSTREAM_UNREACHABLE'
    );
  }
}

export async function triggerWebhookDelivery(params: {
  webhookId: string;
  event: string;
  payload: Record<string, unknown>;
  actorUserId?: string | null;
}): Promise<{ ok: boolean; statusCode: number | null; latencyMs: number; error?: string }> {
  const endpoint = db
    .prepare(`SELECT * FROM webhook_endpoints WHERE id = ?`)
    .get(params.webhookId) as WebhookEndpointRecord | undefined;
  if (!endpoint) {
    throw new IntegrationHookError('Webhook endpoint not found.', 404, 'WEBHOOK_NOT_FOUND');
  }
  const safeUrl = validateExternalProviderUrl(endpoint.url);
  const body = JSON.stringify({
    event: params.event,
    timestamp: new Date().toISOString(),
    data: params.payload,
  });
  const ts = String(Math.floor(Date.now() / 1000));
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'ZappAI-Webhook/1.0',
    'X-Zapp-Event': params.event,
    'X-Zapp-Timestamp': ts,
  };
  const secret = endpoint.secret_env_var ? getEnvSecret(endpoint.secret_env_var) : '';
  if (secret) {
    headers['X-Zapp-Signature'] = `sha256=${signWebhookPayload(secret, ts, body)}`;
  }

  const startedAt = Date.now();
  try {
    const res = await safeFetchHttps(
      safeUrl,
      {
        method: 'POST',
        headers,
        body,
      },
      undefined,
      8000,
      { maxRedirects: 0 }
    );
    const latencyMs = Date.now() - startedAt;
    db.prepare(`UPDATE webhook_endpoints SET last_status = ?, last_triggered_at = ?, updated_at = ? WHERE id = ?`).run(
      res.status,
      new Date().toISOString(),
      new Date().toISOString(),
      endpoint.id
    );
    recordDeliveryLog({
      webhookId: endpoint.id,
      userId: params.actorUserId || null,
      statusCode: res.status,
      success: res.ok,
      latencyMs,
      errorMessage: res.ok ? null : `HTTP ${res.status}`,
    });
    return { ok: res.ok, statusCode: res.status, latencyMs };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const msg = sanitizeErrorMessage(err);
    db.prepare(`UPDATE webhook_endpoints SET last_status = 0, last_triggered_at = ?, updated_at = ? WHERE id = ?`).run(
      new Date().toISOString(),
      new Date().toISOString(),
      endpoint.id
    );
    recordDeliveryLog({
      webhookId: endpoint.id,
      userId: params.actorUserId || null,
      statusCode: null,
      success: false,
      latencyMs,
      errorMessage: msg,
    });
    return { ok: false, statusCode: null, latencyMs, error: msg };
  }
}
