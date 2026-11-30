# Zapp AI — Independent AI Assistant Platform

**Developed and owned by Musa Connect Yield (MCY), South Africa.**

Zapp AI is a full-stack, provider-agnostic AI conversation workspace designed for speed, reliability, document intelligence, live web research, and South African context priority across English, isiZulu, isiXhosa, Afrikaans, Sesotho, and Setswana.

## Core Features Implemented

- **Provider-Agnostic AI Engine (`server/ai-engine.ts`)**:
  - Supports **Google Gemini** (`@google/genai` with streaming, thinking levels, multimodal PDF/Image reading, and Google Search grounding).
  - Pre-wired server-side adapters for **OpenAI**, **Anthropic Claude**, **DeepSeek**, **Alibaba Qwen**, and **Meta Llama** compatible endpoints.
  - Exponential backoff retry, rate-limit quota enforcement, and automatic primary-to-fallback model routing.
- **Zapp Model Presets**:
  - `Zapp Fast`, `Zapp Reason`, `Zapp Research`, and `Zapp Vision` — configurable routing presets managed in the Admin Workspace.
- **South African Intelligence Layer (`server/sa-knowledge.ts`)**:
  - Keyword-scored reference retrieval covering CIPC, SARS/VAT, National Treasury CSD & eTenders, PPPFA, B-BBEE, BCEA/LRA/CCMA, POPIA, SAQA/NQF, SMME funding (SEFA/NYDA/IDC), and South African geography/languages.
- **Projects, Tools, Memory & Document Intelligence**:
  - Isolated **Projects** with custom instructions and attached project documents.
  - 7 unified **AI Tools** (AI Writer, Research Assistant, Document Analyst, Business Plan Builder, CV Builder, Data Analyst, Coding Assistant).
  - **Document Uploads** (`.pdf`, `.docx`, `.txt`, `.csv`, `.md`, `.json`, `.png`, `.jpg`, `.webp`) with server-side DOCX/CSV/TXT parsing and native Gemini PDF/image analysis.
  - **User Memory**: Opt-in memory review, addition, and deletion.
- **Authentication & Admin Workspace**:
  - Password hashing (`bcryptjs`), HTTP-only session cookies, CSRF header verification, user data isolation, and first-run Administrator claim.
  - Role-protected Admin Workspace for provider status, routing configuration, user management, tier rate limits, feature toggles, and token/cost/error logs.

## Local Installation & Running

1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy `.env.example` to `.env` and set your server-side secrets:
   ```bash
   cp .env.example .env
   ```
   - Required for default Gemini routing: `GEMINI_API_KEY`
   - Optional for multi-provider routing: `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `DEEPSEEK_API_KEY`, `QWEN_API_KEY`, `LLAMA_API_KEY`
   - Optional security settings: `SESSION_SECRET`, `ADMIN_BOOTSTRAP_PASSCODE`
3. Start development server on port 3000:
   ```bash
   npm run dev
   ```
4. Build and run production server:
   ```bash
   npm run build
   npm start
   ```

## Deployment

- **Container / Cloud Run / VPS**: Run `npm run build` followed by `npm start` (`NODE_ENV=production node server.ts`) listening on port `3000`. Persist `/app/applet/data` on a mounted volume or migrate the database adapter to PostgreSQL/Supabase using `docs/schema.sql`.
- **Scaling to Supabase / PostgreSQL**: See `docs/ARCHITECTURE.md` and `docs/schema.sql` for the Row Level Security (RLS) PostgreSQL schema.
