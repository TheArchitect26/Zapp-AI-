import crypto from 'crypto';
import { db, withSqliteBusyRetry } from '../db.ts';

export interface AuditLogEntry {
  id: string;
  actor_user_id: string | null;
  actor_email: string;
  actor_role: string;
  action: string;
  resource_type: string;
  resource_id: string | null;
  ip_address: string | null;
  status: 'success' | 'denied' | 'failed';
  details_json: string | null;
  created_at: string;
}

const REDACTED_KEYS_RE = /(password|secret|token|apikey|api_key|authorization|signature|cookie|credential|private_key)/i;

function sanitizeDetails(details: Record<string, unknown> | undefined): string | null {
  if (!details) return null;
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(details)) {
    if (REDACTED_KEYS_RE.test(key)) {
      cleaned[key] = '[REDACTED]';
    } else if (typeof value === 'string') {
      cleaned[key] = value.slice(0, 320);
    } else {
      cleaned[key] = value;
    }
  }
  return JSON.stringify(cleaned).slice(0, 2000);
}

export function recordAuditLog(params: {
  actorUserId?: string | null;
  actorEmail?: string;
  actorRole?: string;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  ipAddress?: string | null;
  status?: 'success' | 'denied' | 'failed';
  details?: Record<string, unknown>;
}): AuditLogEntry {
  const entry: AuditLogEntry = {
    id: crypto.randomUUID(),
    actor_user_id: params.actorUserId || null,
    actor_email: (params.actorEmail || '').slice(0, 160),
    actor_role: (params.actorRole || 'user').slice(0, 32),
    action: params.action.slice(0, 120),
    resource_type: params.resourceType.slice(0, 80),
    resource_id: params.resourceId ? params.resourceId.slice(0, 128) : null,
    ip_address: params.ipAddress ? params.ipAddress.slice(0, 64) : null,
    status: params.status || 'success',
    details_json: sanitizeDetails(params.details),
    created_at: new Date().toISOString(),
  };

  withSqliteBusyRetry(() => {
    db.prepare(`
      INSERT INTO admin_audit_logs (
        id, actor_user_id, actor_email, actor_role, action, resource_type, resource_id,
        ip_address, status, details_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      entry.id,
      entry.actor_user_id,
      entry.actor_email,
      entry.actor_role,
      entry.action,
      entry.resource_type,
      entry.resource_id,
      entry.ip_address,
      entry.status,
      entry.details_json,
      entry.created_at
    );
  });

  return entry;
}

export function listAuditLogs(filters?: {
  action?: string;
  resourceType?: string;
  status?: string;
  actorUserId?: string;
  limit?: number;
  offset?: number;
}): { logs: Array<Omit<AuditLogEntry, 'details_json'> & { details: Record<string, unknown> | null }>; total: number } {
  const actionLike = filters?.action?.trim() ? `%${filters.action.trim()}%` : null;
  const resourceType = filters?.resourceType?.trim() || null;
  const status = filters?.status && ['success', 'denied', 'failed'].includes(filters.status) ? filters.status : null;
  const actorUserId = filters?.actorUserId?.trim() || null;
  const limit = Math.max(1, Math.min(200, Number(filters?.limit || 50)));
  const offset = Math.max(0, Number(filters?.offset || 0));

  const totalRow = db
    .prepare(
      `SELECT COUNT(*) as total FROM admin_audit_logs
       WHERE (? IS NULL OR action LIKE ?)
         AND (? IS NULL OR resource_type = ?)
         AND (? IS NULL OR status = ?)
         AND (? IS NULL OR actor_user_id = ?)`
    )
    .get(actionLike, actionLike, resourceType, resourceType, status, status, actorUserId, actorUserId) as {
    total: number;
  };

  const rows = db
    .prepare(
      `SELECT * FROM admin_audit_logs
       WHERE (? IS NULL OR action LIKE ?)
         AND (? IS NULL OR resource_type = ?)
         AND (? IS NULL OR status = ?)
         AND (? IS NULL OR actor_user_id = ?)
       ORDER BY created_at DESC LIMIT ? OFFSET ?`
    )
    .all(
      actionLike,
      actionLike,
      resourceType,
      resourceType,
      status,
      status,
      actorUserId,
      actorUserId,
      limit,
      offset
    ) as AuditLogEntry[];

  const logs = rows.map((row) => {
    let details: Record<string, unknown> | null = null;
    if (row.details_json) {
      try {
        details = JSON.parse(row.details_json) as Record<string, unknown>;
      } catch {
        details = null;
      }
    }
    const { details_json: _ignored, ...rest } = row;
    return { ...rest, details };
  });

  return { logs, total: totalRow.total };
}
