# Zapp AI — Infrastructure Hardening, Sandbox & Controlled Beta Runbook

## 1. Execution & Network Isolation Architecture

Zapp AI separates untrusted dynamic code evaluation (`python_eval`, `js_sandbox`) from the main Express application process across two verified defense layers:

### A. Containerized Sidecar Architecture (Production / Staging Compose)
Defined in `docker-compose.yml`:
- **`sandbox-worker` service (`sandbox-worker/Dockerfile`, `sandbox-worker/server.ts`)**:
  - **Zero Network Stack:** `network_mode: "none"` — completely removes non-loopback network interfaces from the worker kernel namespace.
  - **Read-Only Immutable Rootfs:** `read_only: true`, `tmpfs: ["/tmp:rw,noexec,nosuid,nodev,size=32m"]`.
  - **Unprivileged Identity:** `user: "65534:65534"` (`nobody`), `cap_drop: ["ALL"]`, `security_opt: ["no-new-privileges:true"]`.
  - **Resource Caps:** `pids_limit: 32`, `mem_limit: 256m`, `cpus: 0.50`, hard execution timeout + `SIGKILL` process-group termination on cancellation or client disconnect.
  - **Secret Isolation:** Worker environment contains zero database paths, `.vault_key`, `SESSION_SECRET`, OAuth tokens, or AI provider API keys.
  - **Transport & Auth:** Communicates solely over a mounted Unix Domain Socket (`unix:///sandbox-sock/sandbox.sock`) authenticated with Bearer secret + HMAC-SHA256 request signing and single-use 60-second anti-replay nonces.
- **Note for Managed PaaS / Kubernetes Hosts:** Single-container PaaS platforms (such as Cloud Run without sidecar netns or bare containers without privileged container runtime) cannot mount an isolated container rootfs inside an unprivileged container. Deploy Zapp AI using multi-container Compose on a hardened Linux VM, ECS Task (awsvpc security group blocking egress), or Kubernetes Pod with gVisor `runtimeClassName: gvisor` + `NetworkPolicy` denying all egress from `sandbox-worker`. Set `SANDBOX_REQUIRE_KERNEL_ISOLATION=true` in production so execution fails closed if neither a remote worker nor kernel namespace isolation is present.

### B. Local Kernel Namespace Fallback (`kernel_ns` Mode)
When running directly on a Linux host/container supporting `unshare`:
- Invokes `/usr/bin/unshare --net --ipc --uts --pid --fork` with child UID/GID dropped inside the child via `process.setgid(65534); process.setuid(65534)`.
- Empty network namespace drops all external & loopback routes (`ENETUNREACH` at kernel syscall layer — proven against raw TCP/UDP/DNS bypasses even if language-level AST/audit hooks are bypassed).
- Data directory (`data/` = `0700`, `data/zapp.db*` and `.vault_key` = `0600`) prevents UID `65534` from reading host SQLite databases or encryption keys (`EACCES`).
- **Honest Boundary:** Without a container runtime or root mount namespace capability (`CAP_SYS_ADMIN`), local `unshare` cannot hide world-readable source paths (`src/`/`server/`). Use `remote_worker` (`docker-compose.yml`) or gVisor/Firecracker in production for full rootfs separation.

---

## 2. Database & File Multi-Tenant Controls

- **Application & Helper Enforcement:** Canonical tenant helpers (`server/security/tenant-db.ts`) enforce `AND user_id = ?` scoping across tenant tables (`conversations`, `messages`, `projects`, `project_tasks`, `documents`, `user_memories`, `browser_sessions`, `automation_workflows`, `tool_approvals`).
- **Ephemeral Single-Tenant SQLite Engine (`workspace_sql_query`):** `runTenantEphemeralSqlQuery()` copies only `ctx.userId`'s allowlisted non-secret columns into a disposable `:memory:` SQLite database before running read-only `SELECT` queries, guaranteeing `users`, `sessions`, and other tenants' rows do not exist in the query engine's memory.
- **File Confinement & OS Permissions:** `confineUserFilePath()` confines user uploads inside `data/uploads/<userId>/` with `0700` directory mode and `0600` file mode.

