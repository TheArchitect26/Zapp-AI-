import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { db } from '../db.ts';
import { decryptJsonSecret, encryptJsonSecret, maskSecret } from '../security/vault.ts';
import { redactSecretsInText, safeFetchHttps } from '../tools/security.ts';

export interface IntegrationProviderSpec {
  id: string;
  name: string;
  category:
    | 'Productivity Suite'
    | 'Developer Tools'
    | 'Search & Research'
    | 'Data & Analytics'
    | 'Creative Studio'
    | 'Business & Automation'
    | 'Protocol Bridge';
  description: string;
  authMode: 'workspace_oauth' | 'oauth2' | 'api_key' | 'built_in' | 'mcp';
  oauthProviderKey?: 'github' | 'slack' | 'notion' | 'microsoft' | 'asana';
  oauthAuthorizeUrl?: string;
  oauthTokenUrl?: string;
  requiredScopes: string[];
  requiredEnvVars: string[];
  credentialFields: Array<{ key: string; label: string; placeholder: string; secret?: boolean }>;
  toolIds: string[];
  setupNote: string;
}

export const INTEGRATION_PROVIDERS: IntegrationProviderSpec[] = [
  {
    id: 'gmail',
    name: 'Gmail',
    category: 'Productivity Suite',
    description: 'Search threads, read unread emails, and send messages (confirmation required for sends).',
    authMode: 'workspace_oauth',
    requiredScopes: ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.send'],
    requiredEnvVars: ['Google Workspace OAuth Client'],
    credentialFields: [],
    toolIds: ['gmail_messages'],
    setupNote: 'Connect via client-side Google Workspace popup authorization. Tokens remain in memory only.',
  },
  {
    id: 'google_calendar',
    name: 'Google Calendar',
    category: 'Productivity Suite',
    description: 'View upcoming events and create calendar invitations with explicit confirmation.',
    authMode: 'workspace_oauth',
    requiredScopes: ['https://www.googleapis.com/auth/calendar.events'],
    requiredEnvVars: ['Google Workspace OAuth Client'],
    credentialFields: [],
    toolIds: ['google_calendar'],
    setupNote: 'Connect via client-side Google Workspace popup authorization. Tokens remain in memory only.',
  },
  {
    id: 'google_drive',
    name: 'Google Drive',
    category: 'Productivity Suite',
    description: 'Search files, inspect Drive metadata, and create documents in Drive.',
    authMode: 'workspace_oauth',
    requiredScopes: ['https://www.googleapis.com/auth/drive.readonly', 'https://www.googleapis.com/auth/drive.file'],
    requiredEnvVars: ['Google Workspace OAuth Client'],
    credentialFields: [],
    toolIds: ['google_drive'],
    setupNote: 'Connect via client-side Google Workspace popup authorization. Tokens remain in memory only.',
  },
  {
    id: 'microsoft_outlook',
    name: 'Microsoft Outlook',
    category: 'Productivity Suite',
    description: 'Read mailbox messages, calendar events, and send Outlook email via Microsoft Graph.',
    authMode: 'oauth2',
    oauthProviderKey: 'microsoft',
    oauthAuthorizeUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    oauthTokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    requiredScopes: ['offline_access', 'User.Read', 'Mail.Read', 'Mail.Send', 'Calendars.ReadWrite'],
    requiredEnvVars: ['MICROSOFT_CLIENT_ID', 'MICROSOFT_CLIENT_SECRET'],
    credentialFields: [
      { key: 'accessToken', label: 'Microsoft Graph Access Token', placeholder: 'eyJ0eXAiOi...', secret: true },
    ],
    toolIds: ['outlook_mail'],
    setupNote: 'Connect via Microsoft OAuth or save a scoped Graph token encrypted in the server vault.',
  },
  {
    id: 'microsoft_onedrive',
    name: 'Microsoft OneDrive',
    category: 'Productivity Suite',
    description: 'Search and inspect cloud files in OneDrive via Microsoft Graph.',
    authMode: 'oauth2',
    oauthProviderKey: 'microsoft',
    oauthAuthorizeUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    oauthTokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    requiredScopes: ['offline_access', 'User.Read', 'Files.ReadWrite'],
    requiredEnvVars: ['MICROSOFT_CLIENT_ID', 'MICROSOFT_CLIENT_SECRET'],
    credentialFields: [
      { key: 'accessToken', label: 'Microsoft Graph Access Token', placeholder: 'eyJ0eXAiOi...', secret: true },
    ],
    toolIds: ['onedrive_files'],
    setupNote: 'Uses Microsoft Graph Files scopes or a user-supplied encrypted token.',
  },
  {
    id: 'github',
    name: 'GitHub',
    category: 'Developer Tools',
    description: 'Analyze repositories, open/inspect issues, review pull requests, and monitor GitHub Actions CI/CD.',
    authMode: 'oauth2',
    oauthProviderKey: 'github',
    oauthAuthorizeUrl: 'https://github.com/login/oauth/authorize',
    oauthTokenUrl: 'https://github.com/login/oauth/access_token',
    requiredScopes: ['repo', 'read:user', 'workflow'],
    requiredEnvVars: ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'GITHUB_TOKEN'],
    credentialFields: [
      { key: 'accessToken', label: 'GitHub Personal Access Token', placeholder: 'github_pat_... or ghp_...', secret: true },
    ],
    toolIds: ['github_repo', 'github_issues', 'github_prs', 'github_code_review', 'github_ci_status'],
    setupNote: 'Authorize via GitHub OAuth or save an encrypted GitHub Personal Access Token.',
  },
  {
    id: 'slack',
    name: 'Slack',
    category: 'Productivity Suite',
    description: 'List channels, read messages, and post updates to Slack channels (approval required for posting).',
    authMode: 'oauth2',
    oauthProviderKey: 'slack',
    oauthAuthorizeUrl: 'https://slack.com/oauth/v2/authorize',
    oauthTokenUrl: 'https://slack.com/api/oauth.v2.access',
    requiredScopes: ['channels:read', 'chat:write', 'users:read'],
    requiredEnvVars: ['SLACK_CLIENT_ID', 'SLACK_CLIENT_SECRET', 'SLACK_BOT_TOKEN'],
    credentialFields: [
      { key: 'accessToken', label: 'Slack Bot / User Token', placeholder: 'xoxb-... or xoxp-...', secret: true },
    ],
    toolIds: ['slack_workspace'],
    setupNote: 'Authorize via Slack OAuth or save an encrypted xoxb bot token.',
  },
  {
    id: 'notion',
    name: 'Notion',
    category: 'Productivity Suite',
    description: 'Search pages/databases, read structured blocks, and create Notion entries.',
    authMode: 'oauth2',
    oauthProviderKey: 'notion',
    oauthAuthorizeUrl: 'https://api.notion.com/v1/oauth/authorize',
    oauthTokenUrl: 'https://api.notion.com/v1/oauth/token',
    requiredScopes: ['read_content', 'insert_content', 'update_content'],
    requiredEnvVars: ['NOTION_CLIENT_ID', 'NOTION_CLIENT_SECRET', 'NOTION_API_KEY'],
    credentialFields: [
      { key: 'accessToken', label: 'Notion Internal Integration Secret', placeholder: 'ntn_... or secret_...', secret: true },
    ],
    toolIds: ['notion_docs'],
    setupNote: 'Authorize via Notion OAuth or save an encrypted Notion integration token.',
  },
  {
    id: 'trello',
    name: 'Trello',
    category: 'Productivity Suite',
    description: 'Inspect Trello boards/lists and create cards on boards.',
    authMode: 'api_key',
    requiredScopes: ['read', 'write'],
    requiredEnvVars: ['TRELLO_API_KEY', 'TRELLO_TOKEN'],
    credentialFields: [
      { key: 'apiKey', label: 'Trello API Key', placeholder: '32-char Trello key', secret: true },
      { key: 'token', label: 'Trello Token', placeholder: 'ATTA...', secret: true },
    ],
    toolIds: ['trello_board'],
    setupNote: 'Enter your Trello API Key + Power-Up Token (stored AES-256-GCM encrypted).',
  },
  {
    id: 'asana',
    name: 'Asana',
    category: 'Productivity Suite',
    description: 'List Asana projects/tasks and create new tasks in workspaces.',
    authMode: 'oauth2',
    oauthProviderKey: 'asana',
    oauthAuthorizeUrl: 'https://app.asana.com/-/oauth_authorize',
    oauthTokenUrl: 'https://app.asana.com/-/oauth_token',
    requiredScopes: ['default'],
    requiredEnvVars: ['ASANA_CLIENT_ID', 'ASANA_CLIENT_SECRET'],
    credentialFields: [
      { key: 'accessToken', label: 'Asana Personal Access Token', placeholder: '2/...', secret: true },
    ],
    toolIds: ['asana_tasks'],
    setupNote: 'Authorize via Asana OAuth or store an encrypted Asana Personal Access Token.',
  },
  {
    id: 'web_research',
    name: 'Web Search & Browser Agent',
    category: 'Search & Research',
    description: 'Live web search, multi-step HTTPS browser navigation, link following, form inspection, and structured extraction.',
    authMode: 'built_in',
    requiredScopes: [],
    requiredEnvVars: ['TAVILY_API_KEY (optional)', 'SERPER_API_KEY (optional)'],
    credentialFields: [],
    toolIds: [
      'web_search',
      'web_fetch',
      'browser_navigate',
      'browser_extract',
      'browser_follow_links',
      'browser_fill_form',
      'website_analyze',
    ],
    setupNote: 'Active out of the box with SSRF & injection guards; optional Tavily/Serper keys boost search depth.',
  },
  {
    id: 'data_analytics',
    name: 'Data, SQL, Python & Charts',
    category: 'Data & Analytics',
    description: 'Parse CSV/Excel (.xlsx), execute sandboxed Python 3.11 & JS, query workspace SQL (read-only), and build charts.',
    authMode: 'built_in',
    requiredScopes: [],
    requiredEnvVars: [],
    credentialFields: [],
    toolIds: [
      'spreadsheet_parse',
      'data_analyze',
      'workspace_sql_query',
      'python_eval',
      'js_sandbox',
      'math_eval',
      'chart_report',
    ],
    setupNote: 'All compute & data tools run locally inside isolated user-scoped sandboxes.',
  },
  {
    id: 'creative_studio',
    name: 'Creative Media & Vision',
    category: 'Creative Studio',
    description: 'Image understanding, OCR, text-to-speech, speech-to-text, plus image/video generation when billed key enabled.',
    authMode: 'built_in',
    requiredScopes: [],
    requiredEnvVars: ['GEMINI_API_KEY', 'ELEVENLABS_API_KEY (optional)'],
    credentialFields: [],
    toolIds: ['image_understand', 'ocr_extract', 'audio_tts', 'audio_stt', 'image_generate', 'image_edit', 'video_generate'],
    setupNote: 'Vision, OCR, TTS, and STT run via configured server providers; image/video generation uses billed media models.',
  },
  {
    id: 'hubspot',
    name: 'HubSpot CRM',
    category: 'Business & Automation',
    description: 'Query CRM contacts/deals and create CRM notes/deals via HubSpot Private App token.',
    authMode: 'api_key',
    requiredScopes: ['crm.objects.contacts.read', 'crm.objects.deals.write'],
    requiredEnvVars: ['HUBSPOT_ACCESS_TOKEN'],
    credentialFields: [
      { key: 'accessToken', label: 'HubSpot Private App Token', placeholder: 'pat-na1-...', secret: true },
    ],
    toolIds: ['crm_pipeline'],
    setupNote: 'Connect with a HubSpot Private App Access Token encrypted on the server.',
  },
  {
    id: 'zendesk',
    name: 'Zendesk Support',
    category: 'Business & Automation',
    description: 'Inspect customer support tickets or draft/create ticket updates.',
    authMode: 'api_key',
    requiredScopes: ['tickets:read', 'tickets:write'],
    requiredEnvVars: ['ZENDESK_SUBDOMAIN', 'ZENDESK_EMAIL', 'ZENDESK_API_TOKEN'],
    credentialFields: [
      { key: 'subdomain', label: 'Zendesk Subdomain', placeholder: 'yourcompany' },
      { key: 'email', label: 'Agent Email', placeholder: 'support@company.co.za' },
      { key: 'apiToken', label: 'Zendesk API Token', placeholder: 'zd_...', secret: true },
    ],
    toolIds: ['customer_support_ticket'],
    setupNote: 'Connect using your Zendesk subdomain, email, and encrypted API token.',
  },
  {
    id: 'n8n',
    name: 'n8n Automation',
    category: 'Business & Automation',
    description: 'Trigger n8n workflows & webhooks with explicit approval.',
    authMode: 'api_key',
    requiredScopes: ['workflow:execute'],
    requiredEnvVars: ['N8N_API_URL', 'N8N_API_KEY'],
    credentialFields: [
      { key: 'baseUrl', label: 'n8n Instance HTTPS URL', placeholder: 'https://n8n.yourdomain.com' },
      { key: 'apiKey', label: 'n8n API Key (optional for webhooks)', placeholder: 'n8n_api_...', secret: true },
    ],
    toolIds: ['n8n_trigger'],
    setupNote: 'Enter your HTTPS n8n base URL and API key; triggers always pass SSRF & approval checks.',
  },
  {
    id: 'zapier',
    name: 'Zapier Webhooks',
    category: 'Business & Automation',
    description: 'Dispatch structured workflow payloads to Zapier Catch Hooks.',
    authMode: 'api_key',
    requiredScopes: [],
    requiredEnvVars: ['ZAPIER_WEBHOOK_URL'],
    credentialFields: [
      { key: 'webhookUrl', label: 'Zapier Webhook URL (HTTPS)', placeholder: 'https://hooks.zapier.com/hooks/catch/...', secret: true },
    ],
    toolIds: ['zapier_hook'],
    setupNote: 'Store a personal Zapier Catch Hook URL encrypted on the server.',
  },
  {
    id: 'mcp_governance',
    name: 'MCP Servers Bridge',
    category: 'Protocol Bridge',
    description: 'Admin-approved remote HTTPS Model Context Protocol JSON-RPC servers and discovered external tools.',
    authMode: 'mcp',
    requiredScopes: [],
    requiredEnvVars: [],
    credentialFields: [],
    toolIds: ['mcp_tool_call'],
    setupNote: 'Admins register HTTPS MCP servers, run capability discovery, and approve individual tools.',
  },
];

