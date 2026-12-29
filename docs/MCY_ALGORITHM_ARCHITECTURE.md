# MCY Algorithm — Unified Jarvis Intelligence & Primary Partners Architecture

**MCY Algorithm** is Musa's private, unified personal intelligence ecosystem (founder of MCY — Musa Connect Yield). It maintains **ONE Central MCY Algorithm** (`CENTRAL_ALGORITHM_ID = 'zapp-central-v1'`) and strictly separates the private owner intelligence system from ordinary public Zapp AI users.

## Core Architecture

```
MUSA → MCY ALGORITHM (Single Central Brain: zapp-central-v1)
     ├── Primary Intelligence & Engineering Partners:
     │     • Google Gemini (dynamic non-deprecated discovery via v1beta/models)
     │     • OpenRouter (dynamic value-weighted quality / context / speed / cost discovery)
     ├── Additional Providers:
     │     • OpenAI, DeepSeek, Grok, Mistral
     │     • Cohere (analysis, retrieval, embeddings, reranking, reasoning)
     │     • Cloudflare AI
     │     • Cerebral AI (additional provider — legacy tools retained, no longer exclusive architect)
     └── 7-Stage Collective Intelligence & Continuous Evolution Lifecycle
```

## 7-Stage Collective Intelligence Flow

`server/collective/engine.ts` executes adaptive-depth multi-AI reasoning (preserving `ZciSessionResult` telemetry):
1. **Round 1 — Independent Reasoning**: Parallel responses from Gemini, OpenRouter-selected models, and eligible additional providers.
2. **Round 2 — Cross-Model Communication**: Anonymized sharing fenced inside `<untrusted_model_response>` tags.
3. **Round 3 — Structured Debate & Challenge**: 10-point peer critique challenging errors, assumptions, and missing evidence.
4. **Round 4 — Defense & Revision**: Models revise genuine errors and defend evidence-backed arguments.
5. **Round 5 — Independent Judge Evaluation**: Impartial 8-dimension Collective Judge scoring with randomized order. **Majority opinion never equals truth.**
6. **Round 6 — MCY Algorithm Final Synthesis**: Best-supported answer wins; unresolved disagreements are stated explicitly.
7. **Round 7 — Unified Jarvis Communication to Musa**: One coherent voice through MCY Algorithm.

## Continuous Self-Improvement Lifecycle

`OBSERVE → AUDIT → RESEARCH → DESIGN → CODE → TEST → COMPARE → APPROVE → DEPLOY → MONITOR → LEARN`

- Gemini and OpenRouter jointly investigate authorized source code (reusing redacted, read-only `server/cerebral/code-intelligence.ts`), challenge each other's findings, and synthesize proposals through `server/intelligence/partners.ts`.
- No AI provider can approve its own production changes (`403` + audit log + security event). All sensitive changes require explicit human approval from Musa, isolated sandbox testing, snapshots, and rollback support.

## Cerebral AI Role Update

Cerebral AI is **no longer the exclusive or dedicated algorithm architect**. Its existing code, routes (`/api/owner/cerebral/*`), database tables, memory, predictions, and safety gates remain intact so it continues to serve as an additional intelligence provider.

## Owner-Only API Endpoints (`requireAuth` + `requireAdmin`)

- `GET /api/owner/partners/status` — ecosystem roles, primary partners, additional providers, dynamic model picks, lifecycle stages
- `POST /api/owner/partners/collaborate` — Gemini ↔ OpenRouter independent investigation, cross-challenge & MCY synthesis
- `POST /api/owner/partners/audit` — joint architecture & security audit
- `GET /api/owner/partners/code/read?partner=gemini|openrouter&path=...` — audited, redacted, read-only source inspection
- `POST /api/owner/partners/proposals/:id/review` — advisory dual-partner review of a queued proposal (never self-approves)
- `GET / POST /api/owner/models/discover`, `GET /api/owner/collective/sessions`, `POST /api/owner/collective/run`, and legacy `/api/owner/cerebral/*`

## Server-Side Environment Variables

- `GEMINI_API_KEY` — Primary Partner (Google Gemini)
- `OPENROUTER_API_KEY` — Primary Partner (OpenRouter)
- Optional additional providers: `OPENAI_API_KEY`, `DEEPSEEK_API_KEY`, `XAI_API_KEY`, `MISTRAL_API_KEY`, `COHERE_API_KEY`, `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`, `CEREBRAL_API_KEY`
