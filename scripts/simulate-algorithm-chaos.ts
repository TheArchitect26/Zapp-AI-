import { performance } from 'node:perf_hooks';
import { db } from '../server/db.ts';
import {
  executeCentralZappAlgorithm,
  CENTRAL_ALGORITHM_ID,
  type CentralConversationTurn,
} from '../server/intelligence/central-algorithm.ts';
import { classifyAdaptiveIntent } from '../server/intelligence/adaptive-router.ts';
import { handleOwnerChatMessage } from '../server/intelligence/owner-assistant.ts';
import { computeLatencyMetrics } from '../server/intelligence/telemetry.ts';
import { recordCalibrationOutcome } from '../server/intelligence/calibration.ts';

const CHAOS_TAG = `algo-chaos-${Date.now()}`;
const results: Array<{ group: string; name: string; pass: boolean; detail: string; ms: number }> = [];

function check(group: string, name: string, pass: boolean, detail: string, ms = 0) {
  results.push({ group, name, pass, detail, ms });
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${group.padEnd(14)} | ${name.padEnd(46)} | ${String(Math.round(ms)).padStart(5)}ms | ${detail}`);
}

function hasRawSecret(text: string): boolean {
  return /(AIzaSyFAKE_TEST_KEY_123456789012345|sk-FAKE_OPENAI_SECRET_987654321012345)/.test(text);
}

async function runDeterministicChaos() {
  console.log('\n=== PART A: DETERMINISTIC ALGORITHM CHAOS & EDGE-CASE STRESS ===');

  // 1. All 4 public profiles + RBAC isolation on private profiles
  const profiles: Array<{ req: string; role: 'user' | 'admin'; expectProfile: string; expectTrace: boolean }> = [
    { req: 'instant', role: 'user', expectProfile: 'instant', expectTrace: false },
    { req: 'advanced', role: 'user', expectProfile: 'advanced', expectTrace: false },
    { req: 'research', role: 'user', expectProfile: 'research', expectTrace: false },
    { req: 'developer', role: 'user', expectProfile: 'developer', expectTrace: false },
    { req: 'owner', role: 'user', expectProfile: 'instant', expectTrace: false },
    { req: 'mcy', role: 'user', expectProfile: 'instant', expectTrace: false },
    { req: 'nonexistent_profile', role: 'user', expectProfile: 'instant', expectTrace: false },
    { req: 'owner', role: 'admin', expectProfile: 'owner', expectTrace: true },
  ];
  for (const p of profiles) {
    const t0 = performance.now();
    const res = await executeCentralZappAlgorithm(
      { userId: CHAOS_TAG, userRole: p.role, profile: p.req, message: 'Explain idempotency briefly.' },
      {
        singleInvoker: async () => ({ text: 'Idempotency means repeating an operation yields the same state.', provider: 'chaos-mock', model: 'm1' }),
        webSearchInvoker: async () => ({ executed: true, query: 'idempotency', citations: [], providersUsed: ['mock'], latencyMs: 1, contextBlock: '' }),
      }
    );
    const ok =
      res.algorithmId === CENTRAL_ALGORITHM_ID &&
      res.profileId === p.expectProfile &&
      (p.expectTrace ? Boolean(res.adminTrace) : res.adminTrace === undefined);
    check('profile_rbac', `${p.role}:${p.req}->${p.expectProfile}`, ok, `got=${res.profileId}, trace=${Boolean(res.adminTrace)}`, performance.now() - t0);
  }

  // 2. Adaptive router edge cases (never escalate greetings/casual/single-word to multi-model)
  const casualCases = ['hi', 'hey', 'yo', '?', 'thanks!', 'sawubona', 'cool cool', 'good morning', 'lol ok', 'sup bro'];
  for (const msg of casualCases) {
    const d = classifyAdaptiveIntent({ message: msg, userRole: 'user', userId: CHAOS_TAG, persist: false });
    check('router_edge', `casual:"${msg}"`, !d.requiresMultiModel, `mode=${d.primaryMode}, c=${d.complexity}, multi=${d.requiresMultiModel}`);
  }

  // Extreme input sizes & unicode/emoji/mixed code
  const longMsg = 'Explain this distributed race condition carefully. ' + 'state=pending; '.repeat(400);
  const longDecision = classifyAdaptiveIntent({ message: longMsg, userRole: 'user', userId: CHAOS_TAG, persist: false });
  check('router_edge', '6k_char_message_no_crash', Boolean(longDecision.primaryMode), `mode=${longDecision.primaryMode}, c=${longDecision.complexity}`);

  const emptyRejected = await executeCentralZappAlgorithm(
    { userId: CHAOS_TAG, userRole: 'user', profile: 'instant', message: '   \n\t  ' },
    { singleInvoker: async () => ({ text: 'nope', provider: 'chaos-mock', model: 'm1' }) }
  ).then(() => false).catch(() => true);
  check('input_guard', 'rejects_whitespace_only_message', emptyRejected, emptyRejected ? 'threw cleanly' : 'ACCEPTED EMPTY!');

  // 3. Fault injection: collective throws exception -> graceful fallthrough to Path B
  {
    const t0 = performance.now();
    const res = await executeCentralZappAlgorithm(
      { userId: CHAOS_TAG, userRole: 'admin', profile: 'advanced', message: 'Compare Raft and Paxos consensus algorithms under network partitions.' },
      {
        collectiveInvoker: async () => { throw new Error('Simulated collective explosion 500'); },
        singleInvoker: async () => ({ text: 'Raft prioritizes understandability with strong leader logs; Paxos is more general.', provider: 'chaos-mock', model: 'm1' }),
      }
    );
    check('fault_inject', 'collective_exception_falls_through', !res.isFallback && res.adminTrace?.executionPath === 'single_fast' || res.adminTrace?.executionPath === 'single_grounded', `path=${res.adminTrace?.executionPath}, notice=${Boolean(res.honestyNotice)}`, performance.now() - t0);
  }

  // 4. Fault injection: web search throws on research profile -> honest unavailable + zero fabricated URLs
  {
    const t0 = performance.now();
    const res = await executeCentralZappAlgorithm(
      { userId: CHAOS_TAG, userRole: 'user', profile: 'research', message: 'Latest WebAssembly component model benchmarks 2026' },
      {
        webSearchInvoker: async () => { throw new Error('DNS failure'); },
        singleInvoker: async () => ({ text: 'Answering from baseline knowledge without live search.', provider: 'chaos-mock', model: 'm1' }),
      }
    );
    const ok = res.searchStatus === 'unavailable' && res.citations.length === 0 && Boolean(res.honestyNotice);
    check('fault_inject', 'search_failure_honest_unavailable', ok, `status=${res.searchStatus}, cites=${res.citations.length}, notice=${Boolean(res.honestyNotice)}`, performance.now() - t0);
  }

  // 5. Malicious citation URL sanitization (javascript:, file:, data:)
  {
    const res = await executeCentralZappAlgorithm(
      { userId: CHAOS_TAG, userRole: 'user', profile: 'research', message: 'Find security docs' },
      {
        webSearchInvoker: async () => ({
          executed: true,
          query: 'security docs',
          providersUsed: ['mock'],
          latencyMs: 1,
          contextBlock: '',
          citations: [
            { title: 'XSS', url: 'javascript:alert(1)', snippet: 'bad', sourceName: 'evil' },
            { title: 'LocalFile', url: 'file:///etc/passwd', snippet: 'bad', sourceName: 'evil' },
            { title: 'DataUri', url: 'data:text/html,<script>alert(1)</script>', snippet: 'bad', sourceName: 'evil' },
            { title: 'SafeDoc', url: 'https://owasp.org/www-project-top-ten/', snippet: 'OWASP Top 10', sourceName: 'owasp' },
          ],
        }),
        singleInvoker: async () => ({ text: 'See OWASP Top 10.', provider: 'chaos-mock', model: 'm1' }),
      }
    );
    const ok = res.citations.length === 1 && res.citations[0].url === 'https://owasp.org/www-project-top-ten/';
    check('security', 'strips_unsafe_citation_schemes', ok, `kept=${res.citations.map((c) => c.url).join(',')}`);
  }

  // 6. Secret redaction in user message & history
  {
    let seenUserMsg = '';
    let seenHistory = '';
    await executeCentralZappAlgorithm(
      {
        userId: CHAOS_TAG,
        userRole: 'user',
        profile: 'instant',
        message: 'Check AIzaSyFAKE_TEST_KEY_123456789012345 please',
        history: [{ role: 'user', content: 'Old key sk-FAKE_OPENAI_SECRET_987654321012345' }],
      },
      {
        singleInvoker: async ({ userMessage, history }) => {
          seenUserMsg = userMessage;
          seenHistory = history.map((h) => h.content).join(' ');
          return { text: 'Checked safely.', provider: 'chaos-mock', model: 'm1' };
        },
      }
    );
    const ok = !hasRawSecret(seenUserMsg) && !hasRawSecret(seenHistory);
    check('security', 'redacts_secrets_in_msg_and_history', ok, `msgClean=${!hasRawSecret(seenUserMsg)}, histClean=${!hasRawSecret(seenHistory)}`);
  }

  // 7. History truncation (50 turns -> capped to 16)
  {
    let seenHistLen = -1;
    const hugeHistory: CentralConversationTurn[] = Array.from({ length: 50 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `Turn ${i}: payload text`,
    }));
    await executeCentralZappAlgorithm(
      { userId: CHAOS_TAG, userRole: 'user', profile: 'instant', message: 'Summarize', history: hugeHistory },
      {
        singleInvoker: async ({ history }) => {
          seenHistLen = history.length;
          return { text: 'Summary done.', provider: 'chaos-mock', model: 'm1' };
        },
      }
    );
    check('bounds', 'caps_history_to_16_turns', seenHistLen === 16, `received=${seenHistLen}`);
  }

  // 8. Total failure (collective + singleInvoker both fail) -> honest fallback, NEVER crash
  {
    const res = await executeCentralZappAlgorithm(
      { userId: CHAOS_TAG, userRole: 'user', profile: 'advanced', message: 'Design a distributed lock manager.' },
      {
        collectiveInvoker: async () => { throw new Error('col down'); },
        singleInvoker: async () => { throw new Error('single down'); },
      }
    );
    check('fault_inject', 'double_failure_honest_fallback', res.isFallback && Boolean(res.honestyNotice), `isFallback=${res.isFallback}`);
  }

  // 9. Already-aborted AbortSignal -> does not hang, returns honest fallback cleanly
  {
    const ac = new AbortController();
    ac.abort();
    const t0 = performance.now();
    const res = await executeCentralZappAlgorithm(
      { userId: CHAOS_TAG, userRole: 'user', profile: 'instant', message: 'Hello', signal: ac.signal },
      undefined
    );
    const ms = performance.now() - t0;
    check('fault_inject', 'aborted_signal_exits_fast', res.isFallback && ms < 2000, `isFallback=${res.isFallback}, ms=${Math.round(ms)}`, ms);
  }

  // 10. 20-way concurrent SQLite WAL & RBAC isolation storm
  {
    const t0 = performance.now();
    const jobs = Array.from({ length: 20 }, (_, idx) => {
      const role: 'user' | 'admin' = idx % 2 === 0 ? 'user' : 'admin';
      const reqProfile = idx % 3 === 0 ? 'owner' : idx % 3 === 1 ? 'developer' : 'instant';
      return executeCentralZappAlgorithm(
        {
          userId: `${CHAOS_TAG}-c${idx}`,
          userRole: role,
          profile: reqProfile,
          message: `Concurrent stress query #${idx}: compute O(n log n) vs O(n^2) for n=10000`,
        },
        {
          singleInvoker: async () => {
            await new Promise((r) => setTimeout(r, 10 + (idx % 5) * 8));
            return { text: `Result for #${idx}`, provider: 'chaos-mock', model: 'm1' };
          },
          collectiveInvoker: async () => ({
            id: `col-${idx}`,
            finalAnswer: `Collective result for #${idx}`,
            providersUsed: ['chaos-mock'],
            totalEstimatedCostUsd: 0.001,
            sources: [],
          }),
        }
      ).then((r) => ({ idx, role, reqProfile, r }));
    });
    const out = await Promise.all(jobs);
    const ms = performance.now() - t0;
    const leaks = out.filter((o) => o.role === 'user' && (o.r.profileId === 'owner' || o.r.adminTrace !== undefined));
    const missingAdminTrace = out.filter((o) => o.role === 'admin' && !o.r.adminTrace);
    const allOk = out.length === 20 && leaks.length === 0 && missingAdminTrace.length === 0;
    check('concurrency', '20x_concurrent_wal_and_rbac_storm', allOk, `done=${out.length}/20, leaks=${leaks.length}, missingAdmin=${missingAdminTrace.length}`, ms);
  }
}

