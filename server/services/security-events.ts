import crypto from 'node:crypto';
import { db } from '../db.ts';
import { redactSecretsInText, safeFetchHttps } from '../tools/security.ts';

export type SecurityEventSeverity = 'info' | 'warning' | 'high' | 'critical';

export interface SecurityEventInput {
  severity: SecurityEventSeverity;
  eventType: string;
  userId?: string | null;
  ipAddress?: string | null;
  resourceType?: string | null;
  resourceId?: string | null;
  details?: Record<string, unknown>;
}

export interface SecurityEventRecord {
  id: string;
  severity: SecurityEventSeverity;
  event_type: string;
  user_id: string | null;
  ip_address: string | null;
  resource_type: string | null;
  resource_id: string | null;
  details_json: string;
  alert_dispatched: number;
  created_at: string;
}

export function recordSecurityEvent(input: SecurityEventInput): { id: string; alertDispatched: boolean } {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const safeDetails = redactSecretsInText(JSON.stringify(input.details || {})).slice(0, 2000);

  let alertDispatched = false;
  const webhookUrl = process.env.SECURITY_ALERT_WEBHOOK_URL?.trim();
  if (webhookUrl && (input.severity === 'high' || input.severity === 'critical')) {
    alertDispatched = true;
    // Dispatch asynchronously with SSRF protection; never block request path
    void safeFetchHttps(
      webhookUrl,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'ZappAI-SecurityAlert/1.0',
        },
        body: JSON.stringify({
          id,
          severity: input.severity,
          eventType: input.eventType,
          userId: input.userId || null,
          resourceType: input.resourceType || null,
          resourceId: input.resourceId || null,
          details: JSON.parse(safeDetails || '{}'),
          timestamp: now,
        }),
      },
      undefined,
      5000
    ).catch(() => {
      // Alert webhook errors must not crash application flows
    });
  }

  try {
    db.prepare(`
      INSERT INTO security_events (
        id, severity, event_type, user_id, ip_address, resource_type, resource_id, details_json, alert_dispatched, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      input.severity,
      String(input.eventType || 'unknown').slice(0, 80),
      input.userId || null,
      input.ipAddress || null,
      input.resourceType || null,
      input.resourceId || null,
      safeDetails,
      alertDispatched ? 1 : 0,
      now
    );
  } catch {
    // Do not crash caller if DB unavailable during shutdown
  }

  return { id, alertDispatched };
}

export function listSecurityEvents(params: {
  severity?: SecurityEventSeverity;
  limit?: number;
} = {}): Array<SecurityEventRecord & { details: Record<string, unknown> }> {
  const limit = Math.max(1, Math.min(200, Number(params.limit || 50)));
  const rows = params.severity
    ? (db
        .prepare(`SELECT * FROM security_events WHERE severity = ? ORDER BY created_at DESC LIMIT ?`)
        .all(params.severity, limit) as SecurityEventRecord[])
    : (db
        .prepare(`SELECT * FROM security_events ORDER BY created_at DESC LIMIT ?`)
        .all(limit) as SecurityEventRecord[]);

  return rows.map((r) => {
    let details: Record<string, unknown> = {};
    try {
      details = JSON.parse(r.details_json || '{}') as Record<string, unknown>;
    } catch {
      details = {};
    }
    return { ...r, details };
  });
}
