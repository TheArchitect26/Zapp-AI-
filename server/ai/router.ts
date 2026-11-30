import crypto from 'crypto';
import { db, getSetting } from '../db.ts';
import type { PlanTier, PresetId, ProviderConfig, ProviderId, RoutingPreset } from '../types.ts';
import { classifyRequest, optimizeConversationHistory } from './classifier.ts';
import {
  clearModelCooldown,
  isModelHealthy,
  isProviderHealthy,
  recordModelCooldown,
  recordProviderFailure,
  recordProviderSuccess,
} from './health.ts';
import { anthropicProvider } from './providers/anthropic.ts';
import { deepseekProvider } from './providers/deepseek.ts';
import { geminiProvider } from './providers/gemini.ts';
import { createOpenAICompatibleProvider } from './providers/openai-compatible.ts';
import {
  calculateModelCostUsd,
  getModelCapabilities,
  getProviderCatalog,
  sanitizeErrorMessage,
} from './registry.ts';
import {
  ProviderNotConfiguredError,
  ProviderRateLimitError,
  type AIProviderAdapter,
  type AttachedDocumentRow,
  type ChatTurnInput,
  type ModelCapabilityInfo,
  type RequestClassification,
  type RoutingCandidate,
  type StreamCallbacks,
} from './types.ts';

const ADAPTERS: Record<ProviderId, AIProviderAdapter> = {
  gemini: geminiProvider,
  deepseek: deepseekProvider,
  openrouter: createOpenAICompatibleProvider('openrouter'),
  openai: createOpenAICompatibleProvider('openai'),
  anthropic: anthropicProvider,
  foundry: createOpenAICompatibleProvider('foundry'),
  qwen: createOpenAICompatibleProvider('qwen'),
  llama: createOpenAICompatibleProvider('llama'),
};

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

function scoreCandidate(
  cap: ModelCapabilityInfo,
  classification: RequestClassification,
  preset: RoutingPreset,
  smartRoutingEnabled: boolean,
  planTier: PlanTier = 'free'
): { score: number; reason: string } {
  const estCost = estimateCandidateCost(cap, classification);
  const reasons: string[] = [];

  if (!smartRoutingEnabled) {
    if (cap.provider_id === preset.primary_provider_id && cap.model_id === preset.primary_model) {
      return { score: 1000, reason: 'preset-primary-pinned' };
    }
    if (cap.provider_id === preset.fallback_provider_id && cap.model_id === preset.fallback_model) {
      return { score: 900, reason: 'preset-fallback-pinned' };
    }
    return { score: 100 - estCost * 1000, reason: 'alternative-capable' };
  }

  let score = 50;

  // Task-specific capability alignment
  if (classification.taskType === 'vision') {
    score += cap.supports_vision ? 40 : -500;
    score += cap.reasoning_score * 0.25;
    reasons.push('vision-capable');
  } else if (classification.taskType === 'research') {
    score += cap.supports_search ? 65 : 0;
    score += cap.reasoning_score * 0.2;
    if (cap.supports_search) reasons.push('live-search-grounding');
  } else if (classification.taskType === 'coding') {
    score += cap.coding_score * 0.85;
    if (classification.complexity === 'high' && preset.preset_id !== 'zapp-fast') {
      score += cap.reasoning_score * 0.35;
    } else if (cap.speed_tier === 'fast') {
      score += preset.preset_id === 'zapp-fast' ? 20 : 12;
    }
    reasons.push(`coding:${cap.coding_score}`);
  } else if (classification.taskType === 'reasoning') {
    score += cap.reasoning_score * 0.9;
    if (classification.complexity === 'high' && cap.speed_tier === 'deliberate') {
      score += 8;
    }
    reasons.push(`reasoning:${cap.reasoning_score}`);
  } else if (classification.taskType === 'document_analysis') {
    score += cap.reasoning_score * 0.55;
    score += cap.context_window >= 200000 ? 18 : 6;
    reasons.push(`ctx:${Math.round(cap.context_window / 1000)}k`);
  } else {
    // Conversational / general
    score += cap.speed_tier === 'fast' ? 28 : cap.speed_tier === 'balanced' ? 14 : -10;
    score += cap.coding_score * 0.1 + cap.reasoning_score * 0.1;
    reasons.push(`speed:${cap.speed_tier}`);
  }

  // Cost optimization weighting: strongly reward economy models on simple/standard work,
  // and avoid unnecessary premium pricing whenever economical/standard models suffice.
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

  // Unpaid (free tier) & simple conversational chats: prefer OpenRouter zero-cost models when configured
  const isZeroCostModel = cap.input_cost_per_1m_usd === 0 && cap.output_cost_per_1m_usd === 0;
  const needsGeminiOnly = classification.requiresBinaryDocuments || classification.requiresWebSearch;
  const isSimpleChat =
    !needsGeminiOnly &&
    !classification.requiresVision &&
    classification.complexity === 'low' &&
    (classification.taskType === 'conversational' || preset.preset_id === 'zapp-fast');

  if (cap.provider_id === 'openrouter' && isZeroCostModel && !needsGeminiOnly && (!classification.requiresVision || cap.supports_vision)) {
    if (planTier === 'free') {
      score += classification.complexity === 'low' ? 70 : 45;
      reasons.push('free-tier-openrouter');
    } else if (isSimpleChat) {
      score += 38;
      reasons.push('simple-chat-openrouter');
    }
  }

  // Small tie-breaker bonus for admin-configured preset primary/fallback when equally strong
  if (cap.provider_id === preset.primary_provider_id && cap.model_id === preset.primary_model) {
    score += 4;
  } else if (cap.provider_id === preset.fallback_provider_id && cap.model_id === preset.fallback_model) {
    score += 2;
  }

  return { score: Number(score.toFixed(2)), reason: reasons.join(', ') };
}

