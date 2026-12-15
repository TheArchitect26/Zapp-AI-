import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { readStoredDocumentBuffer } from '../../documents.ts';
import type { Citation } from '../../types.ts';
import { getEffectiveCircuitState } from '../health.ts';
import { estimateTokens, isProviderKeyConfigured, sanitizeErrorMessage } from '../registry.ts';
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

let geminiNativeSearchBlockedUntilMs = 0;

export function isGeminiNativeSearchAvailable(): boolean {
  if (geminiNativeSearchBlockedUntilMs > 0 && Date.now() >= geminiNativeSearchBlockedUntilMs) {
    geminiNativeSearchBlockedUntilMs = 0;
  }
  return geminiNativeSearchBlockedUntilMs === 0;
}

export function markGeminiNativeSearchUnavailable(cooldownMs = 15 * 60_000): void {
  geminiNativeSearchBlockedUntilMs = Date.now() + Math.max(1000, cooldownMs);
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

async function withGeminiRetry<T>(fn: () => Promise<T>, maxAttempts = 2, signal?: AbortSignal): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (signal?.aborted) throw new Error('Generation stopped by user.');
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const lowerMsg = msg.toLowerCase();
      const isAuthFailure =
        msg.includes('API_KEY_INVALID') ||
        msg.includes('PERMISSION_DENIED');
      const isZeroLimitQuota =
        msg.includes('limit: 0') ||
        lowerMsg.includes('exceeded your current quota') ||
        lowerMsg.includes('quota_exceeded') ||
        lowerMsg.includes('quota exceeded') ||
        lowerMsg.includes('billing') ||
        lowerMsg.includes('requests per day');
      const isQuotaOrRate =
        msg.includes('429') ||
        msg.includes('RESOURCE_EXHAUSTED') ||
        lowerMsg.includes('quota') ||
        lowerMsg.includes('rate limit');
      const isTimeout = lowerMsg.includes('timed out') || lowerMsg.includes('timeout');
      const isRateOrTransient =
        !isAuthFailure &&
        !isZeroLimitQuota &&
        !isTimeout &&
        (isQuotaOrRate ||
          msg.includes('503') ||
          msg.includes('UNAVAILABLE') ||
          msg.includes('ECONNRESET'));
      if (!isRateOrTransient || attempt === maxAttempts) {
        if (isZeroLimitQuota || isQuotaOrRate) {
          throw new ProviderRateLimitError('gemini', msg, 429, isZeroLimitQuota);
        }
        throw new ProviderUnavailableError('gemini', msg);
      }
      const delayMs = 350 * attempt;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

export const geminiProvider: AIProviderAdapter = {
  id: 'gemini',
  supportsStreaming: true,

  checkAvailability(provider: ProviderConfig) {
    return Boolean(provider.is_enabled) && isProviderKeyConfigured(provider.env_var_name);
  },

  supportsModality(modality: ModalityType) {
    return (
      modality === 'text' ||
      modality === 'image' ||
      modality === 'pdf' ||
      modality === 'search' ||
      modality === 'streaming'
    );
  },

  async healthCheck(provider: ProviderConfig): Promise<ProviderHealthCheckResult> {
    const configured = isProviderKeyConfigured(provider.env_var_name || 'GEMINI_API_KEY');
    const circuitState = getEffectiveCircuitState('gemini');
    if (!configured || !provider.is_enabled) {
      return {
        providerId: 'gemini',
        configured,
        enabled: Boolean(provider.is_enabled),
        reachable: false,
        circuitState,
        detail: configured ? 'Disabled by admin configuration.' : 'GEMINI_API_KEY is not configured.',
      };
    }
    const start = Date.now();
    try {
      const apiKey = (process.env[provider.env_var_name] || process.env.GEMINI_API_KEY || '').trim();
      const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', {
        method: 'GET',
        headers: {
          'x-goog-api-key': apiKey,
          'User-Agent': 'aistudio-build',
        },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      return {
        providerId: 'gemini',
        configured,
        enabled: true,
        reachable: res.ok,
        circuitState,
        latencyMs: Date.now() - start,
        detail: res.ok ? 'Reachable' : `HTTP ${res.status}`,
      };
    } catch (err) {
      return {
        providerId: 'gemini',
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
      providerId: 'gemini',
      model: request.model,
    };
  },

  generateStream(request: NormalizedChatRequest, onChunk: (text: string) => void): Promise<ProviderStreamResult> {
    return this.streamChat(request, onChunk);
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

    const isFlashLite35 = request.model.includes('3.5-flash-lite');
    const isFlashLite31 = request.model === 'gemini-3.1-flash-lite';
    const supportsThinking =
      !isFlashLite31 &&
      (request.model.startsWith('gemini-4') ||
        request.model.startsWith('gemini-3') ||
        request.model.startsWith('gemini-2.5'));

    const mappedThinking = isFlashLite35
      ? request.thinkingLevel === 'HIGH'
        ? ThinkingLevel.HIGH
        : request.thinkingLevel === 'MEDIUM'
        ? ThinkingLevel.LOW
        : ThinkingLevel.MINIMAL
      : request.thinkingLevel === 'HIGH'
      ? ThinkingLevel.HIGH
      : request.thinkingLevel === 'MEDIUM'
      ? ThinkingLevel.MEDIUM
      : ThinkingLevel.LOW;

    const buildConfig = (withSearch: boolean) => {
      const cfg: Record<string, unknown> = {
        systemInstruction: withSearch
          ? request.systemInstruction
          : request.enableSearch
          ? `${request.systemInstruction}\n\n--- LIVE SEARCH QUOTA NOTICE ---\nLive Google Search grounding is temporarily unavailable for this turn. Do NOT claim to have searched the live web or invent any URLs or closing dates. Label guidance as [Baseline Knowledge] and advise checking official portals directly for live figures.\n--- END NOTICE ---`
          : request.systemInstruction,
        httpOptions: {
          timeout: request.timeoutMs ?? 25000,
          headers: { 'User-Agent': 'aistudio-build' },
        },
      };
      if (request.signal) {
        cfg.abortSignal = request.signal;
      }
      if (supportsThinking) {
        cfg.thinkingConfig = { thinkingLevel: mappedThinking };
      }
      if (withSearch) {
        cfg.tools = [{ googleSearch: {} }];
      }
      return cfg;
    };

    let executedSearch = Boolean(request.enableSearch);
    let fullText = '';
    const citationMap = new Map<string, Citation>();
    let promptTokens = 0;
    let completionTokens = 0;

    const runStreamPass = async (withSearch: boolean) => {
      const stream = await withGeminiRetry(
        () =>
          ai.models.generateContentStream({
            model: request.model,
            contents,
            config: buildConfig(withSearch),
          }),
        withSearch ? 1 : 2,
        request.signal
      );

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
          const accessedAt = new Date().toISOString();
          for (const gc of groundingChunks) {
            const web = (gc as { web?: { uri?: string; title?: string } }).web;
            if (web?.uri) {
              try {
                const parsedUri = new URL(web.uri);
                if (parsedUri.protocol === 'https:' || parsedUri.protocol === 'http:') {
                  const host = parsedUri.hostname.replace(/^www\./i, '');
                  const rawTitle = (web.title || '').trim();
                  const sourceName = rawTitle || host;
                  const isOfficialSa =
                    /\.(gov\.za|co\.za|org\.za|ac\.za)$/i.test(host) ||
                    /\b[a-z0-9-]+\.(gov\.za|co\.za|org\.za|ac\.za)\b/i.test(rawTitle);

                  citationMap.set(web.uri, {
                    title: rawTitle || host,
                    url: web.uri,
                    sourceName,
                    accessedAt,
                    isOfficialSa,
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
    };

    try {
      await runStreamPass(executedSearch);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const lowerInitErr = msg.toLowerCase();
      const isQuotaOrSearchFailure =
        msg.includes('429') ||
        msg.includes('RESOURCE_EXHAUSTED') ||
        lowerInitErr.includes('quota') ||
        lowerInitErr.includes('rate limit') ||
        lowerInitErr.includes('search');
      if (executedSearch && isQuotaOrSearchFailure) {
        markGeminiNativeSearchUnavailable(15 * 60_000);
      }
      const isFatalModelOrAuthErr =
        msg.includes('API_KEY_INVALID') ||
        msg.includes('PERMISSION_DENIED') ||
        msg.includes('404') ||
        msg.includes('NOT_FOUND') ||
        lowerInitErr.includes('not found');
      if (executedSearch && fullText.length === 0 && !isFatalModelOrAuthErr && !request.signal?.aborted) {
        if (isQuotaOrSearchFailure) {
          throw new ProviderRateLimitError(
            'gemini',
            msg,
            429,
            lowerInitErr.includes('exceeded your current quota') || msg.includes('limit: 0')
          );
        }
        executedSearch = false;
        try {
          await runStreamPass(false);
        } catch (fallbackErr) {
          const fMsg = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
          const fLower = fMsg.toLowerCase();
          if (
            fallbackErr instanceof ProviderRateLimitError ||
            fallbackErr instanceof ProviderUnavailableError
          ) {
            throw fallbackErr;
          }
          if (
            fMsg.includes('429') ||
            fMsg.includes('RESOURCE_EXHAUSTED') ||
            fLower.includes('quota') ||
            fLower.includes('rate limit')
          ) {
            throw new ProviderRateLimitError('gemini', fMsg, 429, fLower.includes('exceeded your current quota') || fMsg.includes('limit: 0'));
          }
          throw new ProviderUnavailableError('gemini', fMsg);
        }
      } else {
        const lower = msg.toLowerCase();
        if (err instanceof ProviderRateLimitError || err instanceof ProviderUnavailableError) {
          throw err;
        }
        if (
          msg.includes('429') ||
          msg.includes('RESOURCE_EXHAUSTED') ||
          lower.includes('quota') ||
          lower.includes('rate limit')
        ) {
          throw new ProviderRateLimitError('gemini', msg, 429, lower.includes('exceeded your current quota') || msg.includes('limit: 0'));
        }
        throw new ProviderUnavailableError('gemini', msg);
      }
    }

    if (promptTokens === 0) {
      promptTokens = estimateTokens(request.systemInstruction + request.userMessage + textDocsBlock);
    }
    if (completionTokens === 0) {
      completionTokens = estimateTokens(fullText);
    }

    const sortedCitations = Array.from(citationMap.values()).sort((a, b) => {
      const aGov = /\.gov\.za\b/i.test(`${a.url} ${a.sourceName || ''} ${a.title}`) ? 2 : a.isOfficialSa ? 1 : 0;
      const bGov = /\.gov\.za\b/i.test(`${b.url} ${b.sourceName || ''} ${b.title}`) ? 2 : b.isOfficialSa ? 1 : 0;
      return bGov - aGov;
    });

    return {
      fullText,
      citations: sortedCitations,
      searchExecuted: executedSearch,
      promptTokens,
      completionTokens,
    };
  },
};