export interface ConnectionRow {
  id: string;
  user_id: string;
  provider_id: string;
  auth_type: 'oauth2' | 'api_key' | 'webhook' | 'workspace_oauth';
  status: 'connected' | 'expired' | 'revoked' | 'error';
  account_label: string;
  external_account_id: string | null;
  granted_scopes_json: string;
  encrypted_credentials: string;
  encrypted_refresh_token: string | null;
  expires_at: string | null;
  last_tested_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export function getProviderSpec(providerId: string): IntegrationProviderSpec | undefined {
  return INTEGRATION_PROVIDERS.find((p) => p.id === providerId);
}

function getOAuthClientCredentials(oauthKey?: IntegrationProviderSpec['oauthProviderKey']): {
  clientId: string;
  clientSecret: string;
  configured: boolean;
} {
  if (!oauthKey) return { clientId: '', clientSecret: '', configured: false };
  const map: Record<string, [string, string]> = {
    github: ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET'],
    slack: ['SLACK_CLIENT_ID', 'SLACK_CLIENT_SECRET'],
    notion: ['NOTION_CLIENT_ID', 'NOTION_CLIENT_SECRET'],
    microsoft: ['MICROSOFT_CLIENT_ID', 'MICROSOFT_CLIENT_SECRET'],
    asana: ['ASANA_CLIENT_ID', 'ASANA_CLIENT_SECRET'],
  };
  const [idVar, secVar] = map[oauthKey] || ['', ''];
  const clientId = String(process.env[idVar] || '').trim();
  const clientSecret = String(process.env[secVar] || '').trim();
  const configured =
    Boolean(clientId && !clientId.startsWith('MY_')) &&
    Boolean(clientSecret && !clientSecret.startsWith('MY_'));
  return { clientId, clientSecret, configured };
}

export function getUserConnectionRow(userId: string, providerId: string): ConnectionRow | undefined {
  return db
    .prepare(`SELECT * FROM integration_connections WHERE user_id = ? AND provider_id = ?`)
    .get(userId, providerId) as ConnectionRow | undefined;
}

export function resolveUserIntegrationCredential(
  userId: string,
  providerId: string,
  envFallbackKeys: string[] = []
): { source: 'user_connection' | 'server_env' | 'none'; credentials: Record<string, string> } {
  const row = getUserConnectionRow(userId, providerId);
  if (row && row.status === 'connected' && row.encrypted_credentials) {
    const parsed = decryptJsonSecret<Record<string, unknown>>(row.encrypted_credentials);
    if (parsed) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string' && v.trim()) out[k] = v.trim();
      }
      if (Object.keys(out).length > 0) {
        return { source: 'user_connection', credentials: out };
      }
    }
  }

  for (const envKey of envFallbackKeys) {
    const val = process.env[envKey]?.trim();
    if (val && !val.startsWith('MY_')) {
      return {
        source: 'server_env',
        credentials: { accessToken: val, [envKey]: val },
      };
    }
  }

  return { source: 'none', credentials: {} };
}

