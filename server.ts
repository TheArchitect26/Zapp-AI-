import 'dotenv/config';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import path from 'path';
import express from 'express';
import multer from 'multer';
import {
  clearSessionCookie,
  createSession,
  extractRequestSessionToken,
  getUserFromRequest,
  hasAnyAdmin,
  hashPassword,
  hashToken,
  requireAdmin,
  requireAuth,
  sanitizeUser,
  setSessionCookie,
  verifyCsrfHeader,
  verifyPassword,
  type AuthenticatedRequest,
} from './server/auth.ts';
import { db, getSetting, initDatabase } from './server/db.ts';
import {
  deleteStoredDocumentFile,
  getMaxUploadBytes,
  processAndStoreDocument,
} from './server/documents.ts';
import {
  getAllProviderHealth,
  getModelCapabilities,
  getProviderCatalog,
  getRoutingPresets,
  isProviderKeyConfigured,
  logSystemError,
  resetProviderHealth,
  sanitizeErrorMessage,
  validateExternalProviderUrl,
} from './server/ai-engine.ts';
import { getProviderDiagnostics } from './server/ai/registry.ts';
import { getAdminBillingDashboard } from './server/billing/analytics.ts';
import { getAllPlans, getAllTopupPackages, getPlanById } from './server/billing/config.ts';
import {
  getPaymentGatewayStatus,
  initiateSubscriptionCheckout,
  initiateTopupCheckout,
  normalizeWebhookPayload,
  PaymentGatewayNotConfiguredError,
  processPaystackLifecycleWebhook,
  processVerifiedPaymentEvent,
  syncPaystackSubscriptionCancellation,
  verifyPaystackPayment,
  verifyWebhookSignature,
  WebhookVerificationError,
} from './server/billing/payments.ts';
import {
  activateVerifiedSubscription,
  applyAdminCreditAdjustment,
  getUserBillingOverview,
  getUserCreditSummary,
  scheduleSubscriptionCancellation,
} from './server/billing/wallet.ts';
import { getUserPersonaProfile, resetUserPersonaProfile } from './server/memory-engine.ts';
import { generateExportArtifact } from './server/export.ts';
import { createAiRouter } from './server/routes/ai.ts';
import { createConnectionsRouter, createOAuthCallbackRouter } from './server/routes/connections.ts';
import { createIntegrationsRouter } from './server/routes/integrations.ts';
import { createOrchestrationRouter } from './server/routes/orchestration.ts';
import { createToolsRouter } from './server/routes/tools.ts';
import { createWhatsAppUserRouter, createWhatsAppWebhookRouter } from './server/routes/whatsapp.ts';
import { createMasterWorkspacesRouter } from './server/routes/workspaces.ts';
import { createAutonomyRouter } from './server/routes/autonomy.ts';
import { createCollectiveRouter } from './server/routes/collective.ts';
import { createOwnerRouter } from './server/routes/owner.ts';
import { createZappPublicRouter } from './server/routes/zapp.ts';
import { startScheduledAlgorithmAudits } from './server/intelligence/auditor.ts';
import { ensureConnectorRegistrySeeded } from './server/knowledge/connectors.ts';
import {
  incidentTelemetryMiddleware,
  recordIncident,
  startContinuousMonitoring,
} from './server/services/incident-monitor.ts';
import { recoverInterruptedWorkspaceTasks } from './server/services/workspace-executor.ts';
import { getOrchestrationRunSnapshot } from './server/agents/orchestrator.ts';
import { getWorkspaceByIdForUser } from './server/agents/registry.ts';
import type { OrchestrationMode } from './shared/orchestration.ts';
import { recordAuditLog } from './server/services/audit-service.ts';
import { createSqliteBackup, listBackups, startAutomatedBackupScheduler, verifyAndRestoreBackupToTemp } from './server/services/backup.ts';
import {
  applyControlledBetaProfile,
  createBetaInvite,
  getBetaGovernanceConfig,
  listBetaInvites,
  purgeRetentionData,
  purgeUserOwnedData,
  revokeBetaInvite,
  updateBetaGovernanceConfig,
  validateAndConsumeBetaInvite,
} from './server/services/beta-control.ts';
import { listSecurityEvents } from './server/services/security-events.ts';
import { getRecentSandboxLogs, probeSandboxCapabilities } from './server/security/sandbox-runner.ts';
import { ChatRequestError, executeStreamingChatTurn } from './server/services/chat-service.ts';
import {
  buildHandoffSummary,
  createTask,
  deleteTask,
  formatSaDate,
  listTasks,
  reorderTasks,
  updateTask,
} from './server/tracker.ts';
import { getEmailDeliveryStatus, sendPasswordResetEmail } from './server/email.ts';
import { verifyFirebaseIdToken } from './server/firebase-verify.ts';
import { healthCheckMiddleware } from './server/health.ts';
import {
  normalizePlanTier,
  type Citation,
  type ComplianceReminder,
  type ExportFormat,
  type KnowledgeMode,
  type LanguageCode,
  type PaymentGatewayId,
  type PlanTier,
  type PresetId,
  type ProviderId,
  type TaskStatus,
  type UserRecord,
} from './server/types.ts';
import { ZAPP_TOOLS } from './shared/tools.ts';

initDatabase();
const startupZknSeed = ensureConnectorRegistrySeeded();
if (!startupZknSeed.ok) {
  console.error(
    `[startup] ZKN connector seeding incomplete (${startupZknSeed.seededCount}/${startupZknSeed.registeredCount}). Missing: ${startupZknSeed.missingConnectorIds.join(', ')}`
  );
  if (process.env.NODE_ENV === 'production') {
    process.exit(1);
  }
}
recoverInterruptedWorkspaceTasks();

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

const captureRawBody = (req: express.Request, _res: express.Response, buf: Buffer) => {
  const rawReq = req as express.Request & { rawBody?: string; rawBodyBuffer?: Buffer };
  rawReq.rawBodyBuffer = buf;
  rawReq.rawBody = buf.toString('utf8');
};

app.use(express.json({ limit: '4mb', verify: captureRawBody }));
app.use(express.urlencoded({ extended: false, verify: captureRawBody }));

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'geolocation=()');
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  if (process.env.NODE_ENV === 'production' && (req.secure || forwardedProto.includes('https'))) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  if (req.path.startsWith('/api/auth') || req.path.startsWith('/api/admin') || req.path.startsWith('/api/billing')) {
    res.setHeader('Cache-Control', 'no-store');
  }
  next();
});

// Container & load balancer health check middleware (Google Cloud Run, Nginx, uptime probes)
app.use(healthCheckMiddleware);

const ALLOWED_PRESETS = new Set<PresetId>(['zapp-fast', 'zapp-reason', 'zapp-research', 'zapp-vision']);
const ALLOWED_SETTING_KEYS = new Set([
  'free_daily_messages',
  'starter_daily_messages',
  'plus_daily_messages',
  'pro_daily_messages',
  'business_daily_messages',
  'max_upload_mb',
  'feature_web_research',
  'feature_memory',
  'feature_sa_intelligence',
  'feature_smart_routing',
  'usd_to_zar_rate',
  'usd_per_credit',
  'credit_markup_multiplier',
  'default_cost_fallback_usd',
  'task_multipliers_json',
  'payment_fee_percent',
  'payment_fee_fixed_zar',
  'monthly_hosting_cost_zar',
  'monthly_ops_cost_zar',
  'global_monthly_ai_limit_zar',
  'max_single_request_cost_zar',
  'emergency_restrict_expensive',
  'grace_period_days',
  'topup_expiry_days',
  'active_payment_gateway',
  'beta_mode_enabled',
  'beta_invite_only',
  'global_ai_kill_switch',
  'global_tools_kill_switch',
  'beta_code_exec_mode',
  'beta_max_autonomous_steps',
  'beta_daily_cost_limit_usd',
  'beta_daily_max_requests',
  'retention_days_logs',
  'retention_days_sessions',
  'feature_workspaces',
  'workspaces_rollout_stage',
  'workspaces_rollout_pct',
  'workspaces_max_per_user',
  'workspaces_max_budget_usd',
  'workspaces_kill_switch',
]);

// Rate limiter in memory for auth & chat endpoints
const rateBuckets = new Map<string, { count: number; resetAt: number }>();
function checkRateLimit(key: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  if (rateBuckets.size > 500) {
    for (const [k, b] of rateBuckets.entries()) {
      if (b.resetAt <= now) rateBuckets.delete(k);
    }
  }
  const bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (bucket.count >= maxRequests) return false;
  bucket.count += 1;
  return true;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 25 * 1024 * 1024,
  },
});

function resolveSafeOriginUrl(req: express.Request): string {
  const configuredAppUrl = process.env.APP_URL?.trim();
  if (configuredAppUrl && !configuredAppUrl.startsWith('MY_')) {
    try {
      const parsed = new URL(configuredAppUrl);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.origin;
      }
    } catch {
      // Fallback to request host validation below
    }
  }
  const rawHost = String(req.get('host') || '').split(',')[0].trim();
  const safeHost = /^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(rawHost) ? rawHost : 'localhost:3000';
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  const proto = req.secure || forwardedProto.includes('https') ? 'https' : req.protocol === 'https' ? 'https' : 'http';
  return `${proto}://${safeHost}`;
}

// Payment provider webhook verification uses cryptographic gateway signatures (no browser CSRF header)
app.post('/api/billing/webhook/:provider', (req, res) => {
  const providerRaw = String(req.params.provider || '').toLowerCase();
  if (!['payfast', 'paystack', 'yoco', 'ozow'].includes(providerRaw)) {
    res.status(400).json({ error: 'Unsupported payment provider.' });
    return;
  }
  const provider = providerRaw as PaymentGatewayId;
  const rawBody = (req as express.Request & { rawBody?: string }).rawBody || JSON.stringify(req.body || {});
  const parsedBody = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;

  try {
    verifyWebhookSignature({
      provider,
      rawBody,
      parsedBody,
      headers: req.headers,
    });
    if (provider === 'paystack') {
      const lifecycle = processPaystackLifecycleWebhook(parsedBody);
      if (lifecycle.handled && lifecycle.result) {
        res.status(lifecycle.result.ok ? 200 : 400).json(lifecycle.result);
        return;
      }
    }
    const event = normalizeWebhookPayload(provider, parsedBody);
    const result = processVerifiedPaymentEvent(provider, event);
    res.status(result.ok ? 200 : 400).json(result);
  } catch (err) {
    if (err instanceof WebhookVerificationError) {
      logSystemError({ source: `webhook-${provider}`, errorCode: 'WEBHOOK_AUTH', message: err.message });
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    logSystemError({ source: `webhook-${provider}`, message: sanitizeErrorMessage(err) });
    res.status(500).json({ error: 'Failed to process payment notification.' });
  }
});

// Meta WhatsApp Cloud API webhook verification uses cryptographic X-Hub-Signature-256 (no browser CSRF header)
app.use('/api/whatsapp', createWhatsAppWebhookRouter(checkRateLimit));

// 3P OAuth completion callbacks (/auth/callback and /auth/callback/) must run outside /api CSRF & before SPA fallback
app.use(createOAuthCallbackRouter());

app.use('/api', verifyCsrfHeader);
app.use('/api/ai', createAiRouter(checkRateLimit));
app.use('/api', createConnectionsRouter(checkRateLimit));
app.use('/api', createIntegrationsRouter(checkRateLimit));
app.use('/api', createOrchestrationRouter(checkRateLimit));
app.use('/api', createToolsRouter(checkRateLimit));
app.use('/api', createWhatsAppUserRouter(checkRateLimit));
app.use('/api', createMasterWorkspacesRouter(checkRateLimit));
app.use('/api', incidentTelemetryMiddleware);
app.use('/api', createAutonomyRouter(checkRateLimit));
app.use('/api', createCollectiveRouter(checkRateLimit));
app.use('/api', createOwnerRouter(checkRateLimit));
app.use('/api', createZappPublicRouter(checkRateLimit));

// ==================== AUTH ROUTES ====================

app.get('/api/auth/bootstrap-status', (_req, res) => {
  res.json({
    hasAdmin: hasAnyAdmin(),
    requiresPasscode: Boolean(process.env.ADMIN_BOOTSTRAP_PASSCODE && process.env.ADMIN_BOOTSTRAP_PASSCODE.trim()),
  });
});

app.get('/api/auth/me', (req, res) => {
  const user = getUserFromRequest(req);
  if (!user) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }
  const credits = getUserCreditSummary(user.id);
  res.json({ user: { ...user, plan_tier: credits.planId, credits } });
});

