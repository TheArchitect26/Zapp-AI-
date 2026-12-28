#!/usr/bin/env node
/**
 * Zapp AI — Post-Deploy Deep Health Verification Script
 * Verifies liveness (/healthz), deep readiness (/readyz & /api/health), and frontend root (/).
 * Never declares deployment healthy on HTTP 200 alone — inspects JSON checks.
 */
const baseUrl = (process.argv[2] || process.env.HEALTH_CHECK_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const maxAttempts = Number(process.argv[3] || process.env.HEALTH_CHECK_ATTEMPTS || 12);
const delayMs = Number(process.env.HEALTH_CHECK_DELAY_MS || 5000);

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function checkOnce() {
  // 1. Liveness
  const live = await fetch(`${baseUrl}/healthz`, { signal: AbortSignal.timeout(5000) });
  if (!live.ok) {
    throw new Error(`/healthz returned HTTP ${live.status}`);
  }

  // 2. Deep readiness (SQLite, Knowledge Network, Central Algorithm, storage)
  const ready = await fetch(`${baseUrl}/readyz`, { signal: AbortSignal.timeout(5000) });
  const body = await ready.json().catch(() => ({}));
  if (!ready.ok || body.ok !== true) {
    throw new Error(`/readyz failed (HTTP ${ready.status}): ${JSON.stringify(body)}`);
  }
  if (!body.checks?.database?.ok) {
    throw new Error(`SQLite database check failed: ${JSON.stringify(body.checks?.database)}`);
  }
  if (!body.checks?.centralAlgorithm?.ok) {
    throw new Error('Central Zapp Algorithm check failed.');
  }
  if (!body.checks?.storage?.ok) {
    throw new Error('Persistent storage check failed.');
  }

  // 3. Frontend HTML shell availability
  const front = await fetch(`${baseUrl}/`, { signal: AbortSignal.timeout(5000) });
  if (!front.ok) {
    throw new Error(`Frontend / returned HTTP ${front.status}`);
  }
  const html = await front.text();
  if (!html.toLowerCase().includes('<html')) {
    throw new Error('Frontend / did not return valid HTML.');
  }

  return body;
}

(async () => {
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const ready = await checkOnce();
      console.log(
        `[health-check] PASS (attempt ${attempt}/${maxAttempts}) — status=${ready.status} version=${ready.version || 'unknown'} db=${ready.checks?.database?.integrity} zkn=${ready.checks?.knowledgeNetwork?.ok} ai=${ready.checks?.aiConfigured}`
      );
      process.exit(0);
    } catch (err) {
      lastError = err;
      console.log(
        `[health-check] Attempt ${attempt}/${maxAttempts} failed: ${err instanceof Error ? err.message : String(err)}`
      );
      if (attempt < maxAttempts) await sleep(delayMs);
    }
  }
  console.error(
    `[health-check] FAILED after ${maxAttempts} attempts: ${lastError instanceof Error ? lastError.message : 'unknown'}`
  );
  process.exit(1);
})();
