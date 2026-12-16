import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { db, enforceStrictDataPermissions } from '../db.ts';
import { recordSecurityEvent } from './security-events.ts';

const BACKUPS_DIR = path.resolve(process.cwd(), 'data', 'backups');

const VERIFIED_CORE_TABLES = [
  'users',
  'conversations',
  'messages',
  'projects',
  'documents',
  'tool_policies',
  'integration_connections',
] as const;

export interface BackupSummary {
  id: string;
  filePath: string;
  manifestPath: string;
  sha256: string;
  sizeBytes: number;
  rowCounts: Record<string, number>;
  verifiedAt: string | null;
  verificationStatus: 'pending' | 'verified' | 'failed';
  createdAt: string;
}

function collectCoreTableCounts(conn: Database.Database): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const tbl of VERIFIED_CORE_TABLES) {
    const r = conn.prepare(`SELECT COUNT(*) AS c FROM ${tbl}`).get() as { c: number };
    counts[tbl] = Number(r?.c || 0);
  }
  return counts;
}

export async function createSqliteBackup(createdBy?: string | null): Promise<BackupSummary> {
  fs.mkdirSync(BACKUPS_DIR, { recursive: true, mode: 0o700 });
  enforceStrictDataPermissions();

  const id = `bkp-${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}`;
  const backupFilePath = path.resolve(BACKUPS_DIR, `${id}.db`);
  const manifestPath = path.resolve(BACKUPS_DIR, `${id}.manifest.json`);

  // Online WAL-safe consistent snapshot via better-sqlite3 native SQLite backup API
  await db.backup(backupFilePath);
  fs.chmodSync(backupFilePath, 0o600);

  // Measure row counts & integrity directly against the immutable snapshot file (not live db)
  // so concurrent writes during or after db.backup() cannot create a manifest TOCTOU mismatch.
  let snapshotConn: Database.Database | null = null;
  let rowCounts: Record<string, number>;
  try {
    snapshotConn = new Database(backupFilePath, { readonly: true });
    const integrity = snapshotConn.pragma('integrity_check', { simple: true }) as string;
    if (String(integrity) !== 'ok') {
      throw new Error(`SQLite backup snapshot failed integrity check: ${String(integrity)}`);
    }
    rowCounts = collectCoreTableCounts(snapshotConn);
  } finally {
    try {
      snapshotConn?.close();
    } catch {}
  }

  const fileBytes = fs.readFileSync(backupFilePath);
  const sha256 = crypto.createHash('sha256').update(fileBytes).digest('hex');
  const createdAt = new Date().toISOString();

  const manifest = {
    id,
    createdAt,
    sha256,
    sizeBytes: fileBytes.length,
    rowCounts,
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), { mode: 0o600 });

  db.prepare(
    `INSERT INTO backup_records (
      id, file_path, manifest_path, sha256, size_bytes, row_counts_json, verification_status, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
  ).run(id, backupFilePath, manifestPath, sha256, fileBytes.length, JSON.stringify(rowCounts), createdBy || null, createdAt);

  return {
    id,
    filePath: backupFilePath,
    manifestPath,
    sha256,
    sizeBytes: fileBytes.length,
    rowCounts,
    verifiedAt: null,
    verificationStatus: 'pending',
    createdAt,
  };
}

export function verifyAndRestoreBackupToTemp(backupId: string): {
  ok: boolean;
  backupId: string;
  checksumMatch: boolean;
  integrityCheck: string;
  restoredRowCounts: Record<string, number>;
  error?: string;
} {
  const row = db.prepare(`SELECT * FROM backup_records WHERE id = ?`).get(backupId) as
    | {
        id: string;
        file_path: string;
        manifest_path: string;
        sha256: string;
        row_counts_json: string;
      }
    | undefined;

  if (!row) {
    throw new Error('Backup record not found.');
  }

  const now = new Date().toISOString();
  if (!fs.existsSync(row.file_path)) {
    db.prepare(`UPDATE backup_records SET verification_status = 'failed', verified_at = ? WHERE id = ?`).run(now, row.id);
    return {
      ok: false,
      backupId: row.id,
      checksumMatch: false,
      integrityCheck: 'missing_file',
      restoredRowCounts: {},
      error: 'Backup database file missing on disk.',
    };
  }

  const actualSha = crypto.createHash('sha256').update(fs.readFileSync(row.file_path)).digest('hex');
  if (actualSha !== row.sha256) {
    db.prepare(`UPDATE backup_records SET verification_status = 'failed', verified_at = ? WHERE id = ?`).run(now, row.id);
    recordSecurityEvent({
      severity: 'critical',
      eventType: 'backup_checksum_mismatch',
      resourceType: 'backup',
      resourceId: row.id,
      details: { expectedSha: row.sha256, actualSha },
    });
    return {
      ok: false,
      backupId: row.id,
      checksumMatch: false,
      integrityCheck: 'skipped_checksum_failed',
      restoredRowCounts: {},
      error: 'Backup SHA-256 checksum verification failed (file corrupted or tampered).',
    };
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zapp-bkp-verify-'));
  const tempDbPath = path.join(tempDir, 'restore-verify.db');
  let restoredDb: Database.Database | null = null;
  try {
    fs.copyFileSync(row.file_path, tempDbPath);
    restoredDb = new Database(tempDbPath, { readonly: true });
    const integrity = restoredDb.pragma('integrity_check', { simple: true }) as string;
    const restoredRowCounts = collectCoreTableCounts(restoredDb);
    const expectedCounts = JSON.parse(row.row_counts_json || '{}') as Record<string, number>;

    const countsMatch = Object.entries(expectedCounts).every(
      ([tbl, expected]) => restoredRowCounts[tbl] === expected
    );
    const ok = integrity === 'ok' && countsMatch;

    db.prepare(`UPDATE backup_records SET verification_status = ?, verified_at = ? WHERE id = ?`).run(
      ok ? 'verified' : 'failed',
      now,
      row.id
    );

    return {
      ok,
      backupId: row.id,
      checksumMatch: true,
      integrityCheck: String(integrity),
      restoredRowCounts,
      ...(ok ? {} : { error: 'Restored backup failed integrity or row-count verification.' }),
    };
  } finally {
    try {
      restoredDb?.close();
    } catch {}
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

export function listBackups(): BackupSummary[] {
  const rows = db
    .prepare(`SELECT * FROM backup_records ORDER BY created_at DESC LIMIT 30`)
    .all() as Array<{
    id: string;
    file_path: string;
    manifest_path: string;
    sha256: string;
    size_bytes: number;
    row_counts_json: string;
    verified_at: string | null;
    verification_status: 'pending' | 'verified' | 'failed';
    created_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    filePath: r.file_path,
    manifestPath: r.manifest_path,
    sha256: r.sha256,
    sizeBytes: r.size_bytes,
    rowCounts: JSON.parse(r.row_counts_json || '{}'),
    verifiedAt: r.verified_at,
    verificationStatus: r.verification_status,
    createdAt: r.created_at,
  }));
}
