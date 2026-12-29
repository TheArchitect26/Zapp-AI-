import { Router } from 'express';
import { requireAuth, type AuthenticatedRequest } from '../auth.ts';
import { db } from '../db.ts';
import { recordAuditLog } from '../services/audit-service.ts';
import {
  buildOAuthPkceUrl,
  disconnectAndRevokeUserConnection,
  getProviderSpec,
  handleThreePartyOAuthCallback,
  listUserMarketplaceConnections,
  refreshOAuthConnection,
  testUserConnection,
  upsertUserConnection,
} from '../services/connections.ts';
import { assertSafeExternalHttpsUrl } from '../tools/security.ts';

function escapeHtml(raw: string): string {
  return String(raw || '').replace(/[<>&"']/g, (ch) =>
    ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '&' ? '&amp;' : ch === '"' ? '&quot;' : '&#39;'
  );
}

function resolveRequestOrigin(req: AuthenticatedRequest): string {
  const configured = process.env.APP_URL?.trim();
  if (configured && !configured.startsWith('MY_')) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.origin;
      }
    } catch {
      // fall through to host validation
    }
  }
  const rawHost = String(req.get('host') || '').split(',')[0].trim();
  const safeHost = /^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(rawHost) ? rawHost : 'localhost:3000';
  const proto =
    String(req.headers['x-forwarded-proto'] || '').includes('https') || req.secure
      ? 'https'
      : 'http';
  return `${proto}://${safeHost}`;
}

