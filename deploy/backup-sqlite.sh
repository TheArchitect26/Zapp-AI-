#!/usr/bin/env bash
# Zapp AI — Online WAL-safe SQLite Backup Script (works both inside Docker Compose and bare hosts)
# Creates a timestamped backup + SHA-256 checksum + integrity_check verification before deploys/migrations.
# Never deletes or overwrites the live database file.
set -euo pipefail
umask 077

BACKUP_DIR="${ZAPP_BACKUP_DIR:-$HOME/zapp-backups}"
KEEP_BACKUPS="${ZAPP_BACKUP_KEEP:-14}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
TARGET_FILE="$BACKUP_DIR/zapp-${TIMESTAMP}.db"
CHECKSUM_FILE="${TARGET_FILE}.sha256"

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

echo "[backup] Starting WAL-safe SQLite backup -> $TARGET_FILE"

if docker compose ps --status running 2>/dev/null | grep -q "zapp-ai"; then
  # Online consistent backup inside running container using better-sqlite3 native backup() API
  docker compose exec -T zapp-ai node -e "
    const Database = require('better-sqlite3');
    const path = require('path');
    const dbPath = process.env.DATABASE_URL?.replace(/^file:/, '') || './data/zapp.db';
    const abs = path.resolve(dbPath);
    const out = '/app/data/backups/pre-deploy-${TIMESTAMP}.db';
    const fs = require('fs');
    fs.mkdirSync('/app/data/backups', { recursive: true, mode: 0o700 });
    const src = new Database(abs, { readonly: true });
    src.backup(out).then(() => {
      src.close();
      const chk = new Database(out, { readonly: true });
      const res = chk.pragma('integrity_check', { simple: true });
      chk.close();
      if (String(res) !== 'ok') { console.error('integrity_check failed:', res); process.exit(1); }
      console.log(out);
    }).catch(err => { console.error(err); process.exit(1); });
  " >/dev/null
  docker compose cp "zapp-ai:/app/data/backups/pre-deploy-${TIMESTAMP}.db" "$TARGET_FILE"
  docker compose exec -T zapp-ai rm -f "/app/data/backups/pre-deploy-${TIMESTAMP}.db" >/dev/null || true
elif [ -f "./data/zapp.db" ]; then
  node -e "
    const Database = require('better-sqlite3');
    const src = new Database('./data/zapp.db', { readonly: true });
    src.backup('${TARGET_FILE}').then(() => {
      src.close();
      const chk = new Database('${TARGET_FILE}', { readonly: true });
      const res = chk.pragma('integrity_check', { simple: true });
      chk.close();
      if (String(res) !== 'ok') process.exit(1);
    });
  "
else
  echo "[backup] No existing SQLite database found (fresh install); skipping backup."
  exit 0
fi

chmod 600 "$TARGET_FILE"
sha256sum "$TARGET_FILE" > "$CHECKSUM_FILE"
chmod 600 "$CHECKSUM_FILE"
echo "[backup] Verified backup written: $TARGET_FILE ($(wc -c < "$TARGET_FILE") bytes)"

# Prune older host backups beyond KEEP_BACKUPS (never touches live DB or uploads)
ls -1t "$BACKUP_DIR"/zapp-*.db 2>/dev/null | tail -n +$((KEEP_BACKUPS + 1)) | while read -r old; do
  rm -f "$old" "${old}.sha256"
done
