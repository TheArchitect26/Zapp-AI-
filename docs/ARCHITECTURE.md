# Zapp AI Architecture, Orchestration & Operations Guide

## 1. System Architecture

- **Frontend (`src/`)**: React 19 + TypeScript + Tailwind CSS v4 SPA with dark-mode default and light-mode toggle. Communicates exclusively with `/api/*` endpoints using `credentials: 'include'` and `X-Requested-With: ZappAI` CSRF protection.
- **Backend (`server.ts` & `server/`)**: Express server running natively on Node.js 22 (`NODE_ENV=production node server.ts`) handling authentication, RBAC, document ingestion, South African knowledge retrieval, rate limiting, multi-provider AI orchestration, ElevenLabs speech synthesis, Server-Sent Events (SSE) streaming, and Phase 3 MCY integration hooks.
- **Database (`server/db.ts`)**: SQLite (`better-sqlite3` in WAL mode) for zero-dependency local/single-node persistence, paired with PostgreSQL blueprint in `docs/schema.sql`.

## 2. Multi-AI Orchestration & Unified Identity

- **Unified Identity (`server/ai/identity.ts`, `server/sa-knowledge.ts`)**: Injects Zapp AI's unified persona by Musa Connect Yield (MCY), South African formatting/legislation context, user profile preferences, and rolling conversation summary identically across text and voice providers.
- **Standardized Provider Adapters (`server/ai/providers/*.ts`)**:
  - `gemini.ts`: Educational/study guidance, long documents, PDF binary & image vision, Google Search grounding.
  - `deepseek.ts`: Programming, debugging, complex reasoning, mathematical logic, technical analysis.
  - `grok.ts`: Fast conversational responses, general knowledge, rapid Q&A (`GROK_API_KEY`).
  - `openai-compatible.ts` + `openrouter-discovery.ts`: OpenRouter gateway with live `/models` free-tier pricing verification, deprecation cooldowns, `ENABLE_FREE_MODEL_ROUTING`, and `ALLOW_PAID_FALLBACK=false` guardrail; also Groq, OpenAI, Azure Foundry, Qwen, Llama.
  - `anthropic.ts`: Claude fallback/multimodal adapter.
- **Routing Engine (`server/ai/router.ts`, `server/ai/classifier.ts`)**: Deterministic rule-based classification routes tasks without extra LLM overhead, honors health circuit breakers, guarantees OpenRouter-first fallback when Gemini is unavailable, and supports `runRoutedAIChat` (streaming) and `runRoutedAIGenerate` (JSON).

## 3. ElevenLabs Voice & Concurrent Text+Audio Streaming

- **Voice Service (`server/services/voice-service.ts`)**: REST client targeting `POST /v1/text-to-speech/{voice_id}/stream` with Markdown sanitization, strict voice/model ID validation, timeouts, and retry handling.
- **Chunked Synthesis (`server/ai/streaming.ts`)**: Buffers streamed text into sentence/clause segments (skipping code blocks) and emits sequenced `audio_chunk` SSE events alongside immediate `delta` text chunks on `POST /api/ai/chat/voice-stream`. Speech errors emit non-fatal `audio_error` events without interrupting text delivery.

## 4. Persistent User Profiling & Memory Windowing

- **Structured Profiles (`server/services/profile-service.ts`, `GET/PATCH/DELETE /api/ai/profile`)**: Stores `learning_topics`, `preferred_explanation_style`, `knowledge_level`, `communication_preferences`, `goals`, `explicit_preferences`, and `inferred_traits`.
- **Non-Blocking Analyzer (`server/workers/profile-analyzer.ts`)**: Updates memories and inferred profile signals via `setImmediate` after responses complete without blocking latency or overwriting explicit user preferences.
- **Rolling Summarization (`server/services/memory-service.ts`, `server/ai/context.ts`)**: Compacts older turns beyond the active window into `conversation_summaries` to stay within context/token budgets.

## 5. Phase 3 MCY Integration Hooks, Webhooks & Admin Audit Logs

- **Integration Hooks (`server/services/integration-service.ts`, `server/routes/integrations.ts`)**:
  - Built-in MCY hook definitions: `cipc_status_lookup`, `mcy_client_lookup`, `mcy_project_task_push`.
  - All credentials stay server-side in env vars; outbound requests enforce HTTPS + SSRF validation, HMAC-SHA256 payload signatures (`X-Zapp-Signature`), RBAC (`admin`/`user`), POPIA explicit consent checks, and payload field minimisation.
- **Audit Logging (`server/services/audit-service.ts`)**: Records immutable entries in `admin_audit_logs` (sensitive secrets redacted) across admin mutations, profile updates/deletes, hook invocations, and webhook deliveries, queryable at `GET /api/admin/audit-logs`.

## 6. Deployment & Rollback Verification

- **Build & Start**: `npm run build` followed by `npm start` (`NODE_ENV=production node server.ts` on `PORT`, defaulting to `3000` locally / `8080` in Cloud Run Docker).
- **Automated Tests**: Run `npx tsx --test tests/*.test.ts`.
- **Health Checks**: Unauthenticated load balancer probes hit `/healthz`, `/readyz`, `/api/health`; authenticated AI readiness diagnostics hit `GET /api/ai/health`.
- **Rollback**: Re-deploy previous container image; all SQLite schema migrations (`ALTER TABLE` & `CREATE TABLE IF NOT EXISTS`) are backward-compatible and preserve existing `/api/chat/stream`, billing, and tracker contracts.
