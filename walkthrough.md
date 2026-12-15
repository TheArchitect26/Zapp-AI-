# Security Summary

**Reviewed Files**: 96
**Issues Resolved**: 45

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Signing Secret Stored in Database & Admin Overview | `server/auth.ts`, `server.ts` | 30, 1057 | When `SESSION_SECRET` was unset, an `internal_session_secret` value was generated and stored in the `system_settings` table, and `/api/admin/overview` returned all `system_settings` rows verbatim. | High | Fixed | Replaced persisted database secret generation with an in-memory per-process random fallback (`EPHEMERAL_SESSION_SECRET`), purged the stored key from `data/zapp.db`, and restricted `/api/admin/overview` settings output to `ALLOWED_SETTING_KEYS`. |
| Browser Session Storage Persistence | `src/lib/api.ts` | 19 | Custom session bearer tokens were written to `window.sessionStorage`, exposing the token to any script running in the page context. | Medium | Fixed | Removed all `window.sessionStorage` reads and writes so bearer tokens stay strictly in JavaScript memory while cross-request persistence uses `HttpOnly` cookies. |
| File Upload Extension Allowlist Bypass | `server/documents.ts` | 65 | Upload validation used `&&` between extension and MIME checks, allowing disallowed extensions like `.html` to pass when paired with a `text/plain` content type. | High | Fixed | Enforced `ALLOWED_EXTENSIONS.has(ext)` unconditionally and rejected any non-generic declared MIME type outside `ALLOWED_MIME_TYPES`. |
| Active Sessions Surviving Password Reset, Password Change, or Suspension | `server.ts` | 300, 372, 1119 | Changing a password, completing a password reset, or suspending a user account left existing rows in the `sessions` table intact. | High | Fixed | Revoked all existing user sessions (`DELETE FROM sessions WHERE user_id = ?`) on password reset completion, account suspension, and password change (issuing a fresh rotated session for the active user on password change). |
| Cross-User Project & Unvalidated Tool/Preset References | `server.ts` | 527, 822 | `POST /api/conversations` and `POST /api/chat/stream` silently dropped unowned `projectId` values instead of blocking them, and accepted unvalidated `toolId`/`preset` inputs; `PATCH /api/conversations/:id` also accepted unvalidated `preset` values. | Medium | Fixed | Rejected unowned `projectId` references with HTTP `403`, validated `preset` against `ALLOWED_PRESETS`, and validated `toolId` against `ZAPP_TOOLS` with HTTP `400`. |
| Unvalidated Admin Model Routing Inputs | `server.ts` | 1197 | `PATCH /api/admin/routing/:presetId` passed unvalidated provider IDs, model names, and `thinking_level` values straight to SQLite, triggering foreign-key `500` errors or invalid states. | Low | Fixed | Validated primary and fallback provider IDs against `ai_providers`, required non-empty bounded model strings, and enforced `LOW`/`MEDIUM`/`HIGH` thinking levels with HTTP `400`. |
| Outbound Redirects & Citation Link Scheme Validation | `server/ai-engine.ts`, `src/components/ChatWorkspace.tsx` | 338, 414, 947 | Outbound `fetch()` calls to OpenAI-compatible and Anthropic providers followed HTTP redirects, and grounding citation links did not verify `http:`/`https:` schemes before rendering clickable anchors. | Medium | Fixed | Set `redirect: 'error'` on outbound provider `fetch()` calls and restricted grounding citation URLs to `http:` and `https:` in both backend extraction and UI link rendering. |
| Security Headers, Auth 500 Masking & Rate-Limit Pruning | `server.ts` | 53, 74, 191 | Responses lacked `X-Content-Type-Options`, `Referrer-Policy`, and `Cache-Control: no-store` on auth/admin routes; `/api/auth/register` and `/api/auth/login` catches returned raw internal error messages; expired `rateBuckets` entries were never pruned. | Low | Fixed | Added security headers middleware, disabled `x-powered-by`, pruned expired `rateBuckets` entries, and returned sanitized generic messages on internal auth errors while logging details safely server-side. |
| Cross-User Project Update Reference | `server.ts` | 587 | `PATCH /api/conversations/:id` accepted a `project_id` value without verifying that the referenced project belonged to the authenticated user. | Medium | Fixed | Added a server-side ownership query (`SELECT id FROM projects WHERE id = ? AND user_id = ?`) and returned `403` on unauthorized references. |
| External Provider URL Validation | `server/ai-engine.ts`, `server.ts` | 51, 1158 | Custom AI provider `base_url` values were not restricted to HTTPS or blocked from targeting local/internal network addresses. | High | Fixed | Enforced `validateExternalProviderUrl()` (`https:` only, blocking loopback, `.local`, private RFC 1918, and cloud metadata IPs) on provider updates and prior to outbound requests. |
| Burst Rate Limiting & Upstream Key Redaction | `server.ts`, `server/ai-engine.ts` | 308, 72 | Password reset, upload, and chat stream routes lacked per-IP/per-user burst throttling, and upstream provider errors could expose key-shaped strings. | Medium | Fixed | Added `checkRateLimit` windows across auth, reset, upload, and chat routes and sanitized upstream errors with `sanitizeErrorMessage()` to redact `AIza...` / `sk-...` patterns. |
| Firestore Sync Permission Error on Cloud Memories & Messages | `src/lib/cloudSync.ts`, `firestore.rules` | 152, 248 | `syncMessageToCloud` and `syncMemoryToCloud` called `setDoc()` on existing document IDs, turning into Firestore `update` writes blocked by `allow update: if false;`. | High | Fixed | Checked document existence before writing immutable messages, switched changed memory syncs to `updateDoc()`, and enabled owner-scoped `category`/`content` updates in `firestore.rules` (linted & deployed). |
| Payment Renewal Replay & Zero-Amount Underpayment Bypass | `server/billing/payments.ts` | 459, 512, 526 | Repeated `subscription_renewed` webhooks generated a timestamped reference each time (allowing duplicate monthly credits), explicit `"0.00"` amounts skipped underpayment rejection, and Yoco `payload.amount` + raw PayFast form order were unhandled. | High | Fixed | Enforced deterministic `renewalEventKey` deduplication, blocked explicit zero/underpaid amounts via `amountProvided`, added Yoco `payload.amount` parsing, and verified PayFast raw form-urlencoded parameter order. |
| Untrusted Host Header in Reset & Checkout Links | `server.ts` | 170, 504, 1051 | When `APP_URL` was unset, password reset emails and payment gateway callback URLs interpolated unvalidated `req.get('host')` headers. | Medium | Fixed | Added `resolveSafeOriginUrl()` to validate `APP_URL`, strip comma-joined proxy host lists, enforce hostname/port format, and fall back cleanly. |
| Production Port Binding, Eager Vite Import & Static Cache Control | `server.ts` | 7, 2203 | Production startup ignored `process.env.PORT`, eagerly imported `vite` in production, lacked `index.html` existence checks, and buffered SSE streams behind reverse proxies. | High | Fixed | Read `Number(process.env.PORT) || 3000`, lazy-imported `vite` only in dev, added `X-Accel-Buffering: no` to SSE streaming, added HSTS + `Permissions-Policy` + cache headers, and verified `NODE_ENV=production node server.ts` boot. |
| Hydrate Memory Validation & Metadata Integrity | `server.ts` | 1796 | `/api/workspace/hydrate` skipped the 3-character minimum length check on memories and accepted client-supplied `model_used`/`provider_used` values on hydrated messages. | Low | Fixed | Enforced minimum memory length and normalized fields during hydration, and forced `model_used`/`provider_used` to `NULL` on hydrated messages. |
| Corrupt Document Cleanup & Malformed Payload Handling | `server/documents.ts`, `server.ts` | 94, 2190 | Failed `.docx` parsing left the uploaded binary on disk and bubbled parser errors; malformed JSON bodies produced Express's default error page. | Low | Fixed | Wrapped extraction in `try/catch` to unlink orphaned uploads cleanly and added a structured JSON error middleware hiding internal stack traces. |
| Free-Tier Paid Model Routing & Multi-Agent Credit Settlement Mismatch | `server/ai/router.ts`, `server/billing/config.ts`, `server/services/chat-service.ts` | 162, 287, 344 | Agent/workspace `preferredProvider`/`preferredModel` preferences could steer free-tier runs onto paid providers; multi-agent orchestration also charged credits using only the final synthesis token count rather than aggregated multi-agent spend, and passed static user plan tiers without admin/effective plan mapping. | High | Fixed | Blocked paid-provider preference overrides on free tier whenever free-eligible providers exist, scaled credit reservations by workspace complexity, settled credits from aggregated `totalCostUsd` across all orchestrated sub-calls, and mapped effective/admin tiers consistently. |
| Fail-Open Judge QA Defaults, Unbounded Parallel Sibling Leakage & Missing Revision Trigger | `server/agents/judge.ts`, `server/agents/orchestrator.ts`, `server/agents/scheduler.ts`, `server/agents/planner.ts`, `server/agents/synthesis.ts` | 67, 704, 151, 99 | Malformed Judge JSON, reviewer errors, and budget skips returned inflated `pass` scores; seeded QA presets capped `maxReviews` at `1` (blocking round-2 revisions) and `fail` verdicts without targets skipped revision; parallel subtasks saw sibling shared-context entries and lacked XML prompt boundaries; aborted concurrent subtasks could leave hanging handlers. | High | Fixed | Made Judge fail-closed (`revise`/`fail` with explicit issues), upgraded seeded QA presets to `maxReviews: 2`, triggered bounded revision on `fail`/low-score verdicts, enforced `maxAgents: 1` planner clamping, scoped `SharedContextManager` by stage/dependencies, wrapped untrusted request/context blocks in XML boundaries, and cleaned up concurrent `AbortSignal` settlement. |
| WhatsApp Command Message Status Tracking & Stream Disconnect Cleanup | `server/whatsapp/processor.ts`, `src/components/ChatWorkspace.tsx` | 440, 716 | Deterministic WhatsApp commands (`/help`, `/new`, `/unlink`, `/voice`) and attachment/unsupported fallbacks left inbound rows stuck at `'received'` instead of `'processed'`; premature frontend SSE closure left partial state/timers active without clearing streaming metadata. | Low | Fixed | Marked all deterministic WhatsApp command/error exits as `'processed'` via `markInboundProcessed()` and updated frontend stream termination handlers to clear active streaming state and preserve accurate partial/cancelled snapshots. |
| IPv6/IPv4-Mapped SSRF & DNS Rebinding Pinning | `server/tools/security.ts`, `server/ai/registry.ts`, `server/tools/adapters/browser.ts`, `server/services/integration-service.ts` | 49, 181, 342 | Numeric IPv4-mapped IPv6 addresses (`::ffff:127.0.0.1` normalized to `::ffff:7f00:1`), NAT64/Teredo/zone-indexed IPv6, and DNS resolution changes between check and connect time were not pinned to the validated IP; browser redirects and integration hooks skipped redirect/hostname policy enforcement. | High | Fixed | Implemented full 128-bit numeric IPv6 parsing in `parseIpv6Hextets()`, socket-level IP pinning in `safeFetchHttps()`, redirect hop validation via `onBeforeRedirect`, domain-policy checks on browser redirects, and `safeFetchHttps` across integration hooks. |
| In-Process JS Sandbox & Python Dunder/Network Containment | `server/tools/registry.ts`, `server/tools/adapters/data.ts` | 466, 320 | `js_sandbox` ran `vm.runInNewContext` inside the main Node server process with host constructors reachable; `python_eval` exposed raw `__import__` without `sys.addaudithook`, `resource.setrlimit`, or underscore attribute filtering. | Critical | Fixed | Moved `js_sandbox` into an isolated ephemeral child Node subprocess (`--disallow-code-generation-from-strings`, `--max-old-space-size=64`, null-prototype context) and hardened `python_eval` with `_safe_import`, CPython `sys.addaudithook`, resource limits, and `_`-prefixed attribute/name blocking (process-level isolation; OS containerization still recommended in cloud hosting). |
| Tool Approval Replay & Nested Argument Tampering | `server/tools/executor.ts`, `server/db.ts`, `server/tools/types.ts` | 62, 308, 333 | Tool approval matching used shallow top-level key sorting (`JSON.stringify`) that left nested object key differences uncanonicalized, lacked atomic single-use consumption (`consumed_at`), and accepted expired rows without updating state. | High | Fixed | Replaced shallow serialization with recursive deep `stableArgsJson()`, enforced single-use atomic `UPDATE ... WHERE consumed_at IS NULL` claiming, persisted `'expired'` state after 30 minutes, and bound execution strictly to owning user, tool ID, and canonical arguments. |
| MCP Post-Approval Mutation & Prompt Metadata Sanitization | `server/tools/mcp.ts`, `server/agents/planner.ts` | 179 | Updating an already-approved MCP server's `endpointUrl`, `transport`, or authentication headers left `approval_status = 'approved'` and discovered tools enabled, and unescaped tool/MCP metadata entered planner prompts. | High | Fixed | Updated `updateMcpServer()` to force `approval_status = 'pending'`, `is_enabled = 0`, and reset `mcp_server_tools` (`is_approved = 0, is_enabled = 0`) whenever endpoint/transport/auth settings change, and sanitized MCP/tool metadata via `sanitizeUntrustedText()`. |
| Fail-Open Agent ACL Parse & Missing Tool Error Redaction | `server/tools/executor.ts`, `server/security/vault.ts`, `server/services/connections.ts` | 25, 493, 112 | Malformed agent `allowed_tool_ids_json` fell back permissively or defaulted incorrectly, caught tool/connection exceptions could leak URL query tokens (`?key=`, `?token=`, `Bearer`, `ghp_`, `xoxb-`), and encrypted vault tokens lacked key-rotation support. | High | Fixed | Forced malformed agent ACL JSON to fail closed (`AGENT_TOOL_ACL_INVALID`) and malformed role JSON to `['admin']`, added `redactSecretsInText()` across tool logs, errors, and provider errors, and added multi-key vault decryption/rotation via `INTEGRATION_ENCRYPTION_KEYS_PREVIOUS`. |
| In-Memory OAuth Nonce & Fallback Signing Keys | `server/services/connections.ts`, `server/routes/connections.ts`, `server/db.ts` | 807, 810 | Consumed OAuth state nonces were stored in a volatile in-memory `Map` (reset on server restart), fallback OAuth HMAC signing used a fixed literal string, and OAuth origin resolution trusted loose `Host` headers. | High | Fixed | Persisted consumed OAuth nonces in SQLite `oauth_consumed_nonces` for cross-restart replay protection, replaced literal OAuth HMAC fallback with a random `0o600` key file, added strict host header regex validation, and HTML-escaped callback output. |
| Single-Process Sandbox & Missing OS Egress Isolation | `server/security/sandbox-runner.ts`, `sandbox-worker/server.ts`, `docker-compose.yml`, `server/tools/registry.ts`, `server/tools/adapters/data.ts` | 1 | JavaScript and Python execution ran locally on the application server without Linux kernel network-namespace egress separation or an optional isolated container worker. | Critical | Fixed | Implemented a tiered runner with a decoupled HMAC-authenticated `sandbox-worker` sidecar (`network_mode: "none"`, read-only rootfs, non-root `65534:65534` over shared Unix socket) and local `unshare --net --ipc --uts --pid` + `setuid(65534)` fallback blocking socket egress at kernel level (`ENETUNREACH`). |
| Loose Database File Permissions & Multi-Tenant SQL Engine Exposure | `server/db.ts`, `server/security/tenant-db.ts`, `server/documents.ts`, `server/tracker.ts`, `server.ts` | 1 | `data/zapp.db` lacked strict `0o700`/`0o600` permissions, `workspace_sql_query` executed SQL directly against the shared multi-tenant database handle, and several update/lookup queries omitted explicit `AND user_id = ?` scoping. | High | Fixed | Enforced `0o700` data directories and `0o600` database/vault files (blocking sandboxed `65534` reads with `EACCES`), switched `workspace_sql_query` to ephemeral single-tenant `:memory:` SQLite instances holding only the caller's rows, added path confinement helpers, and added `AND user_id = ?` scoping across trackers, workflows, WhatsApp, and API routes. |
| Missing Mandatory Approval Floors & Policy Self-Escalation Guards | `server/tools/risk-policy.ts`, `server/tools/registry.ts`, `server/tools/mcp.ts`, `server/tools/executor.ts`, `server/routes/tools.ts` | 1 | Tool approval policy lacked a centralized immutable floor preventing downgrades on external communications, financial, or destructive actions, or agent self-modification of ACLs. | High | Fixed | Added a centralized 6-class action matrix plus infrastructure protection that rejects agent policy edits and blocks administrator downgrades on mandatory-approval classes (`403`), enforces human-only `decided_by` approval validation, and logs security events on escalation attempts. |
| Transitive Dependency Advisories Without Triage or CI Gate | `bun.lock`, `scripts/security-audit-ci.mjs`, `docs/DEPENDENCY_TRIAGE.md`, `.github/workflows/ci.yml` | 1 | 37 transitive advisories existed in `bun.lock` with no patch triage, automated secret scan, dependency audit gate, or SBOM export in CI. | Medium | Fixed | Upgraded `websocket-driver` (`0.8.0 -> 0.8.3`, resolving 5 high advisories) and `minimatch` (`11.0.9 -> 11.0.13`, resolving 1 low advisory), triaged the remaining 31 build-tool/unused-server-gRPC advisories, and added CI secret scanning, audit enforcement, and CycloneDX SBOM generation (`artifacts/sbom.cdx.json`). |
| Missing Controlled Beta Kill Switches, Quotas, Invites & Verified Backups | `server/services/beta-control.ts`, `server/services/security-events.ts`, `server/services/backup.ts`, `server.ts` | 1 | No invite-only registration gate, daily user cost/request safety caps, global AI/tool emergency kill switches, structured security alert hooks, or SHA-256 checksummed online backups with restore checks existed. | High | Fixed | Added invite-only registration tokens, daily per-user request/USD caps, global AI and tool kill switches, `approval_only` code execution gating, POPIA data purge endpoints, structured security event logging with optional webhooks, and WAL-safe `db.backup()` snapshots with SHA-256 + `PRAGMA integrity_check` verification. |
| CI Secret Scan Build Conflict & Sandbox Worker Docker Context | `scripts/security-audit-ci.mjs`, `.github/workflows/ci.yml`, `.gitignore`, `.dockerignore` | 46, 74 | Running the CI security audit after `vite build` failed because `dist/` contains the public Firebase client config key (`firebase-applet-config.json`), while `.github/workflows/ci.yml` built `sandbox-worker/Dockerfile` with `sandbox-worker` instead of `.` as context and `artifacts/` lacked ignore rules. | High | Fixed | Scoped `dist/` Google key matching in `scripts/security-audit-ci.mjs` to exempt only the exact public Firebase client `apiKey` (still flagging any other leaked keys everywhere), fixed `.github/workflows/ci.yml` build context to `.`, and ignored `artifacts/` and `apk-output/`. |
| Unauthenticated Workspace File & Deliverable Download Links | `src/lib/api.ts`, `src/components/WorkspacesView.tsx`, `src/components/WorkspaceTasksPanel.tsx`, `src/components/WorkspaceSubPanels.tsx` | 103, 745, 640, 226 | Workspace file and deliverable download links used plain `<a href>` navigation without sending the in-memory `Authorization: Bearer` token, causing `401` failures in iframe/cross-site sessions where cookies are restricted. | Medium | Fixed | Replaced all 4 links with authenticated `fetch` + `Blob` download helpers (`downloadWorkspaceFile`, `downloadWorkspaceArtifact`) sending both `Authorization: Bearer` and `credentials: 'include'`. |
| Download Header Sanitization & Cross-Workspace Team Config Scope | `server/routes/workspaces.ts`, `server/services/workspaces.ts` | 557, 1824 | Workspace file and artifact download `Content-Disposition` headers only stripped double quotes (`"`), and `saveWorkspaceTeamConfig()` matched existing IDs by `(id, user_id)` without checking `workspace_id`. | Medium | Fixed | Added `buildAttachmentDisposition()` to strip control/CR/LF/semicolon/backslash characters and emit UTF-8 `filename*`, and scoped `saveWorkspaceTeamConfig()` queries to `(id, workspace_id, user_id)`. |
| Docker Compose Secret & OAuth Environment Parity | `docker-compose.yml` | 77 | `docker-compose.yml` omitted `INTEGRATION_ENCRYPTION_KEY`, `INTEGRATION_ENCRYPTION_KEYS_PREVIOUS`, `SECURITY_ALERT_WEBHOOK_URL`, `BETA_STRICT_MODE`, and OAuth/search/AI keys defined in `.env.example`. | Medium | Fixed | Forwarded all remaining optional AI, search, OAuth, vault encryption, and beta security environment variables in `docker-compose.yml`. |
| AWS Docker Compose `sandbox-worker` Entrypoint & Socket Group Access | `sandbox-worker/server.ts`, `docker-compose.yml` | 401, 9 | Inside `sandbox-worker/Dockerfile`, `process.argv[1]` resolves to `/worker/server.ts` rather than `sandbox-worker/server.ts`, causing the worker container to exit immediately, while `zapp-ai` (`USER node`, UID 1000) lacked GID `65534` to access the `0o660` Unix socket. | Critical | Fixed | Matched `/worker/server.ts` in `sandbox-worker/server.ts` entrypoint detection and added `group_add: ["65534"]` to the `zapp-ai` service in `docker-compose.yml`. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Dependency Vulnerability Scan | `package.json`, `bun.lock`, `scripts/security-audit-ci.mjs` | `bun audit` reduced from 37 to 31 transitive advisories after upgrading `websocket-driver@0.8.3` and `minimatch@11.0.13` (6 fixed). All 31 remaining advisories sit in unused client Firebase server-gRPC internals (2) or non-runtime build/CLI devDependencies (`tar`, `cross-spawn`, `glob`, `minimatch` in `@capacitor/cli`, `eslint`, `vite-plugin-pwa`). `scripts/security-audit-ci.mjs` gates CI builds against untriaged advisories, leaked secrets, and generates `artifacts/sbom.cdx.json`. |
| API Keys & Secrets | `server/ai-engine.ts`, `server/ai/providers/*`, `src/`, `dist/` | All AI provider API keys (`GEMINI_API_KEY`, `DEEPSEEK_API_KEY`, `OPENAI_API_KEY`, etc.), vault encryption keys, session secrets, OAuth client secrets, and payment secrets are read exclusively from backend environment variables (`process.env`) or `0o600` server runtime keys and are absent from client bundles (`dist/`). |
| Database Queries & Tenant Isolation | `server.ts`, `server/db.ts`, `server/security/tenant-db.ts`, `server/tools/adapters/data.ts` | All queries use parameterized `?` bindings and explicit `AND user_id = ?` scoping across core routes, trackers, workflows, and WhatsApp handlers; `data/` uses `0o700` and `zapp.db*`/`.vault_key` use `0o600`; SQL queries from AI tools run inside ephemeral single-tenant `:memory:` SQLite instances loaded only with the active user's rows. |
| Authentication & Sessions | `server/auth.ts`, `server/firebase-verify.ts` | Passwords use `bcryptjs`; session tokens use `crypto.randomBytes(32)` stored as HMAC-SHA256 digests in SQLite, kept strictly in JS memory + `HttpOnly` cookies, and guarded by `X-Requested-With: ZappAI` verification on state-changing requests. |
| User Data Isolation & Admin RBAC | `server.ts`, `server/routes/tools.ts`, `firestore.rules` | All conversation, message, project, workflow, browser session, approval, document, memory, and billing queries filter strictly by `user_id = req.user.id`; all `/api/admin/*` routes enforce `requireAdmin`; Firestore rules enforce verified owner/admin isolation and pass `@firebase/eslint-plugin-security-rules`. |
| File Storage Isolation | `server/documents.ts` | Uploaded documents enforce strict extension AND MIME allowlists, server-generated UUID filenames, stripped base names, byte limits, and `path.resolve` prefix checks confining reads/writes/deletes to the user's upload directory. |
| Safe Markdown Rendering | `src/components/MarkdownRenderer.tsx` | Model output renders through `react-markdown` without raw HTML injection and blocks non-`http(s)`/`mailto:` link protocols. |