app.post('/api/auth/register', async (req, res) => {
  try {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(`auth:${ip}`, 25, 10 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many authentication attempts. Please wait a few minutes.' });
      return;
    }

    const body = req.body as {
      email?: string;
      password?: string;
      fullName?: string;
      claimAdmin?: boolean;
      adminPasscode?: string;
      inviteCode?: string;
    };

    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const fullName = String(body.fullName || '').trim();

    if (!email || !email.includes('@') || email.length > 160) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }
    if (password.length < 8 || password.length > 128) {
      res.status(400).json({ error: 'Password must be between 8 and 128 characters.' });
      return;
    }
    if (fullName.length < 2 || fullName.length > 100) {
      res.status(400).json({ error: 'Please enter your full name (2-100 characters).' });
      return;
    }

    const existing = db.prepare(`SELECT id FROM users WHERE email = ?`).get(email);
    if (existing) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }

    let role: 'user' | 'admin' = 'user';
    if (body.claimAdmin) {
      if (hasAnyAdmin()) {
        res.status(403).json({ error: 'An administrator account has already been claimed.' });
        return;
      }
      const envPasscode = process.env.ADMIN_BOOTSTRAP_PASSCODE?.trim();
      if (envPasscode && body.adminPasscode !== envPasscode) {
        res.status(403).json({ error: 'Invalid administrator setup passcode.' });
        return;
      }
      role = 'admin';
    } else if (getBetaGovernanceConfig().betaInviteOnly && hasAnyAdmin()) {
      const inviteCheck = validateAndConsumeBetaInvite({ inviteCode: body.inviteCode, email });
      if (!inviteCheck.ok) {
        res.status(403).json({ error: inviteCheck.error || 'Beta invite code required.' });
        return;
      }
    }

    const id = crypto.randomUUID();
    const passwordHash = await hashPassword(password);
    const now = new Date().toISOString();

    db.prepare(`
      INSERT INTO users (id, email, password_hash, full_name, role, plan_tier, preferred_language, theme_preference, memory_enabled, status, created_at, last_login_at)
      VALUES (?, ?, ?, ?, ?, 'free', 'en', 'dark', 1, 'active', ?, ?)
    `).run(id, email, passwordHash, fullName, role, now, now);

    const userRow = db.prepare(`SELECT * FROM users WHERE id = ?`).get(id) as UserRecord;
    const credits = getUserCreditSummary(id);
    const { rawToken } = createSession(id);
    setSessionCookie(req, res, rawToken);

    res.status(201).json({ user: { ...sanitizeUser(userRow), credits }, sessionToken: rawToken });
  } catch (err) {
    logSystemError({ source: 'auth-register', message: sanitizeErrorMessage(err) });
    res.status(500).json({ error: 'Registration failed. Please try again.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(`auth:${ip}`, 30, 10 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many login attempts. Please wait a few minutes.' });
      return;
    }

    const body = req.body as { email?: string; password?: string };
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');

    const userRow = db.prepare(`SELECT * FROM users WHERE email = ?`).get(email) as UserRecord | undefined;
    if (!userRow) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }
    if (userRow.status !== 'active') {
      res.status(403).json({ error: 'Your account has been suspended. Contact an administrator.' });
      return;
    }

    const valid = await verifyPassword(password, userRow.password_hash);
    if (!valid) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const now = new Date().toISOString();
    db.prepare(`UPDATE users SET last_login_at = ? WHERE id = ?`).run(now, userRow.id);

    const { rawToken } = createSession(userRow.id);
    setSessionCookie(req, res, rawToken);

    const updated = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userRow.id) as UserRecord;
    const credits = getUserCreditSummary(userRow.id);
    res.json({ user: { ...sanitizeUser(updated), plan_tier: credits.planId, credits }, sessionToken: rawToken });
  } catch (err) {
    logSystemError({ source: 'auth-login', message: sanitizeErrorMessage(err) });
    res.status(500).json({ error: 'Login failed. Please try again.' });
  }
});

app.post('/api/auth/firebase', async (req, res) => {
  try {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(`auth:${ip}`, 30, 10 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many authentication attempts. Please wait a few minutes.' });
      return;
    }

    const body = req.body as { idToken?: string; inviteCode?: string };
    const idToken = String(body.idToken || '').trim();
    if (!idToken || idToken.length > 8192) {
      res.status(400).json({ error: 'Valid Google sign-in token is required.' });
      return;
    }

    const decoded = await verifyFirebaseIdToken(idToken);
    const email = String(decoded.email || '').trim().toLowerCase();
    if (!email || decoded.email_verified !== true) {
      res.status(401).json({ error: 'Verified Google email address is required.' });
      return;
    }

    const now = new Date().toISOString();
    let userRow = db.prepare(`SELECT * FROM users WHERE email = ?`).get(email) as UserRecord | undefined;

    if (!userRow) {
      const role: 'user' | 'admin' =
        !hasAnyAdmin() || email === 'msarhsig@gmail.com' ? 'admin' : 'user';
      if (role !== 'admin' && getBetaGovernanceConfig().betaInviteOnly && hasAnyAdmin()) {
        const inviteCheck = validateAndConsumeBetaInvite({ inviteCode: body.inviteCode, email });
        if (!inviteCheck.ok) {
          res.status(403).json({ error: inviteCheck.error || 'Beta invite code required.' });
          return;
        }
      }

      const id = crypto.randomUUID();
      const randomPasswordHash = await hashPassword(crypto.randomBytes(24).toString('hex'));
      const fullName = String(decoded.name || email.split('@')[0] || 'Zapp User').trim().slice(0, 100);

      db.prepare(`
        INSERT INTO users (id, email, password_hash, full_name, role, plan_tier, preferred_language, theme_preference, memory_enabled, status, created_at, last_login_at)
        VALUES (?, ?, ?, ?, ?, 'free', 'en', 'dark', 1, 'active', ?, ?)
      `).run(id, email, randomPasswordHash, fullName, role, now, now);

      userRow = db.prepare(`SELECT * FROM users WHERE id = ?`).get(id) as UserRecord;
    } else {
      if (userRow.status !== 'active') {
        res.status(403).json({ error: 'Your account has been suspended. Contact an administrator.' });
        return;
      }
      db.prepare(`UPDATE users SET last_login_at = ? WHERE id = ?`).run(now, userRow.id);
      userRow = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userRow.id) as UserRecord;
    }

    const { rawToken } = createSession(userRow.id);
    setSessionCookie(req, res, rawToken);
    const credits = getUserCreditSummary(userRow.id);

    res.json({ user: { ...sanitizeUser(userRow), plan_tier: credits.planId, credits }, sessionToken: rawToken });
  } catch (err) {
    logSystemError({ source: 'auth-firebase', message: sanitizeErrorMessage(err) });
    res.status(401).json({ error: 'Google authentication failed. Please try again.' });
  }
});

app.post('/api/auth/logout', (req, res) => {
  const token = extractRequestSessionToken(req);
  if (token) {
    try {
      const tokenHash = hashToken(token);
      db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(tokenHash);
    } catch {
      // ignore
    }
  }
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

app.patch('/api/auth/profile', requireAuth, (req: AuthenticatedRequest, res) => {
  const userId = req.user!.id;
  const body = req.body as {
    full_name?: string;
    preferred_language?: LanguageCode;
    theme_preference?: 'dark' | 'light';
    memory_enabled?: boolean;
  };

  const allowedLangs = new Set(['en', 'zu', 'xh', 'af', 'st', 'tn']);
  const fullName = body.full_name !== undefined ? String(body.full_name).trim().slice(0, 100) : req.user!.full_name;
  const lang = body.preferred_language && allowedLangs.has(body.preferred_language) ? body.preferred_language : req.user!.preferred_language;
  const theme = body.theme_preference === 'light' || body.theme_preference === 'dark' ? body.theme_preference : req.user!.theme_preference;
  const memoryEnabled = body.memory_enabled !== undefined ? (body.memory_enabled ? 1 : 0) : req.user!.memory_enabled ? 1 : 0;

  if (fullName.length < 2) {
    res.status(400).json({ error: 'Name must be at least 2 characters.' });
    return;
  }

  db.prepare(`
    UPDATE users SET full_name = ?, preferred_language = ?, theme_preference = ?, memory_enabled = ? WHERE id = ?
  `).run(fullName, lang, theme, memoryEnabled, userId);

  const updated = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId) as UserRecord;
  const credits = getUserCreditSummary(userId);
  res.json({ user: { ...sanitizeUser(updated), plan_tier: credits.planId, credits } });
});

app.post('/api/auth/change-password', requireAuth, async (req: AuthenticatedRequest, res) => {
  const userId = req.user!.id;
  const body = req.body as { currentPassword?: string; newPassword?: string };
  const currentPassword = String(body.currentPassword || '');
  const newPassword = String(body.newPassword || '');

  if (newPassword.length < 8 || newPassword.length > 128) {
    res.status(400).json({ error: 'New password must be 8-128 characters.' });
    return;
  }

  const row = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId) as UserRecord;
  const valid = await verifyPassword(currentPassword, row.password_hash);
  if (!valid) {
    res.status(401).json({ error: 'Current password is incorrect.' });
    return;
  }

  const newHash = await hashPassword(newPassword);
  db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(newHash, userId);
  db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(userId);
  const { rawToken } = createSession(userId);
  setSessionCookie(req, res, rawToken);
  res.json({ ok: true, sessionToken: rawToken });
});

