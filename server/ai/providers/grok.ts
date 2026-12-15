import { getOrchestrationConfig } from '../config.ts';
import { getEffectiveCircuitState } from '../health.ts';
import { estimateTokens, isProviderKeyConfigured, sanitizeErrorMessage, validateExternalProviderUrl } from '../registry.ts';
import {
  ProviderNotConfiguredError,
  ProviderRateLimitError,
  ProviderUnavailableError,
  type AIProviderAdapter,
  type AttachedDocumentRow,
  type ModalityType,
  type NormalizedChatRequest,
  type ProviderConfig,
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

function createAbortWithTimeout(userSignal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return userSignal ? AbortSignal.any([userSignal, timeoutSignal]) : timeoutSignal;
}

export const grokProvider: AIProviderAdapter = {
  id: 'grok',
  supportsStreaming: true,

  checkAvailability(provider: ProviderConfig) {
    return Boolean(provider.is_enabled) && isProviderKeyConfigured(provider.env_var_name || 'GROK_API_KEY');
  },

  supportsModality(modality: ModalityType) {
    return modality === 'text' || modality === 'streaming';
  },

  async healthCheck(provider: ProviderConfig): Promise<ProviderHealthCheckResult> {
    const configured = isProviderKeyConfigured(provider.env_var_name || 'GROK_API_KEY');
    const circuitState = getEffectiveCircuitState('grok');
    if (!configured || !provider.is_enabled) {
      return {
        providerId: 'grok',
        configured,
        enabled: Boolean(provider.is_enabled),
        reachable: false,
        circuitState,
        detail: configured ? 'Disabled by admin configuration.' : 'GROK_API_KEY is not configured.',
      };
    }
    const start = Date.now();
    try {
      const config = getOrchestrationConfig();
      const baseUrl = validateExternalProviderUrl(provider.base_url || config.grokBaseUrl);
      const apiKey = (process.env[provider.env_var_name] || process.env.GROK_API_KEY || '').trim();
      const res = await fetch(`${baseUrl}/models`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}` },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      return {
        providerId: 'grok',
        configured,
        enabled: true,
        reachable: res.ok,
        circuitState,
        latencyMs: Date.now() - start,
        detail: res.ok ? 'Reachable' : `HTTP ${res.status}`,
      };
    } catch (err) {
      return {
        providerId: 'grok',
        configured,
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
      providerId: 'grok',
      model: request.model,
    };
  },

  async generateStream(request: NormalizedChatRequest, onChunk: (text: string) => void): Promise<ProviderStreamResult> {
    const apiKey = process.env[request.provider.env_var_name] || process.env.GROK_API_KEY;
    if (!apiKey || apiKey.trim().length === 0 || apiKey.startsWith('MY_')) {
      throw new ProviderNotConfiguredError(
        'grok',
        request.provider.env_var_name || 'GROK_API_KEY',
        'Grok API key (GROK_API_KEY) is not configured on the server.'
      );
    }

    const config = getOrchestrationConfig();
    const safeBaseUrl = validateExternalProviderUrl(request.provider.base_url || config.grokBaseUrl);
    const textDocsBlock = buildTextAttachmentContext(request.attachments);
    const modelId = request.model || config.grokDefaultModel;

    const messages = [
      { role: 'system', content: request.systemInstruction },
      ...request.history.map((m) => ({ role: m.role, content: m.content })),
      { role: 'user', content: request.userMessage + textDocsBlock },
    ];

    let response: Response | null = null;
    let lastErr: unknown;
    const timeoutMs = request.timeoutMs ?? config.requestTimeoutMs;

    for (let attempt = 1; attempt <= 2; attempt++) {
      if (request.signal?.aborted) {
        throw new Error('Generation stopped by user.');
      }

      try {
        const res = await fetch(`${safeBaseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey.trim()}`,
          },
          body: JSON.stringify({
            model: modelId,
            messages,
            stream: true,
            temperature: request.thinkingLevel === 'HIGH' ? 0.35 : 0.7,
            stream_options: { include_usage: true },
          }),
          redirect: 'error',
          signal: createAbortWithTimeout(request.signal, timeoutMs),
        });

        if (!res.ok) {
          const errText = sanitizeErrorMessage(await res.text());
          const lowerErr = errText.toLowerCase();
          const isHardQuota =
            res.status === 402 ||
            lowerErr.includes('insufficient') ||
            lowerErr.includes('quota') ||
            lowerErr.includes('credit');
          const isTransient = !isHardQuota && (res.status === 429 || res.status >= 500);
          if (!isTransient || attempt === 2) {
            if (res.status === 429 || res.status === 402 || isHardQuota) {
              throw new ProviderRateLimitError('grok', `Grok HTTP ${res.status}: ${errText}`, res.status, isHardQuota);
            }
            throw new ProviderUnavailableError('grok', `Grok HTTP ${res.status}: ${errText}`, res.status);
          }
          await new Promise((resolve) => setTimeout(resolve, 600 * Math.pow(2, attempt - 1)));
          continue;
        }

        response = res;
        break;
      } catch (err) {
        lastErr = err;
        if (
          request.signal?.aborted ||
          err instanceof ProviderRateLimitError ||
          err instanceof ProviderUnavailableError
        ) {
          throw err;
        }
        if (attempt === 2) {
          throw new ProviderUnavailableError('grok', sanitizeErrorMessage(err));
        }
        await new Promise((resolve) => setTimeout(resolve, 600 * Math.pow(2, attempt - 1)));
      }
    }

    if (!response || !response.body) {
      throw lastErr instanceof Error ? lastErr : new ProviderUnavailableError('grok', 'Empty response stream from Grok.');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullText = '';
    let promptTokens = 0;
    let completionTokens = 0;

    try {
      while (true) {
        if (request.signal?.aborted) {
          await reader.cancel().catch(() => {});
          break;
        }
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
              choices?: Array<{ delta?: { content?: string | null } }>;
              usage?: { prompt_tokens?: number; completion_tokens?: number };
            };
            const delta = parsed.choices?.[0]?.delta?.content;
            if (typeof delta === 'string' && delta.length > 0) {
              fullText += delta;
              onChunk(delta);
            }
            if (parsed.usage) {
              promptTokens = parsed.usage.prompt_tokens || promptTokens;
              completionTokens = parsed.usage.completion_tokens || completionTokens;
            }
          } catch {
            // Ignore partial SSE JSON chunks
          }
        }
      }
    } finally {
      reader.releaseLock();
    }

    if (!fullText && !request.signal?.aborted) {
      throw new ProviderUnavailableError('grok', 'Empty response stream from Grok.');
    }

    return {
      fullText,
      citations: [],
      promptTokens: promptTokens || estimateTokens(request.systemInstruction + request.userMessage + textDocsBlock),
      completionTokens: completionTokens || estimateTokens(fullText),
    };
  },

  streamChat(request: NormalizedChatRequest, onChunk: (text: string) => void): Promise<ProviderStreamResult> {
    return this.generateStream(request, onChunk);
  },
};
