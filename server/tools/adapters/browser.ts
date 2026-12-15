import crypto from 'crypto';
import { db } from '../../db.ts';
import {
  assertSafeExternalHttpsUrl,
  safeFetchHttps,
  stripHtmlToText,
} from '../security.ts';
import type { ToolDefinitionSpec } from '../types.ts';

interface BrowserSessionRow {
  id: string;
  user_id: string;
  current_url: string;
  page_title: string;
  allowed_domains_json: string;
  blocked_domains_json: string;
  history_json: string;
  last_text_excerpt: string;
  last_forms_json: string;
  last_links_json: string;
  step_count: number;
  created_at: string;
  updated_at: string;
}

const MAX_STEPS_PER_SESSION = 25;

function checkDomainPolicy(urlStr: string, allowedDomains: string[], blockedDomains: string[]): void {
  const host = new URL(urlStr).hostname.toLowerCase();
  for (const blocked of blockedDomains) {
    const clean = blocked.toLowerCase().trim();
    if (clean && (host === clean || host.endsWith(`.${clean}`))) {
      throw new Error(`Navigation blocked by domain policy: ${host}`);
    }
  }
  if (allowedDomains.length > 0) {
    const matchesAllowed = allowedDomains.some((allowed) => {
      const clean = allowed.toLowerCase().trim();
      return clean && (host === clean || host.endsWith(`.${clean}`));
    });
    if (!matchesAllowed) {
      throw new Error(`Host "${host}" is outside the session allowedDomains allowlist.`);
    }
  }
}

