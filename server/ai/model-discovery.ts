import { db } from '../db.ts';
import { isProviderHealthy } from './health.ts';
import { getModelCapabilities, getProviderCatalog, isProviderKeyConfigured, sanitizeErrorMessage } from './registry.ts';
import { discoverOpenRouterModels } from './providers/openrouter-discovery.ts';
import { safeFetchHttps } from '../tools/security.ts';
import type {
  DiscoveredModelEntry,
  FullDiscoveryReport,
  McyDiscoverySource,
  McyTaskTier,
  ProviderDiscoverySummary,
} from '../../shared/mcy.ts';

export const MCY_ALGORITHM_DISPLAY_NAME = 'MCY Algorithm';

/**
 * Deprecated / retiring Gemini model IDs that must NEVER be selected or returned as active recommendations.
 */
export const DEPRECATED_GEMINI_MODELS = new Set([
  'gemini-1.5-flash',
  'gemini-1.5-pro',
  'gemini-pro',
  'gemini-2.0-flash',
  'gemini-2.0-pro',
  'gemini-2.0-flash-thinking',
  'lyria-realtime-exp',
]);

/**
 * Canonical Gemini capability preference rankings (highest capability first per task tier).
 * Dynamic discovery ALWAYS verifies availability and filters out deprecated models.
 */
const GEMINI_TIER_PREFERENCE: Record<McyTaskTier, string[]> = {
  deep_reasoning: ['gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-4-carbon', 'gemini-4-neon', 'gemini-4-argon', 'gemini-3.5-flash-lite', 'gemini-helium'],
  coding: ['gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-4-neon', 'gemini-4-carbon', 'gemini-3.5-flash-lite', 'gemini-4-argon', 'gemini-helium'],
  multimodal: ['gemini-3.8-flash', 'gemini-4-carbon', 'gemini-4-neon', 'gemini-4-argon', 'gemini-4-live', 'gemini-3.5-flash-lite', 'gemini-helium'],
  fast: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-helium', 'gemini-3.8-flash'],
  general: ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-4-neon', 'gemini-3.1-flash-lite', 'gemini-helium'],
};

const OPENAI_COMPAT_DISCOVERY_URLS: Record<string, string> = {
  openai: 'https://api.openai.com/v1/models',
  deepseek: 'https://api.deepseek.com/v1/models',
  grok: 'https://api.x.ai/v1/models',
  mistral: 'https://api.mistral.ai/v1/models',
  cohere: 'https://api.cohere.com/v1/models',
  groq: 'https://api.groq.com/openai/v1/models',
  cerebral: 'https://api.cerebras.ai/v1/models',
};

const CACHE_TTL_MS = 10 * 60_000;
const UNAVAILABLE_COOLDOWN_MS = 20 * 60_000;

interface CacheBucket {
  fetchedAt: number;
  summary: ProviderDiscoverySummary;
}

const discoveryCache = new Map<string, CacheBucket>();
const modelCooldowns = new Map<string, { until: number; reason: string }>();

export function resetModelDiscoveryCache(): void {
  discoveryCache.clear();
  modelCooldowns.clear();
}

export function markModelUnavailable(
  providerId: string,
  modelId: string,
  reason: string,
  ttlMs = UNAVAILABLE_COOLDOWN_MS
): void {
  const key = `${providerId.toLowerCase()}::${modelId.toLowerCase()}`;
  modelCooldowns.set(key, { until: Date.now() + Math.max(1000, ttlMs), reason: reason.slice(0, 180) });
}

export function getModelCooldownReason(providerId: string, modelId: string): string | null {
  const key = `${providerId.toLowerCase()}::${modelId.toLowerCase()}`;
  const entry = modelCooldowns.get(key);
  if (!entry) return null;
  if (Date.now() >= entry.until) {
    modelCooldowns.delete(key);
    return null;
  }
  return entry.reason;
}

