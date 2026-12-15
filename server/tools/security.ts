import dns from 'node:dns/promises';
import https from 'node:https';
import net from 'node:net';

const ORIGINAL_GLOBAL_FETCH = globalThis.fetch;

export type DnsLookupAllFn = (
  hostname: string
) => Promise<Array<{ address: string; family: number }>>;

export interface SafeFetchOptions {
  maxRedirects?: number;
  onBeforeRedirect?: (nextUrl: URL) => void;
  lookupFn?: DnsLookupAllFn;
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let acc = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    acc = (acc << 8) | n;
  }
  return acc >>> 0;
}

function isPrivateOrReservedIpv4Int(val: number): boolean {
  const first = (val >>> 24) & 0xff;
  const second = (val >>> 16) & 0xff;
  if (first === 0) return true; // 0.0.0.0/8
  if (first === 10) return true; // 10.0.0.0/8
  if (first === 127) return true; // 127.0.0.0/8 loopback
  if (first === 169 && second === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (first === 172 && second >= 16 && second <= 31) return true; // 172.16.0.0/12
  if (first === 192 && second === 168) return true; // 192.168.0.0/16
  if (first === 100 && second >= 64 && second <= 127) return true; // 100.64.0.0/10 CGNAT
  if (first === 192 && second === 0 && ((val >>> 8) & 0xff) === 0) return true; // 192.0.0.0/24 IETF protocol
  if (first === 192 && second === 0 && ((val >>> 8) & 0xff) === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (first === 198 && (second === 18 || second === 19)) return true; // 198.18.0.0/15 benchmarking
  if (first === 198 && second === 51 && ((val >>> 8) & 0xff) === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (first === 203 && second === 0 && ((val >>> 8) & 0xff) === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (first >= 224) return true; // multicast / reserved
  return false;
}

function parseIpv6Hextets(raw: string): number[] | null {
  const cleaned = raw.split('%')[0].toLowerCase();
  if (!cleaned) return null;

  const doubleColonParts = cleaned.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (!tok) return null;
      if (tok.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const v4Int = ipv4ToInt(tok);
        if (v4Int === null) return null;
        out.push((v4Int >>> 16) & 0xffff, v4Int & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(parseInt(tok, 16));
      }
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseSide(doubleColonParts[0]);
    if (!groups || groups.length !== 8) return null;
    return groups;
  }

  const left = parseSide(doubleColonParts[0]);
  const right = parseSide(doubleColonParts[1]);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const trimmed = String(rawIp || '').trim().replace(/^\[|\]$/g, '');
  if (!trimmed) return true;
  if (trimmed.includes('%')) return true; // reject zone-indexed link-local / ambiguous addresses

  if (net.isIPv4(trimmed)) {
    const val = ipv4ToInt(trimmed);
    return val === null ? true : isPrivateOrReservedIpv4Int(val);
  }

  if (net.isIPv6(trimmed)) {
    const h = parseIpv6Hextets(trimmed);
    if (!h) return true;

    const allZeroHigh6 = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0;
    // ::/128 (unspecified) & ::1/128 (loopback)
    if (allZeroHigh6 && h[5] === 0 && h[6] === 0 && (h[7] === 0 || h[7] === 1)) return true;
    // ::ffff:0:0/96 IPv4-mapped (catches dotted AND hex forms like ::ffff:7f00:1 / ::ffff:a9fe:a9fe)
    if (allZeroHigh6 && h[5] === 0xffff) {
      const embeddedV4 = ((h[6] << 16) | h[7]) >>> 0;
      return isPrivateOrReservedIpv4Int(embeddedV4);
    }
    // ::/96 deprecated IPv4-compatible addresses
    if (allZeroHigh6 && h[5] === 0) return true;
    // 64:ff9b::/96 NAT64 well-known & 64:ff9b:1::/48 local NAT64 (can embed private v4)
    if (h[0] === 0x0064 && h[1] === 0xff9b && ((h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) || h[2] === 1)) {
      return true;
    }
    // 100::/64 discard prefix
    if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true;
    // 2001::/32 Teredo tunneling & 2001:2::/48 benchmarking & 2001:db8::/32 documentation
    if (h[0] === 0x2001 && (h[1] === 0 || h[1] === 2 || h[1] === 0x0db8)) return true;
    // 2002::/16 6to4 (can embed private IPv4 in h[1..2])
    if (h[0] === 0x2002) {
      const embedded6to4 = ((h[1] << 16) | h[2]) >>> 0;
      if (isPrivateOrReservedIpv4Int(embedded6to4)) return true;
    }
    // fc00::/7 Unique Local Addresses (fc00:: - fdff::)
    if ((h[0] & 0xfe00) === 0xfc00) return true;
    // fe80::/10 Link-local (fe80:: - febf::)
    if ((h[0] & 0xffc0) === 0xfe80) return true;
    // fec0::/10 Deprecated site-local
    if ((h[0] & 0xffc0) === 0xfec0) return true;
    // ff00::/8 Multicast
    if ((h[0] & 0xff00) === 0xff00) return true;

    return false;
  }

  return true;
}

export function assertSafeExternalHttpsUrl(rawUrl: string): URL {
  const input = String(rawUrl || '').trim();
  if (!input) {
    throw new Error('Target URL is required.');
  }
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error('Invalid URL format.');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('Only HTTPS external URLs are permitted.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Embedded credentials in URLs are not allowed.');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) {
    throw new Error('URL hostname is required.');
  }
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.arpa')
  ) {
    throw new Error('Blocked internal or loopback hostname.');
  }
  if (net.isIP(host) !== 0 && isPrivateOrReservedIp(host)) {
    throw new Error('Blocked private, loopback, or metadata IP address.');
  }

  return parsed;
}

export async function resolveAndValidateExternalUrl(
  rawUrl: string,
  lookupFn?: DnsLookupAllFn
): Promise<{ url: URL; address: string; family: 4 | 6 }> {
  const parsed = assertSafeExternalHttpsUrl(rawUrl);
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');

  const ipVer = net.isIP(host);
  if (ipVer === 4 || ipVer === 6) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('Blocked private, loopback, or metadata IP address.');
    }
    return { url: parsed, address: host, family: ipVer };
  }

  const records = lookupFn
    ? await lookupFn(host)
    : await dns.lookup(host, { all: true });

  if (!records || records.length === 0) {
    throw new Error('Could not resolve external hostname.');
  }
  for (const r of records) {
    if (isPrivateOrReservedIp(r.address)) {
      throw new Error('Blocked DNS resolution to private or internal IP address.');
    }
  }
  const chosen = records[0];
  const family: 4 | 6 = chosen.family === 6 || net.isIPv6(chosen.address) ? 6 : 4;
  return { url: parsed, address: chosen.address, family };
}