export function listUserMarketplaceConnections(userId: string) {
  const rows = db
    .prepare(`SELECT * FROM integration_connections WHERE user_id = ?`)
    .all(userId) as ConnectionRow[];
  const byProvider = new Map(rows.map((r) => [r.provider_id, r]));

  return INTEGRATION_PROVIDERS.map((spec) => {
    const row = byProvider.get(spec.id);
    const oauthConfig = getOAuthClientCredentials(spec.oauthProviderKey);
    const hasEnvFallback =
      spec.authMode !== 'built_in' &&
      spec.authMode !== 'workspace_oauth' &&
      spec.requiredEnvVars.some((envName) => {
        const clean = envName.replace(/\s*\(.*\)$/, '');
        const val = process.env[clean]?.trim();
        return Boolean(val && !val.startsWith('MY_') && !clean.includes('CLIENT_ID') && !clean.includes('CLIENT_SECRET'));
      });

    let grantedScopes: string[] = [];
    if (row?.granted_scopes_json) {
      try {
        const arr = JSON.parse(row.granted_scopes_json) as unknown[];
        grantedScopes = arr.map(String);
      } catch {
        grantedScopes = [];
      }
    }

    let status: 'connected' | 'requires_credentials' | 'requires_oauth' | 'manual_approval' | 'expired' | 'error' =
      spec.authMode === 'built_in'
        ? 'connected'
        : spec.authMode === 'mcp'
        ? 'manual_approval'
        : spec.authMode === 'workspace_oauth' || spec.authMode === 'oauth2'
        ? 'requires_oauth'
        : 'requires_credentials';

    if (row) {
      if (row.status === 'connected') {
        if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
          status = 'expired';
        } else {
          status = 'connected';
        }
      } else if (row.status === 'expired') {
        status = 'expired';
      } else if (row.status === 'error') {
        status = 'error';
      }
    } else if (hasEnvFallback) {
      status = 'connected';
    }

    const decryptedPreview = row?.encrypted_credentials
      ? decryptJsonSecret<Record<string, string>>(row.encrypted_credentials)
      : null;
    const maskedHint = decryptedPreview
      ? Object.values(decryptedPreview)
          .filter(Boolean)
          .map((v) => maskSecret(String(v)))
          .slice(0, 1)[0] || ''
      : '';

    return {
      ...spec,
      status,
      oauthConfigured: spec.authMode === 'workspace_oauth' ? true : oauthConfig.configured,
      accountLabel: row?.account_label || (hasEnvFallback ? 'Server key active' : ''),
      maskedSecretHint: maskedHint,
      grantedScopes,
      expiresAt: row?.expires_at || null,
      lastTestedAt: row?.last_tested_at || null,
      lastError: row?.last_error || null,
    };
  });
}

