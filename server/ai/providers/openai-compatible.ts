import type { ProviderId } from '../../types.ts';
import { readStoredDocumentBuffer } from '../../documents.ts';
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

export function createOpenAICompatibleProvider(providerId: ProviderId): AIProviderAdapter {
  return {
    id: providerId,
    supportsStreaming: true,

    checkAvailability(provider) {
      return (
        Boolean(provider.is_enabled) &&
        isProviderKeyConfigured(provider.env_var_name) &&
        Boolean(provider.base_url && provider.base_url.trim())
      );
    },

    async streamChat(request: NormalizedChatRequest, onChunk: (text: string) => void): Promise<ProviderStreamResult> {
      const apiKey = process.env[request.provider.env_var_name];
      if (!apiKey || apiKey.trim().length === 0 || apiKey.startsWith('MY_')) {
        throw new ProviderNotConfiguredError(
          providerId,
          request.provider.env_var_name,
          `${providerId.toUpperCase()} API key (${request.provider.env_var_name}) is not configured on the server.`
        );
      }

      if (!request.provider.base_url) {
        throw new ProviderNotConfiguredError(
          providerId,
          request.provider.env_var_name,
          `${providerId.toUpperCase()} base endpoint URL is not configured.`
        );
      }

      const safeBaseUrl = validateExternalProviderUrl(request.provider.base_url);
      const textDocsBlock = buildTextAttachmentContext(request.attachments);

      const imageParts: Array<{ type: 'image_url'; image_url: { url: string } }> = [];
      if (providerId === 'openai' || providerId === 'foundry' || providerId === 'openrouter') {
        for (const doc of request.attachments) {
          if (doc.mime_type.startsWith('image/') && doc.storage_path) {
            const buf = readStoredDocumentBuffer(request.userId, doc.storage_path);
            if (buf) {
              imageParts.push({
                type: 'image_url',
                image_url: { url: `data:${doc.mime_type};base64,${buf.toString('base64')}` },
              });
            }
          }
        }
      }

      const userContent =
        imageParts.length > 0
          ? [{ type: 'text', text: request.userMessage + textDocsBlock }, ...imageParts]
          : request.userMessage + textDocsBlock;

      const messages = [
        { role: 'system', content: request.systemInstruction },
        ...request.history.map((m) => ({ role: m.role, content: m.content })),
        { role: 'user', content: userContent },
      ];

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (providerId === 'foundry') {
        headers['api-key'] = apiKey.trim();
        headers['Authorization'] = `Bearer ${apiKey.trim()}`;
      } else {
        headers['Authorization'] = `Bearer ${apiKey.trim()}`;
        if (providerId === 'openrouter') {
          headers['HTTP-Referer'] = process.env.APP_URL?.trim() || 'https://zappops.co.za';
          headers['X-Title'] = 'Zapp AI';
        }
      }

      const endpoint =
        providerId === 'foundry' && safeBaseUrl.includes('/chat/completions')
          ? safeBaseUrl
          : `${safeBaseUrl}/chat/completions`;

      let response: Response | null = null;
      const timeoutMs = request.timeoutMs ?? 25000;
      for (let attempt = 1; attempt <= 2; attempt++) {
        if (request.signal?.aborted) throw new Error('Generation stopped by user.');
        const timeoutSignal = AbortSignal.timeout(timeoutMs);
        const combinedSignal = request.signal
          ? AbortSignal.any([request.signal, timeoutSignal])
          : timeoutSignal;

        const res = await fetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: request.model,
            messages,
            stream: true,
            stream_options: { include_usage: true },
          }),
          redirect: 'error',
          signal: combinedSignal,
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
              throw new ProviderRateLimitError(
                providerId,
                `${providerId} HTTP ${res.status}: ${errText}`,
                res.status,
                isHardQuota
              );
            }
            throw new ProviderUnavailableError(providerId, `${providerId} HTTP ${res.status}: ${errText}`, res.status);
          }
          await new Promise((resolve) => setTimeout(resolve, 600 * attempt));
          continue;
        }
        response = res;
        break;
      }

      if (!response || !response.body) {
        throw new ProviderUnavailableError(providerId, `Empty response stream from ${providerId}`);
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
              choices?: Array<{ delta?: { content?: string } }>;
              usage?: { prompt_tokens?: number; completion_tokens?: number };
              error?: { message?: string; code?: number };
            } | null = null;
            try {
              parsed = JSON.parse(data) as {
                choices?: Array<{ delta?: { content?: string } }>;
                usage?: { prompt_tokens?: number; completion_tokens?: number };
                error?: { message?: string; code?: number };
              };
            } catch {
              // Ignore partial JSON lines
              continue;
            }
            if (parsed?.error?.message) {
              const code = Number(parsed.error.code || 500);
              const errMsg = sanitizeErrorMessage(parsed.error.message);
              if (code === 429 || code === 402) {
                throw new ProviderRateLimitError(providerId, `${providerId} HTTP ${code}: ${errMsg}`, code, code === 402);
              }
              throw new ProviderUnavailableError(providerId, `${providerId} stream error: ${errMsg}`, code);
            }
            const delta = parsed?.choices?.[0]?.delta?.content;
            if (delta) {
              fullText += delta;
              onChunk(delta);
            }
            if (parsed?.usage) {
              promptTokens = parsed.usage.prompt_tokens || promptTokens;
              completionTokens = parsed.usage.completion_tokens || completionTokens;
            }
          }
        }
      } finally {
        reader.releaseLock();
      }

      if (!fullText && !request.signal?.aborted) {
        throw new ProviderUnavailableError(providerId, `Empty response stream from ${providerId}`);
      }

      return {
        fullText,
        citations: [],
        promptTokens: promptTokens || estimateTokens(request.systemInstruction + request.userMessage + textDocsBlock),
        completionTokens: completionTokens || estimateTokens(fullText),
      };
    },
  };
}