export async function assertSafeResolvedExternalUrl(
  rawUrl: string,
  lookupFn?: DnsLookupAllFn
): Promise<URL> {
  const res = await resolveAndValidateExternalUrl(rawUrl, lookupFn);
  return res.url;
}

async function normalizeRequestBody(body: RequestInit['body']): Promise<Buffer | string | undefined> {
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'string') return body;
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof URLSearchParams) return body.toString();
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) {
    return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  }
  if (typeof Blob !== 'undefined' && body instanceof Blob) {
    return Buffer.from(await body.arrayBuffer());
  }
  return String(body);
}

function normalizeHeaders(headersInit: RequestInit['headers']): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headersInit) return out;
  if (headersInit instanceof Headers) {
    headersInit.forEach((value, key) => {
      out[key] = value;
    });
    return out;
  }
  if (Array.isArray(headersInit)) {
    for (const [k, v] of headersInit) {
      out[k] = v;
    }
    return out;
  }
  for (const [k, v] of Object.entries(headersInit)) {
    if (v !== undefined) out[k] = String(v);
  }
  return out;
}

function pinnedHttpsRequest(
  resolved: { url: URL; address: string; family: 4 | 6 },
  init: RequestInit,
  signal: AbortSignal
): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    void (async () => {
      try {
        const bodyData = await normalizeRequestBody(init.body);
        const headers = normalizeHeaders(init.headers);
        if (
          bodyData !== undefined &&
          !Object.keys(headers).some((k) => k.toLowerCase() === 'content-length')
        ) {
          headers['Content-Length'] = String(
            Buffer.isBuffer(bodyData) ? bodyData.byteLength : Buffer.byteLength(bodyData, 'utf8')
          );
        }

        const req = https.request(
          {
            protocol: resolved.url.protocol,
            hostname: resolved.url.hostname.replace(/^\[|\]$/g, ''),
            port: resolved.url.port ? Number(resolved.url.port) : 443,
            path: `${resolved.url.pathname}${resolved.url.search}`,
            method: (init.method || 'GET').toUpperCase(),
            headers,
            servername: net.isIP(resolved.url.hostname.replace(/^\[|\]$/g, ''))
              ? undefined
              : resolved.url.hostname,
            signal,
            lookup: (_hostname, options, cb) => {
              if (typeof options === 'object' && options?.all) {
                (cb as (err: NodeJS.ErrnoException | null, addresses: Array<{ address: string; family: number }>) => void)(
                  null,
                  [{ address: resolved.address, family: resolved.family }]
                );
                return;
              }
              (cb as (err: NodeJS.ErrnoException | null, address: string, family: number) => void)(
                null,
                resolved.address,
                resolved.family
              );
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () => {
              const status = res.statusCode || 500;
              const respHeaders = new Headers();
              for (const [k, v] of Object.entries(res.headers)) {
                if (Array.isArray(v)) {
                  for (const item of v) respHeaders.append(k, item);
                } else if (v !== undefined) {
                  respHeaders.set(k, v);
                }
              }
              const rawBuf = Buffer.concat(chunks);
              const nullBodyStatus = status === 204 || status === 205 || status === 304;
              resolve(
                new Response(nullBodyStatus ? null : rawBuf, {
                  status,
                  statusText: res.statusMessage || '',
                  headers: respHeaders,
                })
              );
            });
            res.on('error', reject);
          }
        );

        req.on('error', reject);
        if (bodyData !== undefined) {
          req.write(bodyData);
        }
        req.end();
      } catch (err) {
        reject(err);
      }
    })();
  });
}

