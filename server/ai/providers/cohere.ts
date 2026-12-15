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

export const cohereProvider: AIProviderAdapter = {
  id: 'cohere',
  supportsStreaming: true,

  checkAvailability(provider: ProviderConfig): boolean {
    return Boolean(provider.is_enabled) && isProviderKeyConfigured(provider.env_var_name || 'COHERE_API_KEY');
  },

  supportsModality(modality: ModalityType): boolean {
    return modality === 'text' || modality === 'streaming';
  },

  async healthCheck(provider: ProviderConfig): Promise<ProviderHealthCheckResult> {
    const envVar = provider.env_var_name || 'COHERE_API_KEY';
    const configured = isProviderKeyConfigured(envVar);
    const circuitState = getEffectiveCircuitState('cohere');
    if (!configured || !provider.is_enabled) {
      return {
        providerId: 'cohere',
        configured,
        enabled: Boolean(provider.is_enabled),
        reachable: false,
        circuitState,
        detail: configured ? 'Disabled by admin configuration.' : `${envVar} is not configured.`,
      };
    }

    const start = Date.now();
    try {
      const apiKey = (process.env[envVar] || '').trim();
      const baseUrl = validateExternalProviderUrl(provider.base_url || 'https://api.cohere.com/v2');
      const modelsUrl = baseUrl.replace(/\/v2\/?$/, '/v1/models?page_size=1');
      const res = await fetch(modelsUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      return {
        providerId: 'cohere',
        configured: true,
        enabled: true,
        reachable: res.ok,
        circuitState,
        latencyMs: Date.now() - start,
        detail: res.ok ? 'Reachable (Cohere API)' : `HTTP ${res.status}`,
      };
    } catch (err) {
      return {
        providerId: 'cohere',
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
      providerId: 'cohere',
      model: request.model,
    };
  },

  generateStream(request: NormalizedChatRequest, onChunk: (text: string) => void): Promise<ProviderStreamResult> {
    return this.streamChat(request, onChunk);
  },

  async streamChat(request: NormalizedChatRequest, onChunk: (text: string) => void): Promise<ProviderStreamResult> {
    const envVar = request.provider.env_var_name || 'COHERE_API_KEY';
    const apiKey = (process.env[envVar] || process.env.COHERE_API_KEY || '').trim();
    if (!apiKey || apiKey.startsWith('MY_')) {
      throw new ProviderNotConfiguredError(
        'cohere',
        envVar,
        `Cohere API key (${envVar}) is not configured on the server.`
      );
    }

    const baseUrl = validateExternalProviderUrl(request.provider.base_url || 'https://api.cohere.com/v2');
    const endpoint = baseUrl.endsWith('/chat') ? baseUrl : `${baseUrl}/chat`;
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
          Authorization: `Bearer ${apiKey}`,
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
        const isHardQuota = res.status === 402 || lowerErr.includes('quota') || lowerErr.includes('credit');
        const isTransient = !isHardQuota && (res.status === 429 || res.status >= 500);
        if (!isTransient || attempt === 2) {
          if (res.status === 429 || res.status === 402 || isHardQuota) {
            throw new ProviderRateLimitError('cohere', `cohere HTTP ${res.status}: ${errText}`, res.status, isHardQuota);
          }
          throw new ProviderUnavailableError('cohere', `cohere HTTP ${res.status}: ${errText}`, res.status);
        }
        await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
        continue;
      }

      response = res;
      break;
    }

    if (!response || !response.body) {
      throw new ProviderUnavailableError('cohere', 'Empty response stream from Cohere');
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
              type?: string;
              delta?: {
                message?: {
                  content?: { text?: string } | Array<{ type?: string; text?: string }>;
                };
                usage?: {
                  tokens?: { input_tokens?: number; output_tokens?: number };
                  billed_units?: { input_tokens?: number; output_tokens?: number };
                };
              };
            };

            if (parsed.type === 'content-delta') {
              const rawContent = parsed.delta?.message?.content;
              let textDelta = '';
              if (Array.isArray(rawContent)) {
                textDelta = rawContent.map((part) => part.text || '').join('');
              } else if (rawContent && typeof rawContent === 'object' && typeof rawContent.text === 'string') {
                textDelta = rawContent.text;
              }
              if (textDelta) {
                fullText += textDelta;
                onChunk(textDelta);
              }
            } else if (parsed.type === 'message-end') {
              const tokens = parsed.delta?.usage?.tokens || parsed.delta?.usage?.billed_units;
              if (tokens) {
                promptTokens = tokens.input_tokens || promptTokens;
                completionTokens = tokens.output_tokens || completionTokens;
              }
            }
          } catch {
            // Skip malformed SSE lines
          }
        }
      }
    } finally {
      reader.releaseLock();
    }

    if (!fullText && !request.signal?.aborted) {
      throw new ProviderUnavailableError('cohere', 'Empty response stream from Cohere');
    }

    return {
      fullText,
      citations: [],
      promptTokens: promptTokens || estimateTokens(request.systemInstruction + request.userMessage + textDocsBlock),
      completionTokens: completionTokens || estimateTokens(fullText),
    };
  },
};
