import type { ProviderId } from '../types.ts';

export interface OrchestrationConfig {
  appEnv: string;
  defaultProvider: ProviderId;
  enableFreeModelRouting: boolean;
  allowPaidFallback: boolean;
  requestTimeoutSeconds: number;
  requestTimeoutMs: number;
  profileAnalysisEnabled: boolean;
  openRouterModelsCacheTtlMs: number;
  elevenLabsApiKey: string;
  elevenLabsVoiceId: string;
  elevenLabsModelId: string;
  elevenLabsBaseUrl: string;
  grokBaseUrl: string;
  grokDefaultModel: string;
}

function parseBool(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === '') return fallback;
  const v = raw.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(v)) return true;
  if (['0', 'false', 'no', 'off'].includes(v)) return false;
  return fallback;
}

function parseProvider(raw: string | undefined): ProviderId {
  const v = (raw || 'gemini').trim().toLowerCase();
  const valid: ReadonlySet<string> = new Set([
    'gemini',
    'deepseek',
    'grok',
    'openrouter',
    'groq',
    'openai',
    'anthropic',
    'foundry',
    'qwen',
    'llama',
  ]);
  return (valid.has(v) ? v : 'gemini') as ProviderId;
}

export function getOrchestrationConfig(): OrchestrationConfig {
  const timeoutSecRaw = Number(process.env.REQUEST_TIMEOUT_SECONDS);
  const requestTimeoutSeconds =
    Number.isFinite(timeoutSecRaw) && timeoutSecRaw >= 5 && timeoutSecRaw <= 180
      ? timeoutSecRaw
      : 30;

  return {
    appEnv: (process.env.APP_ENV || process.env.NODE_ENV || 'development').trim(),
    defaultProvider: parseProvider(process.env.DEFAULT_PROVIDER),
    enableFreeModelRouting: parseBool(process.env.ENABLE_FREE_MODEL_ROUTING, true),
    allowPaidFallback: parseBool(process.env.ALLOW_PAID_FALLBACK, false),
    requestTimeoutSeconds,
    requestTimeoutMs: requestTimeoutSeconds * 1000,
    profileAnalysisEnabled: parseBool(process.env.PROFILE_ANALYSIS_ENABLED, true),
    openRouterModelsCacheTtlMs: 15 * 60 * 1000,
    elevenLabsApiKey: (process.env.ELEVENLABS_API_KEY || '').trim(),
    elevenLabsVoiceId: (process.env.ELEVENLABS_VOICE_ID || '').trim(),
    elevenLabsModelId: (process.env.ELEVENLABS_MODEL_ID || 'eleven_flash_v2_5').trim(),
    elevenLabsBaseUrl: 'https://api.elevenlabs.io/v1',
    grokBaseUrl: (process.env.GROK_BASE_URL || 'https://api.x.ai/v1').trim(),
    grokDefaultModel: (process.env.GROK_MODEL || 'grok-3-mini-fast').trim(),
  };
}
