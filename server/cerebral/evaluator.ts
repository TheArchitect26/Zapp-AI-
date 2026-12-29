import { isProviderHealthy } from '../ai/health.ts';
import { getProviderCatalog } from '../ai/registry.ts';
import { db } from '../db.ts';
import { computeCalibrationStats } from '../intelligence/calibration.ts';
import type { CerebralProviderEvaluation } from '../../shared/cerebral.ts';

/**
 * Evaluates all integrated AI providers (Gemini, DeepSeek, Grok, OpenAI, Mistral, Cohere,
 * Cloudflare, OpenRouter, Groq, etc.) strictly from real database telemetry and calibration
 * outcomes. Read-only: never bypasses budgets, auth, or Central Algorithm routing.
 */
export function evaluateProviderEcosystem(): CerebralProviderEvaluation[] {
  const catalog = getProviderCatalog();
  const calStats = computeCalibrationStats();

  const usageRows = db
    .prepare(
      `SELECT provider_id,
              COUNT(*) AS req_count,
              SUM(CASE WHEN status != 'success' THEN 1 ELSE 0 END) AS err_count,
              AVG(latency_ms) AS avg_latency,
              SUM(estimated_cost_usd) AS total_cost
       FROM usage_logs
       GROUP BY provider_id`
    )
    .all() as Array<{
    provider_id: string;
    req_count: number;
    err_count: number;
    avg_latency: number | null;
    total_cost: number | null;
  }>;

  const usageMap = new Map(usageRows.map((r) => [String(r.provider_id), r]));

  return catalog.map((p) => {
    const usage = usageMap.get(p.id);
    const reqCount = Number(usage?.req_count || 0);
    const errCount = Number(usage?.err_count || 0);
    const errorRate = reqCount > 0 ? Number((errCount / reqCount).toFixed(4)) : 0;
    const avgLatencyMs =
      reqCount > 0 && usage && usage.avg_latency !== null
        ? Math.round(Number(usage.avg_latency))
        : null;
    const totalEstimatedCostUsd = Number(Number(usage?.total_cost || 0).toFixed(6));
    const avgCostPerRequestUsd = reqCount > 0 ? Number((totalEstimatedCostUsd / reqCount).toFixed(6)) : null;

    const matchingCal = calStats.filter((c) => c.providerId === p.id && c.posteriorMean !== null);
    const calibratedPosterior = matchingCal.length > 0
      ? Number(
          (matchingCal.reduce((acc, c) => acc + (c.posteriorMean as number), 0) / matchingCal.length).toFixed(4)
        )
      : null;

    const healthy = Boolean(p.configured && p.is_enabled && isProviderHealthy(p.id));
    let recommendation = '';
    if (!p.configured) {
      recommendation = `Configure ${p.env_var_name} to enable benchmark evaluation.`;
    } else if (!p.is_enabled) {
      recommendation = 'Disabled by admin policy.';
    } else if (!healthy) {
      recommendation = 'Circuit breaker open — keep out of primary route until healthy.';
    } else if (reqCount === 0) {
      recommendation = 'Configured and healthy; awaiting empirical telemetry.';
    } else if (errorRate >= 0.15) {
      recommendation = `High error rate (${(errorRate * 100).toFixed(1)}%) — lower routing priority or add retry fallback.`;
    } else if (avgLatencyMs !== null && avgLatencyMs > 5000) {
      recommendation = `High latency (${avgLatencyMs}ms) — reserve for complex reasoning rather than fast chat.`;
    } else {
      recommendation = 'Performing within expected parameters; suitable for active routing.';
    }

    return {
      providerId: p.id,
      displayName: p.display_name,
      configured: p.configured,
      enabled: Boolean(p.is_enabled),
      healthy,
      requestCount: reqCount,
      errorRate,
      avgLatencyMs,
      totalEstimatedCostUsd,
      avgCostPerRequestUsd,
      calibratedPosterior,
      sampleBasis: reqCount > 0 ? 'telemetry' : 'insufficient_data',
      recommendation,
    };
  });
}
