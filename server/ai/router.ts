import crypto from 'crypto';
import { db, getSetting } from '../db.ts';
import type { KnowledgeMode, PlanTier, PresetId, ProviderConfig, ProviderId, RoutingPreset, RoutingSimulationResult } from '../types.ts';
import { classifyRequest, optimizeConversationHistory } from './classifier.ts';
import { getOrchestrationConfig } from './config.ts';
import {
  clearModelCooldown,
  isModelHealthy,
  isProviderHealthy,
  recordModelCooldown,
  recordProviderFailure,
  recordProviderSuccess,
} from './health.ts';
import { anthropicProvider } from './providers/anthropic.ts';
import { cloudflareProvider } from './providers/cloudflare.ts';
import { cohereProvider } from './providers/cohere.ts';
import { deepseekProvider } from './providers/deepseek.ts';
import { geminiProvider, isGeminiNativeSearchAvailable } from './providers/gemini.ts';
import { grokProvider } from './providers/grok.ts';
import { createOpenAICompatibleProvider } from './providers/openai-compatible.ts';
import { performLiveWebSearch, type LiveWebSearchResult } from './web-search.ts';
import {
  discoverOpenRouterModels,
  getCachedOpenRouterModels,
  isOpenRouterModelEligibleForRouting,
  markOpenRouterModelDeprecated,
  type DiscoveredOpenRouterModel,
} from './providers/openrouter-discovery.ts';
import {
  calculateModelCostUsd,
  getModelCapabilities,
  getProviderCatalog,
  getProviderDiagnostics,
  sanitizeErrorMessage,
} from './registry.ts';
import {
  ProviderNotConfiguredError,
  ProviderRateLimitError,
  ProviderUnavailableError,
  type AIProviderAdapter,
  type AttachedDocumentRow,
  type ChatTurnInput,
  type ModelCapabilityInfo,
  type ProviderGenerateResult,
  type RequestClassification,
  type RoutingCandidate,
  type StreamCallbacks,
} from './types.ts';

const ADAPTERS: Record<ProviderId, AIProviderAdapter> = {
  gemini: geminiProvider,
  deepseek: deepseekProvider,
  grok: grokProvider,
  openrouter: createOpenAICompatibleProvider('openrouter'),
  groq: createOpenAICompatibleProvider('groq'),
  openai: createOpenAICompatibleProvider('openai'),
  anthropic: anthropicProvider,
  foundry: createOpenAICompatibleProvider('foundry'),
  qwen: createOpenAICompatibleProvider('qwen'),
  llama: createOpenAICompatibleProvider('llama'),
  cloudflare: cloudflareProvider,
  cohere: cohereProvider,
  mistral: createOpenAICompatibleProvider('mistral'),
};

export function getProviderAdapter(providerId: ProviderId): AIProviderAdapter {
  return ADAPTERS[providerId];
}

// Prevent accidental duplicate double-clicks from issuing concurrent duplicate billable calls
const inFlightRequests = new Map<string, number>();

function acquireInFlightLock(userId: string, presetId: string, userMessage: string): string | null {
  const now = Date.now();
  for (const [k, ts] of inFlightRequests.entries()) {
    if (now - ts > 45_000) inFlightRequests.delete(k);
  }
  const hash = crypto.createHash('sha256').update(`${userId}:${presetId}:${userMessage.trim()}`).digest('hex').slice(0, 24);
  if (inFlightRequests.has(hash)) {
    return null;
  }
  inFlightRequests.set(hash, now);
  return hash;
}

function releaseInFlightLock(lockKey: string | null): void {
  if (lockKey) {
    inFlightRequests.delete(lockKey);
  }
}