app.post('/api/auth/request-reset', async (req, res) => {
  const ip = req.ip || 'unknown';
  if (!checkRateLimit(`reset:${ip}`, 10, 10 * 60 * 1000)) {
    res.status(429).json({ error: 'Too many reset requests. Please wait a few minutes.' });
    return;
  }
  const email = String((req.body as { email?: string }).email || '').trim().toLowerCase();
  if (!email || !email.includes('@')) {
    res.status(400).json({ error: 'Enter a valid email address.' });
    return;
  }

  const emailStatus = getEmailDeliveryStatus();
  const user = db.prepare(`SELECT id, full_name FROM users WHERE email = ?`).get(email) as
    | { id: string; full_name: string }
    | undefined;

  if (user) {
    const rawCode = crypto.randomBytes(16).toString('hex');
    const tokenHash = hashToken(rawCode);
    const now = new Date();
    const expires = new Date(now.getTime() + 15 * 60 * 1000);
    db.prepare(`
      INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(crypto.randomUUID(), user.id, tokenHash, expires.toISOString(), now.toISOString());

    if (emailStatus.configured) {
      const baseOrigin = resolveSafeOriginUrl(req);
      const resetUrl = `${baseOrigin}/?resetEmail=${encodeURIComponent(email)}&resetCode=${encodeURIComponent(rawCode)}`;
      try {
        await sendPasswordResetEmail({
          to: email,
          fullName: user.full_name,
          resetCode: rawCode,
          resetUrl,
        });
      } catch (err) {
        logSystemError({ source: 'email-reset', message: sanitizeErrorMessage(err) });
      }
    }
  }

  if (emailStatus.configured) {
    res.json({
      ok: true,
      emailDeliveryConfigured: true,
      message: 'If an account matches that email address, a password reset link and code have been sent to your inbox.',
    });
    return;
  }

  res.json({
    ok: true,
    emailDeliveryConfigured: false,
    message:
      'Reset request recorded. Outbound email delivery is not configured yet (set RESEND_API_KEY, POSTMARK_SERVER_TOKEN, or SMTP credentials in Secrets); contact your Zapp AI administrator for a one-time reset code.',
  });
});

app.post('/api/auth/complete-reset', async (req, res) => {
  const ip = req.ip || 'unknown';
  if (!checkRateLimit(`reset-complete:${ip}`, 15, 10 * 60 * 1000)) {
    res.status(429).json({ error: 'Too many reset attempts. Please wait a few minutes.' });
    return;
  }
  const body = req.body as { email?: string; resetCode?: string; newPassword?: string };
  const email = String(body.email || '').trim().toLowerCase();
  const resetCode = String(body.resetCode || '').trim();
  const newPassword = String(body.newPassword || '');

  if (!email || !resetCode || newPassword.length < 8) {
    res.status(400).json({ error: 'Valid email, reset code, and password (8+ chars) are required.' });
    return;
  }

  const user = db.prepare(`SELECT id FROM users WHERE email = ?`).get(email) as { id: string } | undefined;
  if (!user) {
    res.status(400).json({ error: 'Invalid or expired reset code.' });
    return;
  }

  const tokenHash = hashToken(resetCode);
  const tokenRow = db
    .prepare(`SELECT id FROM password_reset_tokens WHERE user_id = ? AND token_hash = ? AND used_at IS NULL AND expires_at > ?`)
    .get(user.id, tokenHash, new Date().toISOString()) as { id: string } | undefined;

  if (!tokenRow) {
    res.status(400).json({ error: 'Invalid or expired reset code.' });
    return;
  }

  const newHash = await hashPassword(newPassword);
  const now = new Date().toISOString();
  db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(newHash, user.id);
  db.prepare(`UPDATE password_reset_tokens SET used_at = ? WHERE id = ?`).run(now, tokenRow.id);
  db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(user.id);

  res.json({ ok: true });
});

// ==================== MODELS & TOOLS CATALOG ====================

app.get('/api/models/presets', requireAuth, (req: AuthenticatedRequest, res) => {
  const capabilities = getModelCapabilities();
  const anyTextAvailable = capabilities.some((c) => c.available);
  const anyVisionAvailable = capabilities.some((c) => c.available && c.supports_vision === 1);
  const anySearchAvailable = capabilities.some((c) => c.available && c.supports_search === 1);

  const userSummary = getUserCreditSummary(req.user!.id);
  const effectivePlan = getPlanById(req.user!.role === 'admin' ? 'pro' : userSummary.planId);

  const presets = getRoutingPresets().map((preset) => {
    const available =
      preset.preset_id === 'zapp-vision'
        ? anyVisionAvailable
        : preset.preset_id === 'zapp-research'
        ? anySearchAvailable || anyTextAvailable
        : anyTextAvailable;

    const planAllowed =
      req.user!.role === 'admin' || effectivePlan.allowed_presets.includes(preset.preset_id);

    return {
      preset_id: preset.preset_id,
      display_name: preset.display_name,
      description: preset.description,
      available,
      plan_allowed: planAllowed,
      enable_search: Boolean(preset.enable_search),
    };
  });

  const features = {
    webResearch: getSetting('feature_web_research', 'true') === 'true',
    memory: getSetting('feature_memory', 'true') === 'true',
    saIntelligence: getSetting('feature_sa_intelligence', 'true') === 'true',
  };

  res.json({ presets, features, tools: ZAPP_TOOLS });
});

// ==================== PROJECTS ROUTES ====================

app.get('/api/projects', requireAuth, (req: AuthenticatedRequest, res) => {
  const rows = db
    .prepare(`
      SELECT p.*,
        (SELECT COUNT(*) FROM conversations c WHERE c.project_id = p.id AND c.user_id = p.user_id) AS conversation_count,
        (SELECT COUNT(*) FROM documents d WHERE d.project_id = p.id AND d.user_id = p.user_id) AS document_count
      FROM projects p
      WHERE p.user_id = ?
      ORDER BY p.updated_at DESC
    `)
    .all(req.user!.id);
  res.json({ projects: rows });
});

app.post('/api/projects', requireAuth, (req: AuthenticatedRequest, res) => {
  const body = req.body as { name?: string; description?: string; instructions?: string; category?: string };
  const name = String(body.name || '').trim();
  if (name.length < 2 || name.length > 80) {
    res.status(400).json({ error: 'Project name must be 2-80 characters.' });
    return;
  }
  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  db.prepare(`
    INSERT INTO projects (id, user_id, name, description, instructions, category, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    req.user!.id,
    name,
    String(body.description || '').trim().slice(0, 400),
    String(body.instructions || '').trim().slice(0, 4000),
    String(body.category || 'General').trim().slice(0, 50),
    now,
    now
  );
  const project = db.prepare(`SELECT * FROM projects WHERE id = ? AND user_id = ?`).get(id, req.user!.id);
  res.status(201).json({ project });
});

app.patch('/api/projects/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const project = db
    .prepare(`SELECT * FROM projects WHERE id = ? AND user_id = ?`)
    .get(req.params.id, req.user!.id) as { id: string; name: string; description: string; instructions: string; category: string } | undefined;

  if (!project) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }

  const body = req.body as { name?: string; description?: string; instructions?: string; category?: string };
  const name = body.name !== undefined ? String(body.name).trim().slice(0, 80) : project.name;
  const description = body.description !== undefined ? String(body.description).trim().slice(0, 400) : project.description;
  const instructions = body.instructions !== undefined ? String(body.instructions).trim().slice(0, 4000) : project.instructions;
  const category = body.category !== undefined ? String(body.category).trim().slice(0, 50) : project.category;

  if (name.length < 2) {
    res.status(400).json({ error: 'Project name must be at least 2 characters.' });
    return;
  }

  db.prepare(`
    UPDATE projects SET name = ?, description = ?, instructions = ?, category = ?, updated_at = ? WHERE id = ? AND user_id = ?
  `).run(name, description, instructions, category, new Date().toISOString(), project.id, req.user!.id);

  const updated = db.prepare(`SELECT * FROM projects WHERE id = ? AND user_id = ?`).get(project.id, req.user!.id);
  res.json({ project: updated });
});

app.delete('/api/projects/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const result = db.prepare(`DELETE FROM projects WHERE id = ? AND user_id = ?`).run(req.params.id, req.user!.id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }
  res.json({ ok: true });
});

// ==================== CONVERSATIONS & MESSAGES ====================

app.get('/api/conversations', requireAuth, (req: AuthenticatedRequest, res) => {
  const search = String(req.query.q || '').trim().toLowerCase();
  const archived = req.query.archived === '1' ? 1 : 0;
  const projectId = req.query.projectId ? String(req.query.projectId) : null;

  let sql = `SELECT * FROM conversations WHERE user_id = ? AND is_archived = ?`;
  const params: Array<string | number> = [req.user!.id, archived];

  if (projectId) {
    sql += ` AND project_id = ?`;
    params.push(projectId);
  }
  if (search) {
    sql += ` AND (LOWER(title) LIKE ? OR id IN (SELECT conversation_id FROM messages WHERE user_id = ? AND LOWER(content) LIKE ?))`;
    params.push(`%${search}%`, req.user!.id, `%${search}%`);
  }

  sql += ` ORDER BY is_pinned DESC, updated_at DESC LIMIT 100`;
  const rows = db.prepare(sql).all(...params);
  res.json({ conversations: rows });
});

app.post('/api/conversations', requireAuth, (req: AuthenticatedRequest, res) => {
  const body = req.body as {
    title?: string;
    preset?: PresetId;
    projectId?: string | null;
    toolId?: string | null;
    research_enabled?: boolean;
    workspaceId?: string | null;
    orchestrationMode?: OrchestrationMode;
  };
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const title = String(body.title || 'New conversation').trim().slice(0, 120) || 'New conversation';

  if (body.preset !== undefined && !ALLOWED_PRESETS.has(body.preset)) {
    res.status(400).json({ error: 'Invalid model preset.' });
    return;
  }
  const preset: PresetId = body.preset && ALLOWED_PRESETS.has(body.preset) ? body.preset : 'zapp-fast';
  const researchEnabled =
    body.research_enabled !== undefined ? (body.research_enabled ? 1 : 0) : preset === 'zapp-research' ? 1 : 0;

  let validProjectId: string | null = null;
  if (body.projectId) {
    const p = db.prepare(`SELECT id FROM projects WHERE id = ? AND user_id = ?`).get(body.projectId, req.user!.id);
    if (!p) {
      res.status(403).json({ error: 'Invalid project reference.' });
      return;
    }
    validProjectId = body.projectId;
  }

  let validToolId: string | null = null;
  if (body.toolId) {
    if (!ZAPP_TOOLS.some((t) => t.id === body.toolId)) {
      res.status(400).json({ error: 'Invalid tool reference.' });
      return;
    }
    validToolId = body.toolId;
  }

  const workspace = getWorkspaceByIdForUser(req.user!.id, body.workspaceId);
  const validModes = new Set<OrchestrationMode>(['auto', 'single', 'parallel', 'sequential', 'consensus']);
  const orchestrationMode: OrchestrationMode =
    body.orchestrationMode && validModes.has(body.orchestrationMode)
      ? body.orchestrationMode
      : workspace.defaultMode;

  db.prepare(`
    INSERT INTO conversations (id, user_id, project_id, workspace_id, orchestration_mode, title, preset, tool_id, research_enabled, is_pinned, is_archived, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)
  `).run(
    id,
    req.user!.id,
    validProjectId,
    workspace.id,
    orchestrationMode,
    title,
    preset,
    validToolId,
    researchEnabled,
    now,
    now
  );

  const conv = db.prepare(`SELECT * FROM conversations WHERE id = ? AND user_id = ?`).get(id, req.user!.id);
  res.status(201).json({ conversation: conv });
});

