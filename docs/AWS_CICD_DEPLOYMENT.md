# Zapp AI — Automated Installation, Dependency Management & AWS CI/CD

This guide documents the audited infrastructure, automated dependency installation, environment validation, GitHub Actions CI/CD pipelines, AWS deployment and rollback procedures, SQLite data protection, and owner setup steps for **Zapp AI**.

> **Important:** No code was pushed to GitHub, no live AWS infrastructure was modified, and no production deployment was executed during preparation. Enable automatic production deployment only after completing the staging check and owner setup checklist below.

---

## 1. Phase 1 Infrastructure Audit

| Component | Audited Value / Configuration |
| :--- | :--- |
| **Application** | Zapp AI (`metadata.json`), single full-stack Express + Vite React SPA |
| **Frontend** | React `19.0.1`, Vite `8.3.0`, Tailwind CSS `4.3.3`, TypeScript `7.0.2` |
| **Backend** | Express `4.21.2`, Node.js `v22.24.0`, `tsx` dev server, `NODE_ENV=production node server.ts` start script |
| **Package Manager & Lockfile** | Bun `1.4.5` with committed `bun.lock` (npm `10.9.9` also available; no `package-lock.json`) |
| **Database** | SQLite via `better-sqlite3` `13.2.0` (WAL mode + `busy_timeout`, default `./data/zapp.db`) |
| **Python Runtime (Workspace Container)** | Python `3.11.2`; `pip` is **not** installed in this container; `.venv` is absent |
| **Compute (Workspace Container)** | Linux gVisor, 2 vCPUs, 4,096 MB RAM (~2,813 MB free, 0 swap), 504 GB free disk, **CPU-only (no GPU)** |
| **Quant Script** | `quant_core/risk_execution_engine.py` (Python standard library only) |
| **Existing AWS Hosting Architecture** | AWS **Lightsail / EC2** running **Docker Compose** (`zapp-ai` + isolated `sandbox-worker` sidecar with `network_mode: "none"`, `read_only: true`, UID `65534`, Unix socket transport). Persistent named volume: `zapp_data:/app/data`. No ECS/EKS/Terraform manifests exist. |
| **Version Control (Workspace)** | No `.git` directory is present inside the container workspace |

### Gaps Identified & Resolved

- `deploy-aws.yml` previously ran independently on push to `main` without waiting for CI, lacked pre-deploy SQLite backups, had no automatic rollback, lacked least-privilege `permissions:`, and only supported SSH.
- `/readyz` and `/api/health` previously returned static `200 { ok: true }` instead of verifying SQLite integrity, Knowledge Network readiness, Central Algorithm status, storage writability, and AI configuration.
- `docker-compose.yml` was missing Technical Knowledge Network (ZKN) API key pass-throughs and release metadata variables (`DEPLOY_*`).
- Python scientific libraries had no pinned CPU-compatible manifests or hardware-aware installer script.

---

## 2. Automated Dependency Management

### Node.js Dependencies
- Primary lockfile: `bun.lock` (enforced via `bun install --frozen-lockfile` in CI and Docker builds, with `npm install --legacy-peer-deps --no-audit --no-fund` fallback only if Bun fails inside Docker).
- Verification script: `npm run verify:deps` (`node deploy/verify-dependencies.mjs --strict-node`).

### Python Scientific & ML Stack (CPU-Compatible Tiers)

| Manifest | Purpose | Pinned Packages |
| :--- | :--- | :--- |
| `requirements.txt` | Core scientific tier (default in CI/hosts) | `sympy==1.13.3`, `numpy==2.1.3`, `scipy==1.14.1`, `pandas==2.2.3`, `scikit-learn==1.5.2` |
| `requirements-ml-cpu.txt` | Optional heavy CPU-only ML tier | `torch==2.5.1+cpu`, `tensorflow-cpu==2.18.0; python_version < "3.13"`, `jax[cpu]==0.4.35` |
| `requirements-dev.txt` | Development & Python security tooling | `-r requirements.txt`, `pytest==8.3.4`, `ruff==0.8.4`, `pip-audit==2.7.3` |