export function upsertUserConnection(params: {
  userId: string;
  providerId: string;
  authType: ConnectionRow['auth_type'];
  accountLabel: string;
  externalAccountId?: string | null;
  grantedScopes?: string[];
  credentials: Record<string, string>;
  refreshToken?: string | null;
  expiresInSeconds?: number | null;
}): ConnectionRow {
  const now = new Date().toISOString();
  const expiresAt =
    params.expiresInSeconds && Number.isFinite(params.expiresInSeconds)
      ? new Date(Date.now() + params.expiresInSeconds * 1000).toISOString()
      : null;

  const encryptedCredentials =
    Object.keys(params.credentials).length > 0 ? encryptJsonSecret(params.credentials) : '';
  const encryptedRefresh = params.refreshToken
    ? encryptJsonSecret({ refreshToken: params.refreshToken })
    : null;

  const existing = getUserConnectionRow(params.userId, params.providerId);
  const id = existing?.id || crypto.randomUUID();

  db.prepare(`
    INSERT INTO integration_connections (
      id, user_id, provider_id, auth_type, status, account_label, external_account_id,
      granted_scopes_json, encrypted_credentials, encrypted_refresh_token, expires_at,
      last_tested_at, last_error, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 'connected', ?, ?, ?, ?, COALESCE(?, NULL), ?, ?, NULL, ?, ?)
    ON CONFLICT(user_id, provider_id) DO UPDATE SET
      auth_type = excluded.auth_type,
      status = 'connected',
      account_label = excluded.account_label,
      external_account_id = excluded.external_account_id,
      granted_scopes_json = excluded.granted_scopes_json,
      encrypted_credentials = CASE
        WHEN excluded.encrypted_credentials != '' THEN excluded.encrypted_credentials
        ELSE integration_connections.encrypted_credentials
      END,
      encrypted_refresh_token = COALESCE(excluded.encrypted_refresh_token, integration_connections.encrypted_refresh_token),
      expires_at = excluded.expires_at,
      last_tested_at = excluded.last_tested_at,
      last_error = NULL,
      updated_at = excluded.updated_at
  `).run(
    id,
    params.userId,
    params.providerId,
    params.authType,
    params.accountLabel.slice(0, 120),
    params.externalAccountId || null,
    JSON.stringify(params.grantedScopes || []),
    encryptedCredentials,
    encryptedRefresh,
    expiresAt,
    now,
    existing?.created_at || now,
    now
  );

  return getUserConnectionRow(params.userId, params.providerId)!;
}

