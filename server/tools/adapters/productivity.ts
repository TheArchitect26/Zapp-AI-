import { resolveUserIntegrationCredential } from '../../services/connections.ts';
import { assertSafeExternalHttpsUrl, safeFetchHttps } from '../security.ts';
import type { ToolDefinitionSpec, ToolExecutionContext } from '../types.ts';

function missingWorkspaceTokenResult(serviceName: string) {
  return {
    status: 'requires_credentials' as const,
    code: 'GOOGLE_WORKSPACE_OAUTH_REQUIRED',
    summary: `${serviceName} requires authorizing Google Workspace in Zapp AI first.`,
    error: 'Missing active Google Workspace OAuth access token in session.',
  };
}

function resolveBearer(
  ctx: ToolExecutionContext,
  providerId: string,
  envFallbacks: string[]
): string | null {
  const res = resolveUserIntegrationCredential(ctx.userId, providerId, envFallbacks);
  return res.credentials.accessToken || null;
}

export const PRODUCTIVITY_TOOLS: ToolDefinitionSpec[] = [
  {
    id: 'gmail_messages',
    name: 'Gmail Connector',
    version: '1.0.0',
    provider: 'google-gmail',
    category: 'productivity',
    riskLevel: 'external_comms',
    description: 'Search/read Gmail threads or send an email (sending requires explicit user confirmation & approval).',
    authRequirement: 'workspace_oauth',
    connectionProviderId: 'gmail',
    requiredPermissions: ['gmail.readonly', 'gmail.send'],
    supportedAgentTypes: ['agent-business', 'agent-researcher', 'agent-architect'],
    defaultRequiresApproval: false,
    isApprovalRequiredForArgs: (args) => String(args.action || 'list') === 'send',
    defaultRateLimitPerMin: 20,
    timeoutMs: 12000,
    untrustedOutput: true,
    inputSchema: {
      action: '"list" | "read" | "send"',
      query: 'optional Gmail search string (for list)',
      messageId: 'string (for read)',
      to: 'recipient email (for send)',
      subject: 'email subject (for send)',
      body: 'email body text (for send)',
    },
    validateArgs: (args) => {
      const action = String(args.action || 'list');
      if (!['list', 'read', 'send'].includes(action)) {
        return { ok: false, error: 'action must be list, read, or send.' };
      }
      if (action === 'read' && !String(args.messageId || '').trim()) {
        return { ok: false, error: 'messageId is required for read.' };
      }
      if (action === 'send') {
        const to = String(args.to || '').trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
          return { ok: false, error: 'Valid recipient email "to" is required.' };
        }
        if (!String(args.subject || '').trim() || !String(args.body || '').trim()) {
          return { ok: false, error: 'subject and body are required for send.' };
        }
      }
      return { ok: true };
    },
    execute: async (ctx, args) => {
      const token = ctx.googleWorkspaceToken?.trim();
      if (!token) return missingWorkspaceTokenResult('Gmail');
      const action = String(args.action || 'list');

      if (action === 'list') {
        const q = String(args.query || '').trim();
        const url = `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=10${
          q ? `&q=${encodeURIComponent(q)}` : ''
        }`;
        const res = await safeFetchHttps(url, { headers: { Authorization: `Bearer ${token}` } }, ctx.signal);
        const data = (await res.json()) as Record<string, unknown>;
        if (!res.ok) {
          return {
            status: res.status === 401 ? 'requires_credentials' : 'failed',
            summary: `Gmail API returned HTTP ${res.status}.`,
            error: `Gmail HTTP ${res.status}`,
            data,
          };
        }
        const messages = Array.isArray(data.messages) ? data.messages : [];
        return {
          status: 'executed',
          summary: `Retrieved ${messages.length} Gmail message ID(s).`,
          data,
          rawExternalText: JSON.stringify(data, null, 2),
        };
      }

      if (action === 'read') {
        const id = encodeURIComponent(String(args.messageId).trim());
        const res = await safeFetchHttps(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata`,
          { headers: { Authorization: `Bearer ${token}` } },
          ctx.signal
        );
        const data = await res.json();
        return {
          status: res.ok ? 'executed' : 'failed',
          summary: res.ok ? `Read Gmail message ${args.messageId}.` : `Gmail read returned HTTP ${res.status}.`,
          data,
          rawExternalText: JSON.stringify(data, null, 2),
          ...(res.ok ? {} : { error: `Gmail HTTP ${res.status}` }),
        };
      }

      const rawMime = [
        `To: ${String(args.to).replace(/[\r\n]/g, '')}`,
        `Subject: ${String(args.subject).replace(/[\r\n]/g, '')}`,
        'Content-Type: text/plain; charset="UTF-8"',
        '',
        String(args.body || ''),
      ].join('\r\n');
      const encoded = Buffer.from(rawMime, 'utf8').toString('base64url');
      const res = await safeFetchHttps(
        'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ raw: encoded }),
        },
        ctx.signal
      );
      const data = await res.json();
      return {
        status: res.ok ? 'executed' : 'failed',
        summary: res.ok ? `Sent Gmail message to ${args.to}.` : `Gmail send failed (HTTP ${res.status}).`,
        data,
        ...(res.ok ? {} : { error: `Gmail HTTP ${res.status}` }),
      };
    },
  },
  {
    id: 'google_calendar',
    name: 'Google Calendar Connector',
    version: '1.0.0',
    provider: 'google-calendar',
    category: 'productivity',
    riskLevel: 'data_mutation',
    description: 'List upcoming Google Calendar events or create new meetings (creation requires approval).',
    authRequirement: 'workspace_oauth',
    connectionProviderId: 'google_calendar',
    requiredPermissions: ['calendar.events'],
    supportedAgentTypes: ['agent-business', 'agent-architect'],
    defaultRequiresApproval: false,
    isApprovalRequiredForArgs: (args) => String(args.action || 'list') === 'create',
    defaultRateLimitPerMin: 20,
    timeoutMs: 12000,
    untrustedOutput: true,
    inputSchema: {
      action: '"list" | "create"',
      timeMin: 'optional ISO datetime (for list)',
      summary: 'event title (for create)',
      startIso: 'ISO start datetime (for create)',
      endIso: 'ISO end datetime (for create)',
      description: 'optional description',
    },
    validateArgs: (args) => {
      const action = String(args.action || 'list');
      if (!['list', 'create'].includes(action)) return { ok: false, error: 'action must be list or create.' };
      if (action === 'create') {
        if (!String(args.summary || '').trim() || !String(args.startIso || '').trim() || !String(args.endIso || '').trim()) {
          return { ok: false, error: 'summary, startIso, and endIso are required for create.' };
        }
      }
      return { ok: true };
    },
    execute: async (ctx, args) => {
      const token = ctx.googleWorkspaceToken?.trim();
      if (!token) return missingWorkspaceTokenResult('Google Calendar');
      const action = String(args.action || 'list');

      if (action === 'list') {
        const timeMin = String(args.timeMin || new Date().toISOString());
        const res = await safeFetchHttps(
          `https://www.googleapis.com/calendar/v3/calendars/primary/events?singleEvents=true&orderBy=startTime&maxResults=15&timeMin=${encodeURIComponent(
            timeMin
          )}`,
          { headers: { Authorization: `Bearer ${token}` } },
          ctx.signal
        );
        const data = (await res.json()) as { items?: unknown[] };
        return {
          status: res.ok ? 'executed' : 'failed',
          summary: res.ok
            ? `Listed ${Array.isArray(data.items) ? data.items.length : 0} Google Calendar event(s).`
            : `Calendar HTTP ${res.status}`,
          data,
          rawExternalText: JSON.stringify(data, null, 2),
          ...(res.ok ? {} : { error: `Calendar HTTP ${res.status}` }),
        };
      }

      const res = await safeFetchHttps(
        'https://www.googleapis.com/calendar/v3/calendars/primary/events',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            summary: String(args.summary).slice(0, 200),
            description: String(args.description || '').slice(0, 2000),
            start: { dateTime: String(args.startIso) },
            end: { dateTime: String(args.endIso) },
          }),
        },
        ctx.signal
      );
      const data = await res.json();
      return {
        status: res.ok ? 'executed' : 'failed',
        summary: res.ok ? `Created calendar event "${args.summary}".` : `Calendar create failed (HTTP ${res.status}).`,
        data,
        ...(res.ok ? {} : { error: `Calendar HTTP ${res.status}` }),
      };
    },
  },
  {
    id: 'google_drive',
    name: 'Google Drive Connector',
    version: '1.0.0',
    provider: 'google-drive',
    category: 'productivity',
    riskLevel: 'data_mutation',
    description: 'Search Google Drive files or create new text/markdown files in Drive (create requires approval).',
    authRequirement: 'workspace_oauth',
    connectionProviderId: 'google_drive',
    requiredPermissions: ['drive.readonly', 'drive.file'],
    supportedAgentTypes: ['agent-researcher', 'agent-business', 'agent-analyst'],
    defaultRequiresApproval: false,
    isApprovalRequiredForArgs: (args) => String(args.action || 'list') === 'create',
    defaultRateLimitPerMin: 20,
    timeoutMs: 12000,
    untrustedOutput: true,
    inputSchema: {
      action: '"list" | "create"',
      query: 'optional filename search term (for list)',
      name: 'filename (for create)',
      content: 'text content (for create)',
    },
    validateArgs: (args) => {
      const action = String(args.action || 'list');
      if (!['list', 'create'].includes(action)) return { ok: false, error: 'action must be list or create.' };
      if (action === 'create' && !String(args.name || '').trim()) {
        return { ok: false, error: 'name is required to create a Drive file.' };
      }
      return { ok: true };
    },
    execute: async (ctx, args) => {
      const token = ctx.googleWorkspaceToken?.trim();
      if (!token) return missingWorkspaceTokenResult('Google Drive');
      const action = String(args.action || 'list');

      if (action === 'list') {
        const queryTerm = String(args.query || '').replace(/'/g, "\\'");
        const q = queryTerm ? `trashed = false and name contains '${queryTerm}'` : 'trashed = false';
        const res = await safeFetchHttps(
          `https://www.googleapis.com/drive/v3/files?pageSize=15&fields=files(id,name,mimeType,modifiedTime,webViewLink)&q=${encodeURIComponent(
            q
          )}`,
          { headers: { Authorization: `Bearer ${token}` } },
          ctx.signal
        );
        const data = (await res.json()) as { files?: unknown[] };
        return {
          status: res.ok ? 'executed' : 'failed',
          summary: res.ok
            ? `Found ${Array.isArray(data.files) ? data.files.length : 0} Drive file(s).`
            : `Drive HTTP ${res.status}`,
          data,
          rawExternalText: JSON.stringify(data, null, 2),
          ...(res.ok ? {} : { error: `Drive HTTP ${res.status}` }),
        };
      }

      const boundary = `zapp_${Date.now()}`;
      const meta = JSON.stringify({ name: String(args.name), mimeType: 'text/plain' });
      const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n${String(
        args.content || ''
      )}\r\n--${boundary}--`;
      const res = await safeFetchHttps(
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': `multipart/related; boundary=${boundary}`,
          },
          body,
        },
        ctx.signal
      );
      const data = await res.json();
      return {
        status: res.ok ? 'executed' : 'failed',
        summary: res.ok ? `Uploaded "${args.name}" to Google Drive.` : `Drive upload failed (HTTP ${res.status}).`,
        data,
        ...(res.ok ? {} : { error: `Drive HTTP ${res.status}` }),
      };
    },
  },
  {
    id: 'outlook_mail',
    name: 'Microsoft Outlook Connector',
    version: '1.0.0',
    provider: 'microsoft-graph',
    category: 'productivity',
    riskLevel: 'external_comms',
    description: 'Read Microsoft Outlook messages & calendar or send mail via Microsoft Graph.',
    authRequirement: 'user_oauth',
    connectionProviderId: 'microsoft_outlook',
    supportedAgentTypes: ['agent-business', 'agent-researcher'],
    defaultRequiresApproval: false,
    isApprovalRequiredForArgs: (args) => String(args.action || 'list') === 'send',
    defaultRateLimitPerMin: 20,
    timeoutMs: 12000,
    untrustedOutput: true,
    inputSchema: {
      action: '"list" | "calendar" | "send"',
      to: 'recipient email (for send)',
      subject: 'subject (for send)',
      body: 'message text (for send)',
    },
    validateArgs: (args) => {
      const action = String(args.action || 'list');
      if (!['list', 'calendar', 'send'].includes(action)) return { ok: false, error: 'action must be list, calendar, or send.' };
      if (action === 'send' && (!String(args.to || '').includes('@') || !String(args.subject || '').trim())) {
        return { ok: false, error: 'Valid to and subject are required for send.' };
      }
      return { ok: true };
    },
    execute: async (ctx, args) => {
      const token = resolveBearer(ctx, 'microsoft_outlook', ['MICROSOFT_GRAPH_TOKEN']);
      if (!token) {
        return {
          status: 'requires_credentials',
          code: 'MICROSOFT_NOT_CONNECTED',
          summary: 'Connect Microsoft Outlook in Integrations before invoking Outlook tools.',
          error: 'Microsoft Outlook not connected.',
        };
      }
      const action = String(args.action || 'list');
      if (action === 'send') {
        const res = await safeFetchHttps(
          'https://graph.microsoft.com/v1.0/me/sendMail',
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              message: {
                subject: String(args.subject),
                body: { contentType: 'Text', content: String(args.body || '') },
                toRecipients: [{ emailAddress: { address: String(args.to) } }],
              },
            }),
          },
          ctx.signal
        );
        return {
          status: res.ok ? 'executed' : 'failed',
          summary: res.ok ? `Sent Outlook mail to ${args.to}.` : `Outlook send returned HTTP ${res.status}.`,
          data: { status: res.status },
          ...(res.ok ? {} : { error: `Microsoft Graph HTTP ${res.status}` }),
        };
      }
      const endpoint =
        action === 'calendar'
          ? 'https://graph.microsoft.com/v1.0/me/events?$top=10&$select=subject,start,end'
          : 'https://graph.microsoft.com/v1.0/me/messages?$top=10&$select=subject,from,receivedDateTime,bodyPreview';
      const res = await safeFetchHttps(endpoint, { headers: { Authorization: `Bearer ${token}` } }, ctx.signal);
      const data = await res.json();
      return {
        status: res.ok ? 'executed' : 'failed',
        summary: res.ok ? `Fetched Microsoft Graph ${action}.` : `Outlook API returned HTTP ${res.status}.`,
        data,
        rawExternalText: JSON.stringify(data, null, 2),
        ...(res.ok ? {} : { error: `Microsoft Graph HTTP ${res.status}` }),
      };
    },
  },
  {
    id: 'onedrive_files',
    name: 'Microsoft OneDrive Connector',
    version: '1.0.0',
    provider: 'microsoft-onedrive',
    category: 'productivity',
    riskLevel: 'read_only',
    description: 'List or search files inside Microsoft OneDrive.',
    authRequirement: 'user_oauth',
    connectionProviderId: 'microsoft_onedrive',
    supportedAgentTypes: ['agent-researcher', 'agent-business', 'agent-analyst'],
    defaultRequiresApproval: false,
    defaultRateLimitPerMin: 20,
    timeoutMs: 12000,
    untrustedOutput: true,
    inputSchema: { query: 'optional filename search string' },
    validateArgs: () => ({ ok: true }),
    execute: async (ctx, args) => {
      const token = resolveBearer(ctx, 'microsoft_onedrive', ['MICROSOFT_GRAPH_TOKEN']);
      if (!token) {
        return {
          status: 'requires_credentials',
          code: 'ONEDRIVE_NOT_CONNECTED',
          summary: 'Connect Microsoft OneDrive in Integrations first.',
          error: 'OneDrive not connected.',
        };
      }
      const q = String(args.query || '').trim();
      const url = q
        ? `https://graph.microsoft.com/v1.0/me/drive/root/search(q='${encodeURIComponent(q)}')?$top=12`
        : 'https://graph.microsoft.com/v1.0/me/drive/root/children?$top=15';
      const res = await safeFetchHttps(url, { headers: { Authorization: `Bearer ${token}` } }, ctx.signal);
      const data = await res.json();
      return {
        status: res.ok ? 'executed' : 'failed',
        summary: res.ok ? 'Listed OneDrive files.' : `OneDrive returned HTTP ${res.status}.`,
        data,
        rawExternalText: JSON.stringify(data, null, 2),
        ...(res.ok ? {} : { error: `OneDrive HTTP ${res.status}` }),
      };
    },
  },
  {
    id: 'notion_docs',
    name: 'Notion Knowledge & Pages',
    version: '1.0.0',
    provider: 'notion',
    category: 'productivity',
    riskLevel: 'data_mutation',
    description: 'Search Notion pages/databases, read page blocks, or create pages (create requires approval).',
    authRequirement: 'user_oauth',
    connectionProviderId: 'notion',
    supportedAgentTypes: ['agent-researcher', 'agent-business', 'agent-architect'],
    defaultRequiresApproval: false,
    isApprovalRequiredForArgs: (args) => String(args.action || 'search') === 'create',
    defaultRateLimitPerMin: 20,
    timeoutMs: 12000,
    untrustedOutput: true,
    inputSchema: {
      action: '"search" | "read_blocks" | "create"',
      query: 'search term',
      pageId: 'Notion page UUID (for read_blocks or parent)',
      title: 'page title (for create)',
      content: 'paragraph text (for create)',
    },
    validateArgs: (args) => {
      const action = String(args.action || 'search');
      if (!['search', 'read_blocks', 'create'].includes(action)) {
        return { ok: false, error: 'action must be search, read_blocks, or create.' };
      }
      if (action === 'read_blocks' && !String(args.pageId || '').trim()) {
        return { ok: false, error: 'pageId is required for read_blocks.' };
      }
      if (action === 'create' && (!String(args.pageId || '').trim() || !String(args.title || '').trim())) {
        return { ok: false, error: 'Parent pageId and title are required for create.' };
      }
      return { ok: true };
    },
    execute: async (ctx, args) => {
      const token = resolveBearer(ctx, 'notion', ['NOTION_API_KEY']);
      if (!token) {
        return {
          status: 'requires_credentials',
          code: 'NOTION_NOT_CONNECTED',
          summary: 'Connect Notion in Integrations before calling Notion tools.',
          error: 'Notion API credentials missing.',
        };
      }
      const headers = {
        Authorization: `Bearer ${token}`,
        'Notion-Version': '2022-06-28',
        'Content-Type': 'application/json',
      };
      const action = String(args.action || 'search');
      if (action === 'search') {
        const res = await safeFetchHttps(
          'https://api.notion.com/v1/search',
          { method: 'POST', headers, body: JSON.stringify({ query: String(args.query || ''), page_size: 12 }) },
          ctx.signal
        );
        const data = await res.json();
        return {
          status: res.ok ? 'executed' : 'failed',
          summary: res.ok ? 'Searched Notion workspace.' : `Notion returned HTTP ${res.status}.`,
          data,
          rawExternalText: JSON.stringify(data, null, 2),
          ...(res.ok ? {} : { error: `Notion HTTP ${res.status}` }),
        };
      }
      if (action === 'read_blocks') {
        const res = await safeFetchHttps(
          `https://api.notion.com/v1/blocks/${encodeURIComponent(String(args.pageId).trim())}/children?page_size=25`,
          { headers },
          ctx.signal
        );
        const data = await res.json();
        return {
          status: res.ok ? 'executed' : 'failed',
          summary: res.ok ? `Read Notion blocks for ${args.pageId}.` : `Notion HTTP ${res.status}`,
          data,
          rawExternalText: JSON.stringify(data, null, 2),
        };
      }
      const res = await safeFetchHttps(
        'https://api.notion.com/v1/pages',
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            parent: { page_id: String(args.pageId).trim() },
            properties: {
              title: { title: [{ text: { content: String(args.title).slice(0, 200) } }] },
            },
            children: args.content
              ? [
                  {
                    object: 'block',
                    type: 'paragraph',
                    paragraph: { rich_text: [{ type: 'text', text: { content: String(args.content).slice(0, 1800) } }] },
                  },
                ]
              : [],
          }),
        },
        ctx.signal
      );
      const data = await res.json();
      return {
        status: res.ok ? 'executed' : 'failed',
        summary: res.ok ? `Created Notion page "${args.title}".` : `Notion create failed (HTTP ${res.status}).`,
        data,
      };
    },
  },
  {
    id: 'slack_workspace',
    name: 'Slack Channels & Messaging',
    version: '1.0.0',
    provider: 'slack',
    category: 'productivity',
    riskLevel: 'external_comms',
    description: 'List Slack channels, read channel history, or post messages (posting requires approval).',
    authRequirement: 'user_oauth',
    connectionProviderId: 'slack',
    supportedAgentTypes: ['agent-business', 'agent-developer', 'agent-architect'],
    defaultRequiresApproval: false,
    isApprovalRequiredForArgs: (args) => String(args.action || 'list_channels') === 'post',
    defaultRateLimitPerMin: 20,
    timeoutMs: 12000,
    untrustedOutput: true,
    inputSchema: {
      action: '"list_channels" | "history" | "post"',
      channelId: 'Slack channel ID (for history or post)',
      text: 'message text (for post)',
    },
    validateArgs: (args) => {
      const action = String(args.action || 'list_channels');
      if (!['list_channels', 'history', 'post'].includes(action)) {
        return { ok: false, error: 'action must be list_channels, history, or post.' };
      }
      if ((action === 'history' || action === 'post') && !String(args.channelId || '').trim()) {
        return { ok: false, error: 'channelId is required.' };
      }
      if (action === 'post' && !String(args.text || '').trim()) {
        return { ok: false, error: 'text is required for post.' };
      }
      return { ok: true };
    },
    execute: async (ctx, args) => {
      const token = resolveBearer(ctx, 'slack', ['SLACK_BOT_TOKEN']);
      if (!token) {
        return {
          status: 'requires_credentials',
          code: 'SLACK_NOT_CONNECTED',
          summary: 'Connect Slack in Integrations before invoking Slack tools.',
          error: 'Slack token not connected.',
        };
      }
      const action = String(args.action || 'list_channels');
      if (action === 'list_channels') {
        const res = await safeFetchHttps(
          'https://slack.com/api/conversations.list?types=public_channel,private_channel&limit=25',
          { headers: { Authorization: `Bearer ${token}` } },
          ctx.signal
        );
        const data = (await res.json()) as { ok?: boolean; error?: string; channels?: unknown[] };
        return {
          status: data.ok ? 'executed' : 'failed',
          summary: data.ok ? `Listed ${(data.channels || []).length} Slack channel(s).` : `Slack error: ${data.error}`,
          data,
          rawExternalText: JSON.stringify(data, null, 2),
        };
      }
      if (action === 'history') {
        const res = await safeFetchHttps(
          `https://slack.com/api/conversations.history?channel=${encodeURIComponent(
            String(args.channelId).trim()
          )}&limit=15`,
          { headers: { Authorization: `Bearer ${token}` } },
          ctx.signal
        );
        const data = (await res.json()) as { ok?: boolean; error?: string; messages?: unknown[] };
        return {
          status: data.ok ? 'executed' : 'failed',
          summary: data.ok ? `Fetched Slack messages.` : `Slack error: ${data.error}`,
          data,
          rawExternalText: JSON.stringify(data, null, 2),
        };
      }
      const res = await safeFetchHttps(
        'https://slack.com/api/chat.postMessage',
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ channel: String(args.channelId).trim(), text: String(args.text).slice(0, 3000) }),
        },
        ctx.signal
      );
      const data = (await res.json()) as { ok?: boolean; error?: string };
      return {
        status: data.ok ? 'executed' : 'failed',
        summary: data.ok ? `Posted message to Slack channel ${args.channelId}.` : `Slack error: ${data.error}`,
        data,
      };
    },
  },
  {
    id: 'trello_board',
    name: 'Trello Boards & Cards',
    version: '1.0.0',
    provider: 'trello',
    category: 'productivity',
    riskLevel: 'data_mutation',
    description: 'List Trello boards/lists or create a card (create_card requires approval).',
    authRequirement: 'user_api_key',
    connectionProviderId: 'trello',
    supportedAgentTypes: ['agent-business', 'agent-developer'],
    defaultRequiresApproval: false,
    isApprovalRequiredForArgs: (args) => String(args.action || 'boards') === 'create_card',
    defaultRateLimitPerMin: 20,
    timeoutMs: 12000,
    untrustedOutput: true,
    inputSchema: {
      action: '"boards" | "lists" | "create_card"',
      boardId: 'Trello board ID (for lists)',
      listId: 'Trello list ID (for create_card)',
      name: 'card title (for create_card)',
      desc: 'optional card description',
    },
    validateArgs: (args) => {
      const action = String(args.action || 'boards');
      if (!['boards', 'lists', 'create_card'].includes(action)) return { ok: false, error: 'Invalid Trello action.' };
      if (action === 'lists' && !String(args.boardId || '').trim()) return { ok: false, error: 'boardId is required.' };
      if (action === 'create_card' && (!String(args.listId || '').trim() || !String(args.name || '').trim())) {
        return { ok: false, error: 'listId and name are required.' };
      }
      return { ok: true };
    },
    execute: async (ctx, args) => {
      const resolved = resolveUserIntegrationCredential(ctx.userId, 'trello', []);
      const apiKey = resolved.credentials.apiKey || process.env.TRELLO_API_KEY?.trim() || '';
      const token = resolved.credentials.token || process.env.TRELLO_TOKEN?.trim() || '';
      if (!apiKey || !token || apiKey.startsWith('MY_')) {
        return {
          status: 'requires_credentials',
          code: 'TRELLO_NOT_CONNECTED',
          summary: 'Connect your Trello API Key and Token in Integrations first.',
          error: 'Trello credentials missing.',
        };
      }
      const action = String(args.action || 'boards');
      const authQ = `key=${encodeURIComponent(apiKey)}&token=${encodeURIComponent(token)}`;
      if (action === 'boards') {
        const res = await safeFetchHttps(`https://api.trello.com/1/members/me/boards?fields=name,url&${authQ}`, {}, ctx.signal);
        const data = await res.json();
        return { status: res.ok ? 'executed' : 'failed', summary: 'Fetched Trello boards.', data, rawExternalText: JSON.stringify(data, null, 2) };
      }
      if (action === 'lists') {
        const res = await safeFetchHttps(
          `https://api.trello.com/1/boards/${encodeURIComponent(String(args.boardId))}/lists?${authQ}`,
          {},
          ctx.signal
        );
        const data = await res.json();
        return { status: res.ok ? 'executed' : 'failed', summary: 'Fetched Trello lists.', data, rawExternalText: JSON.stringify(data, null, 2) };
      }
      const res = await safeFetchHttps(
        `https://api.trello.com/1/cards?${authQ}&idList=${encodeURIComponent(String(args.listId))}&name=${encodeURIComponent(
          String(args.name)
        )}&desc=${encodeURIComponent(String(args.desc || ''))}`,
        { method: 'POST' },
        ctx.signal
      );
      const data = await res.json();
      return {
        status: res.ok ? 'executed' : 'failed',
        summary: res.ok ? `Created Trello card "${args.name}".` : `Trello returned HTTP ${res.status}.`,
        data,
      };
    },
  },
  {
    id: 'asana_tasks',
    name: 'Asana Projects & Tasks',
    version: '1.0.0',
    provider: 'asana',
    category: 'productivity',
    riskLevel: 'data_mutation',
    description: 'List Asana projects/tasks or create tasks (create requires approval).',
    authRequirement: 'user_oauth',
    connectionProviderId: 'asana',
    supportedAgentTypes: ['agent-business', 'agent-architect'],
    defaultRequiresApproval: false,
    isApprovalRequiredForArgs: (args) => String(args.action || 'projects') === 'create',
    defaultRateLimitPerMin: 20,
    timeoutMs: 12000,
    untrustedOutput: true,
    inputSchema: {
      action: '"projects" | "tasks" | "create"',
      projectGid: 'Asana project GID (for tasks or create)',
      name: 'task title (for create)',
      notes: 'optional notes',
    },
    validateArgs: (args) => {
      const action = String(args.action || 'projects');
      if (!['projects', 'tasks', 'create'].includes(action)) return { ok: false, error: 'Invalid Asana action.' };
      if ((action === 'tasks' || action === 'create') && !String(args.projectGid || '').trim()) {
        return { ok: false, error: 'projectGid is required.' };
      }
      if (action === 'create' && !String(args.name || '').trim()) {
        return { ok: false, error: 'name is required to create a task.' };
      }
      return { ok: true };
    },
    execute: async (ctx, args) => {
      const token = resolveBearer(ctx, 'asana', ['ASANA_ACCESS_TOKEN']);
      if (!token) {
        return {
          status: 'requires_credentials',
          code: 'ASANA_NOT_CONNECTED',
          summary: 'Connect Asana in Integrations before running Asana tools.',
          error: 'Asana credentials missing.',
        };
      }
      const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
      const action = String(args.action || 'projects');
      if (action === 'projects') {
        const res = await safeFetchHttps('https://app.asana.com/api/1.0/projects?limit=15', { headers }, ctx.signal);
        const data = await res.json();
        return { status: res.ok ? 'executed' : 'failed', summary: 'Fetched Asana projects.', data, rawExternalText: JSON.stringify(data, null, 2) };
      }
      if (action === 'tasks') {
        const res = await safeFetchHttps(
          `https://app.asana.com/api/1.0/projects/${encodeURIComponent(String(args.projectGid))}/tasks?limit=20`,
          { headers },
          ctx.signal
        );
        const data = await res.json();
        return { status: res.ok ? 'executed' : 'failed', summary: 'Fetched Asana tasks.', data, rawExternalText: JSON.stringify(data, null, 2) };
      }
      const res = await safeFetchHttps(
        'https://app.asana.com/api/1.0/tasks',
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            data: {
              projects: [String(args.projectGid)],
              name: String(args.name),
              notes: String(args.notes || ''),
            },
          }),
        },
        ctx.signal
      );
      const data = await res.json();
      return {
        status: res.ok ? 'executed' : 'failed',
        summary: res.ok ? `Created Asana task "${args.name}".` : `Asana returned HTTP ${res.status}.`,
        data,
      };
    },
  },
];