export function selectRoutingPlan(params: {
  presetId: PresetId;
  classification: RequestClassification;
  planTier?: PlanTier;
}): {
  candidates: RoutingCandidate[];
  preset: RoutingPreset;
  smartRoutingEnabled: boolean;
} {
  const preset = db.prepare(`SELECT * FROM model_routing WHERE preset_id = ?`).get(params.presetId) as RoutingPreset | undefined;
  if (!preset) {
    throw new Error(`Unknown model preset: ${params.presetId}`);
  }

  const providers = getProviderCatalog();
  const providerMap = new Map(providers.map((p) => [p.id, p]));
  const capabilities = getModelCapabilities();
  const smartRoutingEnabled = getSetting('feature_smart_routing', 'true') === 'true';

  const requiredTokens = params.classification.estimatedInputTokens + params.classification.expectedOutputTokens;

  const eligible: RoutingCandidate[] = [];
  for (const cap of capabilities) {
    if (!cap.is_enabled) continue;
    const prov = providerMap.get(cap.provider_id);
    if (!prov || !prov.is_enabled || !prov.configured) continue;
    if (!isProviderHealthy(prov.id)) continue;
    if (!isModelHealthy(prov.id, cap.model_id)) continue;

    // Hard capability gates (never violate)
    if (params.classification.requiresVision && !cap.supports_vision) continue;
    if (params.classification.requiresBinaryDocuments && cap.provider_id !== 'gemini') continue;
    if (requiredTokens > cap.context_window * 0.9) continue;

    const { score, reason } = scoreCandidate(
      cap,
      params.classification,
      preset,
      smartRoutingEnabled,
      params.planTier || 'free'
    );
    eligible.push({
      capability: cap,
      provider: prov,
      score,
      estimatedCostUsd: estimateCandidateCost(cap, params.classification),
      reason,
    });
  }

  eligible.sort((a, b) => b.score - a.score);

  // If no candidate passed due to open circuit breakers or model cooldowns, allow recovery probe
  if (eligible.length === 0) {
    const recoveryCaps = capabilities
      .filter((c) => {
        const prov = providerMap.get(c.provider_id);
        return (
          Boolean(c.is_enabled) &&
          Boolean(prov?.is_enabled) &&
          Boolean(prov?.configured) &&
          (!params.classification.requiresVision || Boolean(c.supports_vision)) &&
          (!params.classification.requiresBinaryDocuments || c.provider_id === 'gemini')
        );
      })
      .sort((a, b) => {
        if (a.provider_id === preset.primary_provider_id && a.model_id === preset.primary_model) return -1;
        if (b.provider_id === preset.primary_provider_id && b.model_id === preset.primary_model) return 1;
        return a.input_cost_per_1m_usd - b.input_cost_per_1m_usd;
      });

    for (const cap of recoveryCaps.slice(0, 3)) {
      const prov = providerMap.get(cap.provider_id);
      if (!prov) continue;
      eligible.push({
        capability: cap,
        provider: prov,
        score: 1,
        estimatedCostUsd: estimateCandidateCost(cap, params.classification),
        reason: 'circuit-recovery-probe',
      });
    }
  }

  // Ensure provider-diverse fallback chain (up to 4 candidates) so OpenRouter / DeepSeek / Gemini
  // remain available as fallbacks if the primary provider runs out of quota.
  const selectedCandidates: RoutingCandidate[] = [];
  const seenModelKeys = new Set<string>();
  const seenProviders = new Set<ProviderId>();

  if (eligible.length > 0) {
    const top = eligible[0];
    selectedCandidates.push(top);
    seenModelKeys.add(`${top.provider.id}:${top.capability.model_id}`);
    seenProviders.add(top.provider.id);
  }

  for (const cand of eligible) {
    if (selectedCandidates.length >= 4) break;
    const key = `${cand.provider.id}:${cand.capability.model_id}`;
    if (seenModelKeys.has(key) || seenProviders.has(cand.provider.id)) continue;
    selectedCandidates.push(cand);
    seenModelKeys.add(key);
    seenProviders.add(cand.provider.id);
  }

  for (const cand of eligible) {
    if (selectedCandidates.length >= 4) break;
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

export async function runRoutedAIChat(params: {
  userId: string;
  planTier?: PlanTier;
  presetId: PresetId;
  systemInstruction: string;
  saDomains: string[];
  history: ChatTurnInput[];
  userMessage: string;
  attachments: AttachedDocumentRow[];
  webResearchRequested: boolean;
  toolId?: string | null;
  signal?: AbortSignal;
  callbacks: StreamCallbacks;
}): Promise<void> {
  const lockKey = acquireInFlightLock(params.userId, params.presetId, params.userMessage);
  if (!lockKey) {
    throw new Error('A matching request is already being processed. Please wait a moment.');
  }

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

    const { candidates, preset } = selectRoutingPlan({
      presetId: params.presetId,
      classification,
      planTier: params.planTier,
    });

    if (candidates.length === 0) {
      const allProviders = getProviderCatalog();
      const anyConfigured = allProviders.some((p) => p.is_enabled && p.configured);
      if (!anyConfigured) {
        throw new ProviderNotConfiguredError(
          preset.primary_provider_id,
          'GEMINI_API_KEY',
          'No AI provider API key is configured on the server yet.'
        );
      }
      throw new Error('No capable AI engine is currently available for this request type. Please retry shortly.');
    }

    const enableSearch = Boolean(preset.enable_search) || params.webResearchRequested;
    let lastError: unknown;
    let primaryFailedProvider: string | null = null;

    for (let idx = 0; idx < candidates.length; idx++) {
      if (params.signal?.aborted) {
        throw new Error('Generation stopped by user.');
      }

      const candidate = candidates[idx];
      const { capability, provider, estimatedCostUsd, reason } = candidate;
      const adapter = ADAPTERS[provider.id];
      const isFallbackAttempt = idx > 0;
      const attemptStartedAt = Date.now();
      let emittedChunks = 0;

      params.callbacks.onMeta({
        preset: preset.display_name,
        saDomains: params.saDomains,
        searchActive: enableSearch && Boolean(capability.supports_search),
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

      try {
        const result = await adapter.streamChat(
          {
            provider,
            model: capability.model_id,
            thinkingLevel: effectiveThinking,
            enableSearch: enableSearch && Boolean(capability.supports_search),
            systemInstruction: params.systemInstruction,
            history: trimmedHistory,
            userMessage: params.userMessage,
            userId: params.userId,
            attachments: params.attachments,
            signal: params.signal,
            timeoutMs: capability.speed_tier === 'deliberate' || effectiveThinking === 'HIGH' ? 45000 : 25000,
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

        params.callbacks.onDone({
          ...result,
          provider: provider.id,
          model: capability.model_id,
          latencyMs: Date.now() - startedAt,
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
          lowerMsg.includes('api_key_invalid') ||
          lowerMsg.includes('permission_denied');

        if (err instanceof ProviderRateLimitError || lowerMsg.includes('timed out')) {
          // Cool down only the failing model so sibling healthy models remain available
          recordModelCooldown(provider.id, capability.model_id, 60_000);
        }

        if (err instanceof ProviderRateLimitError && err.isHardQuota) {
          // Hard quota / balance exhaustion: immediately fail over to fallback providers (e.g. OpenRouter)
          recordProviderFailure(provider.id, sanitizedMsg, true);
        } else if (!(err instanceof ProviderNotConfiguredError) && !(err instanceof ProviderRateLimitError)) {
          recordProviderFailure(provider.id, sanitizedMsg, isAuthOrConfigFailure);
        } else if (isAuthOrConfigFailure && !(err instanceof ProviderNotConfiguredError)) {
          recordProviderFailure(provider.id, sanitizedMsg, true);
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

        // Never mix a second provider's stream onto partial tokens already sent to the client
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