export async function disconnectAndRevokeUserConnection(
  userId: string,
  providerId: string
): Promise<{ disconnected: boolean; remoteRevoked: boolean }> {
  const existing = getUserConnectionRow(userId, providerId);
  if (!existing) {
    return { disconnected: false, remoteRevoked: false };
  }

  let remoteRevoked = false;
  const creds = decryptJsonSecret<Record<string, string>>(existing.encrypted_credentials);

  try {
    if (providerId === 'slack' && creds?.accessToken) {
      const r = await safeFetchHttps('https://slack.com/api/auth.revoke', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${creds.accessToken}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
      });
      remoteRevoked = r.ok;
    } else if (providerId === 'asana' && creds?.accessToken) {
      const cfg = getOAuthClientCredentials('asana');
      if (cfg.configured) {
        const r = await safeFetchHttps('https://app.asana.com/-/oauth_revoke', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: cfg.clientId,
            client_secret: cfg.clientSecret,
            token: creds.accessToken,
          }),
        });
        remoteRevoked = r.ok;
      }
    }
  } catch {
    // Non-fatal: always delete local encrypted tokens regardless of remote revocation error
  }

  db.prepare(`DELETE FROM integration_connections WHERE user_id = ? AND provider_id = ?`).run(
    userId,
    providerId
  );
  return { disconnected: true, remoteRevoked };
}

export async function refreshOAuthConnection(
  userId: string,
  providerId: string
): Promise<{ ok: boolean; expiresAt?: string | null; error?: string }> {
  const spec = getProviderSpec(providerId);
  const existing = getUserConnectionRow(userId, providerId);
  if (!spec || !existing) {
    return { ok: false, error: 'Connection not found.' };
  }
  const refreshObj = decryptJsonSecret<{ refreshToken?: string }>(existing.encrypted_refresh_token);
  if (!refreshObj?.refreshToken || !spec.oauthTokenUrl || !spec.oauthProviderKey) {
    return { ok: false, error: 'This connection does not have a server-side OAuth refresh token.' };
  }
  const cfg = getOAuthClientCredentials(spec.oauthProviderKey);
  if (!cfg.configured) {
    return { ok: false, error: `OAuth client credentials for ${spec.name} are not configured.` };
  }

  try {
    const res = await safeFetchHttps(spec.oauthTokenUrl, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshObj.refreshToken,
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
      }),
    });
    const data = (await res.json()) as Record<string, unknown>;
    if (!res.ok || !data.access_token) {
      const errMsg = String(data.error_description || data.error || `HTTP ${res.status}`);
      db.prepare(`UPDATE integration_connections SET status = 'expired', last_error = ?, updated_at = ? WHERE id = ?`).run(
        errMsg.slice(0, 300),
        new Date().toISOString(),
        existing.id
      );
      return { ok: false, error: errMsg };
    }

    const updated = upsertUserConnection({
      userId,
      providerId,
      authType: 'oauth2',
      accountLabel: existing.account_label || spec.name,
      externalAccountId: existing.external_account_id,
      grantedScopes: existing.granted_scopes_json ? JSON.parse(existing.granted_scopes_json) : spec.requiredScopes,
      credentials: { accessToken: String(data.access_token) },
      refreshToken: data.refresh_token ? String(data.refresh_token) : refreshObj.refreshToken,
      expiresInSeconds: data.expires_in ? Number(data.expires_in) : null,
    });
    return { ok: true, expiresAt: updated.expires_at };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Token refresh failed.' };
  }
}

