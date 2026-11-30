import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { readStoredDocumentBuffer } from '../../documents.ts';
import type { Citation } from '../../types.ts';
import { estimateTokens, isProviderKeyConfigured } from '../registry.ts';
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

async function withGeminiRetry<T>(fn: () => Promise<T>, maxAttempts = 2, signal?: AbortSignal): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (signal?.aborted) throw new Error('Generation stopped by user.');
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isAuthFailure =
        msg.includes('API_KEY_INVALID') ||
        msg.includes('PERMISSION_DENIED');
      const lowerMsg = msg.toLowerCase();
      const isZeroLimitQuota =
        msg.includes('limit: 0') ||
        lowerMsg.includes('exceeded your current quota') ||
        lowerMsg.includes('quota_exceeded');
      const isRateOrTransient =
        !isAuthFailure &&
        !isZeroLimitQuota &&
        (msg.includes('429') ||
          msg.includes('503') ||
          msg.includes('RESOURCE_EXHAUSTED') ||
          msg.includes('ECONNRESET'));
      if (!isRateOrTransient || attempt === maxAttempts) {
        if (isZeroLimitQuota || msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
          throw new ProviderRateLimitError('gemini', msg, 429, isZeroLimitQuota);
        }
        throw new ProviderUnavailableError('gemini', msg);
      }
      const delayMs = 700 * Math.pow(2, attempt - 1);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

export const geminiProvider: AIProviderAdapter = {
  id: 'gemini',
  supportsStreaming: true,

  checkAvailability(provider) {
    return Boolean(provider.is_enabled) && isProviderKeyConfigured(provider.env_var_name);
  },

  async streamChat(request: NormalizedChatRequest, onChunk: (text: string) => void): Promise<ProviderStreamResult> {
    const apiKey = process.env[request.provider.env_var_name] || process.env.GEMINI_API_KEY;
    if (!apiKey || apiKey.trim().length === 0 || apiKey.startsWith('MY_')) {
      throw new ProviderNotConfiguredError(
        'gemini',
        request.provider.env_var_name || 'GEMINI_API_KEY',
        'Gemini API key is not configured on the server.'
      );
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: { 'User-Agent': 'aistudio-build' },
      },
    });

    const textDocsBlock = buildTextAttachmentContext(request.attachments);
    const currentUserParts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];

    for (const doc of request.attachments) {
      if ((doc.mime_type.startsWith('image/') || doc.mime_type === 'application/pdf') && doc.storage_path) {
        const buf = readStoredDocumentBuffer(request.userId, doc.storage_path);
        if (buf) {
          currentUserParts.push({
            inlineData: {
              mimeType: doc.mime_type,
              data: buf.toString('base64'),
            },
          });
        }
      }
    }

    currentUserParts.push({
      text: request.userMessage + textDocsBlock,
    });

    const contents = [
      ...request.history.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      })),
      {
        role: 'user',
        parts: currentUserParts,
      },
    ];

    const mappedThinking =
      request.thinkingLevel === 'HIGH'
        ? ThinkingLevel.HIGH
        : request.thinkingLevel === 'MEDIUM'
        ? ThinkingLevel.MEDIUM
        : ThinkingLevel.LOW;

    const isGemini4Or3 = request.model.startsWith('gemini-4') || request.model.startsWith('gemini-3');
    const buildConfig = (withSearch: boolean) => {
      const cfg: Record<string, unknown> = {
        systemInstruction: request.systemInstruction,
        httpOptions: {
          timeout: request.timeoutMs ?? 25000,
          headers: { 'User-Agent': 'aistudio-build' },
        },
      };
      if (request.signal) {
        cfg.abortSignal = request.signal;
      }
      if (isGemini4Or3 && request.model !== 'gemini-3.1-flash-lite') {
        cfg.thinkingConfig = { thinkingLevel: mappedThinking };
      }
      if (withSearch) {
        cfg.tools = [{ googleSearch: {} }];
      }
      return cfg;
    };

    let stream;
    try {
      stream = await withGeminiRetry(
        () =>
          ai.models.generateContentStream({
            model: request.model,
            contents,
            config: buildConfig(request.enableSearch),
          }),
        2,
        request.signal
      );
    } catch (err) {
      // Search Grounding carries a separate quota; if search-enabled call hits 429/quota,
      // gracefully retry cleanly without googleSearch instead of failing the user's chat.
      if (request.enableSearch && err instanceof ProviderRateLimitError && !request.signal?.aborted) {
        stream = await withGeminiRetry(
          () =>
            ai.models.generateContentStream({
              model: request.model,
              contents,
              config: buildConfig(false),
            }),
          2,
          request.signal
        );
      } else {
        throw err;
      }
    }

    let fullText = '';
    const citationMap = new Map<string, Citation>();
    let promptTokens = 0;
    let completionTokens = 0;

    for await (const chunk of stream) {
      if (request.signal?.aborted) {
        break;
      }
      const textPart = chunk.text || '';
      if (textPart) {
        fullText += textPart;
        onChunk(textPart);
      }

      const candidates = chunk.candidates;
      const groundingChunks = candidates?.[0]?.groundingMetadata?.groundingChunks;
      if (Array.isArray(groundingChunks)) {
        for (const gc of groundingChunks) {
          const web = (gc as { web?: { uri?: string; title?: string } }).web;
          if (web?.uri) {
            try {
              const parsedUri = new URL(web.uri);
              if (parsedUri.protocol === 'https:' || parsedUri.protocol === 'http:') {
                citationMap.set(web.uri, {
                  title: web.title || web.uri,
                  url: web.uri,
                });
              }
            } catch {
              // Skip malformed citation URLs
            }
          }
        }
      }

      const usage = chunk.usageMetadata;
      if (usage) {
        promptTokens = usage.promptTokenCount || promptTokens;
        completionTokens = usage.candidatesTokenCount || completionTokens;
      }
    }

    if (promptTokens === 0) {
      promptTokens = estimateTokens(request.systemInstruction + request.userMessage + textDocsBlock);
    }
    if (completionTokens === 0) {
      completionTokens = estimateTokens(fullText);
    }

    return {
      fullText,
      citations: Array.from(citationMap.values()),
      promptTokens,
      completionTokens,
    };
  },
};
