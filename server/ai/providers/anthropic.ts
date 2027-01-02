import { readStoredDocumentBuffer } from '../../documents.ts';
import type { ProviderConfig } from '../../types.ts';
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

export const anthropicProvider: AIProviderAdapter = {
  id: 'anthropic',
  supportsStreaming: true,

  checkAvailability(provider: ProviderConfig) {
    return Boolean(provider.is_enabled) && isProviderKeyConfigured(provider.env_var_name);
  },

  supportsModality(modality: ModalityType) {
    return modality === 'text' || modality === 'image' || modality === 'streaming';
  },

  async healthCheck(provider: ProviderConfig): Promise<ProviderHealthCheckResult> {
    const envVar = provider.env_var_name || 'ANTHROPIC_API_KEY';
    const configured = isProviderKeyConfigured(envVar);
    const circuitState = getEffectiveCircuitState('anthropic');
    if (!configured || !provider.is_enabled) {
      return {
        providerId: 'anthropic',
        configured,
        enabled: Boolean(provider.is_enabled),
        reachable: false,
        circuitState,
        detail: configured ? 'Disabled by admin configuration.' : `${envVar} is not configured.`,
      };
    }

    const startedAt = Date.now();
    try {
      const apiKey = (process.env[envVar] || process.env.ANTHROPIC_API_KEY || '').trim();
      const safeBaseUrl = validateExternalProviderUrl(provider.base_url || 'https://api.anthropic.com/v1');
      const res = await fetch(`${safeBaseUrl}/models?limit=1`, {
        method: 'GET',
        headers: {
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      return {
        providerId: 'anthropic',
        configured,
        enabled: true,
        reachable: res.ok,
        circuitState,
        latencyMs: Date.now() - startedAt,
        detail: res.ok ? 'Reachable' : `HTTP ${res.status}`,
      };
    } catch (err) {
      return {
        providerId: 'anthropic',
        configured,
        enabled: true,
        reachable: false,
        circuitState,
        latencyMs: Date.now() - startedAt,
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
      providerId: 'anthropic',
      model: request.model,
    };
  },

  generateStream(request: NormalizedChatRequest, onChunk: (text: string) => void): Promise<ProviderStreamResult> {
    return this.streamChat(request, onChunk);
  },

  async streamChat(request: NormalizedChatRequest, onChunk: (text: string) => void): Promise<ProviderStreamResult> {
    const apiKey = process.env[request.provider.env_var_name] || process.env.ANTHROPIC_API_KEY;
    if (!apiKey || apiKey.trim().length === 0 || apiKey.startsWith('MY_')) {
      throw new ProviderNotConfiguredError(
        'anthropic',
        request.provider.env_var_name || 'ANTHROPIC_API_KEY',
        `Anthropic API key (${request.provider.env_var_name}) is not configured on the server.`
      );
    }

    const safeBaseUrl = validateExternalProviderUrl(request.provider.base_url || 'https://api.anthropic.com/v1');
    const textDocsBlock = buildTextAttachmentContext(request.attachments);

    const userContentBlocks: Array<Record<string, unknown>> = [];
    for (const doc of request.attachments) {
      if (doc.mime_type.startsWith('image/') && doc.storage_path) {
        const buf = readStoredDocumentBuffer(request.userId, doc.storage_path);
        if (buf) {
          userContentBlocks.push({
            type: 'image',
            source: {
              type: 'base64',
              media_type: doc.mime_type,
              data: buf.toString('base64'),
            },
          });
        }
      }
    }
    userContentBlocks.push({ type: 'text', text: request.userMessage + textDocsBlock });

    const messages = [
      ...request.history.map((m) => ({ role: m.role, content: m.content })),
      { role: 'user', content: userContentBlocks },
    ];

    let response: Response | null = null;
    const timeoutMs = request.timeoutMs ?? 25000;
    for (let attempt = 1; attempt <= 2; attempt++) {
      if (request.signal?.aborted) throw new Error('Generation stopped by user.');
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const combinedSignal = request.signal
        ? AbortSignal.any([request.signal, timeoutSignal])
        : timeoutSignal;

      const res = await fetch(`${safeBaseUrl}/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey.trim(),
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: request.model,
          max_tokens: 4096,
          system: request.systemInstruction,
          messages,
          stream: true,
        }),
        redirect: 'error',
        signal: combinedSignal,
      });

      if (!res.ok) {
        const errText = sanitizeErrorMessage(await res.text());
        const isTransient = res.status === 429 || res.status >= 500;
        if (!isTransient || attempt === 2) {
          if (res.status === 429) {
            throw new ProviderRateLimitError('anthropic', `Anthropic HTTP ${res.status}: ${errText}`, res.status);
          }
          throw new ProviderUnavailableError('anthropic', `Anthropic HTTP ${res.status}: ${errText}`, res.status);
        }
        await new Promise((resolve) => setTimeout(resolve, 600 * attempt));
        continue;
      }
      response = res;
      break;
    }

    if (!response || !response.body) {
      throw new ProviderUnavailableError('anthropic', 'Empty response stream from Anthropic');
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
          let parsed: {
            type?: string;
            delta?: { text?: string };
            message?: { usage?: { input_tokens?: number } };
            usage?: { output_tokens?: number };
            error?: { message?: string; type?: string };
          } | null = null;
          try {
            parsed = JSON.parse(data) as {
              type?: string;
              delta?: { text?: string };
              message?: { usage?: { input_tokens?: number } };
              usage?: { output_tokens?: number };
              error?: { message?: string; type?: string };
            };
          } catch {
            // Ignore non-JSON lines
            continue;
          }
          if (parsed?.type === 'error' || parsed?.error?.message) {
            const errMsg = sanitizeErrorMessage(parsed.error?.message || parsed.error?.type || 'Stream error');
            if (/rate_limit|429|quota|credit/i.test(errMsg)) {
              throw new ProviderRateLimitError('anthropic', `Anthropic stream error: ${errMsg}`, 429);
            }
            throw new ProviderUnavailableError('anthropic', `Anthropic stream error: ${errMsg}`);
          }
          if (parsed?.type === 'message_start' && parsed.message?.usage?.input_tokens) {
            promptTokens = parsed.message.usage.input_tokens;
          } else if (parsed?.type === 'content_block_delta' && parsed.delta?.text) {
            fullText += parsed.delta.text;
            onChunk(parsed.delta.text);
          } else if (parsed?.type === 'message_delta' && parsed.usage?.output_tokens) {
            completionTokens = parsed.usage.output_tokens;
          }
        }
      }
    } finally {
      reader.releaseLock();
    }

    if (!fullText && !request.signal?.aborted) {
      throw new ProviderUnavailableError('anthropic', 'Empty response stream from Anthropic');
    }

    return {
      fullText,
      citations: [],
      promptTokens: promptTokens || estimateTokens(request.systemInstruction + request.userMessage + textDocsBlock),
      completionTokens: completionTokens || estimateTokens(fullText),
    };
  },
};