## PoC Verification

### 1. Ephemeral Session Secret & Allowlisted Admin Settings

#### Summary
| Field | Value |
|---|---|
| Issue Type | Persisted Signing Secret Exposed via Admin Overview |
| Impact | High |
| Affected File | `server/auth.ts:30`, `server.ts:1057` |
| Test Scenario | Boot server without `SESSION_SECRET` set and query `system_settings` and `/api/admin/overview` |

#### How It Was Fixed
Removed SQLite storage of `internal_session_secret` in `server/auth.ts` in favor of a process-scoped `EPHEMERAL_SESSION_SECRET`, deleted the legacy row from `data/zapp.db`, and filtered `/api/admin/overview` settings through `ALLOWED_SETTING_KEYS`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `getSessionSecret()` runs at `server/auth.ts:32` without `process.env.SESSION_SECRET` | Returns in-memory 32-byte random `EPHEMERAL_SESSION_SECRET` without touching SQLite |
| 2 | Admin overview handler queries `system_settings` at `server.ts:1056` | `settingsRows.filter((r) => ALLOWED_SETTING_KEYS.has(r.key))` discards any non-configuration keys |
| 3 | Live database check confirms `internal_session_secret` is absent from `system_settings` | No signing secret is stored on disk or exposed over HTTP |

