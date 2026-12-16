import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db, getSetting, uploadsRootDir, withSqliteBusyRetry } from '../db.ts';
import { hashToken } from '../auth.ts';
import { recordSecurityEvent } from './security-events.ts';

export type CodeExecGovernanceMode = 'sandboxed' | 'approval_only' | 'disabled';

export interface BetaGovernanceConfig {
  betaModeEnabled: boolean;
  betaInviteOnly: boolean;
  globalAiKillSwitch: boolean;
  globalToolsKillSwitch: boolean;
  codeExecMode: CodeExecGovernanceMode;
  maxAutonomousSteps: number;
  dailyCostLimitUsd: number;
  dailyMaxRequests: number;
  retentionDaysLogs: number;
  retentionDaysSessions: number;
}

export function getBetaGovernanceConfig(): BetaGovernanceConfig {
  const strictEnv = process.env.BETA_STRICT_MODE === 'true';
  const rawCodeExec = getSetting('beta_code_exec_mode', strictEnv ? 'approval_only' : 'sandboxed');
  const codeExecMode: CodeExecGovernanceMode =
    rawCodeExec === 'disabled' || rawCodeExec === 'approval_only' || rawCodeExec === 'sandboxed'
      ? rawCodeExec
      : 'sandboxed';

  return {
    betaModeEnabled: getSetting('beta_mode_enabled', strictEnv ? 'true' : 'false') === 'true',
    betaInviteOnly: getSetting('beta_invite_only', strictEnv ? 'true' : 'false') === 'true',
    globalAiKillSwitch: getSetting('global_ai_kill_switch', 'false') === 'true',
    globalToolsKillSwitch: getSetting('global_tools_kill_switch', 'false') === 'true',
    codeExecMode,
    maxAutonomousSteps: Math.max(1, Math.min(20, Number(getSetting('beta_max_autonomous_steps', '4')) || 4)),
    dailyCostLimitUsd: Math.max(0.05, Number(getSetting('beta_daily_cost_limit_usd', '2.50')) || 2.5),
    dailyMaxRequests: Math.max(1, Number(getSetting('beta_daily_max_requests', '150')) || 150),
    retentionDaysLogs: Math.max(7, Number(getSetting('retention_days_logs', '30')) || 30),
    retentionDaysSessions: Math.max(1, Number(getSetting('retention_days_sessions', '14')) || 14),
  };
}

