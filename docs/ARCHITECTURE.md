# Zapp AI Architecture & Roadmap

## 1. System Architecture

- **Frontend (`src/`)**: React 19 + TypeScript + Tailwind CSS v4 SPA with dark-mode default and light-mode toggle. Communicates exclusively with `/api/*` endpoints using `credentials: 'include'` and `X-Requested-With: ZappAI` CSRF protection.
- **Backend (`server.ts` & `server/`)**: Express server handling authentication, RBAC, document ingestion, South African knowledge retrieval, rate limiting, and Server-Sent Events (SSE) AI streaming.
- **Database (`server/db.ts`)**: SQLite (`better-sqlite3` in WAL mode) for zero-dependency local/single-node persistence, paired with a PostgreSQL + Supabase RLS migration blueprint in `docs/schema.sql`.
- **AI Orchestration (`server/ai-engine.ts`)**:
  - Abstracted routing presets (`zapp-fast`, `zapp-reason`, `zapp-research`, `zapp-vision`) decoupled from underlying model providers.
  - All provider keys live strictly in `process.env` on the backend.

## 2. Security Boundaries

- **Secret Isolation**: API keys are never bundled or returned to the client. Admin endpoints expose only boolean `configured` status.
- **User Isolation**: Every query for conversations, messages, projects, documents, and memories filters strictly by `user_id = req.user.id`.
- **Upload Safety**: File uploads enforce MIME/extension allowlists, configurable byte limits, and `path.resolve` directory confinement.
- **Admin RBAC**: Administrative routes verify `user.role === 'admin'` on the server before returning telemetry or modifying routing/user records.

## 3. Development Roadmap

- **Stage 1 (Completed)**: Working Express + Vite full-stack app, SQLite relational persistence, authentication, multi-provider AI routing, Gemini streaming + Search grounding, Projects, 7 AI Tools, Document intelligence, SA knowledge layer, and Admin workspace.
- **Stage 2 (Next)**: Connect PostgreSQL/Supabase (`docs/schema.sql`) and object storage (S3 / Supabase Storage) for horizontal multi-instance scaling, plus server-side pgvector embeddings for large SA legal/tender corpora.
- **Stage 3**: Live South African tender & CIPC/SARS official feed connectors, SMTP email delivery for password resets, server-side audio transcription (`gemini-3.5-transcribe`), and Paystack/Ozow billing integration for Zapp Plus and Zapp Business.
