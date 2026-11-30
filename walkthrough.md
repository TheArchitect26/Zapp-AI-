# Security Summary

**Reviewed Files**: 42
**Issues Resolved**: 18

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

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Dependency Vulnerability Scan | `package.json`, `bun.lock` | `bun audit` ran across all packages: 0 direct code vulnerabilities; 4 transitive upstream advisories remain in `@grpc/grpc-js` (via Firebase SDKs) and `glob`/`minimatch` (build-time `vite-plugin-pwa` / `eslint`). |
| API Keys & Secrets | `server/ai-engine.ts`, `server/ai/providers/*` | All AI provider API keys (`GEMINI_API_KEY`, `DEEPSEEK_API_KEY`, `OPENAI_API_KEY`, etc.) and payment secrets are read exclusively from `process.env` on the backend and never exposed to the browser. |
| Database Queries | `server.ts`, `server/db.ts`, `server/billing/*`, `server/memory-engine.ts` | Every SQLite query uses parameterized `?` placeholders rather than string interpolation, with synchronous atomic transactions around credit reservations, settlements, refunds, and payment webhooks. |
| Authentication & Sessions | `server/auth.ts`, `server/firebase-verify.ts` | Passwords use `bcryptjs`; session tokens use `crypto.randomBytes(32)` stored as HMAC-SHA256 digests in SQLite, kept strictly in JS memory + `HttpOnly` cookies, and guarded by `X-Requested-With: ZappAI` verification on state-changing requests. |
| User Data Isolation & Admin RBAC | `server.ts`, `firestore.rules` | All conversation, message, project, document, memory, and billing queries filter strictly by `user_id = req.user.id`; all `/api/admin/*` routes enforce `requireAdmin`; Firestore rules enforce verified owner/admin isolation and pass `@firebase/eslint-plugin-security-rules`. |
| File Storage Isolation | `server/documents.ts` | Uploaded documents use server-generated UUID filenames, stripped base names, byte limits, MIME/extension cross-checks, and `path.resolve` prefix checks confining reads/writes/deletes to the user's upload directory. |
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

