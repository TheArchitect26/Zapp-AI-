import crypto from 'crypto';

const ALLOWED_META_HOST_SUFFIXES = [
  'graph.facebook.com',
  '.fbsbx.com',
  '.fbcdn.net',
  '.whatsapp.net',
];

/**
 * Constant-time equality check for UTF-8 strings (tokens, signatures, challenges).
 */
export function safeTimingEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    // Compare dummy equal-length buffers so timing remains uniform regardless of length mismatch
    const dummy = Buffer.alloc(Math.max(1, bufA.length));
    crypto.timingSafeEqual(dummy, dummy);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Validates Meta Graph `GET /webhook` subscription challenge parameters.
 */
export function verifyWebhookChallenge(params: {
  mode: string | undefined;
  verifyToken: string | undefined;
  challenge: string | undefined;
  expectedVerifyToken: string;
}): { ok: boolean; statusCode: number; body: string } {
  if (!params.expectedVerifyToken || params.expectedVerifyToken.startsWith('MY_')) {
    return { ok: false, statusCode: 503, body: 'Webhook verify token is not configured.' };
  }
  if (params.mode !== 'subscribe' || !params.verifyToken || !params.challenge) {
    return { ok: false, statusCode: 400, body: 'Invalid webhook verification parameters.' };
  }
  if (params.challenge.length > 256 || !/^[\x20-\x7E]+$/.test(params.challenge)) {
    return { ok: false, statusCode: 400, body: 'Invalid webhook challenge format.' };
  }
  if (!safeTimingEqual(params.verifyToken, params.expectedVerifyToken)) {
    return { ok: false, statusCode: 403, body: 'Webhook verification token mismatch.' };
  }
  return { ok: true, statusCode: 200, body: params.challenge };
}

/**
 * Validates Meta `X-Hub-Signature-256: sha256=<hex>` using the raw HTTP request bytes and WHATSAPP_APP_SECRET.
 */
export function verifyWhatsAppWebhookSignature(params: {
  rawBody: Buffer | string;
  signatureHeader: string | undefined;
  appSecret: string;
}): { valid: boolean; reason?: string } {
  if (!params.appSecret || params.appSecret.startsWith('MY_')) {
    return { valid: false, reason: 'WHATSAPP_APP_SECRET is not configured on the server.' };
  }
  const header = (params.signatureHeader || '').trim();
  if (!header.startsWith('sha256=')) {
    return { valid: false, reason: 'Missing or malformed X-Hub-Signature-256 header.' };
  }
  const providedHex = header.slice('sha256='.length).trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(providedHex)) {
    return { valid: false, reason: 'Invalid HMAC-SHA256 hex digest length.' };
  }

  const expectedHex = crypto
    .createHmac('sha256', params.appSecret)
    .update(params.rawBody)
    .digest('hex');

  const match = crypto.timingSafeEqual(
    Buffer.from(providedHex, 'hex'),
    Buffer.from(expectedHex, 'hex')
  );
  return match ? { valid: true } : { valid: false, reason: 'Webhook signature mismatch.' };
}

/**
 * Strict SSRF guard for Meta Graph media download URLs.
 * Only permits HTTPS requests to official Meta / WhatsApp CDN hosts.
 */
export function validateWhatsAppMediaUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== 'https:') {
    throw new Error('WhatsApp media URL must use HTTPS.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.startsWith('127.') ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    host === '169.254.169.254' ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  ) {
    throw new Error('WhatsApp media URL targets a restricted network address.');
  }
  const allowedHost = ALLOWED_META_HOST_SUFFIXES.some((suffix) =>
    suffix.startsWith('.') ? host.endsWith(suffix) : host === suffix
  );
  if (!allowedHost) {
    throw new Error(`Untrusted WhatsApp media host: ${host}`);
  }
  return parsed.toString();
}

export function maskWaId(waId: string): string {
  const clean = waId.replace(/[^\d]/g, '');
  if (clean.length <= 4) return '****';
  return `+${clean.slice(0, 2)}${'*'.repeat(Math.max(2, clean.length - 6))}${clean.slice(-4)}`;
}

export function redactWhatsAppSecrets(input: unknown): string {
  const raw = input instanceof Error ? input.message : String(input || '');
  return raw
    .replace(/Bearer\s+[0-9A-Za-z.\-_]{12,}/gi, 'Bearer [REDACTED]')
    .replace(/EAA[0-9A-Za-z]{20,}/g, '[REDACTED_META_TOKEN]')
    .replace(/(access_token|appsecret_proof)=([^&\s]+)/gi, '$1=[REDACTED]')
    .replace(/sk-[0-9A-Za-z\-_]{16,}/g, '[REDACTED_KEY]')
    .replace(/AIza[0-9A-Za-z\-_]{20,}/g, '[REDACTED_KEY]')
    .slice(0, 400);
}
