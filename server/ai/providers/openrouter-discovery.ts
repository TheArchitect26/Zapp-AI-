import { getOrchestrationConfig } from '../config.ts';
import { sanitizeErrorMessage, validateExternalProviderUrl } from '../registry.ts';

export interface DiscoveredOpenRouterModel {
  id: string;
  name: string;
  contextLength: number;
  supportsVision: boolean;
  promptCostUsdPer1M: number;
  completionCostUsdPer1M: number;
  isFree: boolean;
  codingScore: number;
  reasoningScore: number;
  lastVerifiedAt: number;
}

interface RawOpenRouterModel {
  id?: string;
  name?: string;
  context_length?: number;
  architecture?: {
    modality?: string;
    input_modalities?: string[];
  };
  pricing?: {
    prompt?: string | number;
    completion?: string | number;
  };
}

let cachedModels: DiscoveredOpenRouterModel[] = [];
let cacheFetchedAt = 0;
const deprecatedModels = new Map<string, number>();

const DEPRECATION_TTL_MS = 30 * 60 * 1000;

function parsePricePerTokenTo1M(raw: string | number | undefined): number | null {
  if (raw === undefined || raw === null) return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Number((parsed * 1_000_000).toFixed(6));
}

function inferModelScores(modelId: string): { coding: number; reasoning: number } {
  const lower = modelId.toLowerCase();
  let coding = 78;
  let reasoning = 78;
  if (/deepseek|r1|qwen.*coder|codestral|coder/i.test(lower)) {
    coding = 88;
    reasoning = 87;
  } else if (/llama-3\.3-70b|llama-3\.1-405b|mistral-large|gemma-3-27b/i.test(lower)) {
    coding = 84;
    reasoning = 84;
  } else if (lower === 'openrouter/free') {
    coding = 81;
    reasoning = 80;
  }
  return { coding, reasoning };
}

export function resetOpenRouterDiscoveryCache(): void {
  cachedModels = [];
  cacheFetchedAt = 0;
  deprecatedModels.clear();
}

export function markOpenRouterModelDeprecated(modelId: string, ttlMs = DEPRECATION_TTL_MS): void {
  deprecatedModels.set(modelId, Date.now() + ttlMs);
  cachedModels = cachedModels.filter((m) => m.id !== modelId);
}

export function isOpenRouterModelDeprecated(modelId: string): boolean {
  const until = deprecatedModels.get(modelId);
  if (!until) return false;
  if (Date.now() >= until) {
    deprecatedModels.delete(modelId);
    return false;
  }
  return true;
}

export function getCachedOpenRouterModels(): DiscoveredOpenRouterModel[] {
  return cachedModels.filter((m) => !isOpenRouterModelDeprecated(m.id));
}