export async function safeFetchHttps(
  rawUrl: string,
  init: RequestInit = {},
  signal?: AbortSignal,
  timeoutMs = 12000,
  options?: SafeFetchOptions
): Promise<Response> {
  const maxRedirects = options?.maxRedirects ?? 4;
  const useMockedFetch = globalThis.fetch !== ORIGINAL_GLOBAL_FETCH && !options?.lookupFn;

  let currentUrlObj = assertSafeExternalHttpsUrl(rawUrl);
  options?.onBeforeRedirect?.(currentUrlObj);

  let resolved = useMockedFetch
    ? { url: currentUrlObj, address: '', family: 4 as const }
    : await resolveAndValidateExternalUrl(rawUrl, options?.lookupFn);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1500, Math.min(45000, timeoutMs)));
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    for (let hop = 0; hop <= maxRedirects; hop++) {
      const res = useMockedFetch
        ? await globalThis.fetch(resolved.url.toString(), {
            ...init,
            redirect: 'manual',
            signal: controller.signal,
          })
        : await pinnedHttpsRequest(resolved, init, controller.signal);

      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) return res;
        if (hop >= maxRedirects) {
          throw new Error(
            maxRedirects === 0 ? 'HTTP redirects are not permitted.' : 'Too many HTTP redirects.'
          );
        }
        const nextUrl = new URL(loc, resolved.url.toString()).toString();
        currentUrlObj = assertSafeExternalHttpsUrl(nextUrl);
        options?.onBeforeRedirect?.(currentUrlObj);
        resolved = useMockedFetch
          ? { url: currentUrlObj, address: '', family: 4 as const }
          : await resolveAndValidateExternalUrl(nextUrl, options?.lookupFn);
        continue;
      }
      return res;
    }
    throw new Error('Too many HTTP redirects.');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export function redactSecretsInText(raw: string): string {
  return String(raw || '')
    .replace(/AIza[0-9A-Za-z\-_]{20,}/g, '[REDACTED_KEY]')
    .replace(/sk-(?:proj-|ant-)?[0-9A-Za-z\-_]{16,}/g, '[REDACTED_KEY]')
    .replace(/gh[pousr]_[0-9A-Za-z]{20,}/g, '[REDACTED_KEY]')
    .replace(/xox[baprs]-[0-9A-Za-z\-]{12,}/g, '[REDACTED_KEY]')
    .replace(/cfut_[0-9A-Za-z\-_]{16,}/g, '[REDACTED_KEY]')
    .replace(/Bearer\s+[0-9A-Za-z.\-_~+/=]{12,}/gi, 'Bearer [REDACTED_KEY]')
    .replace(/Basic\s+[0-9A-Za-z+/=]{12,}/gi, 'Basic [REDACTED_KEY]')
    .replace(
      /([?&](?:key|token|access_token|refresh_token|api_key|apikey|secret|client_secret|password|sig|signature)=)[^&\s"'<>]+/gi,
      '$1[REDACTED]'
    );
}

export function sanitizeUntrustedText(raw: string, maxLen = 12000): string {
  const cleaned = String(raw || '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/<\/?(?:system|assistant|developer|untrusted_tool_output|tool_result)\b[^>]*>/gi, (m) =>
      m.replace(/</g, '&lt;').replace(/>/g, '&gt;')
    )
    .trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}\n...[truncated]` : cleaned;
}

export function wrapUntrustedToolOutput(source: string, rawText: string, maxLen = 12000): string {
  const safeSource = String(source || 'external').replace(/["<>\r\n]/g, '').slice(0, 80);
  const body = sanitizeUntrustedText(rawText, maxLen);
  return `<untrusted_tool_output source="${safeSource}">\n${body}\n</untrusted_tool_output>`;
}

export function stripHtmlToText(html: string): string {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
