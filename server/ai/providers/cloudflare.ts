import type { ProviderConfig } from '../../types.ts';
import { getEffectiveCircuitState } from '../health.ts';
import {
  estimateTokens,
  isProviderKeyConfigured,
  sanitizeErrorMessage,
  validateExternalProviderUrl,
} from '../registry.ts';
import {
  ProviderNotConfiguredError,
  ProviderRateLimitError,
  ProviderUnavailableError,
  type AIProviderAdapter,
  type AttachedDocumentRow,
  type ModalityType,
  type NormalizedChatRequest,
  type ProviderGenerateResult,
  type ProviderHealthCheckResult,
  type ProviderStreamResult,
} from '../types.ts';

function getCloudflareCredentials(): { apiToken: string; accountId: string } {
  const apiToken = (process.env.CLOUDFLARE_API_TOKEN || '').trim();
  const accountId = (process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
  return { apiToken, accountId };
}

function buildTextAttachmentContext(docs: AttachedDocumentRow[]): string {
  const textDocs = docs.filter((d) => d.extracted_text && d.extracted_text.trim().length > 0);
  if (textDocs.length === 0) return '';
  return (
    '\n\n--- ATTACHED DOCUMENTS CONTEXT ---\n' +
    textDocs
      .map((d) => `### Document: ${d.filename} (${d.mime_type})\n${d.extracted_text.slice(0, 35000)}`)
      .join('\n\n') +
    '\n--- END ATTACHED DOCUMENTS ---'
  );
}

function buildCloudflareChatUrl(baseUrl: string, accountId: string): string {
  const cleanBase = validateExternalProviderUrl(baseUrl || 'https://api.cloudflare.com/client/v4');
  if (cleanBase.includes('{account_id}')) {
    const resolved = cleanBase.replace('{account_id}', encodeURIComponent(accountId));
    return resolved.endsWith('/chat/completions') ? resolved : `${resolved}/ai/v1/chat/completions`;
  }
  if (cleanBase.includes(`/accounts/${accountId}`)) {
    if (cleanBase.endsWith('/chat/completions')) return cleanBase;
    if (cleanBase.endsWith('/ai/v1')) return `${cleanBase}/chat/completions`;
    return `${cleanBase}/ai/v1/chat/completions`;
  }
  return `${cleanBase}/accounts/${encodeURIComponent(accountId)}/ai/v1/chat/completions`;
}

export const cloudflareProvider: AIProviderAdapter = {
  id: 'cloudflare',
  supportsStreaming: true,

  checkAvailability(provider: ProviderConfig): boolean {
    const { apiToken, accountId } = getCloudflareCredentials();
    return (
      Boolean(provider.is_enabled) &&
      isProviderKeyConfigured(provider.env_var_name || 'CLOUDFLARE_API_TOKEN') &&
      Boolean(apiToken && accountId && !accountId.startsWith('MY_'))
    );
  },

  supportsModality(modality: ModalityType): boolean {
    return modality === 'text' || modality === 'streaming';
  },

  async healthCheck(provider: ProviderConfig): Promise<ProviderHealthCheckResult> {
    const { apiToken, accountId } = getCloudflareCredentials();
    const configured =
      isProviderKeyConfigured(provider.env_var_name || 'CLOUDFLARE_API_TOKEN') &&
      Boolean(accountId && !accountId.startsWith('MY_'));
    const circuitState = getEffectiveCircuitState('cloudflare');

    if (!configured || !provider.is_enabled) {
      return {
        providerId: 'cloudflare',
        configured,
        enabled: Boolean(provider.is_enabled),
        reachable: false,
        circuitState,
        detail: !provider.is_enabled
          ? 'Disabled by admin configuration.'
          : !apiToken
          ? 'CLOUDFLARE_API_TOKEN is not configured.'
          : 'CLOUDFLARE_ACCOUNT_ID is not configured.',
      };
    }

    const start = Date.now();
    try {
      const cleanBase = validateExternalProviderUrl(provider.base_url || 'https://api.cloudflare.com/client/v4');
      const modelsUrl = `${cleanBase.replace(/\/accounts\/.*$/, '')}/accounts/${encodeURIComponent(accountId)}/ai/models/search?per_page=1`;
      const res = await fetch(modelsUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiToken}`,
          'Content-Type': 'application/json',
        },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      return {
        providerId: 'cloudflare',
        configured: true,
        enabled: true,
        reachable: res.ok,
        circuitState,
        latencyMs: Date.now() - start,
        detail: res.ok ? 'Reachable (Workers AI)' : `HTTP ${res.status}`,
      };
    } catch (err) {
      return {
        providerId: 'cloudflare',
        configured: true,
        enabled: true,
        reachable: false,
        circuitState,
        latencyMs: Date.now() - start,
        detail: sanitizeErrorMessage(err),
      };
    }
  },

  async generate(request: NormalizedChatRequest): Promise<ProviderGenerateResult> {
    const startedAt = Date.now();
    const res = await this.generateStream(request, () => {});
    return {
      ...res,
      latencyMs: Date.now() - startedAt,
      providerId: 'cloudflare',
      model: request.model,
    };
  },

  generateStream(request: NormalizedChatRequest, onChunk: (text: string) => void): Promise<ProviderStreamResult> {
    return this.streamChat(request, onChunk);
  },

  async streamChat(request: NormalizedChatRequest, onChunk: (text: string) => void): Promise<ProviderStreamResult> {
    const apiToken = (process.env[request.provider.env_var_name] || process.env.CLOUDFLARE_API_TOKEN || '').trim();
    const accountId = (process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();

    if (!apiToken || apiToken.startsWith('MY_') || !accountId || accountId.startsWith('MY_')) {
      throw new ProviderNotConfiguredError(
        'cloudflare',
        !apiToken ? 'CLOUDFLARE_API_TOKEN' : 'CLOUDFLARE_ACCOUNT_ID',
        'Cloudflare Workers AI requires both CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID on the server.'
      );
    }

    const endpoint = buildCloudflareChatUrl(
      request.provider.base_url || 'https://api.cloudflare.com/client/v4',
      accountId
    );
    const textDocsBlock = buildTextAttachmentContext(request.attachments);
    const messages = [
      { role: 'system', content: request.systemInstruction },
      ...request.history.map((m) => ({ role: m.role, content: m.content })),
      { role: 'user', content: request.userMessage + textDocsBlock },
    ];

    const timeoutMs = request.timeoutMs ?? 25000;
    let response: Response | null = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      if (request.signal?.aborted) throw new Error('Generation stopped by user.');
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const combinedSignal = request.signal
        ? AbortSignal.any([request.signal, timeoutSignal])
        : timeoutSignal;

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiToken}`,
        },
        body: JSON.stringify({
          model: request.model,
          messages,
          stream: true,
        }),
        redirect: 'error',
        signal: combinedSignal,
      });

      if (!res.ok) {
        const errText = sanitizeErrorMessage(await res.text());
        const lowerErr = errText.toLowerCase();
        const isHardQuota =
          res.status === 402 || lowerErr.includes('quota') || lowerErr.includes('limit exceeded');
        const isTransient = !isHardQuota && (res.status === 429 || res.status >= 500);
        if (!isTransient || attempt === 2) {
          if (res.status === 429 || res.status === 402 || isHardQuota) {
            throw new ProviderRateLimitError('cloudflare', `cloudflare HTTP ${res.status}: ${errText}`, res.status, isHardQuota);
          }
          throw new ProviderUnavailableError('cloudflare', `cloudflare HTTP ${res.status}: ${errText}`, res.status);
        }
        await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
        continue;
      }

      response = res;
      break;
    }

    if (!response || !response.body) {
      throw new ProviderUnavailableError('cloudflare', 'Empty response stream from Cloudflare Workers AI');
    }

    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const payload = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        result?: { response?: string };
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const text = payload.choices?.[0]?.message?.content || payload.result?.response || '';
      if (!text) {
        throw new ProviderUnavailableError('cloudflare', 'Empty JSON response from Cloudflare Workers AI');
      }
      onChunk(text);
      return {
        fullText: text,
        citations: [],
        promptTokens: payload.usage?.prompt_tokens || estimateTokens(request.systemInstruction + request.userMessage + textDocsBlock),
        completionTokens: payload.usage?.completion_tokens || estimateTokens(text),
      };
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullText = '';
    let promptTokens = 0;
    let completionTokens = 0;

    try {
      while (true) {
        if (request.signal?.aborted) break;
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const data = trimmed.slice(5).trim();
          if (!data || data === '[DONE]') continue;
          try {
            const parsed = JSON.parse(data) as {
              choices?: Array<{ delta?: { content?: string } }>;
              response?: string;
              usage?: { prompt_tokens?: number; completion_tokens?: number };
            };
            const delta = parsed.choices?.[0]?.delta?.content ?? parsed.response;
            if (delta) {
              fullText += delta;
              onChunk(delta);
            }
            if (parsed.usage) {
              promptTokens = parsed.usage.prompt_tokens || promptTokens;
              completionTokens = parsed.usage.completion_tokens || completionTokens;
            }
          } catch {
            // Skip malformed partial chunk
          }
        }
      }
    } finally {
      reader.releaseLock();
    }

    if (!fullText && !request.signal?.aborted) {
      throw new ProviderUnavailableError('cloudflare', 'Empty response stream from Cloudflare Workers AI');
    }

    return {
      fullText,
      citations: [],
      promptTokens: promptTokens || estimateTokens(request.systemInstruction + request.userMessage + textDocsBlock),
      completionTokens: completionTokens || estimateTokens(fullText),
    };
  },
};