export async function testUserConnection(
  userId: string,
  providerId: string,
  googleWorkspaceToken?: string
): Promise<{ ok: boolean; status: string; message: string; accountLabel?: string }> {
  const spec = getProviderSpec(providerId);
  if (!spec) return { ok: false, status: 'error', message: 'Unknown integration provider.' };
  const now = new Date().toISOString();

  if (spec.authMode === 'workspace_oauth') {
    if (!googleWorkspaceToken) {
      return {
        ok: false,
        status: 'requires_oauth',
        message: 'Connect Google Workspace in your browser to verify live access.',
      };
    }
    try {
      const endpoint =
        providerId === 'gmail'
          ? 'https://gmail.googleapis.com/gmail/v1/users/me/profile'
          : providerId === 'google_calendar'
          ? 'https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=1'
          : 'https://www.googleapis.com/drive/v3/about?fields=user';
      const r = await safeFetchHttps(endpoint, {
        headers: { Authorization: `Bearer ${googleWorkspaceToken}` },
      });
      if (!r.ok) {
        return { ok: false, status: 'expired', message: `Google API returned HTTP ${r.status}. Reconnect Workspace.` };
      }
      return { ok: true, status: 'connected', message: `${spec.name} OAuth session verified live.` };
    } catch (err) {
      return { ok: false, status: 'error', message: err instanceof Error ? err.message : 'Google Workspace test failed.' };
    }
  }

  const resolved = resolveUserIntegrationCredential(userId, providerId, spec.requiredEnvVars);
  if (resolved.source === 'none') {
    return { ok: false, status: 'requires_credentials', message: `No credentials connected for ${spec.name}.` };
  }

  let ok = false;
  let message = '';
  let detectedLabel = '';

  try {
    if (providerId === 'github') {
      const r = await safeFetchHttps('https://api.github.com/user', {
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${resolved.credentials.accessToken}`,
          'User-Agent': 'ZappAI-Connector/1.0',
        },
      });
      const json = (await r.json()) as { login?: string; message?: string };
      ok = r.ok;
      detectedLabel = json.login ? `@${json.login}` : '';
      message = ok ? `Connected as @${json.login || 'github-user'}` : json.message || `GitHub HTTP ${r.status}`;
    } else if (providerId === 'slack') {
      const r = await safeFetchHttps('https://slack.com/api/auth.test', {
        method: 'POST',
        headers: { Authorization: `Bearer ${resolved.credentials.accessToken}` },
      });
      const json = (await r.json()) as { ok?: boolean; team?: string; user?: string; error?: string };
      ok = Boolean(json.ok);
      detectedLabel = json.team || '';
      message = ok ? `Slack workspace "${json.team}" verified` : json.error || `Slack HTTP ${r.status}`;
    } else if (providerId === 'notion') {
      const r = await safeFetchHttps('https://api.notion.com/v1/users/me', {
        headers: {
          Authorization: `Bearer ${resolved.credentials.accessToken}`,
          'Notion-Version': '2022-06-28',
        },
      });
      const json = (await r.json()) as { name?: string; message?: string };
      ok = r.ok;
      detectedLabel = json.name || '';
      message = ok ? `Notion integration "${json.name || 'Workspace'}" active` : json.message || `Notion HTTP ${r.status}`;
    } else if (providerId === 'microsoft_outlook' || providerId === 'microsoft_onedrive') {
      const r = await safeFetchHttps('https://graph.microsoft.com/v1.0/me', {
        headers: { Authorization: `Bearer ${resolved.credentials.accessToken}` },
      });
      const json = (await r.json()) as { userPrincipalName?: string; displayName?: string };
      ok = r.ok;
      detectedLabel = json.userPrincipalName || json.displayName || '';
      message = ok ? `Microsoft Graph connected (${detectedLabel})` : `Microsoft Graph HTTP ${r.status}`;
    } else if (providerId === 'trello') {
      const apiKey = resolved.credentials.apiKey || process.env.TRELLO_API_KEY || '';
      const token = resolved.credentials.token || process.env.TRELLO_TOKEN || '';
      const r = await safeFetchHttps(
        `https://api.trello.com/1/members/me?key=${encodeURIComponent(apiKey)}&token=${encodeURIComponent(token)}`
      );
      const json = (await r.json()) as { username?: string };
      ok = r.ok;
      detectedLabel = json.username ? `@${json.username}` : '';
      message = ok ? `Trello account @${json.username} verified` : `Trello HTTP ${r.status}`;
    } else if (providerId === 'asana') {
      const r = await safeFetchHttps('https://app.asana.com/api/1.0/users/me', {
        headers: { Authorization: `Bearer ${resolved.credentials.accessToken}` },
      });
      const json = (await r.json()) as { data?: { name?: string; email?: string } };
      ok = r.ok;
      detectedLabel = json.data?.email || json.data?.name || '';
      message = ok ? `Asana connected (${detectedLabel})` : `Asana HTTP ${r.status}`;
    } else if (providerId === 'hubspot') {
      const r = await safeFetchHttps('https://api.hubapi.com/crm/v3/objects/contacts?limit=1', {
        headers: { Authorization: `Bearer ${resolved.credentials.accessToken}` },
      });
      ok = r.ok;
      message = ok ? 'HubSpot CRM Private App verified.' : `HubSpot HTTP ${r.status}`;
    } else if (providerId === 'zendesk') {
      const sub = (resolved.credentials.subdomain || process.env.ZENDESK_SUBDOMAIN || '').replace(/[^a-zA-Z0-9-]/g, '');
      const email = resolved.credentials.email || process.env.ZENDESK_EMAIL || '';
      const apiToken = resolved.credentials.apiToken || process.env.ZENDESK_API_TOKEN || '';
      const auth = Buffer.from(`${email}/token:${apiToken}`).toString('base64');
      const r = await safeFetchHttps(`https://${sub}.zendesk.com/api/v2/users/me.json`, {
        headers: { Authorization: `Basic ${auth}` },
      });
      ok = r.ok;
      message = ok ? `Zendesk (${sub}.zendesk.com) verified.` : `Zendesk HTTP ${r.status}`;
    } else if (providerId === 'n8n') {
      const base = (resolved.credentials.baseUrl || process.env.N8N_API_URL || '').replace(/\/+$/, '');
      const apiKey = resolved.credentials.apiKey || process.env.N8N_API_KEY || '';
      const r = await safeFetchHttps(`${base}/api/v1/workflows?limit=1`, {
        headers: apiKey ? { 'X-N8N-API-KEY': apiKey } : {},
      });
      ok = r.ok;
      message = ok ? `n8n instance verified.` : `n8n HTTP ${r.status}`;
    } else if (providerId === 'zapier') {
      const hookUrl = resolved.credentials.webhookUrl || process.env.ZAPIER_WEBHOOK_URL || '';
      ok = hookUrl.startsWith('https://hooks.zapier.com/');
      message = ok ? 'Zapier HTTPS Catch Hook URL validated.' : 'Zapier webhook URL must start with https://hooks.zapier.com/';
    } else {
      ok = true;
      message = `${spec.name} is configured.`;
    }
  } catch (err) {
    ok = false;
    message = redactSecretsInText(err instanceof Error ? err.message : 'Upstream connection test failed.');
  }

  db.prepare(`
    UPDATE integration_connections
    SET status = ?, account_label = COALESCE(NULLIF(?, ''), account_label), last_tested_at = ?, last_error = ?, updated_at = ?
    WHERE user_id = ? AND provider_id = ?
  `).run(ok ? 'connected' : 'error', detectedLabel, now, ok ? null : message.slice(0, 300), now, userId, providerId);

  return {
    ok,
    status: ok ? 'connected' : 'error',
    message,
    accountLabel: detectedLabel || undefined,
  };
}

// ==================== 3P OAUTH PKCE + STATE HELPERS ====================

const OAUTH_COOKIE_NAME = 'zapp_3p_oauth';
const OAUTH_KEY_DIR = path.resolve(process.cwd(), 'data');
const OAUTH_DEV_KEY_PATH = path.resolve(OAUTH_KEY_DIR, '.oauth_hmac_key');
let cachedOAuthDevKey: string | null = null;

function consumeOAuthNonceOnce(nonce: string): boolean {
  const nowIso = new Date().toISOString();
  db.prepare(`DELETE FROM oauth_consumed_nonces WHERE expires_at <= ?`).run(nowIso);
  const expiresIso = new Date(Date.now() + 15 * 60 * 1000).toISOString();
  const res = db
    .prepare(`INSERT OR IGNORE INTO oauth_consumed_nonces (nonce, expires_at, consumed_at) VALUES (?, ?, ?)`)
    .run(nonce, expiresIso, nowIso);
  return res.changes === 1;
}

function getOAuthCookieSigningKey(): Buffer {
  const envSecret = process.env.SESSION_SECRET?.trim() || process.env.INTEGRATION_ENCRYPTION_KEY?.trim();
  if (envSecret) {
    return crypto.createHash('sha256').update(`oauth-cookie:${envSecret}`).digest();
  }
  if (!cachedOAuthDevKey) {
    if (!fs.existsSync(OAUTH_KEY_DIR)) {
      fs.mkdirSync(OAUTH_KEY_DIR, { recursive: true });
    }
    if (fs.existsSync(OAUTH_DEV_KEY_PATH)) {
      const existing = fs.readFileSync(OAUTH_DEV_KEY_PATH, 'utf8').trim();
      if (/^[0-9a-fA-F]{64}$/.test(existing)) {
        cachedOAuthDevKey = existing;
      }
    }
    if (!cachedOAuthDevKey) {
      cachedOAuthDevKey = crypto.randomBytes(32).toString('hex');
      fs.writeFileSync(OAUTH_DEV_KEY_PATH, cachedOAuthDevKey, { mode: 0o600 });
    }
  }
  return crypto.createHash('sha256').update(`oauth-cookie:${cachedOAuthDevKey}`).digest();
}

export function buildOAuthPkceUrl(params: {
  userId: string;
  providerId: string;
  appOrigin: string;
}): { authorizeUrl: string; state: string; cookieHeaderValue: string } {
  const spec = getProviderSpec(params.providerId);
  if (!spec || spec.authMode !== 'oauth2' || !spec.oauthProviderKey || !spec.oauthAuthorizeUrl) {
    throw new Error(`Provider "${params.providerId}" does not support 3P OAuth.`);
  }
  const cfg = getOAuthClientCredentials(spec.oauthProviderKey);
  if (!cfg.configured) {
    throw new Error(
      `${spec.name} OAuth requires ${spec.requiredEnvVars.slice(0, 2).join(' & ')} on the server, or connect via personal API/access token.`
    );
  }

  const nonce = crypto.randomBytes(16).toString('base64url');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  const stateRaw = JSON.stringify({ p: spec.id, u: params.userId, n: nonce, t: Date.now() });
  const stateB64 = Buffer.from(stateRaw, 'utf8').toString('base64url');
  const stateSig = crypto.createHmac('sha256', getOAuthCookieSigningKey()).update(stateB64).digest('base64url');
  const state = `${stateB64}.${stateSig}`;

  const baseAppUrl = (process.env.APP_URL?.trim() || params.appOrigin).replace(/\/+$/, '');
  const redirectUri = `${baseAppUrl}/auth/callback`;

  const cookiePayload = Buffer.from(
    JSON.stringify({ n: nonce, cv: codeVerifier, p: spec.id, u: params.userId, ru: redirectUri }),
    'utf8'
  ).toString('base64url');
  const cookieSig = crypto.createHmac('sha256', getOAuthCookieSigningKey()).update(cookiePayload).digest('base64url');
  const cookieValue = `${cookiePayload}.${cookieSig}`;
  // OAuth cross-site redirect requirement: SameSite=None; Secure; HttpOnly WITHOUT Partitioned attribute
  const cookieHeaderValue = `${OAUTH_COOKIE_NAME}=${cookieValue}; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=600`;

  const url = new URL(spec.oauthAuthorizeUrl);
  url.searchParams.set('client_id', cfg.clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('state', state);

  if (spec.oauthProviderKey === 'microsoft' || spec.oauthProviderKey === 'asana' || spec.oauthProviderKey === 'github') {
    url.searchParams.set('code_challenge', codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
  }
  if (spec.oauthProviderKey === 'notion') {
    url.searchParams.set('owner', 'user');
  }
  if (spec.requiredScopes.length > 0 && spec.oauthProviderKey !== 'notion') {
    url.searchParams.set('scope', spec.requiredScopes.join(spec.oauthProviderKey === 'slack' ? ',' : ' '));
  }

  return { authorizeUrl: url.toString(), state, cookieHeaderValue };
}

export function parseCookieHeader(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) {
      return part.slice(idx + 1).trim();
    }
  }
  return null;
}

export async function handleThreePartyOAuthCallback(params: {
  code: string;
  state: string;
  cookieHeader: string | undefined;
}): Promise<{ ok: boolean; providerId?: string; message: string; clearCookieHeader: string }> {
  const clearCookieHeader = `${OAUTH_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=0`;

  const stateParts = String(params.state || '').split('.');
  if (stateParts.length !== 2) {
    return { ok: false, message: 'Invalid OAuth state format.', clearCookieHeader };
  }
  const [stateB64, stateSig] = stateParts;
  const expectedStateSig = crypto.createHmac('sha256', getOAuthCookieSigningKey()).update(stateB64).digest('base64url');
  if (
    stateSig.length !== expectedStateSig.length ||
    !crypto.timingSafeEqual(Buffer.from(stateSig), Buffer.from(expectedStateSig))
  ) {
    return { ok: false, message: 'OAuth state signature verification failed.', clearCookieHeader };
  }

  const rawCookie = parseCookieHeader(params.cookieHeader, OAUTH_COOKIE_NAME);
  if (!rawCookie || !rawCookie.includes('.')) {
    return { ok: false, message: 'Missing or expired OAuth verification cookie.', clearCookieHeader };
  }
  const [cookieB64, cookieSig] = rawCookie.split('.');
  const expectedCookieSig = crypto
    .createHmac('sha256', getOAuthCookieSigningKey())
    .update(cookieB64)
    .digest('base64url');
  if (
    cookieSig.length !== expectedCookieSig.length ||
    !crypto.timingSafeEqual(Buffer.from(cookieSig), Buffer.from(expectedCookieSig))
  ) {
    return { ok: false, message: 'OAuth cookie signature mismatch.', clearCookieHeader };
  }

  const stateData = JSON.parse(Buffer.from(stateB64, 'base64url').toString('utf8')) as {
    p: string;
    u: string;
    n: string;
    t: number;
  };
  const cookieData = JSON.parse(Buffer.from(cookieB64, 'base64url').toString('utf8')) as {
    n: string;
    cv: string;
    p: string;
    u: string;
    ru: string;
  };

  if (
    Date.now() - Number(stateData.t || 0) > 10 * 60 * 1000 ||
    stateData.p !== cookieData.p ||
    stateData.u !== cookieData.u ||
    stateData.n.length !== cookieData.n.length ||
    !crypto.timingSafeEqual(Buffer.from(stateData.n), Buffer.from(cookieData.n))
  ) {
    return { ok: false, message: 'OAuth CSRF nonce validation failed.', clearCookieHeader };
  }
  if (!consumeOAuthNonceOnce(stateData.n)) {
    return { ok: false, message: 'OAuth state nonce already used.', clearCookieHeader };
  }

  const spec = getProviderSpec(stateData.p);
  if (!spec || !spec.oauthTokenUrl || !spec.oauthProviderKey) {
    return { ok: false, message: 'Unsupported OAuth provider.', clearCookieHeader };
  }
  const cfg = getOAuthClientCredentials(spec.oauthProviderKey);
  if (!cfg.configured) {
    return { ok: false, message: `Server OAuth credentials missing for ${spec.name}.`, clearCookieHeader };
  }

  let res: Response;
  if (spec.oauthProviderKey === 'notion') {
    const basic = Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString('base64');
    res = await safeFetchHttps(spec.oauthTokenUrl, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        code: params.code,
        redirect_uri: cookieData.ru,
      }),
    });
  } else {
    const bodyParams = new URLSearchParams({
      grant_type: 'authorization_code',
      code: params.code,
      redirect_uri: cookieData.ru,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
    });
    if (['microsoft', 'asana', 'github'].includes(spec.oauthProviderKey)) {
      bodyParams.set('code_verifier', cookieData.cv);
    }
    res = await safeFetchHttps(spec.oauthTokenUrl, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: bodyParams,
    });
  }

  const tokenData = (await res.json()) as Record<string, unknown>;
  const accessToken = String(tokenData.access_token || '');
  if (!res.ok || !accessToken) {
    return {
      ok: false,
      providerId: spec.id,
      message: String(tokenData.error_description || tokenData.error || `Token exchange failed (${res.status}).`),
      clearCookieHeader,
    };
  }

  const grantedScopes =
    typeof tokenData.scope === 'string'
      ? tokenData.scope.split(/[\s,]+/).filter(Boolean)
      : spec.requiredScopes;
  const accountLabel =
    String(
      tokenData.workspace_name ||
        (tokenData.team && typeof tokenData.team === 'object' ? (tokenData.team as { name?: string }).name : '') ||
        spec.name
    );

  upsertUserConnection({
    userId: stateData.u,
    providerId: spec.id,
    authType: 'oauth2',
    accountLabel,
    grantedScopes,
    credentials: { accessToken },
    refreshToken: tokenData.refresh_token ? String(tokenData.refresh_token) : null,
    expiresInSeconds: tokenData.expires_in ? Number(tokenData.expires_in) : null,
  });

  // Also keep sibling Microsoft OneDrive/Outlook synced if using shared Microsoft Graph OAuth
  if (spec.oauthProviderKey === 'microsoft') {
    const sibling = spec.id === 'microsoft_outlook' ? 'microsoft_onedrive' : 'microsoft_outlook';
    upsertUserConnection({
      userId: stateData.u,
      providerId: sibling,
      authType: 'oauth2',
      accountLabel,
      grantedScopes,
      credentials: { accessToken },
      refreshToken: tokenData.refresh_token ? String(tokenData.refresh_token) : null,
      expiresInSeconds: tokenData.expires_in ? Number(tokenData.expires_in) : null,
    });
  }

  return {
    ok: true,
    providerId: spec.id,
    message: `${spec.name} connected securely.`,
    clearCookieHeader,
  };
}