#### Conclusion
**Fix Verified** — Session signing falls back cleanly in memory and admin overview exposes only safe configuration keys.

---

### 2. In-Memory Client Token Storage Only

#### Summary
| Field | Value |
|---|---|
| Issue Type | Client Bearer Token Stored in `sessionStorage` |
| Impact | Medium |
| Affected File | `src/lib/api.ts:19` |
| Test Scenario | Sign in and inspect `window.sessionStorage` in the browser |

#### How It Was Fixed
Removed all `window.sessionStorage` persistence from `src/lib/api.ts`, retaining only module-scoped `memorySessionToken` in JavaScript memory alongside `credentials: 'include'` for the `HttpOnly` session cookie.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `api.login()` or `api.register()` completes (`src/lib/api.ts:87,102`) | Calls `setStoredSessionToken(res.sessionToken)` |
| 2 | `setStoredSessionToken()` runs at `src/lib/api.ts:25` | Assigns `memorySessionToken = token` without writing to `sessionStorage` or `localStorage` |
| 3 | Subsequent requests run `apiFetch()` (`src/lib/api.ts:45`) | Sends `credentials: 'include'` cookie plus in-memory `Authorization: Bearer` header |

#### Conclusion
**Fix Verified** — Session tokens are never persisted in web storage (`localStorage` or `sessionStorage`).

