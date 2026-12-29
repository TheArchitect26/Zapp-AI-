import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { db, enforceStrictDataPermissions } from '../db.ts';
import { recordSecurityEvent } from './security-events.ts';
import { recordIncident } from './incident-monitor.ts';

const BACKUPS_DIR = path.resolve(process.cwd(), 'data', 'backups');
const ENCRYPTION_MAGIC = Buffer.from('ZENC1', 'ascii'); // 5-byte magic header
const IV_LENGTH = 12; // 96-bit GCM IV
const AUTH_TAG_LENGTH = 16; // 128-bit GCM auth tag

const CORE_TABLES = [
  'users',
  'conversations',
  'messages',
  'projects',
  'documents',
  'tool_policies',
  'integration_connections',
  'zapp_owner_messages',
  'zapp_decision_logs',
  'zapp_audit_reports',
  'zapp_calibration_outcomes',
  'zapp_research_index',
  'zkn_sources',
  'zkn_documents',
  'zkn_evidence_ledger',
  'cerebral_memory',
  'cerebral_improvements',
  'cerebral_predictions',
] as const;

export interface BackupSummary {
  id: string;
  filePath: string;
  manifestPath: string;
  sha256: string;
  plaintextSha256?: string;
  encrypted: boolean;
  sizeBytes: number;
  rowCounts: Record<string, number>;
  verifiedAt: string | null;
  verificationStatus: 'pending' | 'verified' | 'failed';
  createdAt: string;
}

export interface BackupManifest {
  id: string;
  createdAt: string;
  sha256: string;
  plaintextSha256: string;
  encrypted: boolean;
  algorithm: 'aes-256-gcm' | 'none';
  sizeBytes: number;
  rowCounts: Record<string, number>;
}

function getBackupEncryptionKey(): Buffer | null {
  const raw = (process.env.BACKUP_ENCRYPTION_KEY || '').trim();
  if (!raw || raw.length < 16) return null;
  return crypto.createHash('sha256').update(raw, 'utf8').digest();
}

export function isBackupEncryptionConfigured(): boolean {
  return getBackupEncryptionKey() !== null;
}

function encryptBackupBuffer(plaintext: Buffer, key: Buffer): Buffer {
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([ENCRYPTION_MAGIC, iv, authTag, ciphertext]);
}

