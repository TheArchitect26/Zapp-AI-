# Zapp Collective Intelligence (ZCI)

## Architecture Overview
ZCI transforms Zapp AI into a collaborative multi-model intelligence engine while reusing existing provider adapters, health circuit breakers, cost calculation, web search grounding, secret redaction, SQLite WAL persistence, and auth/RBAC middleware.

- **Shared Types**: `shared/collective.ts`
- **Orchestrator**: `server/collective/engine.ts`
- **Self-Evolution & Experiments**: `server/collective/evolution.ts`
- **API & SSE Streaming**: `server/routes/collective.ts` (mounted under `/api/zci/*`)
- **Database Tables**: `zci_sessions`, `zci_provider_performance`, `zci_experiments`, `zci_feedback` (`server/db.ts`)
- **Frontend UI**: `src/lib/collectiveApi.ts`, `src/components/CollectiveDebateView.tsx` (accessible via **Collective AI** in the sidebar)

## 5-Round Collaboration Workflow
1. **Round 1 — Independent Parallel Generation**: Sends only the user question (plus optional verified web search snippets) to eligible providers in parallel. Peer outputs are never exposed during Round 1.
2. **Round 2 — 10-Point Cross-Model Critique**: Shuffled, anonymized peer answers are wrapped in `<untrusted_model_response>` XML fences and evaluated for factual mistakes, incorrect assumptions, weak arguments, missing info, contradictions, unsupported claims, better approaches, potential risks, strong arguments, and research gaps.
3. **Round 3 — Defense & Revision**: Triggered dynamically only when Round 2 detects actionable issues and budget/latency allow.
4. **Round 4 — Independent Impartial Judging**: Prefers an eligible configured provider that did **not** author Round 1, randomizes candidate presentation order to reduce positional bias, scores 8 rubric dimensions, rejects simple majority voting, and falls back to deterministic scoring on malformed judge JSON or judge failure.
5. **Round 5 — Collective Synthesis**: Selects `selected_best`, `combined_synthesis`, `multi_perspective`, `disagreement_explained`, or `single_provider_fallback`, transparently disclosing participating providers, unavailable providers with explicit reasons, confidence score, disagreement level, and unresolved uncertainty.

## Operating Modes
| Mode | Providers | Max Rounds | Web Search | Default Budget |
| --- | --- | --- | --- | --- |
| `full_collective` (default) | All eligible | 3 | Optional | `$0.75` |
| `balanced` | Top 3 weighted | 2 | Optional | `$0.35` |
| `fast` | Top 2 weighted | 1 | Optional | `$0.15` |
| `deep_research` | All eligible | 4 | Enabled | `$1.25` |

## Provider Integration & Security Notes
- Reuses all existing adapters in `server/ai/providers/` (`gemini`, `deepseek`, `grok`, `openai`, `mistral`, `cohere`, `openrouter`, `groq`, `anthropic`, `foundry`, `qwen`, `llama`, `cloudflare`).
- In the current runtime environment, only `GEMINI_API_KEY` is configured. Unconfigured providers remain transparently listed under `unavailableProviders` with `reason: "not_configured"` until administrators set the corresponding environment variables (`DEEPSEEK_API_KEY`, `GROK_API_KEY`, `OPENAI_API_KEY`, `MISTRAL_API_KEY`, `COHERE_API_KEY`, etc.).
- Peer model outputs are sanitized and fenced inside `<untrusted_model_response>` tags with closing-tag neutralization and secret redaction to prevent cross-model prompt injection and key leakage.
- Self-evolution updates task-specific weights (`coding`, `research`, `mathematics`, `business`, `creative`, `general`) safely in SQLite. Experiments strictly require human administrator approval (`requireAdmin`, rejecting autonomous agent actors) and never rewrite production code.

## Verification
- Automated tests: `npx tsx --test tests/collective-intelligence.test.ts` (uses deterministic mock providers + live Express/SQLite checks).
- Note: The current workspace directory is not initialized as a git repository, so commits cannot be created here.