Run on CI or AWS hosts with:

```bash
bash deploy/setup-python-venv.sh
```

`deploy/setup-python-venv.sh` probes OS, CPU architecture, Python version, RAM, free disk, and NVIDIA GPU availability. It creates `.venv`, installs `requirements.txt`, and gates `requirements-ml-cpu.txt` on `>= 4096 MB` RAM and `>= 8192 MB` free disk (override via `INSTALL_PYTHON_ML_CPU=true|false|auto`). `server/knowledge/compute-tools.ts` automatically prefers `.venv/bin/python` (or Windows `.venv/Scripts/python.exe`) over system `python3`.

### Honest Workspace Status
In this AI Studio workspace container, `pip` and `.venv` are not installed, so all 8 optional Python scientific packages (`sympy`, `numpy`, `scipy`, `pandas`, `scikit-learn`, `torch`, `tensorflow`, `jax`) are accurately reported as **unavailable** by both `deploy/verify-dependencies.mjs` and the MCY Command Centre Deployment tab. Nothing is faked or claimed as installed.

---

## 3. Environment Configuration & Validation

- Template: `.env.example` (contains **no real secrets**).
- Validator: `npm run verify:env` (`node deploy/verify-env.mjs --mode=production|ci|development`).
- **Required in production:** `GEMINI_API_KEY`, `SESSION_SECRET`, `APP_URL`.
- **Optional integrations:** `DATABASE_URL`, `SANDBOX_WORKER_TOKEN`, `INTEGRATION_ENCRYPTION_KEY`, alternate AI providers (`DEEPSEEK_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `GROK_API_KEY`), ZKN connectors (`GITHUB_TOKEN`, `NVD_API_KEY`, `SEMANTIC_SCHOLAR_API_KEY`, `OPENALEX_EMAIL`, `HF_TOKEN`, `STACKEXCHANGE_KEY`), billing (`PAYSTACK_SECRET_KEY`), comms (`WHATSAPP_ACCESS_TOKEN`, `RESEND_API_KEY`), and release metadata (`DEPLOY_*`).
- Never commit `.env` files or embed keys in frontend code, Docker layers, or GitHub Actions logs. Prefer AWS SSM Parameter Store / Secrets Manager to render `.env` on the EC2/Lightsail host with `chmod 600`.

---

## 4. CI/CD Pipeline Architecture (GitHub Actions)

### `.github/workflows/ci.yml` (`CI Verification`)
Runs on push/PR to `main`, with `permissions: contents: read` and concurrency cancellation:
1. Installs Node 22 + Bun (cached) and runs `bun install --frozen-lockfile`.
2. Installs Python 3.11 (pip cached), compiles `quant_core/risk_execution_engine.py`, provisions `.venv` with `requirements.txt`, and runs `deploy/verify-dependencies.mjs --strict-node --strict-python-core`.
3. Runs `deploy/verify-env.mjs --mode=ci`.
4. Runs secret scanning, `bun audit`, CycloneDX SBOM generation (`scripts/security-audit-ci.mjs`), and advisory `pip-audit`.
5. Runs `npx tsc --noEmit` and `npx eslint .`.
6. Runs full automated suite (`npx tsx --test tests/*.test.ts`).
7. Builds production frontend (`npm run build`) and writes `artifacts/build-manifest.json` with SHA-256 digests (`deploy/generate-artifact-manifest.mjs`).
8. Validates `docker compose config`, builds the `zapp-ai` and `sandbox-worker` images, and executes the OS-level sandbox isolation check (preserved intact).
9. Uploads build manifest and SBOM artifacts.

### `.github/workflows/deploy-aws.yml` (`Deploy to AWS`)
- **Least privilege:** `permissions: contents: read, id-token: write`.
- **Strict CI gate:** Only runs automatically when **`CI Verification` succeeds on `main`** *and* repository variable `AWS_AUTO_DEPLOY == 'true'`.
- **Manual dispatch:** Supports `environment` (`staging` | `production`), `action` (`deploy` | `rollback`), and optional `rollback_tag` (strictly validated against `^[a-zA-Z0-9._-]{1,64}$`).
- **Transport selection:**
  1. **Preferred (keyless):** AWS OIDC + Systems Manager (`aws ssm send-command`, JSON safely constructed via `jq`).
  2. **Legacy fallback:** Restricted SSH (`appleboy/ssh-action@v1.2.0`) for existing Lightsail/EC2 hosts.
- **No concurrent production deploys:** Concurrency group per environment with `cancel-in-progress: false`.

### `.github/dependabot.yml`
Weekly grouped patch/minor dependency PRs for `npm`, `pip`, and `github-actions`; major version upgrades are ignored for manual review.

---

## 5. Required GitHub Secrets & Variables

### Preferred Keyless Transport (AWS OIDC + SSM)

| Name | Type | Purpose |
| :--- | :--- | :--- |
| `AWS_ROLE_TO_ASSUME` | Secret | IAM role ARN trusted by GitHub Actions OIDC (`token.actions.githubusercontent.com`) with scoped `ssm:SendCommand` & `ssm:GetCommandInvocation` permissions |
| `AWS_REGION` | Secret | AWS region of the EC2/Lightsail-attached instance (defaults to `eu-west-2`) |
| `AWS_EC2_INSTANCE_ID` | Secret | Target instance ID registered with AWS Systems Manager |
| `AWS_APP_DIR` | Variable | Optional app directory on the host (defaults to `/home/ubuntu/zapp-ai`) |

### Legacy Transport (Existing Lightsail / EC2 SSH)

| Name | Type | Purpose |
| :--- | :--- | :--- |
| `AWS_HOST` | Secret | Public IP or hostname of the Lightsail/EC2 instance |
| `AWS_USER` | Secret | SSH username (defaults to `ubuntu`) |
| `AWS_SSH_KEY` | Secret | Dedicated deploy-only Ed25519 private key (restricted on the host) |

### Pipeline Control Variables

| Name | Type | Purpose |
| :--- | :--- | :--- |
| `AWS_AUTO_DEPLOY` | Variable | Set to `true` **only after** staging verification passes to enable automatic deploys after CI succeeds on `main` |
| `DEPLOY_ROLLBACK_KEEP` | Variable | Number of tagged `zapp-ai:<sha>` rollback images to retain on the host (default: `5`) |

---

## 6. Owner AWS Setup Steps (Checklist)

1. **Provision/Verify Host:** Ensure the existing Lightsail/EC2 host runs Ubuntu LTS with Docker Engine, Docker Compose v2, `jq`, `curl`, `git`, and sufficient disk for `DEPLOY_ROLLBACK_KEEP` images (recommended `>= 20 GB` free).
2. **Clone Repository & Protect `.env`:** Place repo at `/home/ubuntu/zapp-ai` (or set `AWS_APP_DIR`). Render `.env` from AWS SSM Parameter Store / Secrets Manager (minimum: `GEMINI_API_KEY`, `SESSION_SECRET`, `APP_URL`, `SANDBOX_WORKER_TOKEN`) with `chmod 600 .env`.
3. **Configure HTTPS Reverse Proxy:** Terminate TLS in front of `127.0.0.1:3000` (e.g., Caddy or Nginx + Certbot) and match `APP_URL`.
4. **Configure Transport:**
   - **Recommended (OIDC + SSM):** Create GitHub OIDC identity provider in IAM, attach an EC2 instance role with `AmazonSSMManagedInstanceCore`, and create a deploy role scoped to `ssm:SendCommand` on that instance ID and `AWS-RunShellScript` document. Add `AWS_ROLE_TO_ASSUME`, `AWS_REGION`, and `AWS_EC2_INSTANCE_ID` as GitHub Secrets.
   - **Lightsail/EC2 SSH Fallback:** Create a dedicated deploy keypair, add the public key to `~/.ssh/authorized_keys`, restrict SSH security group rules, and store `AWS_HOST`, `AWS_USER`, `AWS_SSH_KEY` in GitHub Secrets.
5. **Configure GitHub Environments:** Create `staging` and `production` environments under *Settings → Environments* (enable required reviewers on `production` if desired).
6. **Staging Verification First:** Run *Actions → Deploy to AWS* via `workflow_dispatch` with `environment: staging`, `action: deploy`. Verify `/healthz`, `/readyz`, and the **MCY Command Centre → Deployments** tab.
7. **Enable Automated Production Deploys:** Only after staging is green, set repository variable `AWS_AUTO_DEPLOY=true`.

---

## 7. Health Monitoring, SQLite Protection & Automatic Rollback

### Endpoints
- **Liveness (`/health`, `/healthz`, `/_ah/health`):** Fast process check returning `200 { ok: true }`.
- **Readiness (`/readyz`, `/api/health`):** Executes `runDeepHealthCheck()` verifying SQLite connectivity/WAL/integrity, Knowledge Network (`zkn_sources` / `zkn_documents`), Central Algorithm (`zapp-central-v1`), writable `data/` storage, and whether AI is configured. Returns `200` when critical checks pass or `503` otherwise. **Public responses are sanitized** (no secrets, env vars, or provider pool internals).
- **Admin Deployment Panel (`MCY Command Centre → Deployments`):** Protected by `requireAuth` + `requireAdmin` on `/api/owner/deployment/status`, `/api/owner/deployment/health`, and `POST /api/owner/deployment/record`.

### SQLite Backups & Migrations
- `deploy/backup-sqlite.sh` runs before every deployment, using `better-sqlite3`'s online `backup()` API (WAL-safe), verifies `PRAGMA integrity_check === 'ok'`, writes a `.sha256` checksum, applies `chmod 600`, removes the transient in-container copy, and prunes host backups beyond `ZAPP_BACKUP_KEEP` (default `14`).
- Schema migrations are versioned in `zapp_schema_migrations` and remain **backward-compatible** so older container images can safely start against the live database after an image rollback.

### Automatic Rollback
`deploy/deploy-aws.sh`:
1. Validates `.env` (`deploy/verify-env.mjs --mode=production`).
2. Runs pre-deploy WAL-safe backup (`deploy/backup-sqlite.sh`).
3. Pulls approved commit via `git pull --ff-only`.
4. Builds tagged image `zapp-ai:<sha>` and `sandbox-worker`.
5. Restarts services preserving the `zapp_data` volume.
6. Runs deep health verification (`deploy/health-check.mjs`).
7. On **success:** keeps the last `DEPLOY_ROLLBACK_KEEP` images (default `5`).
8. On **failure:** captures logs to `$HOME/.zapp-deploy/failed-<sha>.log` and automatically executes `deploy/rollback-aws.sh`, restoring the **previous known-good Docker image tag WITHOUT reverting the SQLite database or user uploads**, then re-verifies deep health.

### Manual Recovery
```bash
# Roll back to previous known-good image (preserves SQLite & uploads)
bash deploy/rollback-aws.sh

# Roll back to a specific retained commit tag
bash deploy/rollback-aws.sh <commit-sha>

# Restore SQLite backup (emergency disaster recovery only — stop app first!)
sha256sum -c "$HOME/zapp-backups/zapp-<timestamp>.db.sha256"
docker compose stop zapp-ai
docker compose cp "$HOME/zapp-backups/zapp-<timestamp>.db" zapp-ai:/app/data/zapp.db
docker compose start zapp-ai
```

---

## 8. Limitations & Notes

- Docker builds on CI/AWS require outbound internet access to pull base images (`node:22-slim`, `oven/bun:1-slim`) and npm/PyPI packages.
- Heavy ML packages (`torch`, `tensorflow-cpu`, `jax[cpu]`) are intentionally **CPU-only** and gated on RAM/disk to prevent OOM crashes on smaller Lightsail/EC2 instances (4 GB RAM minimum).
- Live end-to-end AWS deployment, OIDC handshake, and Python scientific wheel installation can only be verified once run on GitHub Actions and your AWS host.