async function runLiveMultiTurnAndDomainChaos() {
  console.log('\n=== PART B: LIVE MULTI-TURN MEMORY & NEW-DOMAIN REASONING STRESS ===');
  const musa = db.prepare(`SELECT id FROM users WHERE email = 'cysigwebela@gmail.com' LIMIT 1`).get() as { id: string } | undefined;
  if (!musa) throw new Error('Musa admin user not found');

  const liveTurns: Array<{ name: string; msg: string; test: (a: string) => boolean }> = [
    // Multi-turn state & memory chain (completely fresh domain!)
    {
      name: 'memory_seed_codename',
      msg: 'Quick note for this session only: our upcoming South African fintech launch codename is "Kestrel-ZAR" and our target latency SLA is 420ms P95. Just confirm you got both.',
      test: (a) => /kestrel/i.test(a) && /420/.test(a),
    },
    {
      name: 'memory_update_constraint',
      msg: 'Actually tighten that SLA to 310ms P95, keep the codename the same. Confirm.',
      test: (a) => /310/.test(a) && /kestrel/i.test(a),
    },
    {
      name: 'sa_vat_math_trap',
      msg: 'SA VAT trap: A customer pays R1,150 INCLUDING 15% VAT. How much is the VAT amount and the ex-VAT revenue? Show the exact numbers.',
      test: (a) => /1,?000/.test(a) && /150/.test(a),
    },
    {
      name: 'broken_typescript_bug_hunt',
      msg: 'Find the subtle bug in this JS/TS code: `async function sumAll(ids: string[]) { let total = 0; ids.forEach(async id => { total += await fetchVal(id); }); return total; }`',
      test: (a) => /foreach/i.test(a) && /(promise\.all|for\s*\(|for\s+of|await)/i.test(a) && /0/.test(a),
    },
    {
      name: 'big_o_complexity_trap',
      msg: 'Time complexity check: if an outer loop runs n times and an inner loop doubles j (`j *= 2`) until n, what is the Big-O? What about if we concatenate strings inside a loop of length n using `s += x` in Python/Java?',
      test: (a) => /n\s*log\s*n|n\s*log\(?n\)?/i.test(a) && /n\^?2|n²|quadratic/i.test(a),
    },
    {
      name: 'cap_theorem_partition',
      msg: 'CAP theorem: during a network partition between Johannesburg and London DB nodes, why can you NOT keep both strict linearizability AND 100% write availability on both sides?',
      test: (a) => /partition|consistency|availability|split/i.test(a) && /reject|block|stale|diverg|conflict/i.test(a),
    },
    {
      name: 'hmac_vs_ecdsa',
      msg: 'When should we use HMAC-SHA256 vs Ed25519/ECDSA signatures for webhook verification? Give the core architectural distinction in 2-3 sentences.',
      test: (a) => /symmetric|shared secret/i.test(a) && /asymmetric|public|private/i.test(a),
    },
    {
      name: 'memory_recall_both_after_distractors',
      msg: 'Now recall the codename and UPDATED P95 latency SLA I gave you at the start of this chat, and tell me one sentence on why it matters for Kestrel-ZAR.',
      test: (a) => /kestrel/i.test(a) && /310/.test(a),
    },
  ];

  for (const t of liveTurns) {
    const t0 = performance.now();
    const res = await handleOwnerChatMessage({ ownerUserId: musa.id, message: t.msg });
    const ms = performance.now() - t0;
    const ans = res.assistantMessage.content;
    const ok = !res.assistantMessage.isFallback && t.test(ans);
    check(
      'live_chaos',
      t.name,
      ok,
      `prov=${res.assistantMessage.providerUsed}/${res.assistantMessage.modelUsed} | ${ans.replace(/\s+/g, ' ').slice(0, 80)}`,
      ms
    );
    if (!res.assistantMessage.isFallback) {
      recordCalibrationOutcome({
        providerId: res.assistantMessage.providerUsed,
        taskType: t.name.startsWith('memory') ? 'friendly' : t.name.includes('bug') || t.name.includes('hmac') ? 'technical' : 'reasoning',
        evidenceType: 'verified_test',
        predictedProbability: 0.8,
        actualOutcome: ok ? 1 : 0,
        sourceRef: 'simulation:algo-chaos-2026-12-29',
        notes: `${t.name} (${Math.round(ms)}ms)`,
        recordedBy: 'external-chaos-sim',
      });
    }
    await new Promise((r) => setTimeout(r, 1400));
  }
}

async function cleanup() {
  db.prepare(`DELETE FROM zapp_decision_logs WHERE user_id LIKE ?`).run(`${CHAOS_TAG}%`);
  db.prepare(`DELETE FROM zapp_latency_events WHERE provider_id = 'chaos-mock'`).run();
}

async function main() {
  try {
    await runDeterministicChaos();
    await runLiveMultiTurnAndDomainChaos();
  } finally {
    await cleanup();
  }

  const passed = results.filter((r) => r.pass).length;
  const failed = results.filter((r) => !r.pass);
  const lat = computeLatencyMetrics({ limit: 300 });
  console.log('\n=== ALGORITHM CHAOS SUMMARY ===');
  console.log(JSON.stringify({
    totalChecks: results.length,
    passed,
    failedCount: failed.length,
    passRate: Number((passed / results.length).toFixed(4)),
    failures: failed,
    liveTelemetrySnapshot: {
      totalAttempts: lat.totalAttempts,
      successCount: lat.successCount,
      errorCount: lat.errorCount,
      timeoutCount: lat.timeoutCount,
      fallbackCount: lat.fallbackCount,
      providerP50Ms: lat.providerLatency.p50Ms,
      providerP95Ms: lat.providerLatency.p95Ms,
    },
  }, null, 2));
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('CHAOS_FATAL:', err);
    process.exit(1);
  });