export function createOAuthCallbackRouter(): Router {
  const router = Router();

  const handler = async (req: AuthenticatedRequest, res: import('express').Response) => {
    const code = String(req.query.code || '');
    const state = String(req.query.state || '');
    const oauthErr = String(req.query.error || '');

    if (oauthErr) {
      res
        .status(400)
        .type('html')
        .send(
          `<!doctype html><html><body style="font-family:system-ui;padding:32px;background:#0f172a;color:#f8fafc">
            <h2>Authorization cancelled</h2>
            <p>${escapeHtml(oauthErr)}</p>
            <script>
              try { window.opener && window.opener.postMessage({ type: 'zapp_oauth_result', ok: false, message: ${JSON.stringify(oauthErr)} }, window.location.origin); } catch (_postErr) { /* opener may be closed or cross-origin */ }
              setTimeout(() => window.close(), 1200);
            </script>
          </body></html>`
        );
      return;
    }

    if (!code || !state) {
      res.status(400).type('text/plain').send('Missing OAuth code or state parameter.');
      return;
    }

    try {
      const result = await handleThreePartyOAuthCallback({
        code,
        state,
        cookieHeader: req.headers.cookie,
      });
      res.setHeader('Set-Cookie', result.clearCookieHeader);
      res.status(result.ok ? 200 : 400).type('html').send(`<!doctype html>
<html>
  <head><meta charset="utf-8"><title>Zapp AI Connection</title></head>
  <body style="font-family:system-ui,-apple-system,sans-serif;padding:36px;background:#0f172a;color:#f8fafc;text-align:center;">
    <h2>${result.ok ? 'Connected' : 'Connection Failed'}</h2>
    <p>${escapeHtml(result.message)}</p>
    <p style="font-size:13px;color:#94a3b8;">You can close this window and return to Zapp AI.</p>
    <a href="/" style="color:#38bdf8;">Return to Zapp AI</a>
    <script>
      try {
        if (window.opener) {
          window.opener.postMessage({
            type: 'zapp_oauth_result',
            ok: ${JSON.stringify(result.ok)},
            providerId: ${JSON.stringify(result.providerId || '')},
            message: ${JSON.stringify(result.message)}
          }, window.location.origin);
        }
      } catch (_postErr) {
        /* opener may be closed or cross-origin; fallback link remains visible */
      }
      setTimeout(function () { window.close(); }, 900);
    </script>
  </body>
</html>`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'OAuth callback processing failed.';
      res.status(500).type('text/plain').send(msg);
    }
  };

  router.get('/auth/callback', handler);
  router.get('/auth/callback/', handler);
  return router;
}

export function createConnectionsRouter(
  checkRateLimit: (key: string, maxRequests: number, windowMs: number) => boolean
): Router {
  const router = Router();

  router.get('/connections', requireAuth, (req: AuthenticatedRequest, res) => {
    const connections = listUserMarketplaceConnections(req.user!.id);
    res.json({ connections });
  });

  // Record ONLY non-secret metadata (email + granted scopes) for client-side Google Workspace OAuth.
  // The Google OAuth access token is intentionally NEVER persisted server-side or in localStorage.
  router.post('/connections/google-workspace/status', requireAuth, (req: AuthenticatedRequest, res) => {
    const body = (req.body || {}) as {
      connected?: boolean;
      accountLabel?: string;
      scopes?: string[];
    };
    const workspaceProviders = ['gmail', 'google_calendar', 'google_drive'];
    if (body.connected === false) {
      db.prepare(
        `DELETE FROM integration_connections WHERE user_id = ? AND provider_id IN ('gmail','google_calendar','google_drive')`
      ).run(req.user!.id);
      res.json({ ok: true, connections: listUserMarketplaceConnections(req.user!.id) });
      return;
    }

    const scopes = Array.isArray(body.scopes) ? body.scopes.map(String).slice(0, 12) : [];
    const label = String(body.accountLabel || req.user!.email || 'Google Workspace').slice(0, 120);
    for (const pid of workspaceProviders) {
      upsertUserConnection({
        userId: req.user!.id,
        providerId: pid,
        authType: 'workspace_oauth',
        accountLabel: label,
        grantedScopes: scopes,
        credentials: {},
      });
    }
    recordAuditLog({
      actorUserId: req.user!.id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'connection.workspace_oauth.update',
      resourceType: 'integration_connection',
      resourceId: 'google_workspace',
      ipAddress: req.ip,
      details: { scopesCount: scopes.length },
    });
    res.json({ ok: true, connections: listUserMarketplaceConnections(req.user!.id) });
  });

  router.get('/oauth/:provider/url', requireAuth, (req: AuthenticatedRequest, res) => {
    const providerId = String(req.params.provider || '').trim();
    try {
      const origin = resolveRequestOrigin(req);
      const { authorizeUrl, cookieHeaderValue } = buildOAuthPkceUrl({
        userId: req.user!.id,
        providerId,
        appOrigin: origin,
      });
      res.setHeader('Set-Cookie', cookieHeaderValue);
      res.json({ url: authorizeUrl });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to start OAuth flow.' });
    }
  });

  router.post('/connections/:providerId/connect', requireAuth, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (!checkRateLimit(`conn-write:${user.id}`, 25, 60 * 1000)) {
      res.status(429).json({ error: 'Connection update rate limit exceeded.' });
      return;
    }
    const providerId = String(req.params.providerId || '').trim();
    const spec = getProviderSpec(providerId);
    if (!spec || spec.authMode === 'built_in' || spec.authMode === 'mcp' || spec.authMode === 'workspace_oauth') {
      res.status(400).json({ error: 'This provider does not accept direct API credential storage.' });
      return;
    }

    const body = (req.body || {}) as {
      accountLabel?: string;
      credentials?: Record<string, string>;
    };
    const creds = body.credentials && typeof body.credentials === 'object' ? body.credentials : {};
    const sanitizedCreds: Record<string, string> = {};
    for (const [k, v] of Object.entries(creds)) {
      const val = String(v || '').trim();
      if (val) sanitizedCreds[k] = val;
    }
    if (Object.keys(sanitizedCreds).length === 0) {
      res.status(400).json({ error: 'At least one credential value is required.' });
      return;
    }

    // Validate URL fields for n8n/zapier against SSRF immediately
    for (const urlField of ['baseUrl', 'webhookUrl']) {
      if (sanitizedCreds[urlField]) {
        try {
          assertSafeExternalHttpsUrl(sanitizedCreds[urlField]);
        } catch (err) {
          res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid HTTPS endpoint URL.' });
          return;
        }
      }
    }

    upsertUserConnection({
      userId: user.id,
      providerId,
      authType: 'api_key',
      accountLabel: String(body.accountLabel || spec.name).trim(),
      grantedScopes: spec.requiredScopes,
      credentials: sanitizedCreds,
    });

    const probe = await testUserConnection(user.id, providerId);
    recordAuditLog({
      actorUserId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'connection.credentials.save',
      resourceType: 'integration_connection',
      resourceId: providerId,
      ipAddress: req.ip,
      status: probe.ok ? 'success' : 'failed',
      details: { message: probe.message },
    });

    res.json({
      ok: true,
      testResult: probe,
      connections: listUserMarketplaceConnections(user.id),
    });
  });

  router.post('/connections/:providerId/test', requireAuth, async (req: AuthenticatedRequest, res) => {
    const providerId = String(req.params.providerId || '').trim();
    const googleWorkspaceToken = req.header('x-google-workspace-token')?.trim() || undefined;
    const probe = await testUserConnection(req.user!.id, providerId, googleWorkspaceToken);
    res.status(probe.ok ? 200 : 400).json({
      ...probe,
      connections: listUserMarketplaceConnections(req.user!.id),
    });
  });

  router.post('/connections/:providerId/refresh', requireAuth, async (req: AuthenticatedRequest, res) => {
    const providerId = String(req.params.providerId || '').trim();
    const result = await refreshOAuthConnection(req.user!.id, providerId);
    res.status(result.ok ? 200 : 400).json({
      ...result,
      connections: listUserMarketplaceConnections(req.user!.id),
    });
  });

  router.delete('/connections/:providerId', requireAuth, async (req: AuthenticatedRequest, res) => {
    const providerId = String(req.params.providerId || '').trim();
    const outcome = await disconnectAndRevokeUserConnection(req.user!.id, providerId);
    recordAuditLog({
      actorUserId: req.user!.id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'connection.revoke',
      resourceType: 'integration_connection',
      resourceId: providerId,
      ipAddress: req.ip,
      details: outcome,
    });
    res.json({
      ...outcome,
      connections: listUserMarketplaceConnections(req.user!.id),
    });
  });

  return router;
}
