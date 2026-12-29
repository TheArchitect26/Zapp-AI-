import { redactSecretsInText, safeFetchHttps } from '../tools/security.ts';
import type { CerebralApiStatus } from '../../shared/cerebral.ts';

export interface CerebralChatTurn {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface CerebralApiCallResult {
  ok: boolean;
  text: string;
  model: string;
  endpointHost: string;
  isLiveApi: boolean;
  latencyMs: number;
  error?: string;
}

export type CerebralFetchFn = typeof safeFetchHttps;

let lastVerifiedAt: string | null = null;
let lastVerifyOk: boolean | null = null;
let lastVerifyError: string | null = null;

function resolveConfig() {
  const apiKey = (process.env.CEREBRAL_API_KEY || '').trim();
  const baseUrlRaw = (process.env.CEREBRAL_API_BASE_URL || 'https://api.cerebras.ai/v1').trim().replace(/\/+$/, '');
  const model = (process.env.CEREBRAL_MODEL || 'llama-3.3-70b').trim();
  let endpointHost = 'unconfigured';
  try {
    endpointHost = new URL(baseUrlRaw).host;
  } catch {
    endpointHost = 'invalid-url';
  }
  const configured = apiKey.length > 0 && !apiKey.startsWith('MY_');
  return { apiKey, baseUrl: baseUrlRaw, model, endpointHost, configured };
}

/**
 * Returns non-secret connectivity status for the Cerebral AI API.
 * Never returns or logs the API key value.
 */
export function getCerebralApiStatus(): CerebralApiStatus {
  const cfg = resolveConfig();
  return {
    configured: cfg.configured,
    providerName: 'Cerebral AI',
    endpointHost: cfg.endpointHost,
    model: cfg.model,
    authMode: cfg.configured ? 'bearer_api_key' : 'unconfigured',
    lastVerifiedAt,
    lastVerifyOk,
    lastError: lastVerifyError ? redactSecretsInText(lastVerifyError).slice(0, 240) : null,
  };
}

/**
 * Calls the configured OpenAI-compatible Cerebral AI API securely over HTTPS.
 * Gracefully handles missing credentials, timeouts, HTTP errors, and malformed responses
 * without ever exposing API keys or fabricating a live response.
 */
export async function callCerebralApi(
  messages: CerebralChatTurn[],
  options?: {
    temperature?: number;
    maxTokens?: number;
    timeoutMs?: number;
    fetchFn?: CerebralFetchFn;
  }
): Promise<CerebralApiCallResult> {
  const startedAt = Date.now();
  const cfg = resolveConfig();
  const fetchFn = options?.fetchFn ?? safeFetchHttps;

  if (!cfg.configured) {
    return {
      ok: false,
      text: '',
      model: cfg.model,
      endpointHost: cfg.endpointHost,
      isLiveApi: false,
      latencyMs: Date.now() - startedAt,
      error: 'CEREBRAL_API_KEY is not configured in server environment.',
    };
  }

  if (!cfg.baseUrl.startsWith('https://')) {
    return {
      ok: false,
      text: '',
      model: cfg.model,
      endpointHost: cfg.endpointHost,
      isLiveApi: false,
      latencyMs: Date.now() - startedAt,
      error: 'CEREBRAL_API_BASE_URL must use HTTPS.',
    };
  }

  const endpoint = `${cfg.baseUrl}/chat/completions`;
  const controller = new AbortController();
  const timeoutMs = Math.max(2000, Math.min(60000, options?.timeoutMs ?? 25000));

  try {
    const res = await fetchFn(
      endpoint,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: cfg.model,
          messages: messages.map((m) => ({
            role: m.role,
            content: redactSecretsInText(m.content),
          })),
          temperature: options?.temperature ?? 0.35,
          max_tokens: options?.maxTokens ?? 1400,
        }),
      },
      controller.signal,
      timeoutMs
    );

    if (!res.ok) {
      const errText = redactSecretsInText(await res.text().catch(() => '')).slice(0, 220);
      const errMsg = `Cerebral API returned HTTP ${res.status}${errText ? `: ${errText}` : ''}`;
      lastVerifiedAt = new Date().toISOString();
      lastVerifyOk = false;
      lastVerifyError = errMsg;
      return {
        ok: false,
        text: '',
        model: cfg.model,
        endpointHost: cfg.endpointHost,
        isLiveApi: false,
        latencyMs: Date.now() - startedAt,
        error: errMsg,
      };
    }

    const data = (await res.json()) as {
      model?: string;
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = String(data?.choices?.[0]?.message?.content || '').trim();
    if (!text) {
      const errMsg = 'Cerebral API returned an empty completion.';
      lastVerifiedAt = new Date().toISOString();
      lastVerifyOk = false;
      lastVerifyError = errMsg;
      return {
        ok: false,
        text: '',
        model: String(data?.model || cfg.model),
        endpointHost: cfg.endpointHost,
        isLiveApi: false,
        latencyMs: Date.now() - startedAt,
        error: errMsg,
      };
    }

    lastVerifiedAt = new Date().toISOString();
    lastVerifyOk = true;
    lastVerifyError = null;
    return {
      ok: true,
      text: redactSecretsInText(text),
      model: String(data?.model || cfg.model),
      endpointHost: cfg.endpointHost,
      isLiveApi: true,
      latencyMs: Date.now() - startedAt,
    };
  } catch (err) {
    const errMsg = redactSecretsInText(err instanceof Error ? err.message : 'Cerebral API request failed.');
    lastVerifiedAt = new Date().toISOString();
    lastVerifyOk = false;
    lastVerifyError = errMsg;
    return {
      ok: false,
      text: '',
      model: cfg.model,
      endpointHost: cfg.endpointHost,
      isLiveApi: false,
      latencyMs: Date.now() - startedAt,
      error: errMsg,
    };
  }
}

/**
 * Performs a lightweight authentication & connectivity probe against the Cerebral AI API.
 */
export async function verifyCerebralApiAuth(fetchFn?: CerebralFetchFn): Promise<CerebralApiStatus & { ok: boolean }> {
  const cfg = resolveConfig();
  if (!cfg.configured) {
    lastVerifiedAt = new Date().toISOString();
    lastVerifyOk = false;
    lastVerifyError = 'CEREBRAL_API_KEY is not configured.';
    return { ok: false, ...getCerebralApiStatus() };
  }

  const res = await callCerebralApi(
    [
      { role: 'system', content: 'Respond with the single word OK.' },
      { role: 'user', content: 'Health probe.' },
    ],
    { maxTokens: 8, temperature: 0, timeoutMs: 12000, fetchFn }
  );
  return { ok: res.ok, ...getCerebralApiStatus() };
}
