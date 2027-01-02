import { db } from '../db.ts';
import type { ProviderConfig, ProviderId, RoutingPreset } from '../types.ts';
import { isProviderHealthy } from './health.ts';
import { assertSafeExternalHttpsUrl, redactSecretsInText } from '../tools/security.ts';
import type { ModelCapabilityInfo, ModelCapabilityRecord } from './types.ts';

export function isProviderKeyConfigured(envVarName: string): boolean {
  const val = process.env[envVarName];
  return Boolean(val && val.trim().length > 0 && !val.startsWith('MY_'));
}

export function validateExternalProviderUrl(rawUrl: string): string {
  const parsed = assertSafeExternalHttpsUrl(rawUrl);
  return parsed.toString().replace(/\/$/, '');
}

export function sanitizeErrorMessage(err: unknown): string {
  let raw = err instanceof Error ? err.message : String(err);
  for (let i = 0; i < 2; i++) {
    const trimmed = raw.trim();
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed) as { error?: { message?: string }; message?: string };
        const innerMsg = parsed.error?.message || parsed.message;
        if (innerMsg) {
          raw = innerMsg;
          continue;
        }
      } catch {
        break;
      }
    }
    break;
  }
  const cleaned = redactSecretsInText(raw.replace(/\s+/g, ' '))
    .trim()
    .slice(0, 320);

  if (cleaned === 'This operation was aborted' || cleaned === 'The operation was aborted.') {
    return 'AI model request timed out before responding. Please retry.';
  }
  return cleaned;
}

/**
 * Strips provider/vendor identifiers and raw model IDs before returning errors to end users.
 */
export function sanitizeUserFacingError(err: unknown, context?: { isAborted?: boolean; allMissingKeys?: boolean }): string {
  if (context?.isAborted) {
    return 'Generation stopped by user.';
  }
  if (context?.allMissingKeys) {
    return 'Zapp AI is waiting for server AI credentials to be configured by an administrator.';
  }
  const raw = sanitizeErrorMessage(err).toLowerCase();
  if (raw.includes('rate limit') || raw.includes('429') || raw.includes('quota') || raw.includes('resource_exhausted')) {
    return 'Zapp AI is experiencing high demand right now. Please wait a moment and try again.';
  }
  if (raw.includes('timed out') || raw.includes('timeout') || raw.includes('aborted')) {
    return 'The request took longer than expected to respond. Please retry or try a shorter prompt.';
  }
  if (raw.includes('not configured') || raw.includes('api_key_invalid') || raw.includes('permission_denied') || raw.includes('401') || raw.includes('403')) {
    return 'Zapp AI could not authenticate with the AI service right now. Please contact an administrator.';
  }
  if (raw.includes('vision') || raw.includes('image') || raw.includes('unable to process input image')) {
    return 'Zapp AI could not process the attached image or PDF. Please verify the file format and try again.';
  }
  return 'Zapp AI encountered a temporary issue while generating your response. Please retry.';
}

export function getProviderCatalog(): Array<ProviderConfig & { configured: boolean; available_models: string[] }> {
  const rows = db.prepare(`SELECT * FROM ai_providers ORDER BY priority ASC`).all() as ProviderConfig[];
  return rows.map((r) => ({
    ...r,
    configured:
      isProviderKeyConfigured(r.env_var_name) &&
      (r.id !== 'foundry' || Boolean(r.base_url && r.base_url.trim())) &&
      (r.id !== 'cloudflare' || Boolean(process.env.CLOUDFLARE_ACCOUNT_ID?.trim() && !process.env.CLOUDFLARE_ACCOUNT_ID.startsWith('MY_'))),
    available_models: JSON.parse(r.available_models_json || '[]') as string[],
  }));
}

const OPENROUTER_BRIDGEABLE_PROVIDERS = new Set<string>([
  'openai',
  'anthropic',
  'deepseek',
  'grok',
  'mistral',
  'qwen',
  'llama',
  'cohere',
]);

