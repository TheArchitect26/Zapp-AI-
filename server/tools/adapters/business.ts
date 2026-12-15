import { resolveUserIntegrationCredential } from '../../services/connections.ts';
import { assertSafeExternalHttpsUrl, safeFetchHttps } from '../security.ts';
import type { ToolDefinitionSpec } from '../types.ts';

export const BUSINESS_AUTOMATION_TOOLS: ToolDefinitionSpec[] = [
  {
    id: 'crm_pipeline',
    name: 'HubSpot CRM Contacts & Deals',
    version: '1.0.0',
    provider: 'hubspot',
    category: 'business',
    riskLevel: 'data_mutation',
    description: 'Search/list HubSpot contacts & deals or create a contact (creates require user approval).',
    authRequirement: 'user_api_key',
    connectionProviderId: 'hubspot',
    supportedAgentTypes: ['agent-business', 'agent-researcher'],
    defaultRequiresApproval: false,
    isApprovalRequiredForArgs: (args) => String(args.action || 'list_contacts') === 'create_contact',
    defaultRateLimitPerMin: 20,
    timeoutMs: 12000,
    untrustedOutput: true,
    inputSchema: {
      action: '"list_contacts" | "list_deals" | "create_contact"',
      email: 'email (for create_contact)',
      firstname: 'first name',
      lastname: 'last name',
    },
    validateArgs: (args) => {
      const action = String(args.action || 'list_contacts');
      if (!['list_contacts', 'list_deals', 'create_contact'].includes(action)) {
        return { ok: false, error: 'Invalid CRM action.' };
      }
      if (action === 'create_contact' && !String(args.email || '').includes('@')) {
        return { ok: false, error: 'Valid email is required for create_contact.' };
      }
      return { ok: true };
    },
    execute: async (ctx, args) => {
      const resCred = resolveUserIntegrationCredential(ctx.userId, 'hubspot', ['HUBSPOT_ACCESS_TOKEN']);
      const token = resCred.credentials.accessToken;
      if (!token) {
        return {
          status: 'requires_credentials',
          code: 'HUBSPOT_NOT_CONNECTED',
          summary: 'Connect HubSpot CRM in Integrations first.',
          error: 'HubSpot token missing.',
        };
      }
      const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
      const action = String(args.action || 'list_contacts');
      if (action === 'create_contact') {
        const r = await safeFetchHttps(
          'https://api.hubapi.com/crm/v3/objects/contacts',
          {
            method: 'POST',
            headers,
            body: JSON.stringify({
              properties: {
                email: String(args.email),
                firstname: String(args.firstname || ''),
                lastname: String(args.lastname || ''),
              },
            }),
          },
          ctx.signal
        );
        const data = await r.json();
        return { status: r.ok ? 'executed' : 'failed', summary: r.ok ? 'Created HubSpot contact.' : `HubSpot HTTP ${r.status}`, data };
      }
      const objectType = action === 'list_deals' ? 'deals' : 'contacts';
      const r = await safeFetchHttps(`https://api.hubapi.com/crm/v3/objects/${objectType}?limit=15`, { headers }, ctx.signal);
      const data = await r.json();
      return {
        status: r.ok ? 'executed' : 'failed',
        summary: r.ok ? `Fetched HubSpot ${objectType}.` : `HubSpot HTTP ${r.status}`,
        data,
        rawExternalText: JSON.stringify(data, null, 2),
      };
    },
  },
  {
    id: 'customer_support_ticket',
    name: 'Zendesk Support Tickets',
    version: '1.0.0',
    provider: 'zendesk',
    category: 'business',
    riskLevel: 'external_comms',
    description: 'List recent Zendesk support tickets or create a ticket (creation requires approval).',
    authRequirement: 'user_api_key',
    connectionProviderId: 'zendesk',
    supportedAgentTypes: ['agent-business', 'agent-writer'],
    defaultRequiresApproval: false,
    isApprovalRequiredForArgs: (args) => String(args.action || 'list') === 'create',
    defaultRateLimitPerMin: 20,
    timeoutMs: 12000,
    untrustedOutput: true,
    inputSchema: {
      action: '"list" | "create"',
      subject: 'ticket subject (for create)',
      comment: 'ticket comment body (for create)',
    },
    validateArgs: (args) => {
      const action = String(args.action || 'list');
      if (!['list', 'create'].includes(action)) return { ok: false, error: 'action must be list or create.' };
      if (action === 'create' && (!String(args.subject || '').trim() || !String(args.comment || '').trim())) {
        return { ok: false, error: 'subject and comment are required for create.' };
      }
      return { ok: true };
    },
    execute: async (ctx, args) => {
      const resolved = resolveUserIntegrationCredential(ctx.userId, 'zendesk', []);
      const sub = (resolved.credentials.subdomain || process.env.ZENDESK_SUBDOMAIN || '').replace(/[^a-zA-Z0-9-]/g, '');
      const email = resolved.credentials.email || process.env.ZENDESK_EMAIL || '';
      const token = resolved.credentials.apiToken || process.env.ZENDESK_API_TOKEN || '';
      if (!sub || !email || !token || token.startsWith('MY_')) {
        return {
          status: 'requires_credentials',
          code: 'ZENDESK_NOT_CONNECTED',
          summary: 'Connect Zendesk Support in Integrations first.',
          error: 'Zendesk credentials missing.',
        };
      }
      const auth = Buffer.from(`${email}/token:${token}`).toString('base64');
      const headers = { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' };
      const action = String(args.action || 'list');
      if (action === 'list') {
        const r = await safeFetchHttps(`https://${sub}.zendesk.com/api/v2/tickets.json?per_page=15`, { headers }, ctx.signal);
        const data = await r.json();
        return { status: r.ok ? 'executed' : 'failed', summary: 'Fetched Zendesk tickets.', data, rawExternalText: JSON.stringify(data, null, 2) };
      }
      const r = await safeFetchHttps(
        `https://${sub}.zendesk.com/api/v2/tickets.json`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            ticket: {
              subject: String(args.subject).slice(0, 200),
              comment: { body: String(args.comment).slice(0, 4000) },
            },
          }),
        },
        ctx.signal
      );
      const data = await r.json();
      return { status: r.ok ? 'executed' : 'failed', summary: r.ok ? 'Created Zendesk ticket.' : `Zendesk HTTP ${r.status}`, data };
    },
  },
  {
    id: 'n8n_trigger',
    name: 'n8n Workflow Trigger',
    version: '1.0.0',
    provider: 'n8n',
    category: 'business',
    riskLevel: 'external_comms',
    description: 'Trigger an n8n webhook or workflow execution via your connected n8n instance (requires approval).',
    authRequirement: 'user_api_key',
    connectionProviderId: 'n8n',
    supportedAgentTypes: ['agent-business', 'agent-developer', 'agent-architect'],
    defaultRequiresApproval: true,
    defaultRateLimitPerMin: 10,
    timeoutMs: 14000,
    untrustedOutput: true,
    inputSchema: {
      webhookPathOrUrl: 'full https webhook URL or /webhook/... path on configured n8n instance',
      payload: 'optional JSON payload',
    },
    validateArgs: (args) =>
      String(args.webhookPathOrUrl || '').trim()
        ? { ok: true }
        : { ok: false, error: 'webhookPathOrUrl is required.' },
    execute: async (ctx, args) => {
      const resolved = resolveUserIntegrationCredential(ctx.userId, 'n8n', []);
      const base = (resolved.credentials.baseUrl || process.env.N8N_API_URL || '').replace(/\/+$/, '');
      const apiKey = resolved.credentials.apiKey || process.env.N8N_API_KEY || '';
      const rawTarget = String(args.webhookPathOrUrl).trim();
      const targetUrl = rawTarget.startsWith('https://')
        ? rawTarget
        : base
        ? `${base}/${rawTarget.replace(/^\/+/, '')}`
        : '';
      if (!targetUrl) {
        return {
          status: 'requires_credentials',
          code: 'N8N_NOT_CONNECTED',
          summary: 'Connect n8n URL/API key in Integrations or pass full HTTPS URL.',
          error: 'n8n URL missing.',
        };
      }
      assertSafeExternalHttpsUrl(targetUrl);
      const r = await safeFetchHttps(
        targetUrl,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(apiKey ? { 'X-N8N-API-KEY': apiKey } : {}),
          },
          body: JSON.stringify(args.payload || {}),
        },
        ctx.signal
      );
      const text = await r.text();
      return {
        status: r.ok ? 'executed' : 'failed',
        summary: `n8n trigger returned HTTP ${r.status}.`,
        data: { status: r.status, body: text.slice(0, 2000) },
        rawExternalText: text,
      };
    },
  },
  {
    id: 'zapier_hook',
    name: 'Zapier Catch Hook Dispatch',
    version: '1.0.0',
    provider: 'zapier',
    category: 'business',
    riskLevel: 'external_comms',
    description: 'Send structured workflow events to your encrypted Zapier Catch Hook URL (approval required).',
    authRequirement: 'user_api_key',
    connectionProviderId: 'zapier',
    supportedAgentTypes: ['agent-business', 'agent-developer'],
    defaultRequiresApproval: true,
    defaultRateLimitPerMin: 12,
    timeoutMs: 12000,
    untrustedOutput: true,
    inputSchema: { payload: 'JSON object to send to Zapier Catch Hook' },
    validateArgs: (args) =>
      args.payload && typeof args.payload === 'object'
        ? { ok: true }
        : { ok: false, error: 'payload JSON object is required.' },
    execute: async (ctx, args) => {
      const resolved = resolveUserIntegrationCredential(ctx.userId, 'zapier', ['ZAPIER_WEBHOOK_URL']);
      const hookUrl = resolved.credentials.webhookUrl || resolved.credentials.accessToken || '';
      if (!hookUrl) {
        return {
          status: 'requires_credentials',
          code: 'ZAPIER_NOT_CONNECTED',
          summary: 'Connect your Zapier Catch Hook URL in Integrations first.',
          error: 'Zapier webhook missing.',
        };
      }
      assertSafeExternalHttpsUrl(hookUrl);
      const r = await safeFetchHttps(
        hookUrl,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(args.payload),
        },
        ctx.signal
      );
      const text = await r.text();
      return {
        status: r.ok ? 'executed' : 'failed',
        summary: `Zapier Catch Hook returned HTTP ${r.status}.`,
        data: { status: r.status, response: text.slice(0, 1500) },
        rawExternalText: text,
      };
    },
  },
  {
    id: 'rest_api_call',
    name: 'Verified HTTPS REST API Connector',
    version: '1.0.0',
    provider: 'zapp-http',
    category: 'integrations',
    riskLevel: 'external_comms',
    description: 'Make SSRF-guarded HTTPS REST API calls (GET/POST/PUT/PATCH/DELETE; mutating requests require approval).',
    authRequirement: 'none',
    supportedAgentTypes: ['agent-developer', 'agent-architect', 'agent-business'],
    defaultRequiresApproval: false,
    isApprovalRequiredForArgs: (args) => String(args.method || 'GET').toUpperCase() !== 'GET',
    defaultRateLimitPerMin: 15,
    timeoutMs: 12000,
    untrustedOutput: true,
    inputSchema: {
      url: 'https://... endpoint',
      method: '"GET" | "POST" | "PUT" | "PATCH" | "DELETE"',
      headers: 'optional JSON headers object',
      body: 'optional JSON payload',
      connectionProviderId: 'optional connected providerId to inject Bearer auth server-side',
    },
    validateArgs: (args) => {
      try {
        assertSafeExternalHttpsUrl(String(args.url || ''));
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Invalid URL.' };
      }
      const m = String(args.method || 'GET').toUpperCase();
      if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(m)) {
        return { ok: false, error: 'method must be GET, POST, PUT, PATCH, or DELETE.' };
      }
      return { ok: true };
    },
    execute: async (ctx, args) => {
      const targetUrl = String(args.url);
      const method = String(args.method || 'GET').toUpperCase();
      const headers: Record<string, string> = {
        Accept: 'application/json, text/plain;q=0.9',
        'User-Agent': 'ZappAI-REST-Connector/1.0',
      };
      if (args.headers && typeof args.headers === 'object') {
        for (const [k, v] of Object.entries(args.headers as Record<string, unknown>)) {
          if (/^(host|content-length)$/i.test(k)) continue;
          headers[k] = String(v ?? '');
        }
      }
      if (args.connectionProviderId) {
        const cred = resolveUserIntegrationCredential(ctx.userId, String(args.connectionProviderId), []);
        if (cred.credentials.accessToken) {
          headers.Authorization = `Bearer ${cred.credentials.accessToken}`;
        }
      }
      if (method !== 'GET' && args.body !== undefined) {
        headers['Content-Type'] = headers['Content-Type'] || 'application/json';
      }

      const r = await safeFetchHttps(
        targetUrl,
        {
          method,
          headers,
          body: method !== 'GET' && args.body !== undefined ? JSON.stringify(args.body) : undefined,
        },
        ctx.signal
      );
      const rawText = await r.text();
      let parsed: unknown = rawText;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        // leave text
      }
      return {
        status: r.ok ? 'executed' : 'failed',
        summary: `REST ${method} ${new URL(targetUrl).hostname} returned HTTP ${r.status}.`,
        data: { status: r.status, body: parsed },
        rawExternalText: rawText.slice(0, 8000),
      };
    },
  },
  {
    id: 'invoice_extract',
    name: 'Invoice & SA VAT Field Extractor',
    version: '1.0.0',
    provider: 'zapp-finance',
    category: 'business',
    riskLevel: 'read_only',
    description: 'Deterministically extract invoice number, vendor, SA VAT registration, dates, subtotal, VAT (15%), and totals from invoice text.',
    authRequirement: 'none',
    supportedAgentTypes: ['agent-business', 'agent-analyst'],
    defaultRequiresApproval: false,
    defaultRateLimitPerMin: 30,
    timeoutMs: 4000,
    inputSchema: { text: 'raw invoice text or OCR output' },
    validateArgs: (args) =>
      String(args.text || '').trim().length >= 10
        ? { ok: true }
        : { ok: false, error: 'text must be at least 10 characters.' },
    execute: async (_ctx, args) => {
      const text = String(args.text || '');
      const invNo = text.match(/(?:invoice\s*(?:no|#|number)?[:\s]+)([A-Z0-9-]{3,32})/i)?.[1] || null;
      const vatReg = text.match(/(?:vat\s*(?:no|reg|registration|number)?[:\s]+)(4\d{9})/i)?.[1] || null;
      const totalMatch = text.match(/(?:total\s*(?:due|incl(?:\.|uding)?\s*vat)?[:\s]+)(?:R|ZAR|USD|\$)?\s*([0-9,]+\.?\d{0,2})/i);
      const vatAmtMatch = text.match(/(?:vat\s*(?:15%|\(15%\))?[:\s]+)(?:R|ZAR|USD|\$)?\s*([0-9,]+\.?\d{0,2})/i);
      const subtotalMatch = text.match(/(?:sub[- ]?total|excl(?:\.|uding)?\s*vat)[:\s]+(?:R|ZAR|USD|\$)?\s*([0-9,]+\.?\d{0,2})/i);
      const dateMatch = text.match(/\b(\d{4}[-/]\d{2}[-/]\d{2}|\d{2}[-/]\d{2}[-/]\d{4})\b/)?.[1] || null;

      return {
        status: 'executed',
        summary: `Extracted invoice fields (${invNo ? `Inv ${invNo}` : 'no number matched'}).`,
        data: {
          invoiceNumber: invNo,
          saVatNumber: vatReg,
          date: dateMatch,
          subtotal: subtotalMatch ? Number(subtotalMatch[1].replace(/,/g, '')) : null,
          vatAmount: vatAmtMatch ? Number(vatAmtMatch[1].replace(/,/g, '')) : null,
          totalAmount: totalMatch ? Number(totalMatch[1].replace(/,/g, '')) : null,
        },
      };
    },
  },
  {
    id: 'document_generate',
    name: 'Structured Business Document Builder',
    version: '1.0.0',
    provider: 'zapp-docs',
    category: 'business',
    riskLevel: 'low_risk_reversible',
    description: 'Assemble structured proposals, SOPs, compliance memos, or executive reports into clean Markdown.',
    authRequirement: 'none',
    supportedAgentTypes: ['agent-writer', 'agent-business', 'agent-architect'],
    defaultRequiresApproval: false,
    defaultRateLimitPerMin: 30,
    timeoutMs: 4000,
    inputSchema: {
      docType: '"proposal" | "sop" | "memo" | "report"',
      title: 'document title',
      sections: 'array of { heading: string, body: string }',
    },
    validateArgs: (args) =>
      String(args.title || '').trim() && Array.isArray(args.sections)
        ? { ok: true }
        : { ok: false, error: 'title and sections array are required.' },
    execute: async (_ctx, args) => {
      const docType = String(args.docType || 'report').toUpperCase();
      const title = String(args.title).trim();
      const sections = (args.sections as Array<{ heading?: string; body?: string }>).slice(0, 20);
      const markdown = [
        `# ${title}`,
        `*Document Type: ${docType} · Generated ${new Date().toISOString().slice(0, 10)}*`,
        '',
        ...sections.flatMap((s) => [`## ${String(s.heading || 'Section')}`, String(s.body || ''), '']),
      ].join('\n');
      return {
        status: 'executed',
        summary: `Built ${docType} "${title}" (${sections.length} section(s)).`,
        data: { title, docType, markdown },
      };
    },
  },
];