---

## 3. Emergency Controls & Controlled Beta Operations

| Control | Mechanism | API / Env |
| --- | --- | --- |
| Strict Beta Lockdown Profile | Invite-only signup, code exec approval-only, 4 max agent steps, $1.50/day cap, 100 req/day | `POST /api/admin/beta-controls/apply-beta-profile` or `BETA_STRICT_MODE=true` |
| AI Emergency Kill Switch | Immediately blocks `/api/chat/stream` with HTTP `503` | `PATCH /api/admin/beta-controls` `{ "globalAiKillSwitch": true }` |
| Tools Emergency Kill Switch | Immediately blocks all registered & MCP tool calls | `PATCH /api/admin/beta-controls` `{ "globalToolsKillSwitch": true }` |
| Disable Code Execution | Blocks `python_eval` and `js_sandbox` cleanly | `PATCH /api/admin/beta-controls` `{ "codeExecMode": "disabled" }` |
| High-Severity Webhook Alerts | Dispatches signed JSON alerts via SSRF-checked HTTPS | `SECURITY_ALERT_WEBHOOK_URL` |
| Data Retention & POPIA Purge | Prunes expired sessions/logs & user self-service delete | `POST /api/admin/retention/purge`, `DELETE /api/privacy/purge-my-data` |

---

## 4. Backup, Restore & Rollback Procedure

1. **Create Online Snapshot:**
   - Call `POST /api/admin/backup` (uses SQLite native `db.backup()` API safely alongside WAL mode).
   - Writes `data/backups/bkp-*.db` (`0600`) and `.manifest.json` (SHA-256 checksum + table row counts).
2. **Verify Snapshot Integrity (`verifyAndRestoreBackupToTemp`):**
   - Call `POST /api/admin/backup/:id/verify` — validates SHA-256 digest, copies DB to temp directory, runs `PRAGMA integrity_check`, verifies table counts match manifest, and updates `backup_records.verification_status`.
3. **Production Rollback Drill:**
   1. Stop application container (`docker compose stop zapp-ai`).
   2. Copy verified backup over live DB (`cp data/backups/<id>.db data/zapp.db && rm -f data/zapp.db-wal data/zapp.db-shm && chmod 600 data/zapp.db`).
   3. Roll back Docker image tag to previous known-good SHA (`docker compose up -d zapp-ai`).
   4. Verify `/api/health` returns `200` and smoke-check `/api/admin/overview`.

---

## 5. Controlled Beta Monthly Cost Model (50–100 Beta Users)

| Component | Monthly Estimate (USD) | Approx. ZAR (@ R18.50/$) | Notes |
| --- | --- | --- | --- |
| Compute (2 vCPU / 4 GB RAM VM + `sandbox-worker` sidecar) | $18 – $35 | R335 – R650 | Single Compose host or small cloud VM |
| Encrypted Block Storage + Backups (40 GB) | $4 – $8 | R75 – R150 | Automated daily snapshot + off-host sync |
| Primary Free/Economy AI Routing (Gemini Flash Lite / OpenRouter / Groq) | $0 – $15 | R0 – R280 | Governed by `$1.50/user/day` safety cap + plan credits |
| Paid Premium Fallback Reserve (DeepSeek Reasoner / Claude / GPT-4o) | $10 – $25 | R185 – R460 | Capped by admin wallet rules & rate limits |
| Domain / DNS / Transactional Email | $2 – $12 | R37 – R220 | Optional Resend/Postmark tier |
| **Total Estimated Beta Ops Spend** | **$34 – $95 / mo** | **R630 – R1,760 / mo** | Predictable hard-capped ceiling |
