import type { ProviderConfig, ProviderId } from '../types.ts';
import type { CircuitState, ProviderHealthSnapshot } from './types.ts';

interface MutableHealthState {
  state: CircuitState;
  consecutiveFailures: number;
  totalRequests: number;
  totalFailures: number;
  totalLatencyMs: number;
  successCount: number;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastError: string | null;
  cooldownUntilMs: number | null;
}

const FAILURE_THRESHOLD = 3;
const COOLDOWN_MS = 60_000;

const healthMap = new Map<ProviderId, MutableHealthState>();
const modelCooldowns = new Map<string, number>();

function modelKey(providerId: ProviderId, modelId: string): string {
  return `${providerId}:${modelId}`;
}

export function isModelHealthy(providerId: ProviderId, modelId: string): boolean {
  const until = modelCooldowns.get(modelKey(providerId, modelId));
  if (!until) return true;
  if (Date.now() >= until) {
    modelCooldowns.delete(modelKey(providerId, modelId));
    return true;
  }
  return false;
}

export function recordModelCooldown(providerId: ProviderId, modelId: string, cooldownMs = COOLDOWN_MS): void {
  modelCooldowns.set(modelKey(providerId, modelId), Date.now() + cooldownMs);
}

export function clearModelCooldown(providerId: ProviderId, modelId: string): void {
  modelCooldowns.delete(modelKey(providerId, modelId));
}

function getOrCreateState(providerId: ProviderId): MutableHealthState {
  let state = healthMap.get(providerId);
  if (!state) {
    state = {
      state: 'closed',
      consecutiveFailures: 0,
      totalRequests: 0,
      totalFailures: 0,
      totalLatencyMs: 0,
      successCount: 0,
      lastSuccessAt: null,
      lastFailureAt: null,
      lastError: null,
      cooldownUntilMs: null,
    };
    healthMap.set(providerId, state);
  }
  return state;
}

export function getEffectiveCircuitState(providerId: ProviderId): CircuitState {
  const s = getOrCreateState(providerId);
  if (s.state === 'open' && s.cooldownUntilMs && Date.now() >= s.cooldownUntilMs) {
    s.state = 'half_open';
    s.cooldownUntilMs = null;
  }
  return s.state;
}

export function isProviderHealthy(providerId: ProviderId): boolean {
  return getEffectiveCircuitState(providerId) !== 'open';
}

export function recordProviderSuccess(providerId: ProviderId, latencyMs: number): void {
  const s = getOrCreateState(providerId);
  s.state = 'closed';
  s.consecutiveFailures = 0;
  s.totalRequests += 1;
  s.successCount += 1;
  s.totalLatencyMs += Math.max(0, latencyMs);
  s.lastSuccessAt = new Date().toISOString();
  s.cooldownUntilMs = null;
}

export function recordProviderFailure(
  providerId: ProviderId,
  errorSummary: string,
  tripImmediately = false,
  cooldownMs = COOLDOWN_MS
): void {
  const s = getOrCreateState(providerId);
  s.totalRequests += 1;
  s.totalFailures += 1;
  s.consecutiveFailures += 1;
  s.lastFailureAt = new Date().toISOString();
  s.lastError = errorSummary.slice(0, 280);

  if (tripImmediately || s.consecutiveFailures >= FAILURE_THRESHOLD || s.state === 'half_open') {
    s.state = 'open';
    s.cooldownUntilMs = Date.now() + Math.max(1000, cooldownMs);
  }
}

export function resetProviderHealth(providerId: ProviderId): void {
  const s = getOrCreateState(providerId);
  s.state = 'closed';
  s.consecutiveFailures = 0;
  s.cooldownUntilMs = null;
  for (const key of modelCooldowns.keys()) {
    if (key.startsWith(`${providerId}:`)) {
      modelCooldowns.delete(key);
    }
  }
}

export function getAllProviderHealth(
  providers: Array<ProviderConfig & { configured: boolean }>
): ProviderHealthSnapshot[] {
  return providers.map((p) => {
    const effectiveState = getEffectiveCircuitState(p.id);
    const s = getOrCreateState(p.id);
    return {
      provider_id: p.id,
      display_name: p.display_name,
      configured: p.configured,
      enabled: Boolean(p.is_enabled),
      state: effectiveState,
      consecutive_failures: s.consecutiveFailures,
      total_requests: s.totalRequests,
      total_failures: s.totalFailures,
      avg_latency_ms: s.successCount > 0 ? Math.round(s.totalLatencyMs / s.successCount) : 0,
      last_success_at: s.lastSuccessAt,
      last_failure_at: s.lastFailureAt,
      last_error: s.lastError,
      cooldown_until: s.cooldownUntilMs ? new Date(s.cooldownUntilMs).toISOString() : null,
    };
  });
}