---

### 3. Strict File Extension & MIME Allowlist Enforcement

#### Summary
| Field | Value |
|---|---|
| Issue Type | File Upload Extension Allowlist Bypass |
| Impact | High |
| Affected File | `server/documents.ts:65` |
| Test Scenario | `POST /api/documents/upload` with filename `payload.html` and MIME type `text/plain` |

#### How It Was Fixed
Replaced the permissive `&&` check with `!hasAllowedExt || !hasAcceptableMime` so both the file extension (`ALLOWED_EXTENSIONS`) and any non-generic declared MIME type (`ALLOWED_MIME_TYPES`) must be valid.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Authenticated user uploads `payload.html` with `Content-Type: text/plain` to `/api/documents/upload` | Request passes size limit check and enters `processAndStoreDocument` (`server/documents.ts:45`) |
| 2 | `ext` resolves to `.html`; `hasAllowedExt` evaluates `ALLOWED_EXTENSIONS.has('.html')` (`server/documents.ts:65`) | Evaluates to `false` |
| 3 | Guard `if (!hasAllowedExt \|\| !hasAcceptableMime)` at `server/documents.ts:69` throws error | Upload handler returns HTTP `400` without writing to disk or database |

#### Conclusion
**Fix Verified** — Disallowed file extensions cannot bypass validation using an allowed MIME header.

---

### 4. Session Revocation on Password Change, Reset & Suspension

#### Summary
| Field | Value |
|---|---|
| Issue Type | Stale Sessions Remaining Valid After Credential Change or Suspension |
| Impact | High |
| Affected File | `server.ts:300,372,1119` |
| Test Scenario | Call `POST /api/auth/change-password` and replay the prior session token against `GET /api/auth/me` |

#### How It Was Fixed
Deleted all existing `sessions` rows for the affected user on `/api/auth/change-password` (followed by issuing a fresh session), `/api/auth/complete-reset`, and `/api/admin/users/:id` when `status === 'suspended'`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Authenticated user submits valid current and new password to `POST /api/auth/change-password` | Password hash updates at `server.ts:299` |
| 2 | `db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId)` executes at `server.ts:300` | Every previously issued session token hash is deleted from SQLite |
| 3 | Replay of the old bearer token on `GET /api/auth/me` fails lookup | Server returns HTTP `401`; newly rotated token returns HTTP `200` |

#### Conclusion
**Fix Verified** — Previously issued tokens are immediately invalidated after password changes, resets, or account suspension.

---

### 5. Cross-User Project Reference & Tool/Preset Validation

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Ownership Enforcement & Input Validation on Conversation Creation |
| Impact | Medium |
| Affected File | `server.ts:527,587,822` |
| Test Scenario | User B calls `POST /api/conversations` or `POST /api/chat/stream` with User A's `projectId`, or submits unknown `preset`/`toolId` |

#### How It Was Fixed
Added explicit project ownership verification (`403`), `ALLOWED_PRESETS` checking (`400`), and `ZAPP_TOOLS` membership checking (`400`) across `POST /api/conversations`, `PATCH /api/conversations/:id`, and `POST /api/chat/stream`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | User B sends `POST /api/conversations` or `POST /api/chat/stream` referencing User A's `projectId` | Handler queries `SELECT id FROM projects WHERE id = ? AND user_id = ?` (`server.ts:524` / `server.ts:820`) |
| 2 | Query returns `undefined` because `user_id` differs | `if (!p)` branch responds with HTTP `403 {"error": "Invalid project reference."}` |
| 3 | Submitting an unknown `preset` or `toolId` hits enum checks at `server.ts:512` / `server.ts:535` | Responds HTTP `400` without inserting invalid records |

#### Conclusion
**Fix Verified** — Cross-user workspace references are blocked with `403` and invalid preset/tool identifiers are rejected cleanly.

---

### 6. Admin Model Routing Input Validation

#### Summary
| Field | Value |
|---|---|
| Issue Type | Unvalidated Foreign-Key & Enum Inputs in Routing Configuration |
| Impact | Low |
| Affected File | `server.ts:1197` |
| Test Scenario | Admin sends `PATCH /api/admin/routing/zapp-fast` with nonexistent `primary_provider_id` or invalid `thinking_level` |

#### How It Was Fixed
Validated primary and fallback provider IDs against `ai_providers`, required bounded non-empty model strings, and enforced `LOW`, `MEDIUM`, or `HIGH` for `thinking_level` prior to updating `model_routing`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Admin submits `PATCH /api/admin/routing/:presetId` | Checks `SELECT id FROM ai_providers WHERE id = ?` at `server.ts:1195` |
| 2 | Invalid provider ID, empty model, or invalid `thinking_level` is supplied | Returns HTTP `400` cleanly before executing SQLite `UPDATE` |

#### Conclusion
**Fix Verified** — Invalid routing payloads fail cleanly with validation errors instead of foreign-key constraint failures.

---

### 7. Outbound Redirect Blocking & Citation URL Sanitization

#### Summary
| Field | Value |
|---|---|
| Issue Type | HTTP Redirect Forwarding & Unvalidated Grounding Link Schemes |
| Impact | Medium |
| Affected File | `server/ai-engine.ts:338,414,508`, `src/components/ChatWorkspace.tsx:947` |
| Test Scenario | External provider responds with HTTP 302 redirect or grounding metadata contains a non-`http(s)` URI |

#### How It Was Fixed
Added `redirect: 'error'` to external `fetch()` calls after `validateExternalProviderUrl()`, parsed grounding citation URLs in `streamGemini` to allow only `http:`/`https:`, and guarded citation anchor rendering in `ChatWorkspace.tsx`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Outbound request runs in `streamOpenAICompatible` (`server/ai-engine.ts:403`) or `streamAnthropic` (`server/ai-engine.ts:494`) | `redirect: 'error'` aborts any HTTP redirect response before following it |
| 2 | Grounding URL arrives in `streamGemini` (`server/ai-engine.ts:336`) and renders in `ChatWorkspace.tsx:947` | Both backend URL parsing and UI regex `/^https?:\/\//i` permit only `http:`/`https:` links |

#### Conclusion
**Fix Verified** — Outbound AI requests cannot be redirected to internal targets and rendered citations only link to `http`/`https` destinations.

---

### 8. Security Headers, Sanitized Auth Errors & Rate-Limit Cleanup

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Security Headers, Raw Catch Messages & Unpruned Rate-Limit Map |
| Impact | Low |
| Affected File | `server.ts:48,52,74,191` |
| Test Scenario | Inspect headers on `/api/health` and `/api/auth/me` and check auth error handlers |

#### How It Was Fixed
Disabled `x-powered-by`, added `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Cache-Control: no-store` on `/api/auth` and `/api/admin` routes, added expired-bucket pruning to `checkRateLimit`, and replaced raw catch error strings in `/api/auth/register` and `/api/auth/login` with generic user messages and sanitized server logging.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Request enters global middleware at `server.ts:52` | Sets `X-Content-Type-Options: nosniff` and `Referrer-Policy`, plus `Cache-Control: no-store` on `/api/auth` and `/api/admin` |
| 2 | `checkRateLimit` runs when `rateBuckets.size > 500` (`server.ts:76`) | Deletes expired buckets before inserting new keys |
| 3 | Unexpected exception occurs in `/api/auth/register` (`server.ts:190`) or `/api/auth/login` (`server.ts:232`) | Logs sanitized error via `logSystemError` and returns generic HTTP `500` message |

#### Conclusion
**Fix Verified** — Response headers, rate-limiter memory bounds, and auth exception handling are hardened without breaking iframe preview embedding.

---

### 9. Server-Side URL Restriction on Provider Endpoints

#### Summary
| Field | Value |
|---|---|
| Issue Type | Unvalidated Outbound Provider URL |
| Impact | High |
| Affected File | `server/ai-engine.ts:51`, `server.ts:1158` |
| Test Scenario | Admin `PATCH /api/admin/providers/openai` with `{"base_url": "http://169.254.169.254/latest/meta-data/"}` |

