#!/usr/bin/env bash
# Zapp AI — Zero-Data-Loss AWS Deployment Script (Lightsail / EC2 Docker Compose)
# Steps: validate env -> backup SQLite -> pull commit -> build tagged release -> start -> deep health check -> auto-rollback on failure.
set -euo pipefail

APP_DIR="${ZAPP_APP_DIR:-$HOME/zapp-ai}"
STATE_DIR="${ZAPP_STATE_DIR:-$HOME/.zapp-deploy}"
BRANCH="${DEPLOY_BRANCH:-main}"
KEEP_RELEASES="${DEPLOY_ROLLBACK_KEEP:-5}"
ENV_NAME="${DEPLOY_ENVIRONMENT:-production}"
DEPLOY_SHA="${DEPLOY_COMMIT_SHA:-}"

mkdir -p "$STATE_DIR"
cd "$APP_DIR"

echo "[deploy] Starting Zapp AI deployment (env=$ENV_NAME, branch=$BRANCH)..."

# 1. Validate required environment variables WITHOUT printing secret values
if [ ! -f ".env" ]; then
  echo "[deploy] ERROR: $APP_DIR/.env is missing. Populate from .env.example or AWS SSM Parameter Store first." >&2
  exit 1
fi
node deploy/verify-env.mjs --mode="$ENV_NAME" --env-file=".env"

PORT_CHECK="$(grep -E '^HOST_PORT=' .env 2>/dev/null | cut -d= -f2 | tr -d '\r' || true)"
PORT_CHECK="${PORT_CHECK:-3000}"

# 2. Record previous known-good tag for safe rollback
PREV_TAG="$(cat "$STATE_DIR/current_tag" 2>/dev/null || echo '')"
if [ -n "$PREV_TAG" ]; then
  echo "$PREV_TAG" > "$STATE_DIR/previous_tag"
fi

# 3. Online WAL-safe SQLite backup BEFORE pulling/building/migrating
bash deploy/backup-sqlite.sh

# 4. Fetch exact approved commit on designated branch
git fetch origin "$BRANCH"
git checkout "$BRANCH"
git pull --ff-only origin "$BRANCH"
NEW_SHA="$(git rev-parse --short=12 HEAD)"
if [ -n "$DEPLOY_SHA" ]; then
  SHORT_DEPLOY="$(echo "$DEPLOY_SHA" | cut -c1-12)"
  echo "[deploy] Checked out HEAD=$NEW_SHA (requested=$SHORT_DEPLOY)"
fi

# 5. Build versioned Docker images (preserving persistent named volumes)
export DEPLOY_COMMIT_SHA="$NEW_SHA"
export DEPLOY_TIMESTAMP="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
export DEPLOY_ENVIRONMENT="$ENV_NAME"
export DEPLOY_VERSION="${DEPLOY_VERSION:-$NEW_SHA}"

echo "[deploy] Building zapp-ai:${NEW_SHA} and sandbox-worker..."
docker compose build zapp-ai sandbox-worker
docker tag "zapp-ai:latest" "zapp-ai:${NEW_SHA}"

# 6. Restart containers cleanly (zapp_data volume & uploads untouched)
echo "[deploy] Restarting services..."
docker compose up -d --no-build sandbox-worker zapp-ai

# 7. Deep post-deployment health verification
echo "[deploy] Running deep health checks on http://127.0.0.1:${PORT_CHECK}..."
if node deploy/health-check.mjs "http://127.0.0.1:${PORT_CHECK}" 12; then
  echo "$NEW_SHA" > "$STATE_DIR/current_tag"
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) DEPLOY_OK env=${ENV_NAME} sha=${NEW_SHA} prev=${PREV_TAG:-none}" >> "$STATE_DIR/history.log"
  # Retain last KEEP_RELEASES tagged release images for rollback
  docker images "zapp-ai" --format "{{.Tag}} {{.CreatedAt}}" \
    | awk '$1 != "latest" && $1 != "<none>" && $1 != "ci" {print $1}' \
    | tail -n +$((KEEP_RELEASES + 1)) \
    | xargs -r -I{} docker rmi "zapp-ai:{}" >/dev/null 2>&1 || true
  docker image prune -f >/dev/null 2>&1 || true
  echo "[deploy] SUCCESS: Zapp AI ${NEW_SHA} is live and healthy."
  exit 0
fi

# 8. Automatic rollback on failed health verification (SQLite DB preserved)
echo "[deploy] ERROR: Health verification failed for ${NEW_SHA}. Capturing diagnostic logs..." >&2
docker compose logs --tail=80 zapp-ai > "$STATE_DIR/failed-${NEW_SHA}.log" 2>&1 || true
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) DEPLOY_FAILED env=${ENV_NAME} sha=${NEW_SHA} prev=${PREV_TAG:-none}" >> "$STATE_DIR/history.log"

if [ -n "$PREV_TAG" ] && [ "$PREV_TAG" != "$NEW_SHA" ]; then
  echo "[deploy] Triggering automatic rollback to previous known-good tag: ${PREV_TAG}..." >&2
  bash deploy/rollback-aws.sh "$PREV_TAG"
else
  echo "[deploy] WARNING: No distinct previous tag available to roll back to." >&2
fi
exit 1