function decryptBackupBuffer(payload: Buffer, key: Buffer): Buffer {
  const headerLen = ENCRYPTION_MAGIC.length + IV_LENGTH + AUTH_TAG_LENGTH;
  if (payload.length <= headerLen || !payload.subarray(0, ENCRYPTION_MAGIC.length).equals(ENCRYPTION_MAGIC)) {
    throw new Error('Encrypted backup header is invalid or corrupted.');
  }
  const ivStart = ENCRYPTION_MAGIC.length;
  const tagStart = ivStart + IV_LENGTH;
  const dataStart = tagStart + AUTH_TAG_LENGTH;
  const iv = payload.subarray(ivStart, tagStart);
  const authTag = payload.subarray(tagStart, dataStart);
  const ciphertext = payload.subarray(dataStart);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

function collectCoreTableCounts(conn: Database.Database): Record<string, number> {
  const existing = new Set<string>(
    (
      conn.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{
        name: string;
      }>
    ).map((r) => r.name)
  );
  const counts: Record<string, number> = {};
  for (const tbl of CORE_TABLES) {
    if (!existing.has(tbl)) continue;
    const r = conn.prepare(`SELECT COUNT(*) AS c FROM "${tbl}"`).get() as { c: number };
    counts[tbl] = Number(r?.c || 0);
  }
  return counts;
}

function readManifestSafe(manifestPath: string): BackupManifest | null {
  try {
    if (!fs.existsSync(manifestPath)) return null;
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as BackupManifest;
  } catch {
    return null;
  }
}

export async function createSqliteBackup(createdBy?: string | null): Promise<BackupSummary> {
  fs.mkdirSync(BACKUPS_DIR, { recursive: true, mode: 0o700 });
  enforceStrictDataPermissions();

  const id = `bkp-${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}`;
  const rawDbPath = path.resolve(BACKUPS_DIR, `${id}.db`);
  const encDbPath = path.resolve(BACKUPS_DIR, `${id}.db.enc`);
  const manifestPath = path.resolve(BACKUPS_DIR, `${id}.manifest.json`);

  // Online WAL-safe consistent snapshot via better-sqlite3 native SQLite backup API
  await db.backup(rawDbPath);
  fs.chmodSync(rawDbPath, 0o600);

  let snapshotConn: Database.Database | null = null;
  let rowCounts: Record<string, number>;
  try {
    snapshotConn = new Database(rawDbPath, { readonly: true });
    const integrity = snapshotConn.pragma('integrity_check', { simple: true }) as string;
    if (String(integrity) !== 'ok') {
      throw new Error(`SQLite backup snapshot failed integrity check: ${String(integrity)}`);
    }
    rowCounts = collectCoreTableCounts(snapshotConn);
  } finally {
    try {
      snapshotConn?.close();
    } catch (closeErr) {
      console.warn('[backup] Error closing snapshot DB:', closeErr instanceof Error ? closeErr.message : String(closeErr));
    }
  }

  const plaintextBytes = fs.readFileSync(rawDbPath);
  const plaintextSha256 = crypto.createHash('sha256').update(plaintextBytes).digest('hex');

  const encKey = getBackupEncryptionKey();
  let finalFilePath = rawDbPath;
  let finalBytes: Buffer = Buffer.from(plaintextBytes);
  let encrypted = false;
  let algorithm: 'aes-256-gcm' | 'none' = 'none';

  if (encKey) {
    finalBytes = Buffer.from(encryptBackupBuffer(plaintextBytes, encKey));
    fs.writeFileSync(encDbPath, finalBytes, { mode: 0o600 });
    fs.rmSync(rawDbPath, { force: true });
    finalFilePath = encDbPath;
    encrypted = true;
    algorithm = 'aes-256-gcm';
  }

  const fileSha256 = crypto.createHash('sha256').update(finalBytes).digest('hex');
  const createdAt = new Date().toISOString();

  const manifest: BackupManifest = {
    id,
    createdAt,
    sha256: fileSha256,
    plaintextSha256,
    encrypted,
    algorithm,
    sizeBytes: finalBytes.length,
    rowCounts,
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), { mode: 0o600 });

  let validCreatedBy: string | null = null;
  if (createdBy) {
    const userRow = db
      .prepare(`SELECT id FROM users WHERE id = ? OR email = ? LIMIT 1`)
      .get(createdBy, createdBy) as { id: string } | undefined;
    validCreatedBy = userRow?.id || null;
  }

  db.prepare(
    `INSERT INTO backup_records (
      id, file_path, manifest_path, sha256, size_bytes, row_counts_json, verification_status, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
  ).run(
    id,
    finalFilePath,
    manifestPath,
    fileSha256,
    finalBytes.length,
    JSON.stringify(rowCounts),
    validCreatedBy,
    createdAt
  );

  return {
    id,
    filePath: finalFilePath,
    manifestPath,
    sha256: fileSha256,
    plaintextSha256,
    encrypted,
    sizeBytes: finalBytes.length,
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
  encrypted: boolean;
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
  const manifest = readManifestSafe(row.manifest_path);
  const isEncrypted = Boolean(manifest?.encrypted || row.file_path.endsWith('.enc'));

  if (!fs.existsSync(row.file_path)) {
    db.prepare(`UPDATE backup_records SET verification_status = 'failed', verified_at = ? WHERE id = ?`).run(now, row.id);
    recordIncident({
      sourceType: 'db_failure',
      severity: 'high',
      component: 'backup-service',
      errorMessage: `Backup file missing on disk for ${row.id}.`,
    });
    return {
      ok: false,
      backupId: row.id,
      checksumMatch: false,
      encrypted: isEncrypted,
      integrityCheck: 'missing_file',
      restoredRowCounts: {},
      error: 'Backup database file missing on disk.',
    };
  }

  const diskBytes = fs.readFileSync(row.file_path);
  const actualSha = crypto.createHash('sha256').update(diskBytes).digest('hex');
  if (actualSha !== row.sha256) {
    db.prepare(`UPDATE backup_records SET verification_status = 'failed', verified_at = ? WHERE id = ?`).run(now, row.id);
    recordSecurityEvent({
      severity: 'critical',
      eventType: 'backup_checksum_mismatch',
      resourceType: 'backup',
      resourceId: row.id,
      details: { expectedSha: row.sha256, actualSha },
    });
    recordIncident({
      sourceType: 'db_failure',
      severity: 'critical',
      component: 'backup-service',
      errorMessage: `Backup SHA-256 checksum mismatch detected for ${row.id}.`,
    });
    return {
      ok: false,
      backupId: row.id,
      checksumMatch: false,
      encrypted: isEncrypted,
      integrityCheck: 'skipped_checksum_failed',
      restoredRowCounts: {},
      error: 'Backup SHA-256 checksum verification failed (file corrupted or tampered).',
    };
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zapp-bkp-verify-'));
  const tempDbPath = path.join(tempDir, 'restore-verify.db');
  let restoredDb: Database.Database | null = null;
  try {
    let sqliteBytes = diskBytes;
    if (isEncrypted) {
      const encKey = getBackupEncryptionKey();
      if (!encKey) {
        db.prepare(`UPDATE backup_records SET verification_status = 'failed', verified_at = ? WHERE id = ?`).run(now, row.id);
        return {
          ok: false,
          backupId: row.id,
          checksumMatch: true,
          encrypted: true,
          integrityCheck: 'missing_encryption_key',
          restoredRowCounts: {},
          error: 'BACKUP_ENCRYPTION_KEY is not configured; cannot decrypt encrypted backup for verification.',
        };
      }
      sqliteBytes = Buffer.from(decryptBackupBuffer(diskBytes, encKey));
      if (manifest?.plaintextSha256) {
        const plainSha = crypto.createHash('sha256').update(sqliteBytes).digest('hex');
        if (plainSha !== manifest.plaintextSha256) {
          throw new Error('Decrypted backup plaintext SHA-256 does not match manifest.');
        }
      }
    }

    fs.writeFileSync(tempDbPath, sqliteBytes, { mode: 0o600 });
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

    if (!ok) {
      recordIncident({
        sourceType: 'db_failure',
        severity: 'high',
        component: 'backup-service',
        errorMessage: `Backup ${row.id} failed isolated restore check (integrity=${String(integrity)}, countsMatch=${countsMatch}).`,
      });
    }

    return {
      ok,
      backupId: row.id,
      checksumMatch: true,
      encrypted: isEncrypted,
      integrityCheck: String(integrity),
      restoredRowCounts,
      ...(ok ? {} : { error: 'Restored backup failed integrity or row-count verification.' }),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    db.prepare(`UPDATE backup_records SET verification_status = 'failed', verified_at = ? WHERE id = ?`).run(now, row.id);
    recordSecurityEvent({
      severity: 'high',
      eventType: 'backup_verification_failed',
      resourceType: 'backup',
      resourceId: row.id,
      details: { error: msg.slice(0, 200), encrypted: isEncrypted },
    });
    recordIncident({
      sourceType: 'db_failure',
      severity: 'high',
      component: 'backup-service',
      errorMessage: `Backup verification exception for ${row.id}: ${msg.slice(0, 180)}`,
    });
    return {
      ok: false,
      backupId: row.id,
      checksumMatch: true,
      encrypted: isEncrypted,
      integrityCheck: 'decrypt_or_open_failed',
      restoredRowCounts: {},
      error: msg,
    };
  } finally {
    try {
      restoredDb?.close();
    } catch (closeErr) {
      console.warn('[backup] Error closing temp restore DB:', closeErr instanceof Error ? closeErr.message : String(closeErr));
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

/**
 * Removes old backup files & DB rows beyond retention policy while always preserving
 * at least the newest verified backup.
 */
export function pruneOldBackups(options?: {
  retainCount?: number;
  retainDays?: number;
}): { prunedIds: string[]; keptCount: number } {
  const retainCount = Math.max(
    1,
    Number(options?.retainCount ?? process.env.BACKUP_RETAIN_COUNT ?? 14)
  );
  const retainDays = Math.max(
    1,
    Number(options?.retainDays ?? process.env.BACKUP_RETAIN_DAYS ?? 30)
  );
  const cutoffMs = Date.now() - retainDays * 24 * 60 * 60 * 1000;

  const rows = db
    .prepare(`SELECT id, file_path, manifest_path, verification_status, created_at FROM backup_records ORDER BY created_at DESC`)
    .all() as Array<{
    id: string;
    file_path: string;
    manifest_path: string;
    verification_status: string;
    created_at: string;
  }>;

  const latestVerifiedId = rows.find((r) => r.verification_status === 'verified')?.id || null;
  const prunedIds: string[] = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.id === latestVerifiedId) continue;
    const ageExceeded = new Date(row.created_at).getTime() < cutoffMs;
    const countExceeded = i >= retainCount;
    if (!ageExceeded && !countExceeded) continue;

    try {
      if (row.file_path && fs.existsSync(row.file_path)) fs.rmSync(row.file_path, { force: true });
      if (row.manifest_path && fs.existsSync(row.manifest_path)) fs.rmSync(row.manifest_path, { force: true });
    } catch (rmErr) {
      console.warn('[backup] Failed removing expired backup artifact:', rmErr instanceof Error ? rmErr.message : String(rmErr));
    }
    db.prepare(`DELETE FROM backup_records WHERE id = ?`).run(row.id);
    prunedIds.push(row.id);
  }

  return { prunedIds, keptCount: rows.length - prunedIds.length };
}

/**
 * End-to-end automated backup workflow: creates online WAL-safe snapshot, encrypts at rest
 * if BACKUP_ENCRYPTION_KEY is configured, verifies via isolated temp decrypt+restore,
 * and prunes expired backups only after a verified backup succeeds.
 */
export async function createAndVerifyBackup(createdBy = 'scheduler'): Promise<{
  backup: BackupSummary;
  verification: ReturnType<typeof verifyAndRestoreBackupToTemp>;
  pruned: { prunedIds: string[]; keptCount: number };
}> {
  try {
    const backup = await createSqliteBackup(createdBy);
    const verification = verifyAndRestoreBackupToTemp(backup.id);
    const pruned = verification.ok ? pruneOldBackups() : { prunedIds: [], keptCount: listBackups().length };
    const refreshed = listBackups().find((b) => b.id === backup.id) || {
      ...backup,
      verificationStatus: verification.ok ? ('verified' as const) : ('failed' as const),
      verifiedAt: new Date().toISOString(),
    };
    return { backup: refreshed, verification, pruned };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    recordIncident({
      sourceType: 'scheduled_task',
      severity: 'critical',
      component: 'backup-scheduler',
      errorMessage: `Automated backup failed: ${msg.slice(0, 200)}`,
    });
    recordSecurityEvent({
      severity: 'high',
      eventType: 'backup_creation_failed',
      resourceType: 'backup',
      details: { error: msg.slice(0, 200) },
    });
    throw err;
  }
}

let backupSchedulerTimer: NodeJS.Timeout | null = null;

export function startAutomatedBackupScheduler(intervalMs?: number): void {
  if (backupSchedulerTimer) return;
  if (process.env.NODE_ENV === 'test') return;
  const envHours = Number(process.env.BACKUP_INTERVAL_HOURS || 6);
  const safeMs = Math.max(
    15 * 60 * 1000,
    Number.isFinite(intervalMs) && intervalMs ? intervalMs : envHours * 60 * 60 * 1000
  );

  // Trigger an initial verification backup shortly after boot if none is verified yet
  const existingVerified = db
    .prepare(`SELECT COUNT(*) as c FROM backup_records WHERE verification_status = 'verified'`)
    .get() as { c: number };
  if (Number(existingVerified?.c || 0) === 0) {
    const bootTimer = setTimeout(() => {
      void createAndVerifyBackup('boot-scheduler').catch((err) => {
        console.error('[backup] Initial scheduled backup failed:', err instanceof Error ? err.message : String(err));
      });
    }, 30_000);
    bootTimer.unref?.();
  }

  backupSchedulerTimer = setInterval(() => {
    void createAndVerifyBackup('scheduler').catch((err) => {
      console.error('[backup] Scheduled backup failed:', err instanceof Error ? err.message : String(err));
    });
  }, safeMs);
  backupSchedulerTimer.unref?.();
}

export function listBackups(): BackupSummary[] {
  const rows = db
    .prepare(`SELECT * FROM backup_records ORDER BY created_at DESC LIMIT 50`)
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

  return rows.map((r) => {
    const manifest = readManifestSafe(r.manifest_path);
    return {
      id: r.id,
      filePath: r.file_path,
      manifestPath: r.manifest_path,
      sha256: r.sha256,
      plaintextSha256: manifest?.plaintextSha256,
      encrypted: Boolean(manifest?.encrypted || r.file_path.endsWith('.enc')),
      sizeBytes: r.size_bytes,
      rowCounts: JSON.parse(r.row_counts_json || '{}'),
      verifiedAt: r.verified_at,
      verificationStatus: r.verification_status,
      createdAt: r.created_at,
    };
  });
}