#### How It Was Fixed
`validateExternalProviderUrl()` enforces `https:` and rejects loopback, link-local metadata, `.local`, and private RFC 1918 IP ranges both when saving provider configuration and prior to outbound requests.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Admin submits an internal or HTTP URL to `PATCH /api/admin/providers/:id` (`server.ts:1145`) | `validateExternalProviderUrl(body.base_url)` executes at `server.ts:1158` |
| 2 | Validator checks protocol and private/loopback hostname patterns (`server/ai-engine.ts:53-68`) | Rejects URL and returns HTTP `400` without updating SQLite |

#### Conclusion
**Fix Verified** — Internal and non-HTTPS provider URLs are rejected prior to persistence and outbound calls.

---

### 10. Burst Rate Limiting & Upstream Key Redaction

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Route Rate Limits & Verbose Upstream Errors |
| Impact | Medium |
| Affected File | `server.ts:308,338,663,757,1024`, `server/ai-engine.ts:72` |
| Test Scenario | Burst traffic exceeding limits on reset/upload/chat routes or upstream error containing API key patterns |

#### How It Was Fixed
Added `checkRateLimit` guards on auth, reset, upload, and chat routes and sanitized upstream error strings through `sanitizeErrorMessage()` to unwrap JSON, truncate text, and mask `AIza...` / `sk-...` tokens.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Request burst exceeds configured window on `/api/chat/stream` (`server.ts:757`) | `checkRateLimit` returns `false` and responds HTTP `429` |
| 2 | Upstream AI call throws an error during streaming (`server.ts:1022`) | `sanitizeErrorMessage(err)` redacts key patterns before emitting SSE `event: error` |

#### Conclusion
**Fix Verified** — Burst traffic is throttled and upstream errors cannot leak API keys.

---

### 11. Firestore Sync Rules & Non-Destructive Cloud Writes

#### Summary
| Field | Value |
|---|---|
| Issue Type | Rejected Firestore Updates on Cloud Messages & Adaptive Memories |
| Impact | High |
| Affected File | `src/lib/cloudSync.ts:152-203`, `firestore.rules:248` |
| Test Scenario | Sync an existing conversation or updated memory to Firestore after sign-in |

#### How It Was Fixed
Updated `syncMessageToCloud` to check `getDoc()` and skip existing immutable messages, updated `syncMemoryToCloud` to call `updateDoc()` only when `category` or `content` changed, and updated `firestore.rules` `/memories/{memoryId}` `allow update` with owner verification, schema validation, immutable `id`/`userId`/`createdAt`, and `affectedKeys().hasOnly(['category', 'content'])`. Lint-checked via `npx eslint firestore.rules` and deployed via `DeployRules`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `syncMessageToCloud` checks `getDoc(ref)` (`src/lib/cloudSync.ts:159`) | Already-synced messages return immediately without triggering a disallowed `update` |
| 2 | `syncMemoryToCloud` updates a modified memory (`src/lib/cloudSync.ts:193`) | Calls `updateDoc(ref, { category, content })` matching `firestore.rules:248-255` |
| 3 | `npx eslint firestore.rules` and rule deployment run | Exit code `0` with zero rule warnings and live rule deployment succeeded |

#### Conclusion
**Fix Verified** — Cloud sync handles existing messages and evolving memories cleanly without `PERMISSION_DENIED`.

---

### 12. Payment Webhook Renewal Idempotency & Underpayment Blocking

#### Summary
| Field | Value |
|---|---|
| Issue Type | Duplicate Renewal Credit Allocation & Zero-Amount Payment Bypass |
| Impact | High |
| Affected File | `server/billing/payments.ts:387-557` |
| Test Scenario | Replay a `subscription_renewed` webhook or submit `"amount_gross": "0.00"` against a paid subscription |

#### How It Was Fixed
Added deterministic `renewalEventKey` suffixing and lookup against `payment_transactions.gateway_reference` before granting renewal credits, tracked explicit `amountProvided` flags so zero/underpaid amounts cannot bypass verification, added Yoco `payload.amount` parsing, and verified raw form-urlencoded PayFast parameter ordering.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | PayFast ITN raw form-urlencoded body arrives at `/api/billing/webhook/payfast` | `verifyWebhookSignature` validates raw-order MD5 signature in addition to JSON HMAC/MD5 |
| 2 | `normalizeWebhookPayload` processes `amount_gross: "0.00"` | Sets `amountProvided: true, amountZar: 0`, triggering `underpaid` rejection when `payment.amount_zar > 0` |
| 3 | Duplicate `subscription_renewed` arrives with the same `pf_payment_id` / `eventId` | Lookup of `${gatewayReference}-REN-${renewalEventKey}` finds existing row and returns `already_renewed` without double-crediting |

#### Conclusion
**Fix Verified** — Webhook replays cannot issue duplicate monthly allocations and zero/underpaid amounts are rejected.

---

### 13. Production Server Boot, Reverse-Proxy SSE Streaming & Host Sanitization

#### Summary
| Field | Value |
|---|---|
| Issue Type | Hardcoded Port, Eager Dev Dependency Import, Buffered SSE & Untrusted Host Links |
| Impact | High |
| Affected File | `server.ts:7,170,1425,2190-2245` |
| Test Scenario | Boot `NODE_ENV=production node server.ts` on custom `PORT=3199` and test `/api/health`, `/`, and malformed JSON error responses |

#### How It Was Fixed
Switched port binding to `Number(process.env.PORT) || 3000`, lazy-loaded Vite only when `NODE_ENV !== 'production'`, added `X-Accel-Buffering: no` to SSE streaming, added `resolveSafeOriginUrl()` to sanitize `APP_URL`/host headers, added `Permissions-Policy` + HSTS + production static cache headers, and added a JSON/multer error handler.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `PORT=3199 NODE_ENV=production node server.ts` starts (`server.ts:2213`) | Server binds `0.0.0.0:3199` cleanly without loading Vite dev server |
| 2 | `GET /api/health` and `GET /` execute against production bundle | Both return `200 OK` with `X-Content-Type-Options`, `Referrer-Policy`, and `Permissions-Policy` headers |
| 3 | Malformed JSON hits `POST /api/auth/login` (`server.ts:2190`) | Error middleware responds `400 {"error":"Invalid JSON request payload."}` with no stack trace |

#### Conclusion
**Fix Verified** — Production Node server boots directly on dynamic cloud ports, streams SSE cleanly through proxies, and sanitizes origins and parser errors.

---

### 14. Free-Tier Routing Billing Gate & Multi-Agent Credit Settlement

#### Summary
| Field | Value |
|---|---|
| Issue Type | Paid-Model Preference Bypass on Free Tier & Under-Estimated Multi-Agent Credit Settlement |
| Impact | High |
| Affected File | `server/ai/router.ts:162`, `server/billing/config.ts:287`, `server/services/chat-service.ts:344` |
| Test Scenario | Invoke `selectRoutingPlan` as a `free` tier user with `preferredProvider: 'deepseek'` and compare single vs. multi-agent credit reservation/settlement |

#### How It Was Fixed
Updated `selectRoutingPlan` in `server/ai/router.ts` to filter out non-free, non-Gemini candidates whenever free-eligible candidates exist and block preference bonuses from selecting paid models on `free` tier; updated `estimateRequestCredits`, `calculateActualCredits`, and `executeChatTurn` to scale reservations for multi-agent runs and settle using aggregated `totalCostUsd` across planner, specialists, Judge, and synthesis.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `selectRoutingPlan()` receives `planTier: 'free'` with `preferredProvider: 'deepseek'` (`server/ai/router.ts:162`) | Paid preference bonus is ignored and paid candidates are excluded while free providers exist |
| 2 | `estimateRequestCredits()` runs for `parallel`/`multiple` workspace (`server/billing/config.ts:410`) | Reservation scales cleanly above single-turn cost within `plan.max_credits_per_request` |
| 3 | `executeChatTurn()` calls `calculateActualCredits()` with `actualCostUsdOverride: orchResult.totalCostUsd` (`server/services/chat-service.ts`) | Credit wallet settles based on total orchestrated USD spend instead of synthesis tokens alone |

#### Conclusion
**Fix Verified** — Automated billing and routing tests confirm free-tier plan enforcement and accurate multi-agent credit accounting.

---

### 15. Fail-Closed Judge QA, Stage Isolation & Cancellation Safety

#### Summary
| Field | Value |
|---|---|
| Issue Type | Optimistic QA Fallback Verdicts, Cross-Sibling Context Leakage & Prompt Boundary Missing |
| Impact | High |
| Affected File | `server/agents/judge.ts:67`, `server/agents/orchestrator.ts:704`, `server/agents/scheduler.ts:151`, `server/agents/planner.ts`, `server/agents/synthesis.ts` |
| Test Scenario | Feed malformed Judge JSON, simulate reviewer errors, test budget skip, trigger `fail` verdict without explicit targets, and run concurrent specialists with prompt-injection text + `AbortSignal` |