export function logSystemError(params: {
  userId?: string;
  source: string;
  providerId?: string;
  errorCode?: string;
  message: string;
}): void {
  db.prepare(`
    INSERT INTO error_logs (id, user_id, source, provider_id, error_code, message, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(),
    params.userId || null,
    params.source,
    params.providerId || null,
    params.errorCode || null,
    params.message.slice(0, 1000),
    new Date().toISOString()
  );
}

function logUsage(params: {
  userId: string;
  providerId: ProviderId;
  modelId: string;
  presetId: PresetId;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
  status: 'success' | 'error';
}): number {
  const cost =
    params.status === 'success'
      ? calculateModelCostUsd(params.providerId, params.modelId, params.promptTokens, params.completionTokens)
      : 0;
  db.prepare(`
    INSERT INTO usage_logs (id, user_id, provider_id, model_id, preset_id, prompt_tokens, completion_tokens, estimated_cost_usd, latency_ms, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(),
    params.userId,
    params.providerId,
    params.modelId,
    params.presetId,
    params.promptTokens,
    params.completionTokens,
    cost,
    params.latencyMs,
    params.status,
    new Date().toISOString()
  );
  return cost;
}

function logRoutingEvent(params: {
  userId: string;
  presetId: PresetId;
  classification: RequestClassification;
  providerId: ProviderId;
  modelId: string;
  wasFallback: boolean;
  fallbackFromProvider: string | null;
  estimatedCostUsd: number;
  actualCostUsd: number;
  latencyMs: number;
  status: 'success' | 'error';
  reasonSummary: string;
}): void {
  db.prepare(`
    INSERT INTO routing_events (
      id, user_id, preset_id, task_type, complexity, selected_provider_id, selected_model_id,
      was_fallback, fallback_from_provider, estimated_cost_usd, actual_cost_usd,
      latency_ms, status, reason_summary, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(),
    params.userId,
    params.presetId,
    params.classification.taskType,
    params.classification.complexity,
    params.providerId,
    params.modelId,
    params.wasFallback ? 1 : 0,
    params.fallbackFromProvider,
    params.estimatedCostUsd,
    params.actualCostUsd,
    params.latencyMs,
    params.status,
    params.reasonSummary.slice(0, 280),
    new Date().toISOString()
  );
}

function estimateCandidateCost(cap: ModelCapabilityInfo, classification: RequestClassification): number {
  return Number(
    (
      (classification.estimatedInputTokens / 1_000_000) * cap.input_cost_per_1m_usd +
      (classification.expectedOutputTokens / 1_000_000) * cap.output_cost_per_1m_usd
    ).toFixed(6)
  );
}

function buildDynamicOpenRouterCandidates(
  existingCaps: ModelCapabilityInfo[],
  openRouterProvider: (ProviderConfig & { configured: boolean }) | undefined,
  discovered: DiscoveredOpenRouterModel[]
): ModelCapabilityInfo[] {
  if (!openRouterProvider || !openRouterProvider.is_enabled || !openRouterProvider.configured) {
    return [];
  }
  const existingIds = new Set(
    existingCaps.filter((c) => c.provider_id === 'openrouter').map((c) => c.model_id)
  );
  const now = new Date().toISOString();
  const additions: ModelCapabilityInfo[] = [];

  for (const m of discovered.filter((d) => d.isFree)) {
    if (existingIds.has(m.id)) continue;
    additions.push({
      id: `openrouter:${m.id}`,
      provider_id: 'openrouter',
      model_id: m.id,
      display_name: m.name || `OpenRouter ${m.id}`,
      capabilities: ['chat', 'fast', 'coding', 'documents', ...(m.supportsVision ? ['vision'] : [])],
      context_window: m.contextLength,
      supports_vision: m.supportsVision ? 1 : 0,
      supports_documents: 1,
      supports_streaming: 1,
      supports_search: 0,
      coding_score: m.codingScore,
      reasoning_score: m.reasoningScore,
      speed_tier: 'fast',
      cost_tier: 'economy',
      input_cost_per_1m_usd: 0,
      output_cost_per_1m_usd: 0,
      is_enabled: 1,
      updated_at: now,
      provider_enabled: true,
      provider_configured: true,
      circuit_state: isProviderHealthy('openrouter') ? 'closed' : 'open',
      available: isProviderHealthy('openrouter') && isModelHealthy('openrouter', m.id),
    });
    if (additions.length >= 6) break;
  }

  return additions;
}

function scoreCandidate(
  cap: ModelCapabilityInfo,
  classification: RequestClassification,
  preset: RoutingPreset,
  smartRoutingEnabled: boolean,
  planTier: PlanTier = 'free',
  preferredProvider?: ProviderId,
  isFreeEligible = false,
  preferredModel?: string
): { score: number; reason: string } {
  const estCost = estimateCandidateCost(cap, classification);
  const config = getOrchestrationConfig();
  const reasons: string[] = [];

  const needsGeminiOnly = classification.requiresBinaryDocuments || classification.requiresWebSearch;
  const enforceFreeTierGate =
    planTier === 'free' &&
    config.enableFreeModelRouting &&
    !needsGeminiOnly &&
    !classification.requiresVision;
  const allowUserPreferenceBonus = !enforceFreeTierGate || isFreeEligible;

  if (!smartRoutingEnabled) {
    if (enforceFreeTierGate && !isFreeEligible && cap.input_cost_per_1m_usd > 0.15) {
      return { score: -400 - estCost * 1000, reason: 'free-tier-paid-blocked' };
    }
    if (
      allowUserPreferenceBonus &&
      preferredProvider &&
      cap.provider_id === preferredProvider &&
      preferredModel &&
      cap.model_id === preferredModel
    ) {
      return { score: 1200, reason: 'explicit-model-preference' };
    }
    if (allowUserPreferenceBonus && preferredProvider && cap.provider_id === preferredProvider) {
      return { score: 1100, reason: 'explicit-provider-preference' };
    }
    if (cap.provider_id === preset.primary_provider_id && cap.model_id === preset.primary_model) {
      return { score: 1000, reason: 'preset-primary-pinned' };
    }
    if (cap.provider_id === preset.fallback_provider_id && cap.model_id === preset.fallback_model) {
      return { score: 900, reason: 'preset-fallback-pinned' };
    }
    return { score: 100 - estCost * 1000, reason: 'alternative-capable' };
  }

  let score = 50;
  const isEducational = classification.signals.includes('educational-study');

  // Task-specific capability alignment + provider specialization
  if (classification.taskType === 'vision') {
    score += cap.supports_vision ? 40 : -500;
    score += cap.reasoning_score * 0.25;
    if (cap.provider_id === 'gemini') {
      score += 24;
      reasons.push('gemini-multimodal');
    } else {
      reasons.push('vision-capable');
    }
  } else if (classification.taskType === 'research') {
    score += cap.supports_search ? 65 : 0;
    score += cap.reasoning_score * 0.2;
    if (cap.supports_search) reasons.push('live-search-grounding');
  } else if (classification.taskType === 'coding') {
    score += cap.coding_score * 0.85;
    if (cap.provider_id === 'deepseek') {
      score += 34;
      reasons.push('deepseek-coding-specialist');
    }
    if (classification.complexity === 'high' && preset.preset_id !== 'zapp-fast') {
      score += cap.reasoning_score * 0.35;
    } else if (cap.speed_tier === 'fast') {
      score += preset.preset_id === 'zapp-fast' ? 20 : 12;
    }
    reasons.push(`coding:${cap.coding_score}`);
  } else if (classification.taskType === 'reasoning') {
    score += cap.reasoning_score * 0.9;
    if (cap.provider_id === 'deepseek') {
      score += 32;
      reasons.push('deepseek-reasoning-specialist');
    }
    if (classification.complexity === 'high' && cap.speed_tier === 'deliberate') {
      score += 8;
    }
    reasons.push(`reasoning:${cap.reasoning_score}`);
  } else if (classification.taskType === 'document_analysis') {
    score += cap.reasoning_score * 0.55;
    score += cap.context_window >= 200000 ? 18 : 6;
    if (cap.provider_id === 'gemini') {
      score += 28;
      reasons.push('gemini-long-context');
    }
    reasons.push(`ctx:${Math.round(cap.context_window / 1000)}k`);
  } else {
    // Conversational / educational / rapid Q&A
    score += cap.speed_tier === 'fast' ? 28 : cap.speed_tier === 'balanced' ? 14 : -10;
    score += cap.coding_score * 0.1 + cap.reasoning_score * 0.1;
    if (isEducational && cap.provider_id === 'gemini') {
      score += 30;
      reasons.push('gemini-educational-specialist');
    } else if (cap.provider_id === 'grok' && !isEducational) {
      score += 28;
      reasons.push('grok-fast-conversational');
    }
    reasons.push(`speed:${cap.speed_tier}`);
  }

  // Cost optimization weighting
  const costPenaltyMultiplier =
    classification.complexity === 'low' ? 18 : classification.complexity === 'medium' ? 10 : 4;
  if (cap.cost_tier === 'economy') {
    score += 22;
    reasons.push('cost:economy');
  } else if (cap.cost_tier === 'standard') {
    score += 10;
  } else {
    score -= costPenaltyMultiplier * 1.5;
  }
  score -= Math.min(25, estCost * 1000 * (classification.complexity === 'low' ? 2.5 : 1));

  // Unpaid (free tier) & free-model routing policy
  const isSimpleChat =
    !needsGeminiOnly &&
    !classification.requiresVision &&
    classification.complexity === 'low' &&
    (classification.taskType === 'conversational' || preset.preset_id === 'zapp-fast');
  const geminiUnavailable = !isProviderHealthy('gemini');

  if (
    config.enableFreeModelRouting &&
    isFreeEligible &&
    !needsGeminiOnly &&
    (!classification.requiresVision || cap.supports_vision)
  ) {
    if (planTier === 'free') {
      if (cap.provider_id === 'openrouter') {
        score += cap.model_id === 'openrouter/free' ? 82 : 76;
        reasons.push('free-tier-openrouter');
      } else if (cap.provider_id === 'groq') {
        score += cap.model_id === 'llama-3.3-70b-versatile' ? 74 : 66;
        reasons.push('free-tier-groq');
      } else {
        score += 55;
        reasons.push('free-tier-zero-cost');
      }
    } else if (isSimpleChat) {
      if (cap.provider_id === 'openrouter') {
        score += 10;
        reasons.push('simple-chat-openrouter');
      } else if (cap.provider_id === 'groq') {
        score += 8;
        reasons.push('simple-chat-groq');
      }
    }
  } else if (enforceFreeTierGate) {
    if (
      cap.provider_id === 'deepseek' ||
      cap.provider_id === 'grok' ||
      cap.provider_id === 'openai' ||
      cap.provider_id === 'anthropic' ||
      cap.provider_id === 'qwen' ||
      cap.provider_id === 'foundry' ||
      cap.provider_id === 'llama' ||
      cap.provider_id === 'cloudflare' ||
      cap.provider_id === 'cohere' ||
      cap.provider_id === 'mistral' ||
      !isFreeEligible
    ) {
      score -= cap.provider_id === 'gemini' ? 90 : 350;
      reasons.push('free-tier-paid-deprioritized');
    }
  }

  // If Gemini is out/rate-limited, prioritize OpenRouter free models first, then Groq
  if (geminiUnavailable) {
    if (cap.provider_id === 'openrouter') {
      score += isFreeEligible ? 45 : 35;
      reasons.push('gemini-out-openrouter-first');
    } else if (cap.provider_id === 'groq') {
      score += 24;
      reasons.push('gemini-out-groq-backup');
    }
  }

  // Explicit user/request provider/model override (blocked onto paid providers for free-tier users)
  if (allowUserPreferenceBonus) {
    if (preferredModel && cap.model_id === preferredModel && (!preferredProvider || cap.provider_id === preferredProvider)) {
      score += 75;
      reasons.push('preferred-model');
    } else if (preferredProvider && cap.provider_id === preferredProvider) {
      score += 48;
      reasons.push('preferred-provider');
    } else if (cap.provider_id === config.defaultProvider) {
      score += 6;
    }
  } else if (cap.provider_id === config.defaultProvider) {
    score += 6;
  }

  // Small tie-breaker bonus for admin-configured preset primary/fallback when equally strong
  if (!enforceFreeTierGate || isFreeEligible) {
    if (cap.provider_id === preset.primary_provider_id && cap.model_id === preset.primary_model) {
      score += 4;
    } else if (cap.provider_id === preset.fallback_provider_id && cap.model_id === preset.fallback_model) {
      score += 2;
    }
  }

  return { score: Number(score.toFixed(2)), reason: reasons.join(', ') };
}

function buildRoutingCandidates(params: {
  presetId: PresetId;
  classification: RequestClassification;
  planTier?: PlanTier;
  preferredProvider?: ProviderId;
  preferredModel?: string;
  discoveredOpenRouterModels?: DiscoveredOpenRouterModel[];
  adapterOverrides?: Partial<Record<ProviderId, AIProviderAdapter>>;
}): {
  candidates: RoutingCandidate[];
  preset: RoutingPreset;
  smartRoutingEnabled: boolean;
} {
  const preset = db
    .prepare(`SELECT * FROM model_routing WHERE preset_id = ?`)
    .get(params.presetId) as RoutingPreset | undefined;
  if (!preset) {
    throw new Error(`Unknown model preset: ${params.presetId}`);
  }

  const config = getOrchestrationConfig();
  const providers = getProviderCatalog();
  const providerMap = new Map(providers.map((p) => [p.id, p]));
  const baseCapabilities = getModelCapabilities();
  const dynamicOrCaps = buildDynamicOpenRouterCandidates(
    baseCapabilities,
    providerMap.get('openrouter'),
    params.discoveredOpenRouterModels || getCachedOpenRouterModels()
  );
  const capabilities = [...baseCapabilities, ...dynamicOrCaps];
  const smartRoutingEnabled = getSetting('feature_smart_routing', 'true') === 'true';
  const requiredTokens = params.classification.estimatedInputTokens + params.classification.expectedOutputTokens;

  const eligible: RoutingCandidate[] = [];
  for (const cap of capabilities) {
    if (!cap.is_enabled) continue;
    const prov = providerMap.get(cap.provider_id);
    if (!prov || !prov.is_enabled) continue;

    const adapter = params.adapterOverrides?.[prov.id] || ADAPTERS[prov.id];
    const isConfigured = prov.configured || Boolean(params.adapterOverrides?.[prov.id]?.checkAvailability(prov));
    if (!isConfigured || !adapter) continue;
    if (!isProviderHealthy(prov.id)) continue;
    if (!isModelHealthy(prov.id, cap.model_id)) continue;

    // Hard capability gates
    if (params.classification.requiresVision && !cap.supports_vision) continue;
    if (params.classification.requiresBinaryDocuments && cap.provider_id !== 'gemini') continue;
    if (requiredTokens > cap.context_window * 0.9) continue;

    let isFreeEligible = cap.input_cost_per_1m_usd === 0 && cap.output_cost_per_1m_usd === 0;
    if (cap.provider_id === 'openrouter') {
      const check = isOpenRouterModelEligibleForRouting({
        modelId: cap.model_id,
        dbPromptCost: cap.input_cost_per_1m_usd,
        dbCompletionCost: cap.output_cost_per_1m_usd,
        allowPaidFallback: config.allowPaidFallback,
        discoveredModels: params.discoveredOpenRouterModels,
      });
      if (!check.eligible) continue;
      isFreeEligible = check.verifiedFree;
    }

    const { score, reason } = scoreCandidate(
      cap,
      params.classification,
      preset,
      smartRoutingEnabled,
      params.planTier || 'free',
      params.preferredProvider,
      isFreeEligible,
      params.preferredModel
    );
    eligible.push({
      capability: cap,
      provider: prov,
      score,
      estimatedCostUsd: estimateCandidateCost(cap, params.classification),
      isFreeEligible,
      reason,
    });
  }

  const enforceFreeTierPoolGate =
    (params.planTier || 'free') === 'free' &&
    config.enableFreeModelRouting &&
    !params.classification.requiresBinaryDocuments &&
    !params.classification.requiresWebSearch &&
    !params.classification.requiresVision;

  const hasFreeEligible = eligible.some((c) => c.isFreeEligible);
  if (enforceFreeTierPoolGate && hasFreeEligible) {
    for (let i = eligible.length - 1; i >= 0; i--) {
      const c = eligible[i];
      if (!c.isFreeEligible && c.provider.id !== 'gemini') {
        eligible.splice(i, 1);
      }
    }
  }

  eligible.sort((a, b) => b.score - a.score);

  // Recovery probe if all healthy circuit breakers are temporarily open
  if (eligible.length === 0) {
    const recoveryCaps = capabilities
      .filter((c) => {
        const prov = providerMap.get(c.provider_id);
        const adapterConfigured = Boolean(prov?.configured) || Boolean(params.adapterOverrides?.[c.provider_id]?.checkAvailability(prov!));
        if (!c.is_enabled || !prov?.is_enabled || !adapterConfigured) return false;
        if (params.classification.requiresVision && !c.supports_vision) return false;
        if (params.classification.requiresBinaryDocuments && c.provider_id !== 'gemini') return false;
        if (c.provider_id === 'openrouter') {
          return isOpenRouterModelEligibleForRouting({
            modelId: c.model_id,
            dbPromptCost: c.input_cost_per_1m_usd,
            dbCompletionCost: c.output_cost_per_1m_usd,
            allowPaidFallback: config.allowPaidFallback,
            discoveredModels: params.discoveredOpenRouterModels,
          }).eligible;
        }
        return true;
      })
      .sort((a, b) => {
        if (a.provider_id === 'openrouter' && b.provider_id !== 'openrouter') return -1;
        if (b.provider_id === 'openrouter' && a.provider_id !== 'openrouter') return 1;
        if (a.provider_id === 'groq' && b.provider_id !== 'groq') return -1;
        if (b.provider_id === 'groq' && a.provider_id !== 'groq') return 1;
        return a.input_cost_per_1m_usd - b.input_cost_per_1m_usd;
      });

    for (const cap of recoveryCaps.slice(0, 4)) {
      const prov = providerMap.get(cap.provider_id);
      if (!prov) continue;
      eligible.push({
        capability: cap,
        provider: prov,
        score: 1,
        estimatedCostUsd: estimateCandidateCost(cap, params.classification),
        isFreeEligible: cap.input_cost_per_1m_usd === 0 && cap.output_cost_per_1m_usd === 0,
        reason: 'circuit-recovery-probe',
      });
    }
  }

  const selectedCandidates: RoutingCandidate[] = [];
  const seenModelKeys = new Set<string>();
  const seenProviders = new Set<ProviderId>();

  if (eligible.length > 0) {
    const top = eligible[0];
    selectedCandidates.push(top);
    seenModelKeys.add(`${top.provider.id}:${top.capability.model_id}`);
    seenProviders.add(top.provider.id);

    if (top.provider.id === 'gemini') {
      const openRouterFallback = eligible.find((c) => c.provider.id === 'openrouter');
      if (openRouterFallback) {
        selectedCandidates.push({
          ...openRouterFallback,
          reason: `${openRouterFallback.reason}, gemini-fallback-openrouter-first`,
        });
        seenModelKeys.add(`${openRouterFallback.provider.id}:${openRouterFallback.capability.model_id}`);
        seenProviders.add('openrouter');
      }
      const groqFallback = eligible.find((c) => c.provider.id === 'groq');
      if (groqFallback) {
        selectedCandidates.push({
          ...groqFallback,
          reason: `${groqFallback.reason}, groq-free-fallback`,
        });
        seenModelKeys.add(`${groqFallback.provider.id}:${groqFallback.capability.model_id}`);
        seenProviders.add('groq');
      }
    }
  }

  for (const cand of eligible) {
    if (selectedCandidates.length >= 6) break;
    const key = `${cand.provider.id}:${cand.capability.model_id}`;
    if (seenModelKeys.has(key) || seenProviders.has(cand.provider.id)) continue;
    selectedCandidates.push(cand);
    seenModelKeys.add(key);
    seenProviders.add(cand.provider.id);
  }

  for (const cand of eligible) {
    if (selectedCandidates.length >= 6) break;
    const key = `${cand.provider.id}:${cand.capability.model_id}`;
    if (seenModelKeys.has(key)) continue;
    selectedCandidates.push(cand);
    seenModelKeys.add(key);
  }

  return {
    candidates: selectedCandidates,
    preset,
    smartRoutingEnabled,
  };
}

export function selectRoutingPlan(params: {
  presetId: PresetId;
  classification: RequestClassification;
  planTier?: PlanTier;
  preferredProvider?: ProviderId;
  preferredModel?: string;
  discoveredOpenRouterModels?: DiscoveredOpenRouterModel[];
  adapterOverrides?: Partial<Record<ProviderId, AIProviderAdapter>>;
}): {
  candidates: RoutingCandidate[];
  preset: RoutingPreset;
  smartRoutingEnabled: boolean;
} {
  return buildRoutingCandidates(params);
}

export async function selectRoutingPlanAsync(params: {
  presetId: PresetId;
  classification: RequestClassification;
  planTier?: PlanTier;
  preferredProvider?: ProviderId;
  preferredModel?: string;
  adapterOverrides?: Partial<Record<ProviderId, AIProviderAdapter>>;
}): Promise<{
  candidates: RoutingCandidate[];
  preset: RoutingPreset;
  smartRoutingEnabled: boolean;
}> {
  const providers = getProviderCatalog();
  const openRouterProv = providers.find((p) => p.id === 'openrouter');
  let discovered = getCachedOpenRouterModels();

  if (openRouterProv?.is_enabled && (openRouterProv.configured || params.adapterOverrides?.openrouter)) {
    const discoveryResult = await discoverOpenRouterModels();
    discovered = discoveryResult.models;
  }

  return buildRoutingCandidates({
    ...params,
    discoveredOpenRouterModels: discovered,
  });
}

export async function runRoutedAIChat(params: {
  userId: string;
  planTier?: PlanTier;
  presetId: PresetId;
  preferredProvider?: ProviderId;
  preferredModel?: string;
  bypassInFlightLock?: boolean;
  systemInstruction: string;
  saDomains: string[];
  history: ChatTurnInput[];
  userMessage: string;
  attachments: AttachedDocumentRow[];
  webResearchRequested: boolean;
  toolId?: string | null;
  signal?: AbortSignal;
  adapterOverrides?: Partial<Record<ProviderId, AIProviderAdapter>>;
  webSearchFn?: (query: string, signal?: AbortSignal) => Promise<LiveWebSearchResult>;
  callbacks: StreamCallbacks;
}): Promise<void> {
  const lockKey = params.bypassInFlightLock
    ? null
    : acquireInFlightLock(params.userId, params.presetId, params.userMessage);
  if (!params.bypassInFlightLock && !lockKey) {
    throw new Error('A matching request is already being processed. Please wait a moment.');
  }

  const config = getOrchestrationConfig();
  const startedAt = Date.now();
  try {
    const classification = classifyRequest({
      presetId: params.presetId,
      userMessage: params.userMessage,
      history: params.history,
      systemInstruction: params.systemInstruction,
      attachments: params.attachments,
      webResearchRequested: params.webResearchRequested,
      toolId: params.toolId,
    });

    const { candidates, preset } = await selectRoutingPlanAsync({
      presetId: params.presetId,
      classification,
      planTier: params.planTier,
      preferredProvider: params.preferredProvider,
      preferredModel: params.preferredModel,
      adapterOverrides: params.adapterOverrides,
    });

    if (candidates.length === 0) {
      const allProviders = getProviderCatalog();
      const anyConfigured = allProviders.some((p) => p.is_enabled && p.configured) || Boolean(params.adapterOverrides && Object.keys(params.adapterOverrides).length > 0);
      if (!anyConfigured) {
        throw new ProviderNotConfiguredError(
          preset.primary_provider_id,
          'GEMINI_API_KEY',
          'No AI provider API key is configured on the server yet.'
        );
      }
      throw new ProviderUnavailableError(
        preset.primary_provider_id,
        'No eligible AI provider is currently available under current capability and free-tier routing policies.'
      );
    }

    const enableSearch = params.webResearchRequested;
    let lastError: unknown;
    let primaryFailedProvider: string | null = null;
    let cachedLiveSearch: LiveWebSearchResult | null = null;

    const resolveFallbackWebSearch = async (): Promise<LiveWebSearchResult> => {
      if (cachedLiveSearch) return cachedLiveSearch;
      if (params.adapterOverrides && !params.webSearchFn) {
        cachedLiveSearch = {
          executed: false,
          query: params.userMessage,
          contextBlock: '',
          citations: [],
          providersUsed: [],
        };
        return cachedLiveSearch;
      }
      const fn = params.webSearchFn || performLiveWebSearch;
      cachedLiveSearch = await fn(params.userMessage, params.signal).catch(() => ({
        executed: false,
        query: params.userMessage,
        contextBlock: '',
        citations: [],
        providersUsed: [],
      }));
      return cachedLiveSearch;
    };

    for (let idx = 0; idx < candidates.length; idx++) {
      if (params.signal?.aborted) {
        throw new Error('Generation stopped by user.');
      }

      const candidate = candidates[idx];
      const { capability, provider, estimatedCostUsd, reason } = candidate;
      if (
        reason !== 'circuit-recovery-probe' &&
        (!isProviderHealthy(provider.id) || !isModelHealthy(provider.id, capability.model_id))
      ) {
        continue;
      }
      const adapter = params.adapterOverrides?.[provider.id] || ADAPTERS[provider.id];
      const isFallbackAttempt = idx > 0;
      const attemptStartedAt = Date.now();
      let emittedChunks = 0;
      const hasOverrideAdapter = Boolean(params.adapterOverrides?.[provider.id]);
      const canUseNativeGeminiSearch =
        enableSearch &&
        Boolean(capability.supports_search) &&
        (provider.id !== 'gemini' || hasOverrideAdapter || isGeminiNativeSearchAvailable());

      let fallbackSearchResult: LiveWebSearchResult | null = null;
      if (enableSearch && !canUseNativeGeminiSearch) {
        fallbackSearchResult = await resolveFallbackWebSearch();
      }

      const candidateHasLiveSearch =
        canUseNativeGeminiSearch || Boolean(fallbackSearchResult?.executed);

      params.callbacks.onMeta({
        preset: preset.display_name,
        saDomains: params.saDomains,
        searchActive: candidateHasLiveSearch,
        knowledgeMode: candidateHasLiveSearch ? 'live_data' : 'baseline_knowledge',
      });

      const trimmedHistory = optimizeConversationHistory(
        params.history,
        capability.context_window,
        classification.estimatedInputTokens
      );

      const effectiveThinking =
        preset.thinking_level === 'HIGH' || (classification.complexity === 'high' && params.presetId !== 'zapp-fast')
          ? 'HIGH'
          : params.presetId === 'zapp-fast' && classification.complexity !== 'high'
          ? 'LOW'
          : classification.complexity === 'medium' || classification.complexity === 'high' || preset.thinking_level === 'MEDIUM'
          ? 'MEDIUM'
          : 'LOW';

      const effectiveSystemInstruction = fallbackSearchResult?.executed
        ? `${params.systemInstruction}\n\n${fallbackSearchResult.contextBlock}`
        : enableSearch && !canUseNativeGeminiSearch
        ? `${params.systemInstruction}\n\n--- LIVE SEARCH UNAVAILABLE FOR THIS TURN ---\nLive web search could not execute on this attempt. Do NOT claim to have searched the web or fabricate URLs, tender closing dates, or live rates. Label factual guidance as [Baseline Knowledge] and note clearly that live web search is temporarily unavailable.\n--- END NOTICE ---`
        : params.systemInstruction;

      const baseTimeoutMs =
        capability.speed_tier === 'deliberate' || effectiveThinking === 'HIGH'
          ? Math.max(45000, config.requestTimeoutMs)
          : config.requestTimeoutMs;

      try {
        const result = await adapter.generateStream(
          {
            provider,
            model: capability.model_id,
            thinkingLevel: effectiveThinking,
            enableSearch: canUseNativeGeminiSearch,
            systemInstruction: effectiveSystemInstruction,
            history: trimmedHistory,
            userMessage: params.userMessage,
            userId: params.userId,
            attachments: params.attachments,
            signal: params.signal,
            timeoutMs: baseTimeoutMs,
          },
          (text) => {
            emittedChunks += 1;
            params.callbacks.onChunk(text);
          }
        );

        const latencyMs = Date.now() - attemptStartedAt;
        recordProviderSuccess(provider.id, latencyMs);
        clearModelCooldown(provider.id, capability.model_id);

        const actualCostUsd = logUsage({
          userId: params.userId,
          providerId: provider.id,
          modelId: capability.model_id,
          presetId: params.presetId,
          promptTokens: result.promptTokens,
          completionTokens: result.completionTokens,
          latencyMs,
          status: 'success',
        });

        logRoutingEvent({
          userId: params.userId,
          presetId: params.presetId,
          classification,
          providerId: provider.id,
          modelId: capability.model_id,
          wasFallback: isFallbackAttempt,
          fallbackFromProvider: primaryFailedProvider,
          estimatedCostUsd,
          actualCostUsd,
          latencyMs,
          status: 'success',
          reasonSummary: isFallbackAttempt ? `fallback(${reason})` : reason,
        });

        const mergedCitations = [...(result.citations || [])];
        const seenUrls = new Set(mergedCitations.map((c) => c.url));
        for (const c of fallbackSearchResult?.citations || []) {
          if (!seenUrls.has(c.url)) {
            seenUrls.add(c.url);
            mergedCitations.push(c);
          }
        }
        const searchExecuted = Boolean(result.searchExecuted) || Boolean(fallbackSearchResult?.executed);
        const knowledgeMode: KnowledgeMode =
          searchExecuted && mergedCitations.length > 0 ? 'live_data' : 'baseline_knowledge';

        params.callbacks.onDone({
          ...result,
          citations: mergedCitations,
          searchExecuted,
          knowledgeMode,
          provider: provider.id,
          model: capability.model_id,
          latencyMs: Date.now() - startedAt,
          costUsd: actualCostUsd,
          costSource: result.promptTokens > 0 || result.completionTokens > 0 ? 'estimated' : 'estimated',
        });
        return;
      } catch (err) {
        lastError = err;
        if (params.signal?.aborted) {
          throw err;
        }

        const sanitizedMsg = sanitizeErrorMessage(err);
        const lowerMsg = sanitizedMsg.toLowerCase();
        const isAuthOrConfigFailure =
          err instanceof ProviderNotConfiguredError ||
          (err instanceof ProviderUnavailableError && (err.statusCode === 401 || err.statusCode === 403)) ||
          lowerMsg.includes('api_key_invalid') ||
          lowerMsg.includes('permission_denied') ||
          lowerMsg.includes('invalid api key') ||
          lowerMsg.includes('unauthorized');

        const isAccountBalanceOrQuotaExhausted =
          err instanceof ProviderRateLimitError &&
          err.isHardQuota &&
          provider.id !== 'gemini' &&
          (err.statusCode === 402 ||
            lowerMsg.includes('insufficient balance') ||
            lowerMsg.includes('insufficient_quota') ||
            lowerMsg.includes('exceeded your current quota') ||
            lowerMsg.includes('billing'));

        const isMissingOrDeprecatedModel =
          (err instanceof ProviderUnavailableError && err.statusCode === 404) ||
          lowerMsg.includes('404') ||
          lowerMsg.includes('does not exist') ||
          lowerMsg.includes('not found') ||
          lowerMsg.includes('do not have access') ||
          lowerMsg.includes('model_not_found') ||
          lowerMsg.includes('deprecated');

        if (isMissingOrDeprecatedModel) {
          if (provider.id === 'openrouter') {
            markOpenRouterModelDeprecated(capability.model_id);
          }
          recordModelCooldown(provider.id, capability.model_id, 15 * 60_000);
        }

        if (
          err instanceof ProviderRateLimitError ||
          lowerMsg.includes('timed out') ||
          lowerMsg.includes('503') ||
          lowerMsg.includes('unavailable') ||
          lowerMsg.includes('high demand')
        ) {
          const modelCooldownMs =
            err instanceof ProviderRateLimitError && err.isHardQuota ? 5 * 60_000 : 60_000;
          recordModelCooldown(provider.id, capability.model_id, modelCooldownMs);
        }

        const remainingHealthySameProvider = candidates
          .slice(idx + 1)
          .some(
            (c) =>
              c.provider.id === provider.id &&
              isModelHealthy(c.provider.id, c.capability.model_id)
          );

        if (isAuthOrConfigFailure && !(err instanceof ProviderNotConfiguredError)) {
          recordProviderFailure(provider.id, sanitizedMsg, true, 5 * 60_000);
        } else if (isAccountBalanceOrQuotaExhausted) {
          recordProviderFailure(provider.id, sanitizedMsg, true, 5 * 60_000);
        } else if (err instanceof ProviderRateLimitError && err.isHardQuota && !remainingHealthySameProvider) {
          recordProviderFailure(provider.id, sanitizedMsg, true, 5 * 60_000);
        } else if (
          !(err instanceof ProviderNotConfiguredError) &&
          !(err instanceof ProviderRateLimitError) &&
          !remainingHealthySameProvider
        ) {
          recordProviderFailure(provider.id, sanitizedMsg, false);
        }

        logSystemError({
          userId: params.userId,
          source: isFallbackAttempt ? 'ai-engine-fallback' : 'ai-engine-primary',
          providerId: provider.id,
          errorCode:
            err instanceof ProviderNotConfiguredError
              ? 'NOT_CONFIGURED'
              : err instanceof ProviderRateLimitError
              ? 'RATE_LIMIT'
              : isFallbackAttempt
              ? 'FALLBACK_FAILED'
              : 'UPSTREAM_ERROR',
          message: `[${capability.model_id}] ${sanitizedMsg}`,
        });

        if (!primaryFailedProvider) {
          primaryFailedProvider = provider.id;
        }

        if (emittedChunks > 0) {
          logUsage({
            userId: params.userId,
            providerId: provider.id,
            modelId: capability.model_id,
            presetId: params.presetId,
            promptTokens: 0,
            completionTokens: 0,
            latencyMs: Date.now() - attemptStartedAt,
            status: 'error',
          });
          logRoutingEvent({
            userId: params.userId,
            presetId: params.presetId,
            classification,
            providerId: provider.id,
            modelId: capability.model_id,
            wasFallback: isFallbackAttempt,
            fallbackFromProvider: primaryFailedProvider,
            estimatedCostUsd,
            actualCostUsd: 0,
            latencyMs: Date.now() - attemptStartedAt,
            status: 'error',
            reasonSummary: 'mid-stream-error',
          });
          throw err;
        }
      }
    }

    const failedCandidate = candidates[0];
    logUsage({
      userId: params.userId,
      providerId: failedCandidate.provider.id,
      modelId: failedCandidate.capability.model_id,
      presetId: params.presetId,
      promptTokens: 0,
      completionTokens: 0,
      latencyMs: Date.now() - startedAt,
      status: 'error',
    });
    logRoutingEvent({
      userId: params.userId,
      presetId: params.presetId,
      classification,
      providerId: failedCandidate.provider.id,
      modelId: failedCandidate.capability.model_id,
      wasFallback: candidates.length > 1,
      fallbackFromProvider: primaryFailedProvider,
      estimatedCostUsd: failedCandidate.estimatedCostUsd,
      actualCostUsd: 0,
      latencyMs: Date.now() - startedAt,
      status: 'error',
      reasonSummary: 'all-candidates-failed',
    });

    throw lastError instanceof Error ? lastError : new Error('All AI candidates failed.');
  } finally {
    releaseInFlightLock(lockKey);
  }
}

export async function runRoutedAIGenerate(params: {
  userId: string;
  planTier?: PlanTier;
  presetId: PresetId;
  preferredProvider?: ProviderId;
  preferredModel?: string;
  bypassInFlightLock?: boolean;
  systemInstruction: string;
  saDomains: string[];
  history: ChatTurnInput[];
  userMessage: string;
  attachments: AttachedDocumentRow[];
  webResearchRequested: boolean;
  toolId?: string | null;
  signal?: AbortSignal;
  adapterOverrides?: Partial<Record<ProviderId, AIProviderAdapter>>;
  webSearchFn?: (query: string, signal?: AbortSignal) => Promise<LiveWebSearchResult>;
}): Promise<
  ProviderGenerateResult & {
    searchExecuted: boolean;
    knowledgeMode: KnowledgeMode;
    provider: ProviderId;
    model: string;
    latencyMs: number;
    costUsd?: number;
    costSource?: 'reported' | 'estimated';
  }
> {
  let finalResult:
    | (ProviderGenerateResult & {
        searchExecuted: boolean;
        knowledgeMode: KnowledgeMode;
        provider: ProviderId;
        model: string;
        latencyMs: number;
        costUsd?: number;
        costSource?: 'reported' | 'estimated';
      })
    | null = null;

  await runRoutedAIChat({
    ...params,
    callbacks: {
      onMeta: () => {},
      onChunk: () => {},
      onDone: (res) => {
        finalResult = res;
      },
    },
  });

  if (!finalResult) {
    throw new Error('AI generation completed without producing a response.');
  }
  return finalResult;
}

export function simulateRoutingDecision(params: {
  presetId: PresetId;
  taskPrompt: string;
  planTier?: PlanTier;
  preferredProvider?: ProviderId;
  preferredModel?: string;
}): RoutingSimulationResult {
  const classification = classifyRequest({
    presetId: params.presetId,
    userMessage: params.taskPrompt,
    history: [],
    systemInstruction: '',
    attachments: [],
    webResearchRequested: false,
  });

  const routing = selectRoutingPlan({
    presetId: params.presetId,
    classification,
    planTier: params.planTier || 'free',
    preferredProvider: params.preferredProvider,
    preferredModel: params.preferredModel,
  });

  const candidatesEvaluated = routing.candidates.map((c) => ({
    providerId: c.provider.id,
    modelId: c.capability.model_id,
    score: c.score,
    reason: c.reason,
    estimatedCostUsd: c.estimatedCostUsd,
  }));

  const winning = routing.candidates[0] || {
    provider: { id: 'gemini' },
    capability: { model_id: 'gemini-2.5-flash' },
    score: 0,
    reason: 'fallback',
    estimatedCostUsd: 0,
  };

  return {
    winningCandidate: {
      providerId: winning.provider.id,
      modelId: winning.capability.model_id,
      score: winning.score,
      reason: winning.reason,
      estimatedCostUsd: winning.estimatedCostUsd,
    },
    classification: {
      taskType: classification.taskType,
      complexity: classification.complexity,
      sensitivity: 'standard',
      requiresTools: classification.requiresWebSearch || classification.requiresBinaryDocuments,
      requiresStructuredOutput: false,
    },
    candidatesEvaluated,
  };
}

export async function testProviderConnection(
  providerId: ProviderId
): Promise<{
  success: boolean;
  latencyMs: number;
  message: string;
  status?: 'ready' | 'unconfigured' | 'disabled';
  requiredEnvVars?: string[];
  missingEnvVars?: string[];
}> {
  const start = Date.now();
  try {
    const adapter = getProviderAdapter(providerId);
    const providers = getProviderCatalog();
    const openRouterReady = providers.some((p) => p.id === 'openrouter' && p.configured && p.is_enabled);
    const prov = providers.find((p) => p.id === providerId);
    if (!prov) {
      return { success: false, latencyMs: Date.now() - start, message: `Provider ${providerId} is not registered.` };
    }
    const diag = getProviderDiagnostics(prov, openRouterReady);
    if (!prov.configured) {
      const envList = diag.missingEnvVars.join(', ') || prov.env_var_name;
      return {
        success: false,
        latencyMs: Date.now() - start,
        status: diag.status,
        requiredEnvVars: diag.requiredEnvVars,
        missingEnvVars: diag.missingEnvVars,
        message: `Unconfigured AI API: missing server env var(s) ${envList}.${diag.openRouterBridgeAvailable ? ' OpenRouter bridge can supply this model family.' : ''}`,
      };
    }
    if (!prov.is_enabled) {
      return {
        success: false,
        latencyMs: Date.now() - start,
        status: diag.status,
        requiredEnvVars: diag.requiredEnvVars,
        missingEnvVars: diag.missingEnvVars,
        message: `Provider ${providerId} is disabled in admin settings.`,
      };
    }
    if (!adapter) {
      return { success: false, latencyMs: Date.now() - start, message: `No adapter registered for ${providerId}.` };
    }
    const probe = await adapter.healthCheck(prov);
    const healthy = probe.reachable && isProviderHealthy(providerId);
    const latency = probe.latencyMs ?? (Date.now() - start);
    return {
      success: healthy,
      latencyMs: latency,
      status: diag.status,
      requiredEnvVars: diag.requiredEnvVars,
      missingEnvVars: diag.missingEnvVars,
      message: healthy
        ? `Successfully connected to ${providerId} (${latency}ms)`
        : `Provider ${providerId} health check failed: ${probe.detail || probe.circuitState}`,
    };
  } catch (err) {
    return { success: false, latencyMs: Date.now() - start, message: err instanceof Error ? err.message : 'Connection test failed.' };
  }
}