app.patch('/api/conversations/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const conv = db
    .prepare(`SELECT * FROM conversations WHERE id = ? AND user_id = ?`)
    .get(req.params.id, req.user!.id) as {
      id: string;
      title: string;
      is_pinned: number;
      is_archived: number;
      preset: string;
      project_id: string | null;
      workspace_id?: string | null;
      orchestration_mode?: string | null;
      research_enabled?: number;
    } | undefined;

  if (!conv) {
    res.status(404).json({ error: 'Conversation not found.' });
    return;
  }

  const body = req.body as {
    title?: string;
    is_pinned?: boolean;
    is_archived?: boolean;
    preset?: PresetId;
    project_id?: string | null;
    workspace_id?: string | null;
    orchestration_mode?: OrchestrationMode;
    research_enabled?: boolean;
  };

  if (body.preset !== undefined && !ALLOWED_PRESETS.has(body.preset)) {
    res.status(400).json({ error: 'Invalid model preset.' });
    return;
  }

  const title = body.title !== undefined ? String(body.title).trim().slice(0, 120) || conv.title : conv.title;
  const isPinned = body.is_pinned !== undefined ? (body.is_pinned ? 1 : 0) : conv.is_pinned;
  const isArchived = body.is_archived !== undefined ? (body.is_archived ? 1 : 0) : conv.is_archived;
  const preset = body.preset || conv.preset;
  const researchEnabled =
    body.research_enabled !== undefined ? (body.research_enabled ? 1 : 0) : Number(conv.research_enabled || 0);
  let projectId = conv.project_id;
  if (body.project_id !== undefined) {
    if (body.project_id === null || body.project_id === '') {
      projectId = null;
    } else {
      const ownsProject = db
        .prepare(`SELECT id FROM projects WHERE id = ? AND user_id = ?`)
        .get(body.project_id, req.user!.id);
      if (!ownsProject) {
        res.status(403).json({ error: 'Invalid project reference.' });
        return;
      }
      projectId = body.project_id;
    }
  }

  let workspaceId = conv.workspace_id || 'ws-general-intelligence';
  if (body.workspace_id !== undefined) {
    workspaceId = getWorkspaceByIdForUser(req.user!.id, body.workspace_id).id;
  }
  const validModes = new Set<OrchestrationMode>(['auto', 'single', 'parallel', 'sequential', 'consensus']);
  const orchestrationMode =
    body.orchestration_mode !== undefined && validModes.has(body.orchestration_mode)
      ? body.orchestration_mode
      : conv.orchestration_mode || 'auto';

  db.prepare(`
    UPDATE conversations SET title = ?, is_pinned = ?, is_archived = ?, preset = ?, project_id = ?, workspace_id = ?, orchestration_mode = ?, research_enabled = ?, updated_at = ?
    WHERE id = ? AND user_id = ?
  `).run(
    title,
    isPinned,
    isArchived,
    preset,
    projectId,
    workspaceId,
    orchestrationMode,
    researchEnabled,
    new Date().toISOString(),
    conv.id,
    req.user!.id
  );

  const updated = db.prepare(`SELECT * FROM conversations WHERE id = ? AND user_id = ?`).get(conv.id, req.user!.id);
  res.json({ conversation: updated });
});

app.delete('/api/conversations/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const result = db.prepare(`DELETE FROM conversations WHERE id = ? AND user_id = ?`).run(req.params.id, req.user!.id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Conversation not found.' });
    return;
  }
  res.json({ ok: true });
});

app.get('/api/conversations/:id/messages', requireAuth, (req: AuthenticatedRequest, res) => {
  const conv = db.prepare(`SELECT id FROM conversations WHERE id = ? AND user_id = ?`).get(req.params.id, req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found.' });
    return;
  }
  const rows = db
    .prepare(
      `SELECT id, conversation_id, role, content, knowledge_mode, compliance_triggers_json, citations_json, attachments_json, orchestration_run_id, response_ui_json, feedback, latency_ms, created_at FROM messages WHERE conversation_id = ? AND user_id = ? ORDER BY created_at ASC`
    )
    .all(req.params.id, req.user!.id) as Array<Record<string, unknown>>;

  const messages = rows.map((m) => {
    let responseUi: unknown = null;
    if (m.response_ui_json) {
      try {
        responseUi = JSON.parse(String(m.response_ui_json));
      } catch {
        responseUi = null;
      }
    }
    return {
      ...m,
      knowledge_mode: m.knowledge_mode === 'live_data' ? 'live_data' : 'baseline_knowledge',
      compliance_triggers: m.compliance_triggers_json ? JSON.parse(String(m.compliance_triggers_json)) : [],
      citations: m.citations_json ? JSON.parse(String(m.citations_json)) : [],
      attachments: m.attachments_json ? JSON.parse(String(m.attachments_json)) : [],
      orchestration_run: m.orchestration_run_id
        ? getOrchestrationRunSnapshot(req.user!.id, String(m.orchestration_run_id))
        : null,
      response_ui: responseUi,
    };
  });
  res.json({ messages });
});

app.post('/api/messages/:id/feedback', requireAuth, (req: AuthenticatedRequest, res) => {
  const feedbackVal = Number((req.body as { feedback?: number }).feedback);
  if (![-1, 0, 1].includes(feedbackVal)) {
    res.status(400).json({ error: 'Invalid feedback value.' });
    return;
  }
  const result = db
    .prepare(`UPDATE messages SET feedback = ? WHERE id = ? AND user_id = ?`)
    .run(feedbackVal, req.params.id, req.user!.id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Message not found.' });
    return;
  }
  res.json({ ok: true });
});

// ==================== PROJECT TRACKER CHECKLIST & CUSTOM EXPORTS ====================

app.get('/api/tasks', requireAuth, (req: AuthenticatedRequest, res) => {
  const projectId = req.query.projectId ? String(req.query.projectId) : null;
  const conversationId = req.query.conversationId ? String(req.query.conversationId) : null;
  const rawStatus = req.query.status ? String(req.query.status) : 'all';
  const status =
    rawStatus === 'open' || rawStatus === 'in_progress' || rawStatus === 'done'
      ? (rawStatus as TaskStatus)
      : 'all';

  const tasks = listTasks({
    userId: req.user!.id,
    projectId,
    conversationId,
    status,
  });
  res.json({ tasks });
});

app.post('/api/tasks', requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    const body = req.body as {
      title?: string;
      projectId?: string | null;
      conversationId?: string | null;
      owner_label?: string | null;
      due_date?: string | null;
      status?: TaskStatus;
    };
    const task = createTask({
      userId: req.user!.id,
      projectId: body.projectId || null,
      conversationId: body.conversationId || null,
      title: String(body.title || ''),
      ownerLabel: body.owner_label ?? null,
      dueDate: body.due_date ?? null,
      status: body.status,
    });
    res.status(201).json({ task });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create task.' });
  }
});

app.patch('/api/tasks/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    const body = req.body as {
      title?: string;
      status?: TaskStatus;
      owner_label?: string | null;
      due_date?: string | null;
      sort_order?: number;
    };
    const task = updateTask(req.user!.id, req.params.id, body);
    res.json({ task });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to update task.';
    res.status(msg === 'Task not found.' ? 404 : 400).json({ error: msg });
  }
});

app.post('/api/tasks/reorder', requireAuth, (req: AuthenticatedRequest, res) => {
  const orderedIds = Array.isArray((req.body as { orderedIds?: unknown }).orderedIds)
    ? ((req.body as { orderedIds: string[] }).orderedIds)
    : [];
  reorderTasks(req.user!.id, orderedIds);
  res.json({ ok: true });
});

app.delete('/api/tasks/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const removed = deleteTask(req.user!.id, req.params.id);
  if (!removed) {
    res.status(404).json({ error: 'Task not found.' });
    return;
  }
  res.json({ ok: true });
});

app.post('/api/tracker/handoff', requireAuth, (req: AuthenticatedRequest, res) => {
  const body = req.body as { projectId?: string | null; conversationId?: string | null; title?: string };
  let scopeTitle = body.title?.trim() || '';
  if (!scopeTitle && body.projectId) {
    const p = db
      .prepare(`SELECT name FROM projects WHERE id = ? AND user_id = ?`)
      .get(body.projectId, req.user!.id) as { name: string } | undefined;
    if (p) scopeTitle = `${p.name} — Session Handoff`;
  }
  if (!scopeTitle && body.conversationId) {
    const c = db
      .prepare(`SELECT title FROM conversations WHERE id = ? AND user_id = ?`)
      .get(body.conversationId, req.user!.id) as { title: string } | undefined;
    if (c) scopeTitle = `${c.title} — Session Handoff`;
  }

  const handoff = buildHandoffSummary({
    userId: req.user!.id,
    projectId: body.projectId || null,
    conversationId: body.conversationId || null,
    title: scopeTitle || undefined,
  });
  res.json({ handoff });
});

