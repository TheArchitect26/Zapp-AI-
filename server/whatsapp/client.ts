import { getWhatsAppConfig, normalizeWaId, type WhatsAppConfig } from './config.ts';
import { redactWhatsAppSecrets, validateWhatsAppMediaUrl } from './security.ts';

export class WhatsAppApiError extends Error {
  statusCode: number;
  errorCode?: string;
  retryable: boolean;
  constructor(message: string, statusCode = 502, errorCode?: string, retryable = false) {
    super(message);
    this.name = 'WhatsAppApiError';
    this.statusCode = statusCode;
    this.errorCode = errorCode;
    this.retryable = retryable;
  }
}

export class WhatsAppNotConfiguredError extends Error {
  missingEnvVars: string[];
  constructor(message: string, missingEnvVars: string[] = ['WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID']) {
    super(message);
    this.name = 'WhatsAppNotConfiguredError';
    this.missingEnvVars = missingEnvVars;
  }
}

export interface WhatsAppSendResult {
  messageIds: string[];
}

export interface WhatsAppMediaDownloadResult {
  buffer: Buffer;
  mimeType: string;
  fileSizeBytes: number;
}

export interface WhatsAppClient {
  sendTextMessage(params: {
    to: string;
    text: string;
    replyToMessageId?: string;
    previewUrl?: boolean;
  }): Promise<WhatsAppSendResult>;
  uploadMedia(params: {
    buffer: Buffer;
    mimeType: string;
    filename: string;
  }): Promise<{ id: string }>;
  sendAudioMessage(params: {
    to: string;
    mediaId: string;
    replyToMessageId?: string;
  }): Promise<WhatsAppSendResult>;
  sendTemplateMessage(params: {
    to: string;
    templateName: string;
    languageCode?: string;
    components?: Array<Record<string, unknown>>;
  }): Promise<WhatsAppSendResult>;
  markMessageAsRead(messageId: string): Promise<void>;
  downloadMedia(mediaId: string, maxBytes?: number): Promise<WhatsAppMediaDownloadResult>;
}

const MAX_WHATSAPP_TEXT_CHARS = 3900; // Buffer safely under Meta's 4096-character limit

export function splitWhatsAppText(text: string, maxChars = MAX_WHATSAPP_TEXT_CHARS): string[] {
  const clean = text.trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const chunks: string[] = [];
  let remaining = clean;

  while (remaining.length > maxChars) {
    let splitIdx = remaining.lastIndexOf('\n\n', maxChars);
    if (splitIdx < Math.floor(maxChars * 0.45)) {
      splitIdx = remaining.lastIndexOf('\n', maxChars);
    }
    if (splitIdx < Math.floor(maxChars * 0.45)) {
      splitIdx = remaining.lastIndexOf('. ', maxChars);
      if (splitIdx > 0) splitIdx += 1;
    }
    if (splitIdx < Math.floor(maxChars * 0.3)) {
      splitIdx = remaining.lastIndexOf(' ', maxChars);
    }
    if (splitIdx <= 0) {
      splitIdx = maxChars;
    }
    chunks.push(remaining.slice(0, splitIdx).trim());
    remaining = remaining.slice(splitIdx).trim();
  }

  if (remaining.length > 0) {
    chunks.push(remaining);
  }
  return chunks.slice(0, 6);
}

/**
 * Converts standard GFM markdown into clean WhatsApp-native formatting (*bold*, URLs inline).
 */