export async function discoverOpenRouterModels(options?: {
  forceRefresh?: boolean;
  timeoutMs?: number;
}): Promise<{
  models: DiscoveredOpenRouterModel[];
  freeModels: DiscoveredOpenRouterModel[];
  fromCache: boolean;
  error?: string;
}> {
  const config = getOrchestrationConfig();
  const now = Date.now();

  if (!options?.forceRefresh && cachedModels.length > 0 && now - cacheFetchedAt < config.openRouterModelsCacheTtlMs) {
    const active = cachedModels.filter((m) => !isOpenRouterModelDeprecated(m.id));
    return {
      models: active,
      freeModels: active.filter((m) => m.isFree),
      fromCache: true,
    };
  }

  const baseUrl = validateExternalProviderUrl('https://openrouter.ai/api/v1');
  const apiKey = (process.env.OPENROUTER_API_KEY || '').trim();
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (apiKey && !apiKey.startsWith('MY_')) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  try {
    const res = await fetch(`${baseUrl}/models`, {
      method: 'GET',
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(options?.timeoutMs ?? 6000),
    });

    if (!res.ok) {
      throw new Error(`OpenRouter catalog HTTP ${res.status}`);
    }

    const payload = (await res.json()) as { data?: RawOpenRouterModel[] };
    const rawList = Array.isArray(payload.data) ? payload.data : [];

    const normalized: DiscoveredOpenRouterModel[] = [];
    for (const item of rawList) {
      const id = String(item.id || '').trim();
      if (!id || isOpenRouterModelDeprecated(id)) continue;

      const promptCost = parsePricePerTokenTo1M(item.pricing?.prompt);
      const completionCost = parsePricePerTokenTo1M(item.pricing?.completion);

      // Never assume a model is free without explicit zero pricing (or the explicit openrouter/free router).
      const isFree =
        id === 'openrouter/free' ||
        (promptCost !== null && completionCost !== null && promptCost === 0 && completionCost === 0);

      const inputModalities = Array.isArray(item.architecture?.input_modalities)
        ? item.architecture!.input_modalities
        : [];
      const modalityStr = String(item.architecture?.modality || '').toLowerCase();
      const supportsVision =
        inputModalities.includes('image') || modalityStr.includes('image->') || modalityStr.includes('multimodal');

      const scores = inferModelScores(id);
      normalized.push({
        id,
        name: String(item.name || id).trim(),
        contextLength: Math.max(8192, Number(item.context_length || 32768)),
        supportsVision,
        promptCostUsdPer1M: promptCost ?? 0.5,
        completionCostUsdPer1M: completionCost ?? 1.5,
        isFree,
        codingScore: scores.coding,
        reasoningScore: scores.reasoning,
        lastVerifiedAt: now,
      });
    }

    // Prioritize openrouter/free at the top of free models, followed by strong coding/instruct free models
    normalized.sort((a, b) => {
      if (a.isFree !== b.isFree) return a.isFree ? -1 : 1;
      if (a.id === 'openrouter/free') return -1;
      if (b.id === 'openrouter/free') return 1;
      return b.codingScore + b.reasoningScore - (a.codingScore + a.reasoningScore);
    });

    cachedModels = normalized;
    cacheFetchedAt = now;

    return {
      models: normalized,
      freeModels: normalized.filter((m) => m.isFree),
      fromCache: false,
    };
  } catch (err) {
    const active = cachedModels.filter((m) => !isOpenRouterModelDeprecated(m.id));
    return {
      models: active,
      freeModels: active.filter((m) => m.isFree),
      fromCache: active.length > 0,
      error: sanitizeErrorMessage(err),
    };
  }
}

/**
 * Verifies whether a given OpenRouter model ID is currently free-eligible according to live
 * catalog metadata when available, or strict local zero-cost fallback rules. Never assumes
 * a model is free just because its name looks familiar if live pricing disagrees.
 */
export function isOpenRouterModelEligibleForRouting(params: {
  modelId: string;
  dbPromptCost: number;
  dbCompletionCost: number;
  allowPaidFallback: boolean;
  discoveredModels?: DiscoveredOpenRouterModel[];
}): { eligible: boolean; verifiedFree: boolean; reason: string } {
  if (isOpenRouterModelDeprecated(params.modelId)) {
    return { eligible: false, verifiedFree: false, reason: 'model-deprecated-cooldown' };
  }

  const catalog = params.discoveredModels && params.discoveredModels.length > 0
    ? params.discoveredModels
    : getCachedOpenRouterModels();

  if (catalog.length > 0) {
    const liveMatch = catalog.find((m) => m.id === params.modelId);
    if (!liveMatch) {
      if (params.modelId === 'openrouter/free') {
        return { eligible: true, verifiedFree: true, reason: 'openrouter-free-auto' };
      }
      return {
        eligible: params.allowPaidFallback,
        verifiedFree: false,
        reason: params.allowPaidFallback ? 'unverified-model-paid-allowed' : 'missing-from-live-catalog',
      };
    }

    if (liveMatch.isFree) {
      return { eligible: true, verifiedFree: true, reason: 'verified-live-free' };
    }

    return {
      eligible: params.allowPaidFallback,
      verifiedFree: false,
      reason: params.allowPaidFallback ? 'paid-model-permitted' : 'paid-model-blocked-by-policy',
    };
  }

  // No live catalog fetched yet: enforce strict zero-cost check AND :free / openrouter/free suffix check
  const localZero =
    params.dbPromptCost === 0 &&
    params.dbCompletionCost === 0 &&
    (params.modelId === 'openrouter/free' || params.modelId.endsWith(':free'));

  if (localZero) {
    return { eligible: true, verifiedFree: true, reason: 'configured-free-tier' };
  }

  return {
    eligible: params.allowPaidFallback,
    verifiedFree: false,
    reason: params.allowPaidFallback ? 'paid-model-permitted' : 'paid-model-blocked-by-policy',
  };
}