app.post('/api/export', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const body = req.body as {
      format?: string;
      sourceType?: string;
      messageId?: string;
      conversationId?: string;
      projectId?: string;
      title?: string;
    };

    const format = String(body.format || '').toLowerCase() as ExportFormat;
    if (format !== 'csv' && format !== 'pdf' && format !== 'json') {
      res.status(400).json({ error: 'Invalid export format. Choose CSV, PDF, or JSON.' });
      return;
    }

    const sourceType: 'message' | 'handoff' | 'tracker' =
      body.sourceType === 'handoff' || body.sourceType === 'tracker' ? body.sourceType : 'message';

    let title = String(body.title || '').trim().slice(0, 120);
    let conversationTitle: string | null = null;
    let projectTitle: string | null = null;
    let markdownContent = '';
    let knowledgeMode: KnowledgeMode = 'baseline_knowledge';
    let citations: Citation[] = [];
    let complianceReminders: ComplianceReminder[] = [];
    let createdAt = new Date().toISOString();

    if (sourceType === 'message') {
      if (!body.messageId) {
        res.status(400).json({ error: 'A valid messageId is required to export a response.' });
        return;
      }
      const msgRow = db
        .prepare(
          `SELECT m.*, c.title AS conv_title, c.project_id
           FROM messages m
           JOIN conversations c ON c.id = m.conversation_id
           WHERE m.id = ? AND m.user_id = ?`
        )
        .get(body.messageId, req.user!.id) as
        | {
            id: string;
            content: string;
            knowledge_mode?: string;
            compliance_triggers_json?: string | null;
            citations_json?: string | null;
            created_at: string;
            conv_title?: string;
            project_id?: string | null;
          }
        | undefined;

      if (!msgRow) {
        res.status(404).json({ error: 'Message not found or access denied.' });
        return;
      }

      markdownContent = msgRow.content || '';
      if (!markdownContent.trim()) {
        res.status(400).json({ error: 'Cannot export an empty response.' });
        return;
      }
      knowledgeMode = msgRow.knowledge_mode === 'live_data' ? 'live_data' : 'baseline_knowledge';
      citations = msgRow.citations_json ? (JSON.parse(msgRow.citations_json) as Citation[]) : [];
      complianceReminders = msgRow.compliance_triggers_json
        ? (JSON.parse(msgRow.compliance_triggers_json) as ComplianceReminder[])
        : [];
      createdAt = msgRow.created_at;
      conversationTitle = msgRow.conv_title || null;

      if (msgRow.project_id) {
        const p = db
          .prepare(`SELECT name FROM projects WHERE id = ? AND user_id = ?`)
          .get(msgRow.project_id, req.user!.id) as { name: string } | undefined;
        if (p) projectTitle = p.name;
      }

      if (!title) {
        title = conversationTitle ? `Zapp AI — ${conversationTitle}` : 'Zapp AI Response Export';
      }

      const artifact = await generateExportArtifact({
        format,
        sourceType: 'message',
        title,
        conversationTitle,
        projectTitle,
        markdownContent,
        knowledgeMode,
        citations,
        complianceReminders,
        createdAt,
      });

      const safeDateSlug = formatSaDate(createdAt).replace(/\//g, '-');
      const filename = `zapp-ai-export-${safeDateSlug}.${artifact.extension}`;
      res.setHeader('Content-Type', artifact.contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(artifact.buffer);
      return;
    }

    // Tracker or Handoff export
    const tasks = listTasks({
      userId: req.user!.id,
      projectId: body.projectId || null,
      conversationId: body.conversationId || null,
    });

    if (body.projectId) {
      const p = db
        .prepare(`SELECT name FROM projects WHERE id = ? AND user_id = ?`)
        .get(body.projectId, req.user!.id) as { name: string } | undefined;
      if (p) projectTitle = p.name;
    }
    if (body.conversationId) {
      const c = db
        .prepare(`SELECT title FROM conversations WHERE id = ? AND user_id = ?`)
        .get(body.conversationId, req.user!.id) as { title: string } | undefined;
      if (c) conversationTitle = c.title;
    }

    const handoff = buildHandoffSummary({
      userId: req.user!.id,
      projectId: body.projectId || null,
      conversationId: body.conversationId || null,
      title:
        title ||
        (projectTitle
          ? `${projectTitle} — Session Handoff`
          : conversationTitle
          ? `${conversationTitle} — Session Handoff`
          : 'Zapp AI Project Handoff'),
    });

    const artifact = await generateExportArtifact({
      format,
      sourceType,
      title: handoff.title,
      conversationTitle,
      projectTitle,
      markdownContent: handoff.markdownSummary,
      knowledgeMode: 'baseline_knowledge',
      tasks,
      handoff,
      createdAt: handoff.generatedAt,
    });

    const safeDateSlug = formatSaDate(handoff.generatedAt).replace(/\//g, '-');
    const filename = `zapp-ai-${sourceType}-${safeDateSlug}.${artifact.extension}`;
    res.setHeader('Content-Type', artifact.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(artifact.buffer);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to generate export.' });
  }
});

// ==================== DOCUMENTS & MEMORY ====================

app.get('/api/documents', requireAuth, (req: AuthenticatedRequest, res) => {
  const projectId = req.query.projectId ? String(req.query.projectId) : null;
  let sql = `SELECT id, project_id, conversation_id, filename, mime_type, size_bytes, summary, created_at FROM documents WHERE user_id = ?`;
  const params: string[] = [req.user!.id];
  if (projectId) {
    sql += ` AND project_id = ?`;
    params.push(projectId);
  }
  sql += ` ORDER BY created_at DESC LIMIT 100`;
  const documents = db.prepare(sql).all(...params);
  res.json({ documents });
});

app.post('/api/documents/upload', requireAuth, upload.single('file'), async (req: AuthenticatedRequest, res) => {
  try {
    if (!checkRateLimit(`upload:${req.user!.id}`, 20, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Upload rate limit reached. Please wait a moment.' });
      return;
    }
    if (!req.file) {
      res.status(400).json({ error: 'No file provided.' });
      return;
    }

    const maxBytes = getMaxUploadBytes();
    if (req.file.size > maxBytes) {
      res.status(413).json({ error: `File exceeds limit of ${Math.round(maxBytes / (1024 * 1024))} MB.` });
      return;
    }

    const projectId = req.body.projectId ? String(req.body.projectId) : null;
    const conversationId = req.body.conversationId ? String(req.body.conversationId) : null;

    if (projectId) {
      const ownsProject = db.prepare(`SELECT id FROM projects WHERE id = ? AND user_id = ?`).get(projectId, req.user!.id);
      if (!ownsProject) {
        res.status(403).json({ error: 'Invalid project reference.' });
        return;
      }
    }

    const doc = await processAndStoreDocument({
      userId: req.user!.id,
      projectId,
      conversationId,
      originalName: req.file.originalname,
      mimeType: req.file.mimetype,
      buffer: req.file.buffer,
    });

    res.status(201).json({ document: doc });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Upload failed';
    res.status(400).json({ error: msg });
  }
});

app.delete('/api/documents/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const doc = db
    .prepare(`SELECT id, storage_path FROM documents WHERE id = ? AND user_id = ?`)
    .get(req.params.id, req.user!.id) as { id: string; storage_path: string | null } | undefined;

  if (!doc) {
    res.status(404).json({ error: 'Document not found.' });
    return;
  }

  deleteStoredDocumentFile(req.user!.id, doc.storage_path);
  db.prepare(`DELETE FROM documents WHERE id = ? AND user_id = ?`).run(doc.id, req.user!.id);
  res.json({ ok: true });
});

app.get('/api/memories', requireAuth, (req: AuthenticatedRequest, res) => {
  const memories = db
    .prepare(`SELECT * FROM user_memories WHERE user_id = ? ORDER BY COALESCE(last_seen_at, created_at) DESC, created_at DESC LIMIT 120`)
    .all(req.user!.id);
  const personaProfile = getUserPersonaProfile(req.user!.id);
  res.json({ memories, personaProfile });
});

app.get('/api/memories/profile', requireAuth, (req: AuthenticatedRequest, res) => {
  const personaProfile = getUserPersonaProfile(req.user!.id);
  const memories = db
    .prepare(`SELECT * FROM user_memories WHERE user_id = ? ORDER BY COALESCE(mention_count, 1) DESC, COALESCE(last_seen_at, created_at) DESC LIMIT 120`)
    .all(req.user!.id);
  res.json({ personaProfile, memories });
});

app.post('/api/memories/reset-persona', requireAuth, (req: AuthenticatedRequest, res) => {
  const personaProfile = resetUserPersonaProfile(req.user!.id);
  res.json({ ok: true, personaProfile });
});

app.post('/api/memories', requireAuth, (req: AuthenticatedRequest, res) => {
  const body = req.body as { content?: string; category?: string; sourceConversationId?: string | null };
  const content = String(body.content || '').trim();
  if (content.length < 3 || content.length > 500) {
    res.status(400).json({ error: 'Memory note must be 3-500 characters.' });
    return;
  }
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO user_memories (id, user_id, category, content, source_conversation_id, mention_count, confidence, last_seen_at, updated_at, created_at)
    VALUES (?, ?, ?, ?, ?, 1, 0.9, ?, ?, ?)
  `).run(id, req.user!.id, String(body.category || 'preference').slice(0, 40), content, body.sourceConversationId || null, now, now, now);
  const memory = db.prepare(`SELECT * FROM user_memories WHERE id = ? AND user_id = ?`).get(id, req.user!.id);
  res.status(201).json({ memory });
});

app.patch('/api/memories/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const body = req.body as { content?: string; category?: string };
  const content = String(body.content || '').trim();
  if (content.length < 3 || content.length > 500) {
    res.status(400).json({ error: 'Memory note must be 3-500 characters.' });
    return;
  }
  const existing = db
    .prepare(`SELECT * FROM user_memories WHERE id = ? AND user_id = ?`)
    .get(req.params.id, req.user!.id) as { category: string } | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Memory item not found.' });
    return;
  }
  const now = new Date().toISOString();
  const nextCat = body.category ? String(body.category).trim().slice(0, 40) : existing.category;
  db.prepare(`UPDATE user_memories SET content = ?, category = ?, updated_at = ? WHERE id = ? AND user_id = ?`).run(
    content,
    nextCat || existing.category,
    now,
    req.params.id,
    req.user!.id
  );
  const memory = db.prepare(`SELECT * FROM user_memories WHERE id = ? AND user_id = ?`).get(req.params.id, req.user!.id);
  res.json({ memory });
});

app.delete('/api/memories/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const result = db.prepare(`DELETE FROM user_memories WHERE id = ? AND user_id = ?`).run(req.params.id, req.user!.id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Memory item not found.' });
    return;
  }
  res.json({ ok: true });
});

// ==================== SUBSCRIPTIONS, CREDITS & PAYMENTS ====================

app.get('/api/billing/plans', requireAuth, (_req: AuthenticatedRequest, res) => {
  const plans = getAllPlans(true);
  res.json({ plans });
});

app.get('/api/billing/overview', requireAuth, (req: AuthenticatedRequest, res) => {
  const overview = getUserBillingOverview(req.user!.id);
  const gw = getPaymentGatewayStatus();
  res.json({
    ...overview,
    gateway: {
      activeProvider: gw.activeProvider,
      configured: gw.configured,
    },
  });
});

app.post('/api/billing/subscription/select', requireAuth, async (req: AuthenticatedRequest, res) => {
  const user = req.user!;
  const body = req.body as { planId?: string };
  const targetPlanId = normalizePlanTier(body.planId);

  if (!['free', 'starter', 'plus', 'pro'].includes(String(body.planId || '').toLowerCase())) {
    res.status(400).json({ error: 'Invalid subscription plan.' });
    return;
  }

  const currentSummary = getUserCreditSummary(user.id);
  if (targetPlanId === 'free') {
    if (currentSummary.planId === 'free') {
      res.json({ ok: true, mode: 'unchanged', summary: currentSummary });
      return;
    }
    const updatedSummary = scheduleSubscriptionCancellation(user.id, true);
    await syncPaystackSubscriptionCancellation(user.id, true);
    res.json({
      ok: true,
      mode: 'scheduled_downgrade',
      message: 'Your subscription will downgrade to Free at the end of your current billing period.',
      summary: updatedSummary,
    });
    return;
  }

  if (currentSummary.planId === targetPlanId && currentSummary.subscriptionStatus === 'active' && !currentSummary.cancelAtPeriodEnd) {
    res.json({ ok: true, mode: 'unchanged', summary: currentSummary });
    return;
  }

  const originUrl = resolveSafeOriginUrl(req);

  try {
    const checkout = await initiateSubscriptionCheckout({
      user: { id: user.id, email: user.email, full_name: user.full_name },
      planId: targetPlanId,
      originUrl,
    });
    res.json({ ok: true, mode: 'checkout', checkout });
  } catch (err) {
    if (err instanceof PaymentGatewayNotConfiguredError) {
      res.status(503).json({
        error: err.message,
        code: 'GATEWAY_NOT_CONFIGURED',
        provider: err.provider,
        missingEnvVars: err.missingEnvVars,
      });
      return;
    }
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to start subscription checkout.' });
  }
});

app.post('/api/billing/subscription/cancel', requireAuth, async (req: AuthenticatedRequest, res) => {
  const summary = scheduleSubscriptionCancellation(req.user!.id, true);
  await syncPaystackSubscriptionCancellation(req.user!.id, true);
  res.json({ ok: true, summary });
});

app.post('/api/billing/subscription/reactivate', requireAuth, async (req: AuthenticatedRequest, res) => {
  const summary = scheduleSubscriptionCancellation(req.user!.id, false);
  await syncPaystackSubscriptionCancellation(req.user!.id, false);
  res.json({ ok: true, summary });
});

app.post('/api/billing/topups/checkout', requireAuth, async (req: AuthenticatedRequest, res) => {
  const user = req.user!;
  const packageId = String((req.body as { packageId?: string }).packageId || '').trim();
  if (!packageId) {
    res.status(400).json({ error: 'Top-up package ID is required.' });
    return;
  }

  const originUrl = resolveSafeOriginUrl(req);

  try {
    const checkout = await initiateTopupCheckout({
      user: { id: user.id, email: user.email, full_name: user.full_name },
      packageId,
      originUrl,
    });
    res.json({ ok: true, checkout });
  } catch (err) {
    if (err instanceof PaymentGatewayNotConfiguredError) {
      res.status(503).json({
        error: err.message,
        code: 'GATEWAY_NOT_CONFIGURED',
        provider: err.provider,
        missingEnvVars: err.missingEnvVars,
      });
      return;
    }
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to start top-up checkout.' });
  }
});

app.post('/api/billing/paystack/verify', requireAuth, async (req: AuthenticatedRequest, res) => {
  const reference = String((req.body as { reference?: string }).reference || '').trim();
  if (!reference) {
    res.status(400).json({ error: 'Paystack payment reference is required.' });
    return;
  }

  try {
    const result = await verifyPaystackPayment(req.user!.id, reference);
    res.json(result);
  } catch (err) {
    if (err instanceof PaymentGatewayNotConfiguredError) {
      res.status(503).json({
        error: err.message,
        code: 'GATEWAY_NOT_CONFIGURED',
        provider: err.provider,
        missingEnvVars: err.missingEnvVars,
      });
      return;
    }
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to verify Paystack payment.' });
  }
});

// ==================== STREAMING AI CHAT ====================

app.post('/api/chat/stream', requireAuth, async (req: AuthenticatedRequest, res) => {
  const user = req.user!;
  if (!checkRateLimit(`chat:${user.id}`, 30, 60 * 1000)) {
    res.status(429).json({ error: 'Rate limit reached (30 messages per minute). Please wait briefly.' });
    return;
  }
  const body = (req.body || {}) as {
    conversationId?: string;
    message?: string;
    preset?: PresetId;
    preferredProvider?: ProviderId;
    projectId?: string | null;
    toolId?: string | null;
    attachmentIds?: string[];
    webResearch?: boolean;
    regenerate?: boolean;
  };

  try {
    const googleWorkspaceToken = req.header('x-google-workspace-token')?.trim() || undefined;
    await executeStreamingChatTurn(
      {
        user,
        conversationId: body.conversationId,
        message: body.message,
        preset: body.preset,
        preferredProvider: body.preferredProvider,
        projectId: body.projectId,
        toolId: body.toolId,
        attachmentIds: body.attachmentIds,
        webResearch: body.webResearch,
        regenerate: body.regenerate,
        googleWorkspaceToken,
      },
      res,
      { enableVoiceAudio: false }
    );
  } catch (err) {
    if (!res.headersSent) {
      if (err instanceof ChatRequestError) {
        res.status(err.statusCode).json({
          error: err.message,
          ...(err.code ? { code: err.code } : {}),
          ...(err.extra || {}),
        });
        return;
      }
      res.status(500).json({ error: 'Unable to start AI response stream.' });
    }
  }
});

// ==================== ADMIN WORKSPACE ROUTES ====================

app.get('/api/admin/overview', requireAdmin, (_req, res) => {
  const usersCount = (db.prepare(`SELECT COUNT(*) as c FROM users`).get() as { c: number }).c;
  const activeConversations = (db.prepare(`SELECT COUNT(*) as c FROM conversations`).get() as { c: number }).c;
  const usageStats = db
    .prepare(`
      SELECT
        COUNT(*) as total_requests,
        COALESCE(SUM(prompt_tokens + completion_tokens), 0) as total_tokens,
        COALESCE(SUM(estimated_cost_usd), 0) as total_cost_usd,
        COALESCE(AVG(latency_ms), 0) as avg_latency_ms
      FROM usage_logs
    `)
    .get();

  const rawProviders = getProviderCatalog();
  const openRouterReady = rawProviders.some((p) => p.id === 'openrouter' && p.configured && p.is_enabled);
  const providers = rawProviders.map((p) => ({
    ...p,
    ...getProviderDiagnostics(p, openRouterReady),
  }));
  const providerHealth = getAllProviderHealth(providers);
  const capabilities = getModelCapabilities();
  const routing = getRoutingPresets();
  const settingsRows = db.prepare(`SELECT key, value FROM system_settings`).all() as Array<{ key: string; value: string }>;
  const settings = Object.fromEntries(settingsRows.filter((r) => ALLOWED_SETTING_KEYS.has(r.key)).map((r) => [r.key, r.value]));
  const recentUsage = db
    .prepare(`
      SELECT u.email, l.*
      FROM usage_logs l
      LEFT JOIN users u ON u.id = l.user_id
      ORDER BY l.created_at DESC LIMIT 25
    `)
    .all();
  const errorLogs = db
    .prepare(`
      SELECT u.email, e.*
      FROM error_logs e
      LEFT JOIN users u ON u.id = e.user_id
      ORDER BY e.created_at DESC LIMIT 25
    `)
    .all();
  const routingEvents = db
    .prepare(`
      SELECT u.email, r.*
      FROM routing_events r
      LEFT JOIN users u ON u.id = r.user_id
      ORDER BY r.created_at DESC LIMIT 30
    `)
    .all();
  const routingSummary = db
    .prepare(`
      SELECT
        selected_provider_id AS provider_id,
        selected_model_id AS model_id,
        COUNT(*) AS requests,
        SUM(CASE WHEN was_fallback = 1 THEN 1 ELSE 0 END) AS fallbacks,
        SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS errors,
        COALESCE(SUM(actual_cost_usd), 0) AS total_cost_usd,
        COALESCE(AVG(latency_ms), 0) AS avg_latency_ms
      FROM routing_events
      GROUP BY selected_provider_id, selected_model_id
      ORDER BY requests DESC
    `)
    .all();

  res.json({
    metrics: {
      usersCount,
      activeConversations,
      ...(usageStats as Record<string, number>),
    },
    providers,
    providerHealth,
    capabilities,
    routing,
    routingEvents,
    routingSummary,
    settings,
    recentUsage,
    errorLogs,
    emailDelivery: getEmailDeliveryStatus(),
  });
});

app.patch('/api/admin/capabilities/:id', requireAdmin, (req, res) => {
  const capId = String(req.params.id);
  const existing = db.prepare(`SELECT * FROM model_capabilities WHERE id = ?`).get(capId) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Model capability entry not found.' });
    return;
  }

  const body = req.body as {
    is_enabled?: boolean;
    coding_score?: number;
    reasoning_score?: number;
    speed_tier?: string;
    cost_tier?: string;
    input_cost_per_1m_usd?: number;
    output_cost_per_1m_usd?: number;
    context_window?: number;
  };

  const isEnabled = body.is_enabled !== undefined ? (body.is_enabled ? 1 : 0) : Number(existing.is_enabled);
  const codingScore = body.coding_score !== undefined ? Math.max(1, Math.min(100, Number(body.coding_score))) : Number(existing.coding_score);
  const reasoningScore = body.reasoning_score !== undefined ? Math.max(1, Math.min(100, Number(body.reasoning_score))) : Number(existing.reasoning_score);
  const speedTier = body.speed_tier && ['fast', 'balanced', 'deliberate'].includes(body.speed_tier) ? body.speed_tier : String(existing.speed_tier);
  const costTier = body.cost_tier && ['economy', 'standard', 'premium'].includes(body.cost_tier) ? body.cost_tier : String(existing.cost_tier);
  const inputCost = body.input_cost_per_1m_usd !== undefined ? Math.max(0, Number(body.input_cost_per_1m_usd)) : Number(existing.input_cost_per_1m_usd);
  const outputCost = body.output_cost_per_1m_usd !== undefined ? Math.max(0, Number(body.output_cost_per_1m_usd)) : Number(existing.output_cost_per_1m_usd);
  const contextWindow = body.context_window !== undefined ? Math.max(4096, Number(body.context_window)) : Number(existing.context_window);

  db.prepare(`
    UPDATE model_capabilities
    SET is_enabled = ?, coding_score = ?, reasoning_score = ?, speed_tier = ?, cost_tier = ?,
        input_cost_per_1m_usd = ?, output_cost_per_1m_usd = ?, context_window = ?, updated_at = ?
    WHERE id = ?
  `).run(isEnabled, codingScore, reasoningScore, speedTier, costTier, inputCost, outputCost, contextWindow, new Date().toISOString(), capId);

  res.json({ ok: true });
});

app.post('/api/admin/health/reset/:providerId', requireAdmin, (req, res) => {
  const providerId = String(req.params.providerId) as ProviderId;
  const existing = db.prepare(`SELECT id FROM ai_providers WHERE id = ?`).get(providerId);
  if (!existing) {
    res.status(404).json({ error: 'Provider not found.' });
    return;
  }
  resetProviderHealth(providerId);
  res.json({ ok: true });
});

app.post('/api/workspace/hydrate', requireAuth, (req: AuthenticatedRequest, res) => {
  const userId = req.user!.id;
  const body = req.body as {
    projects?: Array<{ id: string; name: string; description?: string; instructions?: string; category?: string; created_at?: string; updated_at?: string }>;
    conversations?: Array<{ id: string; project_id?: string | null; title: string; preset?: string; tool_id?: string | null; is_pinned?: boolean | number; is_archived?: boolean | number; created_at?: string; updated_at?: string }>;
    memories?: Array<{ id: string; category?: string; content: string; created_at?: string }>;
    messages?: Array<{ id: string; conversation_id: string; role: string; content: string; model_used?: string | null; provider_used?: string | null; created_at?: string }>;
  };

  const insertProject = db.prepare(`
    INSERT OR IGNORE INTO projects (id, user_id, name, description, instructions, category, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const p of Array.isArray(body.projects) ? body.projects.slice(0, 50) : []) {
    if (!p?.id || !p?.name) continue;
    const now = new Date().toISOString();
    insertProject.run(
      String(p.id).slice(0, 128),
      userId,
      String(p.name).trim().slice(0, 80) || 'Project',
      String(p.description || '').slice(0, 400),
      String(p.instructions || '').slice(0, 4000),
      String(p.category || 'General').slice(0, 50),
      p.created_at || now,
      p.updated_at || now
    );
  }

  const insertConv = db.prepare(`
    INSERT OR IGNORE INTO conversations (id, user_id, project_id, title, preset, tool_id, is_pinned, is_archived, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const c of Array.isArray(body.conversations) ? body.conversations.slice(0, 100) : []) {
    if (!c?.id || !c?.title) continue;
    const now = new Date().toISOString();
    let projectId: string | null = null;
    if (c.project_id) {
      const ownsProject = db.prepare(`SELECT id FROM projects WHERE id = ? AND user_id = ?`).get(c.project_id, userId);
      if (ownsProject) projectId = c.project_id;
    }
    const preset: PresetId = ALLOWED_PRESETS.has(c.preset as PresetId) ? (c.preset as PresetId) : 'zapp-fast';
    const toolId = c.tool_id && ZAPP_TOOLS.some((t) => t.id === c.tool_id) ? c.tool_id : null;
    insertConv.run(
      String(c.id).slice(0, 128),
      userId,
      projectId,
      String(c.title).trim().slice(0, 120) || 'Conversation',
      preset,
      toolId,
      c.is_pinned ? 1 : 0,
      c.is_archived ? 1 : 0,
      c.created_at || now,
      c.updated_at || now
    );
  }

  const insertMem = db.prepare(`
    INSERT OR IGNORE INTO user_memories (id, user_id, category, content, source_conversation_id, mention_count, confidence, last_seen_at, updated_at, created_at)
    VALUES (?, ?, ?, ?, NULL, 1, 0.85, ?, ?, ?)
  `);
  for (const m of Array.isArray(body.memories) ? body.memories.slice(0, 100) : []) {
    if (!m?.id || !m?.content) continue;
    const cleanContent = String(m.content).trim().slice(0, 500);
    if (cleanContent.length < 3) continue;
    const createdAt = m.created_at || new Date().toISOString();
    insertMem.run(
      String(m.id).slice(0, 128),
      userId,
      String(m.category || 'preference').trim().slice(0, 40) || 'preference',
      cleanContent,
      createdAt,
      createdAt,
      createdAt
    );
  }

  const insertMsg = db.prepare(`
    INSERT OR IGNORE INTO messages (id, conversation_id, user_id, role, content, model_used, provider_used, created_at)
    VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)
  `);
  for (const msg of Array.isArray(body.messages) ? body.messages.slice(0, 200) : []) {
    if (!msg?.id || !msg?.conversation_id || !msg?.content) continue;
    const ownsConv = db.prepare(`SELECT id FROM conversations WHERE id = ? AND user_id = ?`).get(msg.conversation_id, userId);
    if (!ownsConv) continue;
    insertMsg.run(
      String(msg.id).slice(0, 128),
      msg.conversation_id,
      userId,
      msg.role === 'assistant' ? 'assistant' : 'user',
      String(msg.content).slice(0, 60000),
      msg.created_at || new Date().toISOString()
    );
  }

  res.json({ ok: true });
});

app.get('/api/admin/users', requireAdmin, (_req, res) => {
  const users = db
    .prepare(`
      SELECT
        u.id, u.email, u.full_name, u.role, u.plan_tier, u.preferred_language, u.status, u.created_at, u.last_login_at,
        COALESCE(s.status, 'active') AS subscription_status,
        COALESCE(w.monthly_credits_allocated, 100) AS monthly_credits_allocated,
        COALESCE(w.monthly_credits_remaining, 100) AS monthly_credits_remaining,
        COALESCE(w.monthly_credits_used, 0) AS monthly_credits_used,
        COALESCE(w.topup_credits_remaining, 0) AS topup_credits_remaining
      FROM users u
      LEFT JOIN user_subscriptions s ON s.user_id = u.id
      LEFT JOIN credit_wallets w ON w.user_id = u.id
      ORDER BY u.created_at DESC
    `)
    .all();
  res.json({ users });
});

app.patch('/api/admin/users/:id', requireAdmin, (req: AuthenticatedRequest, res) => {
  const targetId = req.params.id;
  const body = req.body as { role?: 'user' | 'admin'; plan_tier?: string; status?: 'active' | 'suspended' };

  const target = db.prepare(`SELECT id, role, plan_tier, status FROM users WHERE id = ?`).get(targetId) as
    | { id: string; role: string; plan_tier: string; status: string }
    | undefined;
  if (!target) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }

  if (target.id === req.user!.id && body.role === 'user') {
    res.status(400).json({ error: 'You cannot remove your own administrator role.' });
    return;
  }

  const role = body.role === 'admin' || body.role === 'user' ? body.role : target.role;
  const planTier: PlanTier = body.plan_tier
    ? normalizePlanTier(body.plan_tier)
    : normalizePlanTier(target.plan_tier);
  const status = body.status === 'active' || body.status === 'suspended' ? body.status : target.status;

  db.prepare(`UPDATE users SET role = ?, plan_tier = ?, status = ? WHERE id = ?`).run(role, planTier, status, targetId);
  if (body.plan_tier && planTier !== normalizePlanTier(target.plan_tier)) {
    activateVerifiedSubscription({
      userId: targetId,
      planId: planTier,
      reason: `Administrator plan assignment by ${req.user!.email}`,
    });
  }
  if (status === 'suspended') {
    db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(targetId);
  }
  const updated = db
    .prepare(`SELECT id, email, full_name, role, plan_tier, preferred_language, status, created_at, last_login_at FROM users WHERE id = ?`)
    .get(targetId);
  recordAuditLog({
    actorUserId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'admin.user.update',
    resourceType: 'user',
    resourceId: targetId,
    ipAddress: req.ip,
    details: { role, planTier, status },
  });
  res.json({ user: updated });
});

app.get('/api/admin/billing', requireAdmin, (_req, res) => {
  res.json(getAdminBillingDashboard());
});

app.patch('/api/admin/plans/:id', requireAdmin, (req, res) => {
  const planId = normalizePlanTier(req.params.id);
  if (req.params.id !== planId) {
    res.status(404).json({ error: 'Subscription plan not found.' });
    return;
  }
  const existing = db.prepare(`SELECT * FROM subscription_plans WHERE id = ?`).get(planId) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Subscription plan not found.' });
    return;
  }

  const body = req.body as {
    name?: string;
    tagline?: string;
    monthly_price_zar?: number;
    monthly_credits?: number;
    ai_cost_target_zar?: number;
    max_credits_per_request?: number;
    daily_request_limit?: number;
    allow_vision?: boolean;
    allow_heavy_docs?: boolean;
    allow_complex_reasoning?: boolean;
    is_recommended?: boolean;
    is_active?: boolean;
    features?: string[];
  };

  const name = body.name !== undefined ? String(body.name).trim().slice(0, 60) || String(existing.name) : String(existing.name);
  const tagline = body.tagline !== undefined ? String(body.tagline).trim().slice(0, 160) : String(existing.tagline);
  const priceZar = body.monthly_price_zar !== undefined ? Math.max(0, Number(body.monthly_price_zar)) : Number(existing.monthly_price_zar);
  const monthlyCredits = body.monthly_credits !== undefined ? Math.max(10, Math.round(Number(body.monthly_credits))) : Number(existing.monthly_credits);
  const aiTargetZar = body.ai_cost_target_zar !== undefined ? Math.max(0, Number(body.ai_cost_target_zar)) : Number(existing.ai_cost_target_zar);
  const maxReqCredits = body.max_credits_per_request !== undefined ? Math.max(1, Math.round(Number(body.max_credits_per_request))) : Number(existing.max_credits_per_request);
  const dailyReqLimit = body.daily_request_limit !== undefined ? Math.max(1, Math.round(Number(body.daily_request_limit))) : Number(existing.daily_request_limit);
  const allowVision = body.allow_vision !== undefined ? (body.allow_vision ? 1 : 0) : Number(existing.allow_vision);
  const allowHeavyDocs = body.allow_heavy_docs !== undefined ? (body.allow_heavy_docs ? 1 : 0) : Number(existing.allow_heavy_docs);
  const allowComplexReason = body.allow_complex_reasoning !== undefined ? (body.allow_complex_reasoning ? 1 : 0) : Number(existing.allow_complex_reasoning);
  const isRecommended = body.is_recommended !== undefined ? (body.is_recommended ? 1 : 0) : Number(existing.is_recommended);
  const isActive = body.is_active !== undefined ? (body.is_active ? 1 : 0) : Number(existing.is_active);
  const featuresJson = Array.isArray(body.features)
    ? JSON.stringify(body.features.map((f) => String(f).trim()).filter(Boolean).slice(0, 10))
    : String(existing.features_json);

  const nowIso = new Date().toISOString();
  if (isRecommended === 1) {
    db.prepare(`UPDATE subscription_plans SET is_recommended = 0`).run();
  }

  db.prepare(`
    UPDATE subscription_plans
    SET name = ?, tagline = ?, monthly_price_zar = ?, monthly_credits = ?, ai_cost_target_zar = ?,
        max_credits_per_request = ?, daily_request_limit = ?, allow_vision = ?, allow_heavy_docs = ?,
        allow_complex_reasoning = ?, is_recommended = ?, is_active = ?, features_json = ?, updated_at = ?
    WHERE id = ?
  `).run(
    name,
    tagline,
    priceZar,
    monthlyCredits,
    aiTargetZar,
    maxReqCredits,
    dailyReqLimit,
    allowVision,
    allowHeavyDocs,
    allowComplexReason,
    isRecommended,
    isActive,
    featuresJson,
    nowIso,
    planId
  );

  res.json({ ok: true, plans: getAllPlans(true) });
});

app.patch('/api/admin/topups/:id', requireAdmin, (req, res) => {
  const pkgId = String(req.params.id);
  const existing = db.prepare(`SELECT * FROM topup_packages WHERE id = ?`).get(pkgId) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Top-up package not found.' });
    return;
  }
  const body = req.body as {
    name?: string;
    description?: string;
    price_zar?: number;
    credits?: number;
    expiry_days?: number;
    is_active?: boolean;
  };
  db.prepare(`
    UPDATE topup_packages
    SET name = ?, description = ?, price_zar = ?, credits = ?, expiry_days = ?, is_active = ?, updated_at = ?
    WHERE id = ?
  `).run(
    body.name !== undefined ? String(body.name).trim().slice(0, 60) || String(existing.name) : String(existing.name),
    body.description !== undefined ? String(body.description).trim().slice(0, 160) : String(existing.description),
    body.price_zar !== undefined ? Math.max(1, Number(body.price_zar)) : Number(existing.price_zar),
    body.credits !== undefined ? Math.max(10, Math.round(Number(body.credits))) : Number(existing.credits),
    body.expiry_days !== undefined ? Math.max(7, Math.round(Number(body.expiry_days))) : Number(existing.expiry_days),
    body.is_active !== undefined ? (body.is_active ? 1 : 0) : Number(existing.is_active),
    new Date().toISOString(),
    pkgId
  );
  res.json({ ok: true, topups: getAllTopupPackages(true) });
});

app.post('/api/admin/credits/adjust', requireAdmin, (req: AuthenticatedRequest, res) => {
  const body = req.body as {
    userId?: string;
    transactionType?: 'promo_credit' | 'admin_adjustment' | 'refund';
    bucket?: 'monthly' | 'topup';
    amount?: number;
    reason?: string;
  };
  const userId = String(body.userId || '').trim();
  const amount = Math.round(Number(body.amount || 0));
  const reason = String(body.reason || '').trim();
  const bucket = body.bucket === 'monthly' ? 'monthly' : 'topup';
  const transactionType =
    body.transactionType === 'promo_credit' || body.transactionType === 'refund'
      ? body.transactionType
      : 'admin_adjustment';

  if (!userId || !Number.isFinite(amount) || amount === 0 || reason.length < 3) {
    res.status(400).json({ error: 'Valid userId, non-zero credit amount, and reason (3+ chars) are required.' });
    return;
  }

  try {
    const summary = applyAdminCreditAdjustment({
      userId,
      transactionType,
      bucket,
      amount,
      reason,
      adminId: req.user!.id,
    });
    recordAuditLog({
      actorUserId: req.user!.id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'admin.credits.adjust',
      resourceType: 'credit_wallet',
      resourceId: userId,
      ipAddress: req.ip,
      details: { transactionType, bucket, amount, reason },
    });
    res.json({ ok: true, summary });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to adjust credits.' });
  }
});

app.post('/api/admin/users/:id/subscription', requireAdmin, (req: AuthenticatedRequest, res) => {
  const targetId = String(req.params.id);
  const body = req.body as { planId?: string; reason?: string };
  const target = db.prepare(`SELECT id FROM users WHERE id = ?`).get(targetId);
  if (!target) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  const planId = normalizePlanTier(body.planId);
  const summary = activateVerifiedSubscription({
    userId: targetId,
    planId,
    reason: String(body.reason || `Administrator ${planId.toUpperCase()} allocation`).slice(0, 200),
  });
  res.json({ ok: true, summary });
});

app.post('/api/admin/users/:id/reset-code', requireAdmin, (req, res) => {
  const target = db.prepare(`SELECT id, email FROM users WHERE id = ?`).get(req.params.id) as { id: string; email: string } | undefined;
  if (!target) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  const rawCode = crypto.randomBytes(6).toString('hex').toUpperCase();
  const tokenHash = hashToken(rawCode);
  const now = new Date();
  const expires = new Date(now.getTime() + 30 * 60 * 1000);
  db.prepare(`
    INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(crypto.randomUUID(), target.id, tokenHash, expires.toISOString(), now.toISOString());

  res.json({ email: target.email, resetCode: rawCode, expiresInMinutes: 30 });
});

app.patch('/api/admin/providers/:id', requireAdmin, (req: AuthenticatedRequest, res) => {
  const providerId = req.params.id as ProviderId;
  const existing = db.prepare(`SELECT * FROM ai_providers WHERE id = ?`).get(providerId) as { base_url: string; is_enabled: number; priority: number } | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Provider not found.' });
    return;
  }

  const body = req.body as { is_enabled?: boolean; base_url?: string; priority?: number };
  const isEnabled = body.is_enabled !== undefined ? (body.is_enabled ? 1 : 0) : existing.is_enabled;
  let baseUrl = existing.base_url;
  if (body.base_url !== undefined && body.base_url.trim() !== '') {
    try {
      baseUrl = validateExternalProviderUrl(body.base_url);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid provider URL.' });
      return;
    }
  }
  const priority = body.priority !== undefined ? Number(body.priority) || existing.priority : existing.priority;

  db.prepare(`UPDATE ai_providers SET is_enabled = ?, base_url = ?, priority = ?, updated_at = ? WHERE id = ?`).run(
    isEnabled,
    baseUrl,
    priority,
    new Date().toISOString(),
    providerId
  );

  recordAuditLog({
    actorUserId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'admin.provider.update',
    resourceType: 'ai_provider',
    resourceId: providerId,
    ipAddress: req.ip,
    details: { is_enabled: Boolean(isEnabled), priority },
  });

  res.json({ ok: true });
});

app.patch('/api/admin/routing/:presetId', requireAdmin, (req, res) => {
  const presetId = req.params.presetId as PresetId;
  const existing = db.prepare(`SELECT * FROM model_routing WHERE preset_id = ?`).get(presetId) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Preset not found.' });
    return;
  }

  const body = req.body as {
    primary_provider_id?: ProviderId;
    primary_model?: string;
    fallback_provider_id?: ProviderId | null;
    fallback_model?: string | null;
    thinking_level?: string;
    enable_search?: boolean;
  };

  const primaryProviderId = body.primary_provider_id || String(existing.primary_provider_id);
  const primaryProviderExists = db.prepare(`SELECT id FROM ai_providers WHERE id = ?`).get(primaryProviderId);
  if (!primaryProviderExists) {
    res.status(400).json({ error: 'Unknown primary provider.' });
    return;
  }

  let fallbackProviderId: string | null = existing.fallback_provider_id as string | null;
  if (body.fallback_provider_id !== undefined) {
    if (body.fallback_provider_id === null || body.fallback_provider_id === ('' as unknown)) {
      fallbackProviderId = null;
    } else {
      const fbExists = db.prepare(`SELECT id FROM ai_providers WHERE id = ?`).get(body.fallback_provider_id);
      if (!fbExists) {
        res.status(400).json({ error: 'Unknown fallback provider.' });
        return;
      }
      fallbackProviderId = body.fallback_provider_id;
    }
  }

  const primaryModel = body.primary_model !== undefined ? String(body.primary_model).trim().slice(0, 120) : String(existing.primary_model);
  if (!primaryModel) {
    res.status(400).json({ error: 'Primary model identifier is required.' });
    return;
  }

  const fallbackModel =
    body.fallback_model !== undefined
      ? body.fallback_model === null
        ? null
        : String(body.fallback_model).trim().slice(0, 120) || null
      : (existing.fallback_model as string | null);

  const thinkingLevel = body.thinking_level !== undefined ? String(body.thinking_level).toUpperCase() : String(existing.thinking_level);
  if (!['LOW', 'MEDIUM', 'HIGH'].includes(thinkingLevel)) {
    res.status(400).json({ error: 'Thinking level must be LOW, MEDIUM, or HIGH.' });
    return;
  }

  db.prepare(`
    UPDATE model_routing
    SET primary_provider_id = ?, primary_model = ?, fallback_provider_id = ?, fallback_model = ?, thinking_level = ?, enable_search = ?, updated_at = ?
    WHERE preset_id = ?
  `).run(
    primaryProviderId,
    primaryModel,
    fallbackProviderId,
    fallbackModel,
    thinkingLevel,
    body.enable_search !== undefined ? (body.enable_search ? 1 : 0) : existing.enable_search,
    new Date().toISOString(),
    presetId
  );

  res.json({ ok: true });
});