function isDeprecatedGeminiModel(modelId: string): boolean {
  const clean = modelId.replace(/^models\//i, '').toLowerCase();
  if (DEPRECATED_GEMINI_MODELS.has(clean)) return true;
  if (/^gemini-1\.5-|^gemini-2\.0-/i.test(clean)) return true;
  return false;
}

function inferCapabilityMeta(providerId: string, modelId: string): {
  tier: McyTaskTier;
  supportsVision: boolean;
  supportsAudioVideo: boolean;
  supportsCoding: boolean;
  supportsReasoning: boolean;
} {
  const lower = modelId.toLowerCase();
  const isDeep = /carbon|opus|o3|o1|deepseek-r1|reasoner|grok-4|grok-3|large|405b|70b|r1|thinking/i.test(lower);
  const isCoder = /neon|argon|coder|codestral|sonnet|deepseek|gpt-4o|gpt-5|70b|qwen.*coder/i.test(lower);
  const isFast = /lite|mini|helium|flash|instant|small|8b|nano|haiku/i.test(lower);
  const isMultimodal =
    providerId === 'gemini' ||
    /vision|omni|live|4o|pixtral|gpt-5|sonnet|opus|multimodal|image/i.test(lower);
  const supportsAudioVideo =
    (providerId === 'gemini' && /live|omni|audio|transcribe|4-carbon|4-neon|4-argon|helium|hydrogen/i.test(lower)) ||
    /omni|audio|realtime/i.test(lower);

  let tier: McyTaskTier = 'general';
  if (isDeep) tier = 'deep_reasoning';
  else if (isCoder) tier = 'coding';
  else if (isFast) tier = 'fast';
  else if (isMultimodal) tier = 'multimodal';

  return {
    tier,
    supportsVision: isMultimodal,
    supportsAudioVideo,
    supportsCoding: isCoder || isDeep,
    supportsReasoning: isDeep || isCoder,
  };
}

function scoreModelForTier(model: DiscoveredModelEntry, tier: McyTaskTier): number {
  if (!model.available || model.deprecated) return -1;
  const id = model.modelId.toLowerCase();
  let score = 50;

  if (model.providerId === 'gemini') {
    const pref = GEMINI_TIER_PREFERENCE[tier];
    const idx = pref.findIndex((p) => id === p || id.startsWith(p));
    if (idx >= 0) score += 200 - idx * 35;
  }

  if (model.providerId === 'openrouter') {
    // Value-weighted scoring: quality + reliability + context window + speed + cost efficiency.
    // Explicitly avoids blindly selecting the most expensive model.
    const totalCostPer1M =
      (model.inputCostPer1mUsd ?? 0.5) + (model.outputCostPer1mUsd ?? 1.5);
    if (model.supportsReasoning) score += 22;
    if (model.supportsCoding) score += 22;
    // Context window bonus (capped so huge context alone cannot overwhelm quality/cost)
    if (model.contextWindow && model.contextWindow >= 128_000) score += 14;
    else if (model.contextWindow && model.contextWindow >= 64_000) score += 9;
    else if (model.contextWindow && model.contextWindow >= 32_000) score += 5;

    // Speed/tier suitability
    if (tier === 'fast') {
      if (totalCostPer1M <= 0.6) score += 24;
      else if (totalCostPer1M <= 2.0) score += 12;
      else score -= 18;
    } else if (tier === 'deep_reasoning' || tier === 'coding') {
      // Reward high-value capable models and penalize extreme outlier pricing unless warranted
      if (totalCostPer1M === 0) score += 10;
      else if (totalCostPer1M <= 6.0) score += 18;
      else if (totalCostPer1M <= 15.0) score += 8;
      else score -= 16;
    } else {
      if (totalCostPer1M <= 2.5) score += 16;
      else if (totalCostPer1M > 12.0) score -= 14;
    }

    // Penalize excessive cost per 1M tokens so raw price never wins by itself
    if (totalCostPer1M > 30) score -= 22;
    if (model.source === 'live_api') score += 6;
    return score;
  }

  if (tier === 'deep_reasoning') {
    if (model.supportsReasoning) score += 30;
    if (/carbon|reasoner|deepseek-r1|o3|o1|large|405b|70b|pro|neon|grok-4|grok-3/i.test(id)) score += 25;
    if (/lite|mini|small|8b/i.test(id)) score -= 18;
  } else if (tier === 'coding') {
    if (model.supportsCoding) score += 30;
    if (/coder|codestral|neon|carbon|deepseek|sonnet|gpt-4o|gpt-5|70b/i.test(id)) score += 24;
  } else if (tier === 'multimodal') {
    if (model.supportsAudioVideo) score += 30;
    if (model.supportsVision) score += 25;
    if (/omni|vision|live|pixtral|4o|carbon|neon/i.test(id)) score += 15;
  } else if (tier === 'fast') {
    if (/helium|lite|mini|flash|instant|small|8b|fast/i.test(id)) score += 35;
    if (/carbon|405b|o1|reasoner/i.test(id)) score -= 10;
  } else {
    if (model.supportsReasoning) score += 15;
    if (model.supportsCoding) score += 10;
  }

  if (model.source === 'live_api') score += 5;
  return score;
}

function pickBestModelsMap(models: DiscoveredModelEntry[]): Record<McyTaskTier, string | null> {
  const tiers: McyTaskTier[] = ['deep_reasoning', 'coding', 'multimodal', 'fast', 'general'];
  const result: Record<McyTaskTier, string | null> = {
    deep_reasoning: null,
    coding: null,
    multimodal: null,
    fast: null,
    general: null,
  };
  for (const tier of tiers) {
    const candidates = models
      .filter((m) => m.available && !m.deprecated)
      .sort((a, b) => scoreModelForTier(b, tier) - scoreModelForTier(a, tier));
    result[tier] = candidates[0]?.modelId ?? null;
  }
  return result;
}

function loadProviderTelemetry(providerId: string): {
  requestCount: number;
  errorRate: number;
  latencyMs: number | null;
  totalEstimatedCostUsd: number;
} {
  try {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS req_count,
                SUM(CASE WHEN status != 'success' THEN 1 ELSE 0 END) AS err_count,
                AVG(latency_ms) AS avg_latency,
                SUM(estimated_cost_usd) AS total_cost
         FROM usage_logs
         WHERE provider_id = ?`
      )
      .get(providerId) as
      | { req_count: number; err_count: number; avg_latency: number | null; total_cost: number | null }
      | undefined;
    const reqCount = Number(row?.req_count || 0);
    const errCount = Number(row?.err_count || 0);
    return {
      requestCount: reqCount,
      errorRate: reqCount > 0 ? Number((errCount / reqCount).toFixed(4)) : 0,
      latencyMs: reqCount > 0 && row && row.avg_latency !== null ? Math.round(Number(row.avg_latency)) : null,
      totalEstimatedCostUsd: Number(Number(row?.total_cost || 0).toFixed(6)),
    };
  } catch {
    return { requestCount: 0, errorRate: 0, latencyMs: null, totalEstimatedCostUsd: 0 };
  }
}

function buildStaticCatalogEntries(
  providerId: string,
  fallbackIds: string[],
  source: McyDiscoverySource,
  nowIso: string
): DiscoveredModelEntry[] {
  const dbCaps = getModelCapabilities().filter((c) => c.provider_id === providerId);
  const seen = new Set<string>();
  const out: DiscoveredModelEntry[] = [];

  for (const cap of dbCaps) {
    if (providerId === 'gemini' && isDeprecatedGeminiModel(cap.model_id)) continue;
    seen.add(cap.model_id);
    const meta = inferCapabilityMeta(providerId, cap.model_id);
    const cooldownReason = getModelCooldownReason(providerId, cap.model_id);
    out.push({
      providerId,
      modelId: cap.model_id,
      displayName: cap.display_name,
      capabilityTier: meta.tier,
      supportsVision: Boolean(cap.supports_vision) || meta.supportsVision,
      supportsAudioVideo: meta.supportsAudioVideo,
      supportsCoding: cap.coding_score >= 75 || meta.supportsCoding,
      supportsReasoning: cap.reasoning_score >= 75 || meta.supportsReasoning,
      contextWindow: cap.context_window || null,
      deprecated: false,
      available: Boolean(cap.is_enabled) && !cooldownReason,
      unavailableReason: cooldownReason,
      inputCostPer1mUsd: cap.input_cost_per_1m_usd,
      outputCostPer1mUsd: cap.output_cost_per_1m_usd,
      source,
      lastDiscoveredAt: nowIso,
    });
  }

  for (const rawId of fallbackIds) {
    const modelId = rawId.replace(/^models\//i, '').trim();
    if (!modelId || seen.has(modelId)) continue;
    if (providerId === 'gemini' && isDeprecatedGeminiModel(modelId)) continue;
    seen.add(modelId);
    const meta = inferCapabilityMeta(providerId, modelId);
    const cooldownReason = getModelCooldownReason(providerId, modelId);
    out.push({
      providerId,
      modelId,
      displayName: modelId,
      capabilityTier: meta.tier,
      supportsVision: meta.supportsVision,
      supportsAudioVideo: meta.supportsAudioVideo,
      supportsCoding: meta.supportsCoding,
      supportsReasoning: meta.supportsReasoning,
      contextWindow: null,
      deprecated: false,
      available: !cooldownReason,
      unavailableReason: cooldownReason,
      inputCostPer1mUsd: null,
      outputCostPer1mUsd: null,
      source,
      lastDiscoveredAt: nowIso,
    });
  }

  // Ensure Gemini always includes canonical non-deprecated catalog options if empty
  if (providerId === 'gemini' && out.length === 0) {
    for (const modelId of ['gemini-4-carbon', 'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-helium', 'gemini-3.5-flash-lite']) {
      const meta = inferCapabilityMeta('gemini', modelId);
      const cooldownReason = getModelCooldownReason('gemini', modelId);
      out.push({
        providerId: 'gemini',
        modelId,
        displayName: modelId,
        capabilityTier: meta.tier,
        supportsVision: true,
        supportsAudioVideo: true,
        supportsCoding: meta.supportsCoding,
        supportsReasoning: meta.supportsReasoning,
        contextWindow: null,
        deprecated: false,
        available: !cooldownReason,
        unavailableReason: cooldownReason,
        inputCostPer1mUsd: null,
        outputCostPer1mUsd: null,
        source,
        lastDiscoveredAt: nowIso,
      });
    }
  }

  return out;
}

export async function discoverModelsForProvider(
  providerIdRaw: string,
  options?: {
    forceRefresh?: boolean;
    timeoutMs?: number;
    fetchFn?: typeof safeFetchHttps;
  }
): Promise<ProviderDiscoverySummary> {
  const providerId = String(providerIdRaw || '').toLowerCase();
  const now = Date.now();
  const nowIso = new Date(now).toISOString();

  if (!options?.forceRefresh) {
    const cached = discoveryCache.get(providerId);
    if (cached && now - cached.fetchedAt < CACHE_TTL_MS) {
      return cached.summary;
    }
  }

  const fetchFn = options?.fetchFn ?? safeFetchHttps;
  const timeoutMs = Math.max(2000, Math.min(15000, options?.timeoutMs ?? 6000));
  const telemetry = loadProviderTelemetry(providerId);

  // Special case: Cerebral AI (privileged owner-only architect API)
  if (providerId === 'cerebral') {
    const apiKey = (process.env.CEREBRAL_API_KEY || '').trim();
    const configured = apiKey.length > 0 && !apiKey.startsWith('MY_');
    const baseUrl = (process.env.CEREBRAL_API_BASE_URL || 'https://api.cerebras.ai/v1').trim().replace(/\/+$/, '');
    const defaultModel = (process.env.CEREBRAL_MODEL || 'llama-3.3-70b').trim();
    let models: DiscoveredModelEntry[] = [];
    let source: McyDiscoverySource = configured ? 'catalog_fallback' : 'unconfigured';
    let error: string | null = null;

    if (configured && baseUrl.startsWith('https://')) {
      try {
        const res = await fetchFn(
          `${baseUrl}/models`,
          { method: 'GET', headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' } },
          undefined,
          timeoutMs
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as { data?: Array<{ id?: string; context_length?: number }> };
        const items = Array.isArray(json?.data) ? json.data : [];
        if (items.length > 0) {
          source = 'live_api';
          models = items
            .map((m) => String(m.id || '').trim())
            .filter(Boolean)
            .map((modelId) => {
              const meta = inferCapabilityMeta('cerebral', modelId);
              const cooldownReason = getModelCooldownReason('cerebral', modelId);
              return {
                providerId: 'cerebral',
                modelId,
                displayName: modelId,
                capabilityTier: meta.tier,
                supportsVision: meta.supportsVision,
                supportsAudioVideo: meta.supportsAudioVideo,
                supportsCoding: meta.supportsCoding,
                supportsReasoning: meta.supportsReasoning,
                contextWindow: null,
                deprecated: false,
                available: !cooldownReason,
                unavailableReason: cooldownReason,
                inputCostPer1mUsd: null,
                outputCostPer1mUsd: null,
                source: 'live_api' as const,
                lastDiscoveredAt: nowIso,
              };
            });
        }
      } catch (err) {
        error = sanitizeErrorMessage(err);
      }
    }

    if (models.length === 0) {
      models = buildStaticCatalogEntries('cerebral', [defaultModel], source, nowIso);
    }

    const summary: ProviderDiscoverySummary = {
      providerId: 'cerebral',
      displayName: 'Cerebral AI (Additional Provider)',
      configured,
      enabled: true,
      healthy: configured && !error,
      discoverySupported: true,
      source,
      bestModels: pickBestModelsMap(models),
      models,
      latencyMs: telemetry.latencyMs,
      errorRate: telemetry.errorRate,
      requestCount: telemetry.requestCount,
      totalEstimatedCostUsd: telemetry.totalEstimatedCostUsd,
      error,
      lastDiscoveredAt: nowIso,
    };
    discoveryCache.set(providerId, { fetchedAt: now, summary });
    return summary;
  }

  const catalog = getProviderCatalog();
  const provider = catalog.find((p) => p.id === providerId);
  if (!provider) {
    throw new Error(`Unknown provider: ${providerId}`);
  }

  const configured = provider.configured;
  const enabled = Boolean(provider.is_enabled);
  const healthy = configured && enabled && isProviderHealthy(provider.id);

  // OpenRouter delegates to existing openrouter-discovery module (zero duplication)
  if (providerId === 'openrouter') {
    let models: DiscoveredModelEntry[] = [];
    let source: McyDiscoverySource = configured ? 'catalog_fallback' : 'unconfigured';
    let error: string | null = null;
    if (configured && enabled) {
      const orRes = await discoverOpenRouterModels({ forceRefresh: options?.forceRefresh, timeoutMs });
      if (orRes.error) error = orRes.error;
      if (orRes.models.length > 0) {
        source = 'live_api';
        models = orRes.models.slice(0, 40).map((m) => {
          const meta = inferCapabilityMeta('openrouter', m.id);
          const cooldownReason = getModelCooldownReason('openrouter', m.id);
          return {
            providerId: 'openrouter',
            modelId: m.id,
            displayName: m.name || m.id,
            capabilityTier: meta.tier,
            supportsVision: m.supportsVision,
            supportsAudioVideo: meta.supportsAudioVideo,
            supportsCoding: m.codingScore >= 78,
            supportsReasoning: m.reasoningScore >= 78,
            contextWindow: m.contextLength || null,
            deprecated: false,
            available: !cooldownReason,
            unavailableReason: cooldownReason,
            inputCostPer1mUsd: m.promptCostUsdPer1M,
            outputCostPer1mUsd: m.completionCostUsdPer1M,
            source: 'live_api' as const,
            lastDiscoveredAt: nowIso,
          };
        });
      }
    }
    if (models.length === 0) {
      models = buildStaticCatalogEntries('openrouter', provider.available_models, source, nowIso);
    }
    const summary: ProviderDiscoverySummary = {
      providerId,
      displayName: provider.display_name,
      configured,
      enabled,
      healthy,
      discoverySupported: true,
      source,
      bestModels: pickBestModelsMap(models),
      models,
      latencyMs: telemetry.latencyMs,
      errorRate: telemetry.errorRate,
      requestCount: telemetry.requestCount,
      totalEstimatedCostUsd: telemetry.totalEstimatedCostUsd,
      error,
      lastDiscoveredAt: nowIso,
    };
    discoveryCache.set(providerId, { fetchedAt: now, summary });
    return summary;
  }

  // Gemini live discovery via Google Generative Language API
  if (providerId === 'gemini') {
    let models: DiscoveredModelEntry[] = [];
    let source: McyDiscoverySource = configured ? 'catalog_fallback' : 'unconfigured';
    let error: string | null = null;
    const apiKey = (process.env[provider.env_var_name] || process.env.GEMINI_API_KEY || '').trim();

    if (configured && enabled && isProviderKeyConfigured(provider.env_var_name)) {
      try {
        const res = await fetchFn(
          'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100',
          {
            method: 'GET',
            headers: { 'x-goog-api-key': apiKey, 'User-Agent': 'aistudio-build', Accept: 'application/json' },
          },
          undefined,
          timeoutMs
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as {
          models?: Array<{
            name?: string;
            displayName?: string;
            inputTokenLimit?: number;
            supportedGenerationMethods?: string[];
          }>;
        };
        const rawModels = Array.isArray(json?.models) ? json.models : [];
        const usable = rawModels.filter((m) => {
          const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
          return methods.length === 0 || methods.includes('generateContent');
        });
        if (usable.length > 0) {
          source = 'live_api';
          for (const m of usable) {
            const cleanId = String(m.name || '').replace(/^models\//i, '').trim();
            if (!cleanId) continue;
            const deprecated = isDeprecatedGeminiModel(cleanId);
            const meta = inferCapabilityMeta('gemini', cleanId);
            const cooldownReason = getModelCooldownReason('gemini', cleanId);
            models.push({
              providerId: 'gemini',
              modelId: cleanId,
              displayName: String(m.displayName || cleanId),
              capabilityTier: meta.tier,
              supportsVision: true,
              supportsAudioVideo: meta.supportsAudioVideo,
              supportsCoding: meta.supportsCoding,
              supportsReasoning: meta.supportsReasoning,
              contextWindow: typeof m.inputTokenLimit === 'number' ? m.inputTokenLimit : null,
              deprecated,
              available: !deprecated && !cooldownReason,
              unavailableReason: deprecated ? 'Deprecated/retiring Gemini model excluded' : cooldownReason,
              inputCostPer1mUsd: null,
              outputCostPer1mUsd: null,
              source: 'live_api',
              lastDiscoveredAt: nowIso,
            });
          }
        }
      } catch (err) {
        error = sanitizeErrorMessage(err);
      }
    }

    if (models.length === 0) {
      models = buildStaticCatalogEntries('gemini', provider.available_models, source, nowIso);
    }

    const summary: ProviderDiscoverySummary = {
      providerId: 'gemini',
      displayName: provider.display_name,
      configured,
      enabled,
      healthy,
      discoverySupported: true,
      source,
      bestModels: pickBestModelsMap(models),
      models,
      latencyMs: telemetry.latencyMs,
      errorRate: telemetry.errorRate,
      requestCount: telemetry.requestCount,
      totalEstimatedCostUsd: telemetry.totalEstimatedCostUsd,
      error,
      lastDiscoveredAt: nowIso,
    };
    discoveryCache.set(providerId, { fetchedAt: now, summary });
    return summary;
  }

  // OpenAI-compatible discovery endpoints (OpenAI, DeepSeek, Grok, Mistral, Cohere, Groq)
  const discoveryUrl = OPENAI_COMPAT_DISCOVERY_URLS[providerId] || (provider.base_url ? `${provider.base_url.replace(/\/+$/, '')}/models` : '');
  const discoverySupported = Boolean(discoveryUrl && discoveryUrl.startsWith('https://') && providerId !== 'cloudflare');
  let models: DiscoveredModelEntry[] = [];
  let source: McyDiscoverySource = configured ? 'catalog_fallback' : 'unconfigured';
  let error: string | null = null;

  if (configured && enabled && discoverySupported) {
    const apiKey = (process.env[provider.env_var_name] || '').trim();
    try {
      const res = await fetchFn(
        discoveryUrl,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
        },
        undefined,
        timeoutMs
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { data?: Array<{ id?: string; display_name?: string; context_window?: number }> };
      const rawItems = Array.isArray(json?.data) ? json.data : [];
      if (rawItems.length > 0) {
        source = 'live_api';
        models = rawItems
          .map((m) => ({ id: String(m.id || '').trim(), name: String(m.display_name || m.id || '').trim(), ctx: m.context_window ?? null }))
          .filter((m) => m.id && !/embed|whisper|tts|dall-e|moderation|rerank|babbage|davinci/i.test(m.id))
          .slice(0, 40)
          .map((m) => {
            const meta = inferCapabilityMeta(providerId, m.id);
            const cooldownReason = getModelCooldownReason(providerId, m.id);
            return {
              providerId,
              modelId: m.id,
              displayName: m.name || m.id,
              capabilityTier: meta.tier,
              supportsVision: meta.supportsVision,
              supportsAudioVideo: meta.supportsAudioVideo,
              supportsCoding: meta.supportsCoding,
              supportsReasoning: meta.supportsReasoning,
              contextWindow: m.ctx,
              deprecated: false,
              available: !cooldownReason,
              unavailableReason: cooldownReason,
              inputCostPer1mUsd: null,
              outputCostPer1mUsd: null,
              source: 'live_api' as const,
              lastDiscoveredAt: nowIso,
            };
          });
      }
    } catch (err) {
      error = sanitizeErrorMessage(err);
    }
  }

  if (models.length === 0) {
    models = buildStaticCatalogEntries(providerId, provider.available_models, source, nowIso);
  }

  const summary: ProviderDiscoverySummary = {
    providerId,
    displayName: provider.display_name,
    configured,
    enabled,
    healthy,
    discoverySupported,
    source,
    bestModels: pickBestModelsMap(models),
    models,
    latencyMs: telemetry.latencyMs,
    errorRate: telemetry.errorRate,
    requestCount: telemetry.requestCount,
    totalEstimatedCostUsd: telemetry.totalEstimatedCostUsd,
    error,
    lastDiscoveredAt: nowIso,
  };
  discoveryCache.set(providerId, { fetchedAt: now, summary });
  return summary;
}

export async function discoverAllProviderModels(options?: {
  forceRefresh?: boolean;
  timeoutMs?: number;
  fetchFn?: typeof safeFetchHttps;
}): Promise<FullDiscoveryReport> {
  const catalogIds = getProviderCatalog().map((p) => p.id);
  const targetIds = Array.from(new Set(['gemini', 'openai', 'deepseek', 'grok', 'mistral', 'cohere', 'cloudflare', ...catalogIds, 'cerebral']));

  const settled = await Promise.allSettled(
    targetIds.map((id) => discoverModelsForProvider(id, options))
  );
  const providers: ProviderDiscoverySummary[] = [];
  for (const s of settled) {
    if (s.status === 'fulfilled') providers.push(s.value);
  }

  return {
    generatedAt: new Date().toISOString(),
    algorithmName: MCY_ALGORITHM_DISPLAY_NAME,
    providers,
    totalProviders: providers.length,
    configuredProviders: providers.filter((p) => p.configured).length,
    liveDiscoveredProviders: providers.filter((p) => p.source === 'live_api').length,
    totalModelsDiscovered: providers.reduce((acc, p) => acc + p.models.length, 0),
  };
}

/**
 * Selects the best currently available suitable model for a provider & task tier,
 * automatically respecting deprecation lists and runtime cooldowns.
 */
export async function selectBestModelForTask(
  providerId: string,
  taskTier: McyTaskTier,
  options?: { forceRefresh?: boolean; fetchFn?: typeof safeFetchHttps }
): Promise<{ modelId: string; source: McyDiscoverySource; fallbackUsed: boolean } | null> {
  const summary = await discoverModelsForProvider(providerId, options);
  const picked = summary.bestModels[taskTier] || summary.bestModels.general;
  if (picked) {
    return {
      modelId: picked,
      source: summary.source,
      fallbackUsed: summary.source !== 'live_api',
    };
  }
  const anyAvailable = summary.models.find((m) => m.available && !m.deprecated);
  if (anyAvailable) {
    return {
      modelId: anyAvailable.modelId,
      source: anyAvailable.source,
      fallbackUsed: true,
    };
  }
  return null;
}

export async function selectBestGeminiModel(
  taskTier: McyTaskTier = 'deep_reasoning',
  options?: { forceRefresh?: boolean; fetchFn?: typeof safeFetchHttps }
): Promise<{ modelId: string; source: McyDiscoverySource; fallbackUsed: boolean }> {
  const picked = await selectBestModelForTask('gemini', taskTier, options);
  if (picked) return picked;
  const fallbackModel = GEMINI_TIER_PREFERENCE[taskTier][0] || 'gemini-4-neon';
  return { modelId: fallbackModel, source: 'catalog_fallback', fallbackUsed: true };
}

/**
 * Selects the strongest value-weighted OpenRouter model for a task tier
 * (evaluating quality, reliability, context window, speed, and cost — not simply max price).
 */
export async function selectBestOpenRouterModel(
  taskTier: McyTaskTier = 'deep_reasoning',
  options?: { forceRefresh?: boolean; fetchFn?: typeof safeFetchHttps }
): Promise<{ modelId: string; source: McyDiscoverySource; fallbackUsed: boolean }> {
  const picked = await selectBestModelForTask('openrouter', taskTier, options);
  if (picked) return picked;
  return { modelId: 'openrouter/free', source: 'catalog_fallback', fallbackUsed: true };
}

/**
 * Exposed purely for unit/acceptance testing of OpenRouter value-weighted ranking logic.
 */
export function rankOpenRouterCandidatesForTier(
  candidates: DiscoveredModelEntry[],
  taskTier: McyTaskTier
): DiscoveredModelEntry[] {
  return candidates
    .filter((m) => m.available && !m.deprecated)
    .sort((a, b) => scoreModelForTier(b, taskTier) - scoreModelForTier(a, taskTier));
}