export function getProviderDiagnostics(
  provider: ProviderConfig & { configured: boolean },
  openRouterReady?: boolean
): {
  requiredEnvVars: string[];
  missingEnvVars: string[];
  status: 'ready' | 'unconfigured' | 'disabled';
  openRouterBridgeAvailable: boolean;
} {
  const requiredEnvVars: string[] = [provider.env_var_name];
  if (provider.id === 'cloudflare') {
    requiredEnvVars.push('CLOUDFLARE_ACCOUNT_ID');
  }

  const missingEnvVars = requiredEnvVars.filter((envName) => !isProviderKeyConfigured(envName));
  if (provider.id === 'foundry' && !(provider.base_url && provider.base_url.trim())) {
    missingEnvVars.push('AZURE_FOUNDRY_BASE_URL');
  }

  const status: 'ready' | 'unconfigured' | 'disabled' = !provider.configured
    ? 'unconfigured'
    : provider.is_enabled
    ? 'ready'
    : 'disabled';

  return {
    requiredEnvVars,
    missingEnvVars,
    status,
    openRouterBridgeAvailable:
      Boolean(openRouterReady) &&
      !provider.configured &&
      OPENROUTER_BRIDGEABLE_PROVIDERS.has(provider.id),
  };
}

export function getRoutingPresets(): RoutingPreset[] {
  return db.prepare(`SELECT * FROM model_routing ORDER BY preset_id ASC`).all() as RoutingPreset[];
}

export function getModelCapabilities(): ModelCapabilityInfo[] {
  const providers = getProviderCatalog();
  const providerMap = new Map(providers.map((p) => [p.id, p]));
  const rows = db
    .prepare(`SELECT * FROM model_capabilities ORDER BY provider_id ASC, input_cost_per_1m_usd ASC`)
    .all() as ModelCapabilityRecord[];

  return rows.map((row) => {
    const prov = providerMap.get(row.provider_id);
    const providerEnabled = Boolean(prov?.is_enabled);
    const providerConfigured = Boolean(prov?.configured);
    const healthy = isProviderHealthy(row.provider_id);
    return {
      id: row.id,
      provider_id: row.provider_id,
      model_id: row.model_id,
      display_name: row.display_name,
      capabilities: JSON.parse(row.capabilities_json || '[]') as string[],
      context_window: row.context_window,
      supports_vision: row.supports_vision,
      supports_documents: row.supports_documents,
      supports_streaming: row.supports_streaming,
      supports_search: row.supports_search,
      coding_score: row.coding_score,
      reasoning_score: row.reasoning_score,
      speed_tier: row.speed_tier,
      cost_tier: row.cost_tier,
      input_cost_per_1m_usd: row.input_cost_per_1m_usd,
      output_cost_per_1m_usd: row.output_cost_per_1m_usd,
      is_enabled: row.is_enabled,
      updated_at: row.updated_at,
      provider_enabled: providerEnabled,
      provider_configured: providerConfigured,
      circuit_state: healthy ? 'closed' : 'open',
      available: Boolean(row.is_enabled) && providerEnabled && providerConfigured && healthy,
    };
  });
}

export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export function calculateModelCostUsd(
  providerId: ProviderId,
  modelId: string,
  promptTokens: number,
  completionTokens: number
): number {
  const row = db
    .prepare(
      `SELECT input_cost_per_1m_usd, output_cost_per_1m_usd FROM model_capabilities WHERE provider_id = ? AND model_id = ?`
    )
    .get(providerId, modelId) as { input_cost_per_1m_usd: number; output_cost_per_1m_usd: number } | undefined;

  const inRate = row?.input_cost_per_1m_usd ?? 0.25;
  const outRate = row?.output_cost_per_1m_usd ?? 1.0;
  return Number((((promptTokens / 1_000_000) * inRate) + ((completionTokens / 1_000_000) * outRate)).toFixed(6));
}