#### How It Was Fixed
Changed `judge.ts` to treat unparseable, timed-out, or budget-skipped QA checks as `'revise'`/`'fail'` rather than `'pass'`, increased seeded QA presets to `maxReviews: 2`, updated `orchestrator.ts` to trigger bounded round-2 revision on `'fail'`/low-score verdicts without explicit targets, added `filterAgentIds` scoping in `scheduler.ts` so parallel siblings do not read each other's intermediate outputs, added XML `<user_request>` / `<specialist_outputs>` delimiters across planner, scheduler, judge, and synthesis, and prevented orphaned promise rejections when aborting concurrent specialist tasks.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `evaluateWithJudge()` receives non-JSON or budget-cap hit (`server/agents/judge.ts`) | Returns `verdict: 'revise'` with explicit unverified issue notes |
| 2 | Round-1 Judge returns `verdict: 'fail'` in `ws-general-intelligence` (`server/agents/orchestrator.ts:704`) | Orchestrator targets up to 2 specialists for revision and runs Round-2 verification |
| 3 | Parallel specialists execute under `runScheduledSubtasks()` (`server/agents/scheduler.ts:159`) | Sibling outputs stay isolated until synthesis; `AbortSignal` cancels cleanly via `Promise.allSettled` |

#### Conclusion
**Fix Verified** — Multi-agent audit tests confirm fail-closed QA reviews, bounded revision loops, parallel context isolation, and clean task cancellation.

---

### 16. WhatsApp Command Status & Frontend SSE Termination Hygiene

#### Summary
| Field | Value |
|---|---|
| Issue Type | Unupdated Inbound Status on Control Commands & Stale Streaming Progress on Disconnect |
| Impact | Low |
| Affected File | `server/whatsapp/processor.ts:440`, `src/components/ChatWorkspace.tsx:716` |
| Test Scenario | Process `/help`, `/new`, and unsupported WhatsApp inbound messages; close chat SSE stream before `done` event |

#### How It Was Fixed
Added `markInboundProcessed()` across all handled deterministic command and validation exits in `server/whatsapp/processor.ts` and updated `src/components/ChatWorkspace.tsx` to track `latestStreamingRun` inside the send closure and reset `streamingRun`/`streamingMeta` cleanly whenever a stream terminates early, fails, or aborts.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | User sends `/help`, `/new`, or unsupported media on WhatsApp (`server/whatsapp/processor.ts:440`) | Inbound row updates from `'received'` to `'processed'` immediately after reply delivery |
| 2 | Client SSE stream ends before emitting `event: done` (`src/components/ChatWorkspace.tsx:716`) | UI saves any partial text cleanly, clears progress banners/spinners, and preserves accurate cancelled/partial run status |

#### Conclusion
**Fix Verified** — WhatsApp message status lifecycle tests confirm `'processed'` persistence and frontend compilation/type checks succeed with zero warnings.

---

### 17. IPv6/IPv4-Mapped SSRF & Pinned DNS Resolution

#### Summary
| Field | Value |
|---|---|
| Issue Type | Internal Network Access via IPv6 Encodings, Redirects & DNS Rebinding |
| Impact | High |
| Affected File | `server/tools/security.ts:49,181,342`, `server/tools/adapters/browser.ts`, `server/services/integration-service.ts` |
| Test Scenario | Call `assertSafeExternalHttpsUrl` / `safeFetchHttps` with `https://[::ffff:127.0.0.1]/`, `https://[0:0:0:0:0:ffff:a9fe:a9fe]/`, DNS rebinding sequence (`93.184.216.34` -> `127.0.0.1`), and a `302` redirect to `http://169.254.169.254/` |

#### How It Was Fixed
Implemented full 128-bit numeric IPv6 inspection in `parseIpv6Hextets()`, socket-level IP pinning in `safeFetchHttps()` via `https.request({ lookup, servername })`, strict per-hop redirect validation (`onBeforeRedirect` + domain blocklists on `browser_navigate` / `browser_follow_links`), and switched integration hooks to `safeFetchHttps`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `https://[0:0:0:0:0:ffff:a9fe:a9fe]/latest/meta-data` enters `assertSafeExternalHttpsUrl()` | `parseIpv6Hextets()` detects the `::ffff:0:0/96` IPv4-mapped prefix and checks decoded IPv4 `169.254.169.254` (`server/tools/security.ts:101-125`) — throws immediately |
| 2 | `safeFetchHttps()` resolves a domain via `resolveAndValidateExternalUrl()` | Rejects any record set containing a private/reserved IP (`server/tools/security.ts:181`), then pins the validated public IP directly on the `https.request` socket so a second DNS answer cannot rebind to loopback |
| 3 | Upstream returns HTTP `302` pointing to `http://169.254.169.254/` or a blocked domain | Redirect loop (`server/tools/security.ts:375`) re-validates protocol, hostname, IP ranges, and `onBeforeRedirect` before making a second hop |

#### Conclusion
**Fix Verified** — Adversarial tests (`tests/security-adversarial.test.ts` subtest 1) prove IPv6 normalization bypasses, DNS rebinding sequences, and malicious redirects are blocked before socket connect.

---

### 18. Isolated JavaScript Subprocess & Hardened Python Subprocess Sandbox

#### Summary
| Field | Value |
|---|---|
| Issue Type | In-Process Host Escape (`js_sandbox`) & Python Dunder/Network Access (`python_eval`) |
| Impact | Critical |
| Affected File | `server/tools/registry.ts:466`, `server/tools/adapters/data.ts:320` |
| Test Scenario | Execute `Math.constructor.constructor("return process.env")()` in `js_sandbox` and `(1).__class__.__base__.__subclasses__()` / `socket.socket()` in `python_eval` |

#### How It Was Fixed
Moved `js_sandbox` execution out of the main Node server process into an ephemeral child Node process spawned with `--disallow-code-generation-from-strings`, `--max-old-space-size=64`, empty environment variables, and an isolated null-prototype `vm` context; hardened `python_eval` with `_`-prefixed name/attribute filtering, `_safe_import`, `resource.setrlimit`, and CPython `sys.addaudithook` network/filesystem syscall denial.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Payload calls `Math.constructor.constructor("return process.env")()` in `js_sandbox` | Child Node process (`server/tools/registry.ts:466`) runs inside an empty-cwd child with `--disallow-code-generation-from-strings` and `Object.create(null)` realm — fails with code generation / `process` undefined, never touching host server memory |
| 2 | Payload invokes `(1).__class__` or `socket` inside `python_eval` | AST validator rejects all `_`-prefixed attributes (`server/tools/adapters/data.ts`), and runtime `sys.addaudithook` + `resource.setrlimit` block `socket.*`, `os.*`, `subprocess.*`, and `open` inside `python3 -I -S` |
| 3 | Infinite CPU loop runs inside `python_eval` / `js_sandbox` | Subprocess is terminated deterministically on timeout without hanging the parent event loop |

#### Conclusion
**Fix Verified** — Host-realm escapes, blocked syscalls, and runaway loops are rejected cleanly (`tests/security-adversarial.test.ts` subtest 2); host container/network-namespace isolation remains a recommended cloud deployment layer.

---

### 19. Single-Use Atomic Tool Approval & Deep Argument Binding

#### Summary
| Field | Value |
|---|---|
| Issue Type | Approval Replay, Nested Argument Tampering, Expiry & Cross-User Hijack |
| Impact | High |
| Affected File | `server/tools/executor.ts:62,308,333`, `server/db.ts`, `server/tools/types.ts` |
| Test Scenario | Approve `{"payload":{"a":1,"b":2}}`, attempt execution as another user, tamper nested key to `b:99`, replay a consumed approval ID, and submit an expired approval (>30 min) |

#### How It Was Fixed
Implemented recursive key-sorting `stableArgsJson()`, atomic single-use SQLite claiming (`UPDATE tool_approvals SET consumed_at = ? WHERE id = ? AND user_id = ? AND status = 'approved' AND consumed_at IS NULL AND tool_id = ? AND args_json = ?`), and explicit 30-minute expiry transition.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `executeRegisteredTool` hashes/serializes args via `stableArgsJson()` (`server/tools/executor.ts:62`) | Reordered keys `{payload:{b:2,a:1}}` match canonically while `{payload:{a:1,b:99}}` mismatches cleanly |
| 2 | User B supplies User A's `approvalId`, or User A replays a consumed ID (`server/tools/executor.ts:325-339`) | Atomic conditional `UPDATE` returns `changes === 0`, blocking cross-user use and replay |
| 3 | Approval older than 30 minutes is presented (`server/tools/executor.ts:327`) | Updates status to `'expired'` and prompts for fresh confirmation |

#### Conclusion
**Fix Verified** — Approvals are strictly single-use, user-bound, tool-bound, and argument-bound (`tests/security-adversarial.test.ts` subtest 3).

---

### 20. MCP Post-Approval Mutation Revocation & Metadata Sanitization

