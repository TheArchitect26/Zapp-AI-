import crypto from 'node:crypto';
import { db, withSqliteBusyRetry } from '../db.ts';
import { redactSecretsInText } from '../tools/security.ts';
import type {
  CerebralMemoryCategory,
  CerebralMemoryEntry,
  CerebralNotification,
} from '../../shared/cerebral.ts';

function computeFingerprint(category: string, keyText: string): string {
  const normalized = String(keyText || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .slice(0, 240);
  return crypto.createHash('sha256').update(`${category}::${normalized}`).digest('hex').slice(0, 16);
}

function mapMemoryRow(r: Record<string, unknown>): CerebralMemoryEntry {
  return {
    id: String(r.id),
    category: String(r.category) as CerebralMemoryCategory,
    outcomeStatus: String(r.outcome_status || 'info') as CerebralMemoryEntry['outcomeStatus'],
    fingerprint: String(r.fingerprint || ''),
    title: String(r.title),
    content: String(r.content),
    tags: JSON.parse(String(r.tags_json || '[]')),
    sourceRef: String(r.source_ref || ''),
    confidence: Number(r.confidence ?? 0.8),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

export function recordCerebralMemory(input: {
  category: CerebralMemoryCategory;
  outcomeStatus?: CerebralMemoryEntry['outcomeStatus'];
  title: string;
  content: string;
  tags?: string[];
  sourceRef?: string;
  confidence?: number;
  fingerprintKey?: string;
}): CerebralMemoryEntry {
  const title = redactSecretsInText(String(input.title || '').trim()).slice(0, 200);
  const content = redactSecretsInText(String(input.content || '').trim()).slice(0, 6000);
  if (!title || !content) {
    throw new Error('Title and content are required for Cerebral memory.');
  }
  const tags = Array.isArray(input.tags)
    ? input.tags.map((t) => String(t).trim().toLowerCase().slice(0, 40)).filter(Boolean).slice(0, 20)
    : [];
  const confidence = Math.max(0, Math.min(1, Number.isFinite(input.confidence) ? Number(input.confidence) : 0.8));
  const outcomeStatus = input.outcomeStatus || 'info';
  const fingerprint = computeFingerprint(input.category, input.fingerprintKey || title);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  withSqliteBusyRetry(() => {
    db.prepare(`
      INSERT INTO cerebral_memory (
        id, category, outcome_status, fingerprint, title, content,
        tags_json, source_ref, confidence, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      input.category,
      outcomeStatus,
      fingerprint,
      title,
      content,
      JSON.stringify(tags),
      redactSecretsInText(String(input.sourceRef || '')).slice(0, 240),
      confidence,
      now,
      now
    );
  });

  return {
    id,
    category: input.category,
    outcomeStatus,
    fingerprint,
    title,
    content,
    tags,
    sourceRef: String(input.sourceRef || '').slice(0, 240),
    confidence,
    createdAt: now,
    updatedAt: now,
  };
}

export function listCerebralMemory(options?: {
  category?: CerebralMemoryCategory;
  outcomeStatus?: CerebralMemoryEntry['outcomeStatus'];
  limit?: number;
}): CerebralMemoryEntry[] {
  const cat = options?.category || null;
  const outStatus = options?.outcomeStatus || null;
  const safeLimit = Math.max(1, Math.min(200, Math.floor(options?.limit ?? 50)));
  const rows = db
    .prepare(
      `SELECT * FROM cerebral_memory
       WHERE (? IS NULL OR category = ?)
         AND (? IS NULL OR outcome_status = ?)
       ORDER BY updated_at DESC LIMIT ?`
    )
    .all(cat, cat, outStatus, outStatus, safeLimit) as Array<Record<string, unknown>>;
  return rows.map(mapMemoryRow);
}

export function searchCerebralMemory(query: string, limit = 25): CerebralMemoryEntry[] {
  const q = `%${String(query || '').trim().toLowerCase()}%`;
  if (q === '%%') return listCerebralMemory({ limit });
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const rows = db
    .prepare(
      `SELECT * FROM cerebral_memory
       WHERE LOWER(title) LIKE ? OR LOWER(content) LIKE ? OR LOWER(tags_json) LIKE ?
       ORDER BY updated_at DESC LIMIT ?`
    )
    .all(q, q, q, safeLimit) as Array<Record<string, unknown>>;
  return rows.map(mapMemoryRow);
}

/**
 * Checks whether a similar proposal or experiment already failed or was rolled back so
 * Cerebral avoids repeatedly proposing previously failed approaches.
 */
export function findPriorFailedAttempt(titleOrTopic: string): CerebralMemoryEntry | null {
  const tokens = String(titleOrTopic || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 4);
  if (tokens.length === 0) return null;

  const failedRows = db
    .prepare(
      `SELECT * FROM cerebral_memory
       WHERE outcome_status IN ('failed', 'rolled_back') OR category = 'failed_experiment'
       ORDER BY updated_at DESC LIMIT 80`
    )
    .all() as Array<Record<string, unknown>>;

  for (const row of failedRows) {
    const entry = mapMemoryRow(row);
    const hay = `${entry.title} ${entry.content} ${entry.tags.join(' ')}`.toLowerCase();
    const hits = tokens.filter((t) => hay.includes(t)).length;
    if (hits >= Math.min(2, tokens.length) && hits / tokens.length >= 0.5) {
      return entry;
    }
  }
  return null;
}

export function recordCerebralNotification(input: {
  severity: CerebralNotification['severity'];
  category: CerebralNotification['category'];
  title: string;
  detail: string;
  sourceRef?: string;
}): CerebralNotification {
  const title = redactSecretsInText(String(input.title || '').trim()).slice(0, 180);
  const detail = redactSecretsInText(String(input.detail || '').trim()).slice(0, 1500);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  withSqliteBusyRetry(() => {
    db.prepare(`
      INSERT INTO cerebral_notifications (
        id, severity, category, title, detail, source_ref, is_read, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, 0, ?)
    `).run(id, input.severity, input.category, title, detail, String(input.sourceRef || '').slice(0, 200), now);
  });

  return {
    id,
    severity: input.severity,
    category: input.category,
    title,
    detail,
    sourceRef: String(input.sourceRef || '').slice(0, 200),
    isRead: false,
    createdAt: now,
  };
}

export function listCerebralNotifications(options?: { unreadOnly?: boolean; limit?: number }): CerebralNotification[] {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(options?.limit ?? 30)));
  const rows = options?.unreadOnly
    ? (db.prepare(`SELECT * FROM cerebral_notifications WHERE is_read = 0 ORDER BY created_at DESC LIMIT ?`).all(safeLimit) as Array<Record<string, unknown>>)
    : (db.prepare(`SELECT * FROM cerebral_notifications ORDER BY created_at DESC LIMIT ?`).all(safeLimit) as Array<Record<string, unknown>>);
  return rows.map((r) => ({
    id: String(r.id),
    severity: String(r.severity) as CerebralNotification['severity'],
    category: String(r.category) as CerebralNotification['category'],
    title: String(r.title),
    detail: String(r.detail),
    sourceRef: String(r.source_ref || ''),
    isRead: Boolean(r.is_read),
    createdAt: String(r.created_at),
  }));
}

export function markCerebralNotificationRead(id: string): boolean {
  const res = withSqliteBusyRetry(() =>
    db.prepare(`UPDATE cerebral_notifications SET is_read = 1 WHERE id = ?`).run(id)
  );
  return res.changes > 0;
}
