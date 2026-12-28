# Zapp Technical Knowledge & Intelligence Network

This document describes the architecture, source connectors, epistemic guardrails, local compute probes, reproducible testing protocol, and honest environment limitations for the **Zapp Technical Knowledge & Intelligence Network (ZKN)** integrated into the single **Central Zapp Algorithm (`zapp-central-v1`)** and the private **MCY Owner Command Centre**.

## 1. Phase 1 Audit Summary (Actual Container Capabilities)

- **Single Central Algorithm Reuse**: ZKN supplies grounded, read-only technical knowledge into the existing `executeCentralZappAlgorithm()` pipeline (`/server/intelligence/central-algorithm.ts`) and links candidate experiments into the existing `self-improvement.ts` proposal approval workflow (`/server/services/self-improvement.ts`). No duplicate algorithm or parallel learning loop was created.
- **Database Reuse**: Persisted in the existing SQLite database (`/server/db.ts`) using WAL mode and `withSqliteBusyRetry()` via 6 idempotent tables:
  - `zkn_sources` — registry of all 16 connectors, schedule intervals, cursors, health, and API terms.
  - `zkn_documents` — normalized technical records with SHA-256 content hashes, trust scores, licence classes, reuse policies, keywords, 128-bucket sparse vectors, and freshness state.
  - `zkn_evidence_ledger` — 6-class epistemic ledger with automatic contradiction linking and history-preserving revisits.
  - `zkn_experiments` — baseline-vs-candidate reproducible evaluation dossiers linked to `improvement_proposals`.
  - `zkn_sync_logs` — immutable audit trail of every connector sync attempt.
  - `zkn_query_cache` — 5-minute TTL cache for retrieval plans and hybrid search results.
- **Security Reuse**: Reuses `safeFetchHttps()`, `redactSecretsInText()`, `sanitizeUntrustedText()`, `wrapUntrustedToolOutput()`, and `stripHtmlToText()` from `/server/tools/security.ts`.
- **Python Scientific Runtime Probe (Honest Report)**:
  - `python3` is installed (`3.11.2`).
  - **All 8 optional scientific Python libraries** (`sympy`, `numpy`, `scipy`, `pandas`, `scikit-learn`, `torch`, `tensorflow`, `jax`) are **not installed** in this container.
  - `probeScientificTools()` reports `installed: false` honestly. For math/ML checks where a numeric fallback exists (descriptive stats, linear regression, quadratic solver, Brier score, held-out ML leakage/overfitting check), `runMathematicalVerification()` explicitly labels `engine: 'builtin_fallback'` and warns that the requested Python package is missing. For direct Python code requiring an uninstalled package, it returns `engine: 'unavailable'` without fabricating execution.
- **Configured API Keys (Honest Report)**:
  - Only `GEMINI_API_KEY` is currently configured.
  - Optional connector keys (`GITHUB_TOKEN`, `NVD_API_KEY`, `SEMANTIC_SCHOLAR_API_KEY`, `OPENALEX_EMAIL`, `HF_TOKEN`, `STACKEXCHANGE_KEY`) are unset. 15 of 16 connectors use public unauthenticated endpoints (with rate limits). `github_graphql` explicitly requires `GITHUB_TOKEN` and returns `status: 'auth_missing'` when unset.

## 2. Knowledge Domains (9)

1. `software_engineering`
2. `mathematics_stats`
3. `ml_neural_networks`
4. `ai_agents_orchestration`
5. `data_scientific_computing`
6. `oss_dependencies`
7. `latest_tech_ai`
8. `cybersecurity_threats`
9. `academic_research`

## 3. Source Connectors (16)