export function formatMarkdownForWhatsApp(markdown: string): string {
  return markdown
    .replace(/\*\*([^*\n]+)\*\*/g, '*$1*')
    .replace(/^#{1,6}\s+(.+)$/gm, '*$1*')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1 ($2)')
    .replace(/```[a-zA-Z0-9_-]*\n([\s\S]*?)```/g, '```$1```')
    .trim();
}

export function createWhatsAppClient(options?: {
  config?: WhatsAppConfig;
  fetchImpl?: typeof fetch;
}): WhatsAppClient {
  const cfg = options?.config || getWhatsAppConfig();
  const fetchFn = options?.fetchImpl || fetch;

  function ensureConfigured(): { token: string; phoneNumberId: string; apiVersion: string; baseUrl: string } {
    const missing: string[] = [];
    if (!cfg.accessToken || cfg.accessToken.startsWith('MY_')) missing.push('WHATSAPP_ACCESS_TOKEN');
    if (!cfg.phoneNumberId || cfg.phoneNumberId.startsWith('MY_')) missing.push('WHATSAPP_PHONE_NUMBER_ID');
    if (missing.length > 0) {
      throw new WhatsAppNotConfiguredError(
        `WhatsApp Cloud API credentials are missing (${missing.join(', ')}).`,
        missing
      );
    }
    return {
      token: cfg.accessToken,
      phoneNumberId: cfg.phoneNumberId,
      apiVersion: cfg.apiVersion,
      baseUrl: cfg.graphBaseUrl,
    };
  }

  async function requestGraphJson<T>(
    url: string,
    init: RequestInit,
    maxAttempts = 3
  ): Promise<T> {
    let lastErr: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const res = await fetchFn(url, {
          ...init,
          redirect: 'error',
          signal: AbortSignal.timeout(cfg.requestTimeoutMs),
        });

        const text = await res.text();
        let parsed: Record<string, unknown> = {};
        if (text) {
          try {
            parsed = JSON.parse(text) as Record<string, unknown>;
          } catch {
            parsed = { raw: text.slice(0, 300) };
          }
        }

        if (!res.ok) {
          const metaError = (parsed.error as { message?: string; code?: number; error_subcode?: number } | undefined);
          const errCode = metaError?.code !== undefined ? String(metaError.code) : String(res.status);
          const errMsg = redactWhatsAppSecrets(metaError?.message || `Meta Graph API returned HTTP ${res.status}`);
          const retryable = res.status === 429 || res.status >= 500 || errCode === '130429';
          const apiErr = new WhatsAppApiError(errMsg, res.status, errCode, retryable);
          if (!retryable || attempt === maxAttempts) {
            throw apiErr;
          }
          await new Promise((resolve) => setTimeout(resolve, 450 * Math.pow(2, attempt - 1)));
          continue;
        }

        return parsed as T;
      } catch (err) {
        lastErr = err;
        if (err instanceof WhatsAppApiError && !err.retryable) {
          throw err;
        }
        if (attempt === maxAttempts) {
          if (err instanceof WhatsAppApiError) throw err;
          throw new WhatsAppApiError(redactWhatsAppSecrets(err), 502, 'NETWORK_ERROR', true);
        }
        await new Promise((resolve) => setTimeout(resolve, 450 * Math.pow(2, attempt - 1)));
      }
    }
    throw lastErr instanceof Error ? lastErr : new WhatsAppApiError('Meta Cloud API request failed.', 502);
  }

  return {
    async sendTextMessage(params) {
      const creds = ensureConfigured();
      const recipient = normalizeWaId(params.to);
      if (!recipient) {
        throw new WhatsAppApiError('Invalid recipient WhatsApp ID.', 400, 'INVALID_WA_ID', false);
      }

      const chunks = splitWhatsAppText(params.text);
      if (chunks.length === 0) {
        throw new WhatsAppApiError('Cannot send an empty WhatsApp message.', 400, 'EMPTY_MESSAGE', false);
      }

      const url = `${creds.baseUrl}/${creds.apiVersion}/${encodeURIComponent(creds.phoneNumberId)}/messages`;
      const sentIds: string[] = [];

      for (let idx = 0; idx < chunks.length; idx++) {
        const body: Record<string, unknown> = {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: recipient,
          type: 'text',
          text: {
            preview_url: Boolean(params.previewUrl),
            body: chunks[idx],
          },
        };
        if (idx === 0 && params.replyToMessageId) {
          body.context = { message_id: params.replyToMessageId };
        }

        const data = await requestGraphJson<{ messages?: Array<{ id?: string }> }>(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${creds.token}`,
          },
          body: JSON.stringify(body),
        });

        const msgId = data.messages?.[0]?.id;
        if (msgId) sentIds.push(msgId);
      }

      return { messageIds: sentIds };
    },

    async uploadMedia(params) {
      const creds = ensureConfigured();
      const url = `${creds.baseUrl}/${creds.apiVersion}/${encodeURIComponent(creds.phoneNumberId)}/media`;

      const form = new FormData();
      form.append('messaging_product', 'whatsapp');
      form.append('type', params.mimeType);
      const blob = new Blob([new Uint8Array(params.buffer)], { type: params.mimeType });
      form.append('file', blob, params.filename);

      const data = await requestGraphJson<{ id?: string }>(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${creds.token}`,
        },
        body: form,
      });

      if (!data.id) {
        throw new WhatsAppApiError('Meta media upload succeeded without returning a media ID.', 502, 'MEDIA_UPLOAD_FAILED');
      }
      return { id: data.id };
    },

    async sendAudioMessage(params) {
      const creds = ensureConfigured();
      const recipient = normalizeWaId(params.to);
      if (!recipient) {
        throw new WhatsAppApiError('Invalid recipient WhatsApp ID.', 400, 'INVALID_WA_ID', false);
      }

      const url = `${creds.baseUrl}/${creds.apiVersion}/${encodeURIComponent(creds.phoneNumberId)}/messages`;
      const body: Record<string, unknown> = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: recipient,
        type: 'audio',
        audio: {
          id: params.mediaId,
        },
      };
      if (params.replyToMessageId) {
        body.context = { message_id: params.replyToMessageId };
      }

      const data = await requestGraphJson<{ messages?: Array<{ id?: string }> }>(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${creds.token}`,
        },
        body: JSON.stringify(body),
      });

      return { messageIds: data.messages?.map((m) => m.id).filter((id): id is string => Boolean(id)) || [] };
    },

    async sendTemplateMessage(params) {
      const creds = ensureConfigured();
      const recipient = normalizeWaId(params.to);
      if (!recipient) {
        throw new WhatsAppApiError('Invalid recipient WhatsApp ID.', 400, 'INVALID_WA_ID', false);
      }
      const url = `${creds.baseUrl}/${creds.apiVersion}/${encodeURIComponent(creds.phoneNumberId)}/messages`;
      const data = await requestGraphJson<{ messages?: Array<{ id?: string }> }>(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${creds.token}`,
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: recipient,
          type: 'template',
          template: {
            name: params.templateName,
            language: { code: params.languageCode || 'en' },
            ...(params.components && params.components.length > 0 ? { components: params.components } : {}),
          },
        }),
      });
      return { messageIds: data.messages?.map((m) => m.id).filter((id): id is string => Boolean(id)) || [] };
    },

    async markMessageAsRead(messageId) {
      const creds = ensureConfigured();
      if (!messageId) return;
      const url = `${creds.baseUrl}/${creds.apiVersion}/${encodeURIComponent(creds.phoneNumberId)}/messages`;
      await requestGraphJson(
        url,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${creds.token}`,
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            status: 'read',
            message_id: messageId,
          }),
        },
        2
      );
    },

    async downloadMedia(mediaId, maxBytes = cfg.maxAudioBytes) {
      const creds = ensureConfigured();
      if (!/^[a-zA-Z0-9_-]{4,128}$/.test(mediaId)) {
        throw new WhatsAppApiError('Invalid WhatsApp media ID.', 400, 'INVALID_MEDIA_ID', false);
      }

      const metaLookupUrl = `${creds.baseUrl}/${creds.apiVersion}/${encodeURIComponent(mediaId)}`;
      const lookup = await requestGraphJson<{ url?: string; mime_type?: string; file_size?: number }>(
        metaLookupUrl,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${creds.token}`,
          },
        },
        2
      );

      if (!lookup.url) {
        throw new WhatsAppApiError('Meta media lookup did not return a download URL.', 502, 'MEDIA_LOOKUP_FAILED');
      }
      if (typeof lookup.file_size === 'number' && lookup.file_size > maxBytes) {
        throw new WhatsAppApiError(
          `Incoming media exceeds maximum size limit (${Math.round(maxBytes / (1024 * 1024))}MB).`,
          413,
          'MEDIA_TOO_LARGE',
          false
        );
      }

      const safeMediaUrl = validateWhatsAppMediaUrl(lookup.url);
      const res = await fetchFn(safeMediaUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${creds.token}`,
        },
        redirect: 'error',
        signal: AbortSignal.timeout(cfg.requestTimeoutMs),
      });

      if (!res.ok) {
        throw new WhatsAppApiError(
          `Failed to download WhatsApp media (HTTP ${res.status}).`,
          res.status,
          'MEDIA_DOWNLOAD_FAILED',
          res.status >= 500 || res.status === 429
        );
      }

      const contentLen = Number(res.headers.get('content-length') || 0);
      if (contentLen > maxBytes) {
        throw new WhatsAppApiError('Downloaded media exceeds size limit.', 413, 'MEDIA_TOO_LARGE', false);
      }

      const chunks: Uint8Array[] = [];
      let total = 0;
      if (res.body) {
        const reader = res.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            total += value.byteLength;
            if (total > maxBytes) {
              await reader.cancel().catch(() => {});
              throw new WhatsAppApiError('Downloaded media exceeds size limit.', 413, 'MEDIA_TOO_LARGE', false);
            }
            chunks.push(value);
          }
        }
      } else {
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > maxBytes) {
          throw new WhatsAppApiError('Downloaded media exceeds size limit.', 413, 'MEDIA_TOO_LARGE', false);
        }
        chunks.push(buf);
        total = buf.length;
      }

      const buffer = Buffer.concat(chunks.map((c) => Buffer.from(c)));
      const mimeType =
        (res.headers.get('content-type') || lookup.mime_type || 'application/octet-stream')
          .split(';')[0]
          .trim()
          .toLowerCase();

      return {
        buffer,
        mimeType,
        fileSizeBytes: total,
      };
    },
  };
}