export function updateBetaGovernanceConfig(
  patch: Partial<{
    betaModeEnabled: boolean;
    betaInviteOnly: boolean;
    globalAiKillSwitch: boolean;
    globalToolsKillSwitch: boolean;
    codeExecMode: CodeExecGovernanceMode;
    maxAutonomousSteps: number;
    dailyCostLimitUsd: number;
    dailyMaxRequests: number;
    retentionDaysLogs: number;
    retentionDaysSessions: number;
  }>,
  adminUserId?: string
): BetaGovernanceConfig {
  const upsert = db.prepare(
    `INSERT INTO system_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  );
  const tx = db.transaction(() => {
    if (patch.betaModeEnabled !== undefined) upsert.run('beta_mode_enabled', String(Boolean(patch.betaModeEnabled)));
    if (patch.betaInviteOnly !== undefined) upsert.run('beta_invite_only', String(Boolean(patch.betaInviteOnly)));
    if (patch.globalAiKillSwitch !== undefined) upsert.run('global_ai_kill_switch', String(Boolean(patch.globalAiKillSwitch)));
    if (patch.globalToolsKillSwitch !== undefined) upsert.run('global_tools_kill_switch', String(Boolean(patch.globalToolsKillSwitch)));
    if (patch.codeExecMode && ['sandboxed', 'approval_only', 'disabled'].includes(patch.codeExecMode)) {
      upsert.run('beta_code_exec_mode', patch.codeExecMode);
    }
    if (patch.maxAutonomousSteps !== undefined && Number.isFinite(patch.maxAutonomousSteps)) {
      upsert.run('beta_max_autonomous_steps', String(Math.max(1, Math.min(20, Math.round(patch.maxAutonomousSteps)))));
    }
    if (patch.dailyCostLimitUsd !== undefined && Number.isFinite(patch.dailyCostLimitUsd)) {
      upsert.run('beta_daily_cost_limit_usd', String(Math.max(0.05, Number(patch.dailyCostLimitUsd))));
    }
    if (patch.dailyMaxRequests !== undefined && Number.isFinite(patch.dailyMaxRequests)) {
      upsert.run('beta_daily_max_requests', String(Math.max(1, Math.round(patch.dailyMaxRequests))));
    }
    if (patch.retentionDaysLogs !== undefined && Number.isFinite(patch.retentionDaysLogs)) {
      upsert.run('retention_days_logs', String(Math.max(7, Math.round(patch.retentionDaysLogs))));
    }
    if (patch.retentionDaysSessions !== undefined && Number.isFinite(patch.retentionDaysSessions)) {
      upsert.run('retention_days_sessions', String(Math.max(1, Math.round(patch.retentionDaysSessions))));
    }
  });
  withSqliteBusyRetry(() => tx.immediate());

  if (patch.globalAiKillSwitch !== undefined || patch.globalToolsKillSwitch !== undefined || patch.betaModeEnabled !== undefined) {
    recordSecurityEvent({
      severity: patch.globalAiKillSwitch || patch.globalToolsKillSwitch ? 'high' : 'info',
      eventType: 'beta_governance_updated',
      userId: adminUserId || null,
      resourceType: 'system_settings',
      details: patch as Record<string, unknown>,
    });
  }

  return getBetaGovernanceConfig();
}

export function applyControlledBetaProfile(adminUserId?: string): BetaGovernanceConfig {
  return updateBetaGovernanceConfig(
    {
      betaModeEnabled: true,
      betaInviteOnly: true,
      globalAiKillSwitch: false,
      globalToolsKillSwitch: false,
      codeExecMode: 'approval_only',
      maxAutonomousSteps: 4,
      dailyCostLimitUsd: 1.5,
      dailyMaxRequests: 100,
      retentionDaysLogs: 30,
      retentionDaysSessions: 14,
    },
    adminUserId
  );
}

export function checkAndConsumeDailyQuota(params: {
  userId: string;
  userRole: 'admin' | 'user';
  kind: 'chat' | 'tool' | 'sandbox';
  estimatedCostUsd?: number;
}): { allowed: boolean; reason?: string; code?: string } {
  const cfg = getBetaGovernanceConfig();
  if (cfg.globalAiKillSwitch && params.kind === 'chat') {
    return {
      allowed: false,
      code: 'GLOBAL_AI_KILL_SWITCH',
      reason: 'AI inference is temporarily paused by administrator emergency kill switch.',
    };
  }
  if (cfg.globalToolsKillSwitch && (params.kind === 'tool' || params.kind === 'sandbox')) {
    return {
      allowed: false,
      code: 'GLOBAL_TOOLS_KILL_SWITCH',
      reason: 'Tool execution is temporarily paused by administrator emergency kill switch.',
    };
  }

  const dayUtc = new Date().toISOString().slice(0, 10);
  const now = new Date().toISOString();
  const costDelta = Math.max(0, Number(params.estimatedCostUsd || 0));

  const tx = db.transaction((): { allowed: boolean; reason?: string; code?: string } => {
    db.prepare(
      `INSERT OR IGNORE INTO daily_usage_quotas (user_id, day_utc, request_count, tool_count, sandbox_count, estimated_cost_usd, updated_at)
       VALUES (?, ?, 0, 0, 0, 0, ?)`
    ).run(params.userId, dayUtc, now);

    const row = db
      .prepare(`SELECT * FROM daily_usage_quotas WHERE user_id = ? AND day_utc = ?`)
      .get(params.userId, dayUtc) as {
      request_count: number;
      tool_count: number;
      sandbox_count: number;
      estimated_cost_usd: number;
    };

    const effectiveReqCap = params.userRole === 'admin' ? Math.max(1000, cfg.dailyMaxRequests * 5) : cfg.dailyMaxRequests;
    const effectiveCostCap = params.userRole === 'admin' ? Math.max(25, cfg.dailyCostLimitUsd * 10) : cfg.dailyCostLimitUsd;

    if (cfg.betaModeEnabled || cfg.dailyCostLimitUsd < 100) {
      if (params.kind === 'chat' && row.request_count >= effectiveReqCap) {
        return {
          allowed: false,
          code: 'BETA_DAILY_REQUEST_CAP',
          reason: `Controlled beta daily request quota (${effectiveReqCap}) reached.`,
        };
      }
      if (row.estimated_cost_usd + costDelta > effectiveCostCap) {
        return {
          allowed: false,
          code: 'BETA_DAILY_COST_CAP',
          reason: `Controlled beta daily cost safety cap ($${effectiveCostCap.toFixed(2)}) reached.`,
        };
      }
    }

    const reqInc = params.kind === 'chat' ? 1 : 0;
    const toolInc = params.kind === 'tool' ? 1 : 0;
    const sandboxInc = params.kind === 'sandbox' ? 1 : 0;

    db.prepare(
      `UPDATE daily_usage_quotas
       SET request_count = request_count + ?,
           tool_count = tool_count + ?,
           sandbox_count = sandbox_count + ?,
           estimated_cost_usd = estimated_cost_usd + ?,
           updated_at = ?
       WHERE user_id = ? AND day_utc = ?`
    ).run(reqInc, toolInc, sandboxInc, costDelta, now, params.userId, dayUtc);

    return { allowed: true };
  });

  const outcome = withSqliteBusyRetry(() => tx.immediate());
  if (!outcome.allowed) {
    recordSecurityEvent({
      severity: 'warning',
      eventType: 'quota_or_killswitch_triggered',
      userId: params.userId,
      details: { kind: params.kind, code: outcome.code, reason: outcome.reason },
    });
  }
  return outcome;
}

export function createBetaInvite(params: {
  email?: string | null;
  maxUses?: number;
  expiresInDays?: number;
  createdBy: string;
}): {
  id: string;
  inviteCode: string;
  email: string | null;
  maxUses: number;
  expiresAt: string;
} {
  const id = crypto.randomUUID();
  const rawCode = `ZAPP-BETA-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
  const codeHash = hashToken(rawCode);
  const now = new Date();
  const days = Math.max(1, Math.min(90, Number(params.expiresInDays || 14)));
  const expiresAt = new Date(now.getTime() + days * 24 * 60 * 60 * 1000).toISOString();
  const normalizedEmail = params.email?.trim() ? params.email.trim().toLowerCase() : null;
  const maxUses = Math.max(1, Math.min(100, Number(params.maxUses || 1)));

  db.prepare(
    `INSERT INTO beta_invites (id, code_hash, code_prefix, email, max_uses, uses_count, expires_at, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`
  ).run(id, codeHash, rawCode.slice(0, 14), normalizedEmail, maxUses, expiresAt, params.createdBy, now.toISOString());

  return {
    id,
    inviteCode: rawCode,
    email: normalizedEmail,
    maxUses,
    expiresAt,
  };
}

export function listBetaInvites() {
  return db
    .prepare(
      `SELECT id, code_prefix, email, max_uses, uses_count, expires_at, revoked_at, created_by, created_at
       FROM beta_invites ORDER BY created_at DESC LIMIT 100`
    )
    .all();
}

export function revokeBetaInvite(id: string): boolean {
  const res = db
    .prepare(`UPDATE beta_invites SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`)
    .run(new Date().toISOString(), id);
  return res.changes > 0;
}

export function validateAndConsumeBetaInvite(params: {
  inviteCode?: string;
  email: string;
}): { ok: boolean; error?: string } {
  const cleanCode = String(params.inviteCode || '').trim().toUpperCase();
  if (!cleanCode) {
    return { ok: false, error: 'Controlled beta is invite-only. Please provide a valid invite code.' };
  }
  const codeHash = hashToken(cleanCode);
  const normalizedEmail = params.email.trim().toLowerCase();
  const now = new Date().toISOString();

  const row = db
    .prepare(`SELECT * FROM beta_invites WHERE code_hash = ?`)
    .get(codeHash) as
    | {
        id: string;
        email: string | null;
        max_uses: number;
        uses_count: number;
        expires_at: string | null;
        revoked_at: string | null;
      }
    | undefined;

  if (!row || row.revoked_at) {
    return { ok: false, error: 'Invalid or revoked beta invite code.' };
  }
  if (row.expires_at && row.expires_at <= now) {
    return { ok: false, error: 'This beta invite code has expired.' };
  }
  if (row.email && row.email !== normalizedEmail) {
    return { ok: false, error: 'This beta invite code is bound to another email address.' };
  }

  const upd = db
    .prepare(
      `UPDATE beta_invites
       SET uses_count = uses_count + 1
       WHERE id = ? AND revoked_at IS NULL AND uses_count < max_uses`
    )
    .run(row.id);

  if (upd.changes !== 1) {
    return { ok: false, error: 'Beta invite code has reached its maximum usage limit.' };
  }
  return { ok: true };
}

export function purgeRetentionData(): {
  expiredSessionsDeleted: number;
  oldToolLogsDeleted: number;
  oldErrorLogsDeleted: number;
  oldUsageLogsDeleted: number;
  expiredNoncesDeleted: number;
} {
  const cfg = getBetaGovernanceConfig();
  const now = new Date();
  const nowIso = now.toISOString();
  const logCutoff = new Date(now.getTime() - cfg.retentionDaysLogs * 24 * 60 * 60 * 1000).toISOString();

  const sDel = db.prepare(`DELETE FROM sessions WHERE expires_at <= ?`).run(nowIso).changes;
  const nDel = db.prepare(`DELETE FROM oauth_consumed_nonces WHERE expires_at <= ?`).run(nowIso).changes;
  const tDel = db.prepare(`DELETE FROM tool_execution_logs WHERE created_at < ?`).run(logCutoff).changes;
  const eDel = db.prepare(`DELETE FROM error_logs WHERE created_at < ?`).run(logCutoff).changes;
  const uDel = db.prepare(`DELETE FROM usage_logs WHERE created_at < ?`).run(logCutoff).changes;

  return {
    expiredSessionsDeleted: sDel,
    oldToolLogsDeleted: tDel,
    oldErrorLogsDeleted: eDel,
    oldUsageLogsDeleted: uDel,
    expiredNoncesDeleted: nDel,
  };
}

export function purgeUserOwnedData(userId: string): { deletedRecords: Record<string, number> } {
  const counts: Record<string, number> = {};
  const tx = db.transaction(() => {
    counts.messages = db.prepare(`DELETE FROM messages WHERE user_id = ?`).run(userId).changes;
    counts.conversations = db.prepare(`DELETE FROM conversations WHERE user_id = ?`).run(userId).changes;
    counts.documents = db.prepare(`DELETE FROM documents WHERE user_id = ?`).run(userId).changes;
    counts.projects = db.prepare(`DELETE FROM projects WHERE user_id = ?`).run(userId).changes;
    counts.memories = db.prepare(`DELETE FROM user_memories WHERE user_id = ?`).run(userId).changes;
    counts.connections = db.prepare(`DELETE FROM integration_connections WHERE user_id = ?`).run(userId).changes;
    counts.workflows = db.prepare(`DELETE FROM automation_workflows WHERE user_id = ?`).run(userId).changes;
    counts.browserSessions = db.prepare(`DELETE FROM browser_sessions WHERE user_id = ?`).run(userId).changes;
    counts.toolApprovals = db.prepare(`DELETE FROM tool_approvals WHERE user_id = ?`).run(userId).changes;
    counts.toolLogs = db.prepare(`DELETE FROM tool_execution_logs WHERE user_id = ?`).run(userId).changes;
  });
  withSqliteBusyRetry(() => tx.immediate());

  try {
    const cleanUser = userId.replace(/[^a-zA-Z0-9._-]/g, '_');
    const userDir = path.resolve(uploadsRootDir, cleanUser);
    if (userDir.startsWith(path.resolve(uploadsRootDir) + path.sep) && fs.existsSync(userDir)) {
      fs.rmSync(userDir, { recursive: true, force: true });
    }
  } catch {
    // ignore cleanup error
  }

  recordSecurityEvent({
    severity: 'info',
    eventType: 'user_privacy_purge',
    userId,
    resourceType: 'user',
    resourceId: userId,
    details: counts,
  });

  return { deletedRecords: counts };
}