| ID | Endpoint | Auth Env | Required | Default Licence | Base Trust |
| --- | --- | --- | --- | --- | --- |
| `github_rest` | `api.github.com/search/repositories` | `GITHUB_TOKEN` | No | `github-api-terms` | 62 |
| `github_graphql` | `api.github.com/graphql` | `GITHUB_TOKEN` | **Yes** | `github-api-terms` | 66 |
| `github_docs` | `api.github.com/repos/github/docs/contents/content` | `GITHUB_TOKEN` | No | `CC-BY-4.0` | 86 |
| `github_advisories` | `api.github.com/advisories` | `GITHUB_TOKEN` | No | `github-api-terms` | 90 |
| `stack_exchange` | `api.stackexchange.com/2.3/search/advanced` | `STACKEXCHANGE_KEY` | No | `CC-BY-SA-4.0` | 48 |
| `hf_hub` | `huggingface.co/api/models` | `HF_TOKEN` | No | `APACHE-2.0` | 68 |
| `hf_papers` | `huggingface.co/api/daily_papers` | `HF_TOKEN` | No | `open-access` | 72 |
| `arxiv` | `export.arxiv.org/api/query` | None | No | `arxiv-non-exclusive` | 74 |
| `openalex` | `api.openalex.org/works` | `OPENALEX_EMAIL` | No | `CC0-1.0` | 84 |
| `semantic_scholar` | `api.semanticscholar.org/graph/v1/paper/search` | `SEMANTIC_SCHOLAR_API_KEY` | No | `semantic-scholar-api-terms` | 82 |
| `crossref` | `api.crossref.org/works` | `OPENALEX_EMAIL` | No | `crossref-tdm` | 88 |
| `osv_dev` | `api.osv.dev/v1/query` | None | No | `CC-BY-4.0` | 93 |
| `nvd` | `services.nvd.nist.gov/rest/json/cves/2.0` | `NVD_API_KEY` | No | `us-gov-work` | 95 |
| `cisa_kev` | `cisa.gov/.../known_exploited_vulnerabilities.json` | None | No | `us-gov-work` | 97 |
| `first_epss` | `api.first.org/data/v1/epss` | None | No | `CC-BY-4.0` | 91 |
| `official_rss` | Allowlisted Node.js, GitHub Blog, CISA, arXiv RSS | None | No | `official-docs-terms` | 80 |

Every external response is treated as untrusted input: HTTPS-only SSRF validation (`safeFetchHttps`), secret redaction, prompt-injection tag escaping, HTML stripping, URL + SHA-256 deduplication, retry with exponential backoff on HTTP 429/5xx, sliding-window rate limits, pagination cursor persistence, and full `zkn_sync_logs` audit logging.

## 4. Core Intelligence Engines

- **Knowledge Freshness Engine (`/server/knowledge/freshness.ts`)**: Per-domain thresholds (e.g., `cybersecurity_threats` aging at 3d / stale at 14d; `oss_dependencies` & `latest_tech_ai` aging at 14d / stale at 45d; `mathematics_stats` aging at 365d / stale at 1095d), superseding link support, and explicit stale warnings propagated to Zapp's prompts and MCY UI.
- **Licensing & Provenance Registry (`/server/knowledge/licensing.ts`)**: Classifies `open_source`, `public_domain`, `creative_commons`, `open_access`, `commercial_docs`, `restricted_copyright`, `api_terms_restricted`, and `unknown`. Enforces `full_index`, `metadata_and_excerpt`, `link_and_cite_only`, or `block` before writing to SQLite, preserving mandatory attribution strings.
- **Hybrid Search & Retrieval Orchestrator (`/server/knowledge/hybrid-search.ts`, `/server/knowledge/index.ts`)**: Combines keyword overlap with deterministic 128-bucket L2-normalized sparse TF vectors (cosine similarity), trust score weighting, freshness adjustment, community-source penalties, and a 5-minute SQLite query cache.
- **Evidence-Based Learning Engine (`/server/knowledge/evidence-engine.ts`)**: Supports all 6 classes (`raw_info`, `ai_hypothesis`, `unverified_suggestion`, `independently_verified`, `confirmed_test`, `rejected_disproven`).
  - User corrections are preserved as `unverified_suggestion` with context and never automatically override verified facts.
  - AI-model consensus alone is strictly blocked from promotion to `independently_verified` or `confirmed_test`.
  - Divergent claims on the same `topic_key` trigger automatic contradiction flagging without deleting prior history.
- **Reproducible Testing & Mathematical Validation (`/server/knowledge/reproducible-testing.ts`, `/server/knowledge/compute-tools.ts`)**:
  - Records environment snapshot (`nodeVersion`, `pythonVersion`, installed scientific tools, `package.json` deps, seed, commands, diffs, research refs).
  - Computes baseline-vs-candidate `metricDeltas`, optional math/ML held-out leakage checks, and optional multi-API independent critique via `challengeProposalWithModels()`.
  - Strict verdict rules: `demonstrably_better` only when unit/integration/regression/security checks pass, math verification does not fail, and at least one candidate metric strictly improves with zero regressions.
  - Links directly to `improvement_proposals` and enforces human-only admin approval (`actorAgentId` blocked and logged as a critical security event).

## 5. Access Control & Public Separation

- Every `/api/owner/knowledge/*` endpoint requires `requireAuth` + `requireAdmin`.
- The **Knowledge Network** tab exists only inside the admin-only `OwnerCommandCentre`.
- Inside `executeCentralZappAlgorithm()`, `knowledgeSummary` is attached exclusively to `adminTrace` (strictly omitted for ordinary users).
- External knowledge never silently modifies production code or routing logic.