#### Summary
| Field | Value |
|---|---|
| Issue Type | MCP Endpoint/Auth Swap After Approval & Malicious Capability Descriptions |
| Impact | High |
| Affected File | `server/tools/mcp.ts:179`, `server/agents/planner.ts` |
| Test Scenario | Approve an MCP server and its discovered tool, then `PATCH` `endpointUrl` to a malicious host and attempt invoking the previously approved MCP tool |

#### How It Was Fixed
Updated `updateMcpServer()` to reset server `approval_status = 'pending'`, disable `is_enabled = 0`, and reset every child row in `mcp_server_tools` (`is_approved = 0, is_enabled = 0`) whenever `endpointUrl`, `transport`, `authType`, `authHeaderName`, or `authSecret` changes, and sanitized MCP tool/server descriptions and schemas.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Server is updated via `updateMcpServer()` with a changed `endpointUrl` or auth credential (`server/tools/mcp.ts:179`) | Revokes `approval_status` back to `'pending'` and resets all `mcp_server_tools` approvals |
| 2 | Agent or user calls the previously approved `mcp__...` tool (`server/tools/executor.ts`) | Dynamic lookup checks server and tool approval flags and blocks invocation (`status: 'blocked'`) until re-approved |
| 3 | Discovery payload includes `<system>` injection strings | `sanitizeUntrustedText()` escapes/strips unsafe tags before planner prompts render them |

#### Conclusion
**Fix Verified** — Mutating MCP endpoint or auth parameters immediately invalidates prior approvals until explicit re-review (`tests/security-adversarial.test.ts` subtest 4).

---

### 21. Persistent OAuth Nonce Replay, Host Validation & Fail-Closed Agent ACLs

#### Summary
| Field | Value |
|---|---|
| Issue Type | Volatile OAuth Nonce Replay Across Restarts, Untrusted Host Header & Malformed Agent ACLs |
| Impact | High |
| Affected File | `server/services/connections.ts:807`, `server/routes/connections.ts`, `server/tools/executor.ts`, `server/db.ts` |
| Test Scenario | Replay a valid signed OAuth `state` + nonce after memory reset, pass `Host: attacker.evil@good.local` to `/api/oauth/github/url`, and corrupt `agent_definitions.allowed_tool_ids_json` |

#### How It Was Fixed
Replaced the in-memory `Map` nonce cache with SQLite `oauth_consumed_nonces` (`INSERT OR IGNORE ...`), rejected unvalidated proxy `Host` headers using strict regex checks, and updated `executeRegisteredTool` so corrupt `allowed_tool_ids_json` fails closed (`AGENT_TOOL_ACL_INVALID`).

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Signed OAuth callback arrives (`server/services/connections.ts:810`) | `INSERT OR IGNORE INTO oauth_consumed_nonces` succeeds once (`changes === 1`); second attempt returns `already used` even across process restarts |
| 2 | `GET /api/oauth/github/url` receives forged `Host: attacker.evil@good.local` | Route host validator rejects malformed host and falls back safely to server origin (`server/routes/connections.ts`) |
| 3 | Corrupt JSON sits in `agent_definitions.allowed_tool_ids_json` | `executeRegisteredTool` aborts with `status: 'denied', code: 'AGENT_TOOL_ACL_INVALID'` (`tests/security-adversarial.test.ts` subtest 6) |

#### Conclusion
**Fix Verified** — OAuth replay tokens are rejected durably in SQLite, forged host headers cannot poison callback origins, and broken agent ACL policies fail closed.

---

### 22. Fail-Honest Judge Prompt Framing, Cycle/Budget Halts & Secret Redaction

#### Summary
| Field | Value |
|---|---|
| Issue Type | Prompt Injection Inside QA Review, Cyclic Subtask Hangs, Missing Vault Rotation & Token Leaks in Logs |
| Impact | High |
| Affected File | `server/agents/judge.ts`, `server/agents/scheduler.ts`, `server/security/vault.ts:112`, `server/tools/security.ts:399` |
| Test Scenario | Feed malformed/injected Judge output, trigger cyclic dependencies (`c1 <-> c2`), exceed workspace USD budget, rotate `INTEGRATION_ENCRYPTION_KEY`, and log strings with URL `?key=`/`?token=`/`ghp_`/`xoxb-` secrets |

#### How It Was Fixed
Verified XML `<user_request>` boundaries and fail-closed `revise` fallback on malformed/budget-skipped Judge reviews, tested scheduler cycle deadlock detection and USD budget caps, added `INTEGRATION_ENCRYPTION_KEYS_PREVIOUS` rotation helpers in `vault.ts`, and expanded `redactSecretsInText()` across tool logs, connection tests, and upstream errors.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `evaluateWithJudge()` receives malformed text or budget exhaustion | Returns `verdict: 'revise'` instead of optimistic pass (`server/agents/judge.ts`) |
| 2 | Scheduler encounters `c1 -> c2 -> c1` or spent >= `maxBudgetUsd` | Marks subtasks `'skipped'` cleanly without infinite recursion (`server/agents/scheduler.ts:551,600`) |
| 3 | Logs or error objects contain `?key=...`, `?token=...`, `AIza...`, `ghp_...`, `xoxb-...`, or `Bearer ...` | `redactSecretsInText()` masks tokens before persistence or client SSE delivery (`tests/security-adversarial.test.ts` subtest 7) |

#### Conclusion
**Fix Verified** — Multi-agent safeguards fail safely under cyclic plans, exhausted budgets, malformed Judge replies, rotated keys, and secret-bearing error text.

---

### 23. Kernel Namespace & Decoupled Worker Sandbox Execution

#### Summary
| Field | Value |
|---|---|
| Issue Type | Lack of OS-Level Network Egress Blocking & Container Worker Separation |
| Impact | Critical |
| Affected File | `server/security/sandbox-runner.ts`, `sandbox-worker/server.ts`, `sandbox-worker/Dockerfile`, `docker-compose.yml` |
| Test Scenario | Attempt raw socket connection to loopback/metadata endpoints, read `data/zapp.db` as `65534`, and execute signed vs replayed HMAC requests against `sandbox-worker` |

#### How It Was Fixed
Implemented `executeIsolatedCode()` supporting a decoupled `sandbox-worker` sidecar over Unix socket or HMAC-signed HTTP (`SANDBOX_WORKER_URL`, `SANDBOX_WORKER_TOKEN`, nonce replay rejection, abort propagation) and Linux kernel isolation (`unshare --net --ipc --uts --pid --fork` + `setuid(65534)` + `RLIMIT` memory/CPU/process caps).

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `python_eval` attempts `socket.create_connection(('127.0.0.1', 3000))` in an unshared network namespace | Kernel immediately returns `ENETUNREACH` independent of Python AST filtering |
| 2 | Sandboxed process running as `65534` attempts to open `data/zapp.db` | Kernel denies read with `EACCES` due to `0o700`/`0o600` permissions |
| 3 | Client posts unsigned or replayed request to `sandbox-worker` | Returns HTTP `401` and rejects duplicate request nonces; full rootfs isolation applies when deployed with Docker Compose sidecar (`network_mode: "none"`, `read_only: true`) |

#### Conclusion
**Fix Verified** — Kernel network egress blocking (`ENETUNREACH`), DB file access denial (`EACCES`), and HMAC worker authentication pass (`tests/infra-hardening-beta.test.ts` subtests 1–2). Local host `unshare --mount` cannot remap root filesystem mounts inside unprivileged containers, so full container rootfs separation requires the Docker sidecar deployment.

---

### 24. Ephemeral Single-Tenant SQL Engine & Path Confinement

#### Summary
| Field | Value |
|---|---|
| Issue Type | Shared Multi-Tenant SQLite Access from Agent SQL Queries & Unbounded File Helpers |
| Impact | High |
| Affected File | `server/security/tenant-db.ts`, `server/db.ts`, `server/documents.ts`, `server/tracker.ts`, `server/tools/adapters/browser.ts`, `server/services/workflows.ts`, `server/whatsapp/processor.ts` |
| Test Scenario | Query `project_tasks` and attempt `SELECT * FROM users` via `runTenantEphemeralSqlQuery`; probe `../other-tenant/secret.txt` via `confineUserFilePath` |

#### How It Was Fixed
Created `runTenantEphemeralSqlQuery()` to spin up a disposable per-request `:memory:` SQLite connection containing only the authenticated user's rows, added `confineUserFilePath()` canonical path enforcement, enforced `0o700`/`0o600` permissions on startup, and added `AND user_id = ?` across remaining update/delete paths.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Tenant A runs `workspace_sql_query` on `project_tasks` (`server/security/tenant-db.ts`) | Ephemeral `:memory:` DB loads only `WHERE user_id = TenantA` rows; Tenant B rows and `users` table do not exist in engine memory |
| 2 | Query attempts cross-table SQL (`SELECT * FROM users`) | Fails deterministically before touching the primary database |
| 3 | File helper receives `../tenantB/secret.txt` | `confineUserFilePath()` throws boundary violation before filesystem I/O |

