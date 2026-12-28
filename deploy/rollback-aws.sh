#!/usr/bin/env bash
# Zapp AI — Safe AWS Release Rollback Script (Lightsail / EC2 Docker Compose)
# Restores the previous known-good Docker image tag WITHOUT deleting or reverting SQLite or uploads.
set -euo pipefail

APP_DIR="${ZAPP_APP_DIR:-$HOME/zapp-ai}"
STATE_DIR="${ZAPP_STATE_DIR:-$HOME/.zapp-deploy}"
PORT_CHECK="${HOST_PORT:-3000}"

cd "$APP_DIR"

if [ -f ".env" ]; then
  ENV_PORT="$(grep -E '^HOST_PORT=' .env 2>/dev/null | cut -d= -f2 | tr -d '\r' || true)"
  PORT_CHECK="${ENV_PORT:-$PORT_CHECK}"
fi

TARGET_TAG="${1:-}"
if [ -z "$TARGET_TAG" ] && [ -f "$STATE_DIR/previous_tag" ]; then
  TARGET_TAG="$(cat "$STATE_DIR/previous_tag" | tr -d '[:space:]')"
fi

if [ -z "$TARGET_TAG" ]; then
  echo "[rollback] ERROR: No previous known-good image tag recorded at $STATE_DIR/previous_tag." >&2
  exit 1
fi

if ! docker image inspect "zapp-ai:${TARGET_TAG}" >/dev/null 2>&1; then
  echo "[rollback] ERROR: Image zapp-ai:${TARGET_TAG} not found locally." >&2
  exit 1
fi

echo "[rollback] Restoring previous known-good release zapp-ai:${TARGET_TAG} (SQLite volume & uploads preserved)..."
mkdir -p "$STATE_DIR"
FAILED_TAG="$(cat "$STATE_DIR/current_tag" 2>/dev/null || echo 'unknown')"

docker tag "zapp-ai:${TARGET_TAG}" "zapp-ai:latest"
export DEPLOY_COMMIT_SHA="$TARGET_TAG"
export DEPLOY_TIMESTAMP="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
docker compose up -d --no-build zapp-ai

if node deploy/health-check.mjs "http://127.0.0.1:${PORT_CHECK}" 12; then
  echo "$TARGET_TAG" > "$STATE_DIR/current_tag"
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) ROLLBACK_OK from=${FAILED_TAG} to=${TARGET_TAG}" >> "$STATE_DIR/history.log"
  echo "[rollback] SUCCESS: Restored zapp-ai:${TARGET_TAG} and passed deep health verification."
  exit 0
fi

echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) ROLLBACK_FAILED from=${FAILED_TAG} to=${TARGET_TAG}" >> "$STATE_DIR/history.log"
echo "[rollback] CRITICAL: Health check failed even after rollback to zapp-ai:${TARGET_TAG}." >&2
docker compose logs --tail=60 zapp-ai >&2 || true
exit 1
