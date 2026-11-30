import { estimateTokens, isProviderKeyConfigured, sanitizeErrorMessage, validateExternalProviderUrl } from '../registry.ts';
import {
  ProviderNotConfiguredError,
  ProviderRateLimitError,
  ProviderUnavailableError,
  type AIProviderAdapter,
  type AttachedDocumentRow,
  type NormalizedChatRequest,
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

function createRequestSignal(userSignal?: AbortSignal, timeoutMs = 35000): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error('DeepSeek request timed out.'));
  }, timeoutMs);

  const onUserAbort = () => {
    controller.abort(userSignal?.reason || new Error('Generation stopped by user.'));
  };

  if (userSignal) {
    if (userSignal.aborted) {
      onUserAbort();
    } else {
      userSignal.addEventListener('abort', onUserAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (userSignal) {
        userSignal.removeEventListener('abort', onUserAbort);
      }
    },
  };
}

export const deepseekProvider: AIProviderAdapter = {
  id: 'deepseek',
  supportsStreaming: true,

  checkAvailability(provider) {
    return Boolean(provider.is_enabled) && isProviderKeyConfigured(provider.env_var_name);
  },

  async streamChat(request: NormalizedChatRequest, onChunk: (text: string) => void): Promise<ProviderStreamResult> {
    const apiKey = process.env[request.provider.env_var_name] || process.env.DEEPSEEK_API_KEY;
    if (!apiKey || apiKey.trim().length === 0 || apiKey.startsWith('MY_')) {
      throw new ProviderNotConfiguredError(
        'deepseek',
        request.provider.env_var_name || 'DEEPSEEK_API_KEY',
        'DeepSeek API key is not configured on the server.'
      );
    }

    const safeBaseUrl = validateExternalProviderUrl(request.provider.base_url || 'https://api.deepseek.com/v1');
    const textDocsBlock = buildTextAttachmentContext(request.attachments);

    // DeepSeek requires alternating/clean role history; ensure system prompt is first.
    const messages = [
      { role: 'system', content: request.systemInstruction },
      ...request.history.map((m) => ({ role: m.role, content: m.content })),
      { role: 'user', content: request.userMessage + textDocsBlock },
    ];

    const payload: Record<string, unknown> = {
      model: request.model || 'deepseek-chat',
      messages,
      stream: true,
      stream_options: { include_usage: true },
    };

    const isReasoner = request.model === 'deepseek-reasoner';
    if (!isReasoner) {
      payload.temperature = request.thinkingLevel === 'HIGH' ? 0.3 : 0.7;
    }

    let response: Response | null = null;
    let lastError: unknown;
    const maxAttempts = 2;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (request.signal?.aborted) {
        throw new Error('Generation stopped by user.');
      }

      const { signal, cleanup } = createRequestSignal(request.signal, request.timeoutMs ?? 35000);
      try {
        const res = await fetch(`${safeBaseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey.trim()}`,
          },
          body: JSON.stringify(payload),
          redirect: 'error',
          signal,
        });

        if (!res.ok) {
          const errText = sanitizeErrorMessage(await res.text());
          const isQuotaOrRate = res.status === 429 || res.status === 402;
          const isTransient = res.status === 429 || res.status >= 500;
          if (!isTransient || attempt === maxAttempts) {
            if (isQuotaOrRate) {
              throw new ProviderRateLimitError(
                'deepseek',
                `DeepSeek HTTP ${res.status}: ${errText}`,
                res.status,
                res.status === 402 || errText.toLowerCase().includes('insufficient')
              );
            }
            throw new ProviderUnavailableError('deepseek', `DeepSeek HTTP ${res.status}: ${errText}`, res.status);
          }
          await new Promise((resolve) => setTimeout(resolve, 600 * attempt));
          continue;
        }

        response = res;
        break;
      } catch (err) {
        lastError = err;
        if (request.signal?.aborted || err instanceof ProviderRateLimitError || err instanceof ProviderUnavailableError) {
          throw err;
        }
        if (attempt === maxAttempts) {
          throw new ProviderUnavailableError('deepseek', sanitizeErrorMessage(err));
        }
        await new Promise((resolve) => setTimeout(resolve, 600 * attempt));
      } finally {
        cleanup();
      }
    }

    if (!response || !response.body) {
      throw lastError instanceof Error
        ? lastError
        : new ProviderUnavailableError('deepseek', 'Empty response stream from DeepSeek.');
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
              choices?: Array<{ delta?: { content?: string | null; reasoning_content?: string | null } }>;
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

    if (promptTokens === 0) {
      promptTokens = estimateTokens(request.systemInstruction + request.userMessage + textDocsBlock);
    }
    if (completionTokens === 0) {
      completionTokens = estimateTokens(fullText);
    }

    return {
      fullText,
      citations: [],
      promptTokens,
      completionTokens,
    };
  },
};