#### Conclusion
**Fix Verified** — Ephemeral `:memory:` isolation, `AND user_id = ?` row helpers, and path confinement pass (`tests/infra-hardening-beta.test.ts` subtest 3).

---

### 25. Centralized 6-Class Approval Policy & Anti-Self-Escalation

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Immutable Approval Floors & Agent/Admin Downgrade Guards |
| Impact | High |
| Affected File | `server/tools/risk-policy.ts`, `server/tools/registry.ts`, `server/tools/mcp.ts`, `server/tools/executor.ts`, `server/routes/tools.ts` |
| Test Scenario | Attempt to set `requiresApproval: false` on `gmail_messages` / `http_webhook_call`, attempt agent policy modification, and replay agent-forged approval row |

#### How It Was Fixed
Implemented `RISK_CLASSIFICATION_MATRIX`, `assertPolicyChangeAllowed()`, dynamic argument risk escalation, and human `decided_by` validation preventing autonomous agents from modifying security rules or self-approving high-risk tool executions.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `PATCH /api/admin/tools/http_webhook_call` attempts `{ requiresApproval: false }` | Policy guard throws and route returns HTTP `403` |
| 2 | Autonomous agent invokes `updateToolPolicy(..., { actorAgentId: 'agent-coder' })` | Blocked immediately by anti-escalation policy |
| 3 | Agent submits `tool_approvals` row where `decided_by === agentId` | Executor denies with `APPROVAL_MISMATCH` (`tests/infra-hardening-beta.test.ts` subtest 4) |

#### Conclusion
**Fix Verified** — High-risk action categories cannot bypass human approval via policy edits or agent tampering.

---

### 26. Controlled Beta Governance, Quotas, Kill Switches & Backup Restore Verification

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Beta Lockdown Controls, Verified Database Backups & Dependency CI Gate |
| Impact | High |
| Affected File | `server/services/beta-control.ts`, `server/services/backup.ts`, `server/services/security-events.ts`, `scripts/security-audit-ci.mjs`, `server.ts` |
| Test Scenario | Apply beta lockdown profile, redeem single-use email-bound invite twice, hit daily cost cap, verify & tamper-test SQLite backup, run 25-way concurrent DB load, and execute CI audit script |

#### How It Was Fixed
Implemented invite-only registration, daily request/cost caps, AI/tools emergency kill switches, online `db.backup()` with SHA-256 verification and temporary restore checks, POPIA user-data purge endpoints, security event webhooks, and automated CI dependency/secret/SBOM checks.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Beta lockdown active with invite code issued to `invited@example.com` | Uninvited registration and wrong-email reuse are denied; replay after max uses fails |
| 2 | Usage hits `$0.05` test daily cap or global kill switch flips `true` | Requests are blocked deterministically (`BETA_DAILY_COST_CAP`, `GLOBAL_KILL_SWITCH`) and logged as security events |
| 3 | `createSqliteBackup()` creates snapshot -> `verifyAndRestoreBackupToTemp()` verifies clean DB -> file is tampered | Verified restore reports `integrityCheck: 'ok'`; tampered snapshot triggers `checksumMatch: false` and logs `backup_checksum_mismatch` (`tests/infra-hardening-beta.test.ts` subtests 5–7) |

#### Conclusion
**Fix Verified** — All 63 automated tests across 10 suites pass, `scripts/security-audit-ci.mjs` reports 0 secret findings and 0 untriaged advisories, and production build + TypeScript lint pass cleanly.

---

### 27. CI Secret Audit Build Compatibility & Sandbox Docker Context

#### Summary
| Field | Value |
|---|---|
| Issue Type | Post-Build Secret Scan False Positive & Broken CI Docker Build Context |
| Impact | High |
| Affected File | `scripts/security-audit-ci.mjs:74`, `.github/workflows/ci.yml:46`, `.gitignore`, `.dockerignore` |
| Test Scenario | Build `dist/` via `npm run build`, then run `node scripts/security-audit-ci.mjs` and `npx tsx --test tests/*.test.ts` |

#### How It Was Fixed
Updated `runSecretScan()` in `scripts/security-audit-ci.mjs` to read the public Firebase browser key from `firebase-applet-config.json` and exempt only that exact literal key when scanning `dist/`, while strictly flagging any other Google API keys anywhere in source or built bundles. Corrected `.github/workflows/ci.yml` line 46 to pass `.` as the Docker build context for `sandbox-worker/Dockerfile`, and added `artifacts/` and `apk-output/` to `.gitignore` and `.dockerignore`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `npm run build` outputs `dist/assets/index-*.js` containing Firebase Web SDK config | Built bundle exists on disk prior to security audit and test runs |
| 2 | `node scripts/security-audit-ci.mjs` runs `runSecretScan()` | Exempts only the matching public `firebase-applet-config.json` `apiKey` in `dist/`; returns `findingsCount: 0` and `untriaged: []` |
| 3 | CI executes `docker build -t zapp-sandbox-worker:ci -f sandbox-worker/Dockerfile .` | Context `.` resolves `COPY sandbox-worker/server.ts ./server.ts` cleanly |

#### Conclusion
**Fix Verified** — Full test suite passes 69/69 across 10 suites with `dist/` built, and `scripts/security-audit-ci.mjs` exits 0 cleanly.

---

### 28. Authenticated Workspace Downloads & Header/Scope Hardening

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Bearer Auth on Download Links, Permissive Header Quoting & Broad Team ID Scope |
| Impact | Medium |
| Affected File | `src/lib/api.ts:103`, `src/components/WorkspacesView.tsx:745`, `src/components/WorkspaceTasksPanel.tsx:640`, `src/components/WorkspaceSubPanels.tsx:226,287`, `server/routes/workspaces.ts:557,630`, `server/services/workspaces.ts:1824` |
| Test Scenario | Trigger workspace file/deliverable downloads via UI buttons, pass control/quote characters in filenames, and attempt saving a team ID owned in another workspace |

#### How It Was Fixed
Added `triggerAuthenticatedDownload()`, `api.downloadWorkspaceFile()`, and `api.downloadWorkspaceArtifact()` sending `Authorization: Bearer` + `credentials: 'include'` and replaced all four plain `<a href>` download links across workspace views. Added `buildAttachmentDisposition()` stripping control/quote/backslash/semicolon characters and appending UTF-8 `filename*`, and scoped `saveWorkspaceTeamConfig()` checks/updates to `(id, workspace_id, user_id)`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | User clicks Download on any workspace file or deliverable | `triggerAuthenticatedDownload()` fetches with Bearer token + cookie, saves `Blob`, and revokes temporary URL |
| 2 | Server builds `Content-Disposition` via `buildAttachmentDisposition()` | CR/LF, control characters, `\`, `"`, and `;` are sanitized before emitting `filename` and `filename*` |
| 3 | `saveWorkspaceTeamConfig()` checks `workspace_team_configs` | Query requires matching `id`, `workspace_id`, and `user_id` |

#### Conclusion
**Fix Verified** — TypeScript lint (`tsc --noEmit`), Vite production build (`npm run build`), 69/69 tests, and live `NODE_ENV=production PORT=3199 node server.ts` boot probe all pass.

---

### 29. AWS Docker Compose Sandbox Worker Entrypoint & Socket Access

#### Summary
| Field | Value |
|---|---|
| Issue Type | Container Entrypoint Mismatch & Unix Socket Group Permission Denial |
| Impact | Critical |
| Affected File | `sandbox-worker/server.ts:401`, `docker-compose.yml:9` |
| Test Scenario | Boot `sandbox-worker` via `/worker/server.ts` (matching `sandbox-worker/Dockerfile`) and connect from UID `1000` (`node`) with supplementary GID `65534` to `0o660` `/sandbox-sock/sandbox.sock` |

#### How It Was Fixed
Updated `sandbox-worker/server.ts` to recognize `/worker/server.ts` (and `process.cwd() === '/worker'`) when starting the worker HTTP/Unix socket server inside Docker, and added `group_add: ["65534"]` to `zapp-ai` in `docker-compose.yml` so the non-root `node` container can connect to the `0o660` `65534:65534` socket without loosening socket permissions to world-readable.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `sandbox-worker/Dockerfile` starts `node --experimental-strip-types server.ts` from `/worker` | `isEntrypoint` matches `/worker/server.ts`, validates `SANDBOX_WORKER_TOKEN`, and listens on `/sandbox-sock/sandbox.sock` (`0o660`) |
| 2 | `zapp-ai` (`node`, GID `65534`) sends HMAC-signed sandbox job via `unix:///sandbox-sock/sandbox.sock` | Socket permission `0o660` permits `zapp-ai` while excluding unrelated UIDs |

#### Conclusion
**Fix Verified** — All 69/69 automated tests, `scripts/security-audit-ci.mjs`, TypeScript check, and production Vite build pass cleanly.