function parsePageHtml(html: string, baseUrl: string) {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = stripHtmlToText(titleMatch?.[1] || '').slice(0, 200) || new URL(baseUrl).hostname;

  const links: Array<{ text: string; href: string }> = [];
  const linkRe = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(html)) !== null && links.length < 40) {
    try {
      const abs = new URL(m[1], baseUrl).toString();
      if (!abs.startsWith('https://')) continue;
      const text = stripHtmlToText(m[2]).slice(0, 120) || abs;
      links.push({ text, href: abs });
    } catch {
      // ignore invalid link
    }
  }

  const forms: Array<{ action: string; method: string; fields: string[] }> = [];
  const formRe = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi;
  let fm: RegExpExecArray | null;
  while ((fm = formRe.exec(html)) !== null && forms.length < 15) {
    const attrs = fm[1] || '';
    const inner = fm[2] || '';
    const actionMatch = attrs.match(/action=["']([^"']*)["']/i);
    const methodMatch = attrs.match(/method=["']([^"']*)["']/i);
    let action = baseUrl;
    try {
      action = new URL(actionMatch?.[1] || '', baseUrl).toString();
    } catch {
      action = baseUrl;
    }
    const fields: string[] = [];
    const inputRe = /<(?:input|textarea|select)\b[^>]*name=["']([^"']+)["'][^>]*>/gi;
    let im: RegExpExecArray | null;
    while ((im = inputRe.exec(inner)) !== null && fields.length < 20) {
      fields.push(im[1]);
    }
    forms.push({
      action,
      method: (methodMatch?.[1] || 'GET').toUpperCase(),
      fields,
    });
  }

  const headings: string[] = [];
  const hRe = /<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/gi;
  let hm: RegExpExecArray | null;
  while ((hm = hRe.exec(html)) !== null && headings.length < 25) {
    const t = stripHtmlToText(hm[1]).slice(0, 180);
    if (t) headings.push(t);
  }

  const metaDescMatch = html.match(/<meta\b[^>]*name=["']description["'][^>]*content=["']([^"']*)["']/i);
  const metaDescription = stripHtmlToText(metaDescMatch?.[1] || '').slice(0, 300);

  return {
    title,
    metaDescription,
    headings,
    links,
    forms,
    text: stripHtmlToText(html).slice(0, 16000),
  };
}

function getOrCreateSession(
  userId: string,
  sessionId?: string,
  allowedDomains?: string[],
  blockedDomains?: string[]
): BrowserSessionRow {
  const now = new Date().toISOString();
  if (sessionId) {
    const row = db
      .prepare(`SELECT * FROM browser_sessions WHERE id = ? AND user_id = ?`)
      .get(sessionId, userId) as BrowserSessionRow | undefined;
    if (!row) throw new Error('Browser session not found.');
    return row;
  }
  const id = `bsess-${crypto.randomUUID().slice(0, 12)}`;
  db.prepare(`
    INSERT INTO browser_sessions (
      id, user_id, current_url, page_title, allowed_domains_json, blocked_domains_json,
      history_json, last_text_excerpt, last_forms_json, last_links_json, step_count, created_at, updated_at
    ) VALUES (?, ?, '', '', ?, ?, '[]', '', '[]', '[]', 0, ?, ?)
  `).run(
    id,
    userId,
    JSON.stringify(Array.isArray(allowedDomains) ? allowedDomains.map(String) : []),
    JSON.stringify(Array.isArray(blockedDomains) ? blockedDomains.map(String) : []),
    now,
    now
  );
  return db.prepare(`SELECT * FROM browser_sessions WHERE id = ? AND user_id = ?`).get(id, userId) as BrowserSessionRow;
}

export const BROWSER_TOOLS: ToolDefinitionSpec[] = [
  {
    id: 'browser_navigate',
    name: 'Browser Session Navigate',
    version: '1.0.0',
    provider: 'zapp-browser',
    category: 'research',
    riskLevel: 'read_only',
    description: 'Open an HTTPS URL inside a persistent multi-step browser session with SSRF, domain allowlist, and link/form discovery.',
    authRequirement: 'none',
    requiredPermissions: ['web_research'],
    supportedAgentTypes: ['agent-researcher', 'agent-architect', 'agent-business', 'agent-developer'],
    defaultRequiresApproval: false,
    defaultRateLimitPerMin: 20,
    timeoutMs: 14000,
    requiredWorkspacePermission: 'web_research',
    untrustedOutput: true,
    inputSchema: {
      url: 'https://... string (required)',
      sessionId: 'optional existing browser sessionId',
      allowedDomains: 'optional string[] allowlist',
      blockedDomains: 'optional string[] blocklist',
    },
    validateArgs: (args) => {
      try {
        assertSafeExternalHttpsUrl(String(args.url || ''));
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Invalid HTTPS URL.' };
      }
    },
    execute: async (ctx, args) => {
      const targetUrl = String(args.url || '').trim();
      const session = getOrCreateSession(
        ctx.userId,
        args.sessionId ? String(args.sessionId) : undefined,
        Array.isArray(args.allowedDomains) ? args.allowedDomains.map(String) : undefined,
        Array.isArray(args.blockedDomains) ? args.blockedDomains.map(String) : undefined
      );
      if (session.step_count >= MAX_STEPS_PER_SESSION) {
        return {
          status: 'failed',
          summary: `Browser session reached maximum step cap (${MAX_STEPS_PER_SESSION}). Start a new session.`,
          error: 'Browser step budget reached.',
        };
      }

      const allowed = JSON.parse(session.allowed_domains_json || '[]') as string[];
      const blocked = JSON.parse(session.blocked_domains_json || '[]') as string[];
      checkDomainPolicy(targetUrl, allowed, blocked);

      const res = await safeFetchHttps(
        targetUrl,
        {
          method: 'GET',
          headers: {
            Accept: 'text/html,application/xhtml+xml,application/json,text/plain;q=0.9',
            'User-Agent': 'ZappAI-BrowserAgent/1.0',
          },
        },
        ctx.signal,
        12000,
        {
          onBeforeRedirect: (nextUrl) => checkDomainPolicy(nextUrl.toString(), allowed, blocked),
        }
      );
      const rawBody = await res.text();
      const ct = res.headers.get('content-type') || '';
      const parsed = ct.includes('html')
        ? parsePageHtml(rawBody, targetUrl)
        : {
            title: new URL(targetUrl).hostname,
            metaDescription: '',
            headings: [],
            links: [],
            forms: [],
            text: rawBody.slice(0, 16000),
          };

      const history = JSON.parse(session.history_json || '[]') as Array<{ url: string; title: string; visitedAt: string }>;
      history.push({ url: targetUrl, title: parsed.title, visitedAt: new Date().toISOString() });

      db.prepare(`
        UPDATE browser_sessions
        SET current_url = ?, page_title = ?, history_json = ?, last_text_excerpt = ?,
            last_forms_json = ?, last_links_json = ?, step_count = step_count + 1, updated_at = ?
        WHERE id = ? AND user_id = ?
      `).run(
        targetUrl,
        parsed.title,
        JSON.stringify(history.slice(-25)),
        parsed.text.slice(0, 12000),
        JSON.stringify(parsed.forms),
        JSON.stringify(parsed.links),
        new Date().toISOString(),
        session.id,
        ctx.userId
      );

      return {
        status: res.ok ? 'executed' : 'failed',
        summary: `Navigated [${session.id}] to "${parsed.title}" (${parsed.links.length} links, ${parsed.forms.length} forms).`,
        data: {
          sessionId: session.id,
          url: targetUrl,
          httpStatus: res.status,
          title: parsed.title,
          headings: parsed.headings.slice(0, 12),
          linksCount: parsed.links.length,
          formsCount: parsed.forms.length,
          linksPreview: parsed.links.slice(0, 12),
          forms: parsed.forms,
          excerpt: parsed.text.slice(0, 3000),
        },
        rawExternalText: parsed.text.slice(0, 9000),
        ...(res.ok ? {} : { error: `HTTP ${res.status}` }),
      };
    },
  },
  {
    id: 'browser_extract',
    name: 'Browser Structured Extractor',
    version: '1.0.0',
    provider: 'zapp-browser',
    category: 'research',
    riskLevel: 'read_only',
    description: 'Extract structured fields, headings, links, tables, or regex patterns from an active browser session or URL.',
    authRequirement: 'none',
    requiredPermissions: ['web_research'],
    supportedAgentTypes: ['agent-researcher', 'agent-analyst', 'agent-architect', 'agent-business'],
    defaultRequiresApproval: false,
    defaultRateLimitPerMin: 25,
    timeoutMs: 12000,
    requiredWorkspacePermission: 'web_research',
    untrustedOutput: true,
    inputSchema: {
      sessionId: 'string (or provide url)',
      url: 'optional https://... string',
      extractType: '"text" | "links" | "forms" | "emails_phones" | "json_ld"',
    },
    validateArgs: (args) => {
      if (!args.sessionId && !args.url) {
        return { ok: false, error: 'Either sessionId or url is required.' };
      }
      if (args.url) {
        try {
          assertSafeExternalHttpsUrl(String(args.url));
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : 'Invalid URL.' };
        }
      }
      return { ok: true };
    },
    execute: async (ctx, args) => {
      let text = '';
      let links: Array<{ text: string; href: string }> = [];
      let forms: Array<{ action: string; method: string; fields: string[] }> = [];
      let title = '';
      let url = '';

      if (args.sessionId) {
        const session = getOrCreateSession(ctx.userId, String(args.sessionId));
        text = session.last_text_excerpt;
        links = JSON.parse(session.last_links_json || '[]');
        forms = JSON.parse(session.last_forms_json || '[]');
        title = session.page_title;
        url = session.current_url;
      } else {
        url = String(args.url);
        const res = await safeFetchHttps(url, { method: 'GET' }, ctx.signal, 10000);
        const raw = await res.text();
        const parsed = parsePageHtml(raw, url);
        text = parsed.text;
        links = parsed.links;
        forms = parsed.forms;
        title = parsed.title;
      }

      const mode = String(args.extractType || 'text');
      let extracted: unknown = text.slice(0, 6000);
      if (mode === 'links') extracted = links;
      else if (mode === 'forms') extracted = forms;
      else if (mode === 'emails_phones') {
        extracted = {
          emails: Array.from(new Set(text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || [])).slice(0, 20),
          phones: Array.from(new Set(text.match(/(?:\+27|0)[1-9][0-9\s-]{7,13}/g) || [])).slice(0, 20),
        };
      }

      return {
        status: 'executed',
        summary: `Extracted ${mode} from "${title || url}".`,
        data: { url, title, extractType: mode, extracted },
        rawExternalText: typeof extracted === 'string' ? extracted : JSON.stringify(extracted, null, 2),
      };
    },
  },
  {
    id: 'browser_follow_links',
    name: 'Browser Link Crawler',
    version: '1.0.0',
    provider: 'zapp-browser',
    category: 'research',
    riskLevel: 'read_only',
    description: 'Follow up to 3 matching links discovered on the active browser session page.',
    authRequirement: 'none',
    requiredPermissions: ['web_research'],
    supportedAgentTypes: ['agent-researcher', 'agent-architect'],
    defaultRequiresApproval: false,
    defaultRateLimitPerMin: 12,
    timeoutMs: 18000,
    requiredWorkspacePermission: 'web_research',
    untrustedOutput: true,
    inputSchema: {
      sessionId: 'string (required)',
      matchText: 'optional keyword filter for links',
      maxLinks: 'optional number (1-3)',
    },
    validateArgs: (args) =>
      String(args.sessionId || '').trim() ? { ok: true } : { ok: false, error: 'sessionId is required.' },
    execute: async (ctx, args) => {
      const session = getOrCreateSession(ctx.userId, String(args.sessionId));
      const allLinks = JSON.parse(session.last_links_json || '[]') as Array<{ text: string; href: string }>;
      const allowed = JSON.parse(session.allowed_domains_json || '[]') as string[];
      const blocked = JSON.parse(session.blocked_domains_json || '[]') as string[];
      const query = String(args.matchText || '').toLowerCase().trim();
      const maxLinks = Math.max(1, Math.min(3, Number(args.maxLinks || 2)));

      const matching = allLinks
        .filter((l) => !query || l.text.toLowerCase().includes(query) || l.href.toLowerCase().includes(query))
        .slice(0, maxLinks);

      const pages: Array<{ url: string; title: string; excerpt: string }> = [];
      for (const link of matching) {
        try {
          checkDomainPolicy(link.href, allowed, blocked);
          const r = await safeFetchHttps(link.href, { method: 'GET' }, ctx.signal, 8000, {
            onBeforeRedirect: (nextUrl) => checkDomainPolicy(nextUrl.toString(), allowed, blocked),
          });
          const html = await r.text();
          const parsed = parsePageHtml(html, link.href);
          pages.push({ url: link.href, title: parsed.title, excerpt: parsed.text.slice(0, 1800) });
        } catch {
          // Skip disallowed/unhealthy links safely
        }
      }

      return {
        status: 'executed',
        summary: `Followed ${pages.length} link(s) from session ${session.id}.`,
        data: { sessionId: session.id, pages },
        rawExternalText: pages.map((p) => `# ${p.title} (${p.url})\n${p.excerpt}`).join('\n\n'),
      };
    },
  },
  {
    id: 'browser_fill_form',
    name: 'Browser Form Submission',
    version: '1.0.0',
    provider: 'zapp-browser',
    category: 'research',
    riskLevel: 'external_comms',
    description: 'Submit an HTTPS web form discovered on a page (always requires explicit user approval).',
    authRequirement: 'none',
    requiredPermissions: ['web_research'],
    supportedAgentTypes: ['agent-researcher', 'agent-business'],
    defaultRequiresApproval: true,
    defaultRateLimitPerMin: 6,
    timeoutMs: 14000,
    requiredWorkspacePermission: 'web_research',
    untrustedOutput: true,
    inputSchema: {
      actionUrl: 'https://... form action endpoint',
      method: '"POST" | "GET"',
      fields: 'JSON object of key/value form fields',
    },
    validateArgs: (args) => {
      try {
        assertSafeExternalHttpsUrl(String(args.actionUrl || ''));
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Invalid form action URL.' };
      }
      if (!args.fields || typeof args.fields !== 'object') {
        return { ok: false, error: 'fields must be a JSON object.' };
      }
      return { ok: true };
    },
    execute: async (ctx, args) => {
      const actionUrl = String(args.actionUrl);
      const method = String(args.method || 'POST').toUpperCase() === 'GET' ? 'GET' : 'POST';
      const fields = args.fields as Record<string, unknown>;
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(fields)) {
        params.set(k, String(v ?? ''));
      }
      const urlToHit = method === 'GET' ? `${actionUrl}${actionUrl.includes('?') ? '&' : '?'}${params.toString()}` : actionUrl;
      const res = await safeFetchHttps(
        urlToHit,
        {
          method,
          headers:
            method === 'POST'
              ? { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'ZappAI-BrowserAgent/1.0' }
              : { 'User-Agent': 'ZappAI-BrowserAgent/1.0' },
          body: method === 'POST' ? params.toString() : undefined,
        },
        ctx.signal,
        12000
      );
      const raw = await res.text();
      return {
        status: res.ok ? 'executed' : 'failed',
        summary: `Form ${method} to ${new URL(actionUrl).hostname} returned HTTP ${res.status}.`,
        data: { status: res.status, excerpt: stripHtmlToText(raw).slice(0, 2000) },
        rawExternalText: stripHtmlToText(raw).slice(0, 6000),
        ...(res.ok ? {} : { error: `HTTP ${res.status}` }),
      };
    },
  },
  {
    id: 'website_analyze',
    name: 'Website SEO & Structure Audit',
    version: '1.0.0',
    provider: 'zapp-browser',
    category: 'research',
    riskLevel: 'read_only',
    description: 'Inspect page title, meta description, headings hierarchy, links count, and HTTPS security headers.',
    authRequirement: 'none',
    requiredPermissions: ['web_research'],
    supportedAgentTypes: ['agent-researcher', 'agent-business', 'agent-architect'],
    defaultRequiresApproval: false,
    defaultRateLimitPerMin: 15,
    timeoutMs: 12000,
    requiredWorkspacePermission: 'web_research',
    untrustedOutput: true,
    inputSchema: { url: 'https://... string (required)' },
    validateArgs: (args) => {
      try {
        assertSafeExternalHttpsUrl(String(args.url || ''));
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Invalid HTTPS URL.' };
      }
    },
    execute: async (ctx, args) => {
      const targetUrl = String(args.url);
      const res = await safeFetchHttps(targetUrl, { method: 'GET' }, ctx.signal, 10000);
      const html = await res.text();
      const parsed = parsePageHtml(html, targetUrl);
      return {
        status: res.ok ? 'executed' : 'failed',
        summary: `Audited ${new URL(targetUrl).hostname}: HTTP ${res.status}, ${parsed.headings.length} headings, ${parsed.links.length} links.`,
        data: {
          url: targetUrl,
          httpStatus: res.status,
          title: parsed.title,
          metaDescription: parsed.metaDescription,
          headings: parsed.headings,
          linksCount: parsed.links.length,
          formsCount: parsed.forms.length,
          securityHeaders: {
            hsts: Boolean(res.headers.get('strict-transport-security')),
            csp: Boolean(res.headers.get('content-security-policy')),
            xFrameOptions: res.headers.get('x-frame-options') || null,
          },
        },
        rawExternalText: parsed.text.slice(0, 6000),
      };
    },
  },
];