app.patch('/api/admin/settings', requireAdmin, (req: AuthenticatedRequest, res) => {
  const updates = req.body as Record<string, string | number | boolean>;
  const allowedKeys = ALLOWED_SETTING_KEYS;

  const stmt = db.prepare(`INSERT INTO system_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
  const changedKeys: string[] = [];
  for (const [k, v] of Object.entries(updates)) {
    if (allowedKeys.has(k)) {
      stmt.run(k, String(v));
      changedKeys.push(k);
    }
  }
  if (changedKeys.length > 0) {
    recordAuditLog({
      actorUserId: req.user!.id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'admin.settings.update',
      resourceType: 'system_settings',
      ipAddress: req.ip,
      details: { changedKeys },
    });
  }
  res.json({ ok: true });
});

// ==================== USER PRIVACY & ADMIN BETA GOVERNANCE / BACKUPS ====================

app.delete('/api/privacy/purge-my-data', requireAuth, (req: AuthenticatedRequest, res) => {
  const summary = purgeUserOwnedData(req.user!.id);
  res.json({ ok: true, ...summary });
});

app.get('/api/admin/beta-controls', requireAdmin, async (_req, res) => {
  res.json({
    config: getBetaGovernanceConfig(),
    sandbox: await probeSandboxCapabilities(),
  });
});

app.patch('/api/admin/beta-controls', requireAdmin, (req: AuthenticatedRequest, res) => {
  const config = updateBetaGovernanceConfig((req.body || {}) as Parameters<typeof updateBetaGovernanceConfig>[0], req.user!.id);
  recordAuditLog({
    actorUserId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'admin.beta_controls.update',
    resourceType: 'system_settings',
    ipAddress: req.ip,
    details: config as unknown as Record<string, unknown>,
  });
  res.json({ config });
});

app.post('/api/admin/beta-controls/apply-beta-profile', requireAdmin, (req: AuthenticatedRequest, res) => {
  const config = applyControlledBetaProfile(req.user!.id);
  recordAuditLog({
    actorUserId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'admin.beta_controls.apply_profile',
    resourceType: 'system_settings',
    ipAddress: req.ip,
    details: config as unknown as Record<string, unknown>,
  });
  res.json({ config });
});

app.get('/api/admin/beta-invites', requireAdmin, (_req, res) => {
  res.json({ invites: listBetaInvites() });
});

app.post('/api/admin/beta-invites', requireAdmin, (req: AuthenticatedRequest, res) => {
  const body = (req.body || {}) as { email?: string | null; maxUses?: number; expiresInDays?: number };
  const created = createBetaInvite({
    email: body.email,
    maxUses: body.maxUses,
    expiresInDays: body.expiresInDays,
    createdBy: req.user!.id,
  });
  res.status(201).json({ invite: created });
});

app.delete('/api/admin/beta-invites/:id', requireAdmin, (req, res) => {
  const revoked = revokeBetaInvite(String(req.params.id));
  if (!revoked) {
    res.status(404).json({ error: 'Invite not found or already revoked.' });
    return;
  }
  res.json({ ok: true });
});

app.get('/api/admin/security-events', requireAdmin, (req, res) => {
  const severity = req.query.severity ? String(req.query.severity) : undefined;
  const limit = req.query.limit ? Number(req.query.limit) : 50;
  const events = listSecurityEvents({
    severity: severity && ['info', 'warning', 'high', 'critical'].includes(severity) ? (severity as 'info' | 'warning' | 'high' | 'critical') : undefined,
    limit,
  });
  res.json({ events });
});

app.get('/api/admin/sandbox/status', requireAdmin, async (_req, res) => {
  res.json({
    capabilities: await probeSandboxCapabilities(),
    recentTelemetry: getRecentSandboxLogs(40),
  });
});

app.get('/api/admin/backups', requireAdmin, (_req, res) => {
  res.json({ backups: listBackups() });
});

app.post('/api/admin/backup', requireAdmin, async (req: AuthenticatedRequest, res) => {
  try {
    const backup = await createSqliteBackup(req.user!.id);
    recordAuditLog({
      actorUserId: req.user!.id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'admin.backup.create',
      resourceType: 'backup',
      resourceId: backup.id,
      ipAddress: req.ip,
      details: { sha256: backup.sha256, sizeBytes: backup.sizeBytes },
    });
    res.status(201).json({ backup });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Backup creation failed.' });
  }
});

app.post('/api/admin/backup/:id/verify', requireAdmin, (req: AuthenticatedRequest, res) => {
  try {
    const result = verifyAndRestoreBackupToTemp(String(req.params.id));
    recordAuditLog({
      actorUserId: req.user!.id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'admin.backup.verify',
      resourceType: 'backup',
      resourceId: String(req.params.id),
      ipAddress: req.ip,
      status: result.ok ? 'success' : 'failed',
      details: result as unknown as Record<string, unknown>,
    });
    res.status(result.ok ? 200 : 400).json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Backup verification failed.';
    res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
  }
});

app.post('/api/admin/retention/purge', requireAdmin, (req: AuthenticatedRequest, res) => {
  const purged = purgeRetentionData();
  recordAuditLog({
    actorUserId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'admin.retention.purge',
    resourceType: 'database',
    ipAddress: req.ip,
    details: purged as unknown as Record<string, unknown>,
  });
  res.json({ ok: true, purged });
});

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (err && typeof err === 'object' && 'type' in err && (err as { type?: string }).type === 'entity.parse.failed') {
    res.status(400).json({ error: 'Invalid JSON request payload.' });
    return;
  }
  if (err instanceof multer.MulterError) {
    res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: err.message });
    return;
  }
  logSystemError({ source: 'express-error', message: sanitizeErrorMessage(err) });
  try {
    recordIncident({
      sourceType: 'backend_exception',
      severity: 'high',
      component: 'express-error-handler',
      errorMessage: sanitizeErrorMessage(err),
      stackTrace: err instanceof Error ? err.stack || '' : '',
    });
  } catch {
    // Non-fatal
  }
  if (!res.headersSent) {
    res.status(500).json({ error: 'An unexpected server error occurred.' });
  }
});

// ==================== SERVER STARTUP (DEV / PROD) ====================

const PORT = Number(process.env.PORT) || 3000;

async function startServer() {
  startContinuousMonitoring(60_000);
  startScheduledAlgorithmAudits(6 * 60 * 60 * 1000);
  startAutomatedBackupScheduler();
  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV !== 'production') {
    app.use('/assets', (req, res, next) => {
      if (/^\/index-[^/]+\.(?:js|css)$/i.test(req.path)) {
        res.status(404).type('text/plain').send('Stale production bundle asset requested in dev mode');
        return;
      }
      next();
    });
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: false,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    const indexHtmlPath = path.resolve(distDir, 'index.html');
    app.use(
      express.static(distDir, {
        index: false,
        setHeaders(res, filePath) {
          if (filePath.endsWith('.html') || filePath.endsWith('sw.js') || filePath.endsWith('manifest.webmanifest')) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      })
    );
    app.get('*', (req, res) => {
      if (
        req.path.startsWith('/assets/') ||
        req.path.startsWith('/src/') ||
        req.path.startsWith('/node_modules/') ||
        /\.(?:js|mjs|css|map|json|png|jpg|jpeg|gif|webp|svg|ico|woff2?|webmanifest|txt|xml)$/i.test(req.path)
      ) {
        res.status(404).type('text/plain').send('Asset not found');
        return;
      }
      if (!fs.existsSync(indexHtmlPath)) {
        res.status(503).send('Zapp AI frontend bundle not built. Run "npm run build" before starting production.');
        return;
      }
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(indexHtmlPath);
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Zapp AI server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Zapp AI server:', err);
  logSystemError({ source: 'server-startup', message: String(err) });
  process.exit(1);
});
