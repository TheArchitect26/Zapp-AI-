import crypto from 'crypto';
import { hashToken, sanitizeUser } from '../auth.ts';
import { db, withSqliteBusyRetry } from '../db.ts';
import { recordAuditLog } from '../services/audit-service.ts';
import type { LanguageCode, SafeUser, UserRecord } from '../types.ts';
import { normalizeWaId } from './config.ts';
import { maskWaId } from './security.ts';

export interface WhatsAppUserRecord {
  wa_id: string;
  phone_number_display: string;
  profile_name: string;
  shadow_user_id: string;
  linked_user_id: string | null;
  active_conversation_id: string | null;
  voice_replies_enabled: number;
  preferred_language: LanguageCode;
  is_blocked: number;
  last_inbound_at: string | null;
  last_outbound_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface WhatsAppLinkCodeRow {
  id: string;
  code_hash: string;
  user_id: string;
  wa_id: string | null;
  expires_at: string;
  consumed_at: string | null;
  attempts: number;
  created_at: string;
}

export class WhatsAppLinkError extends Error {
  statusCode: number;
  code: string;
  constructor(message: string, statusCode = 400, code = 'LINK_ERROR') {
    super(message);
    this.name = 'WhatsAppLinkError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

const LINK_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const LINK_CODE_TTL_MS = 10 * 60 * 1000;
const MAX_LINK_ATTEMPTS = 5;

function generateReadableCode(length = 8): string {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += LINK_CODE_ALPHABET[bytes[i] % LINK_CODE_ALPHABET.length];
  }
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

function normalizeLinkCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Resolves a WhatsApp sender (`wa_id`) to an isolated shadow account unless explicitly verified & linked.
 * Never automatically merges accounts by phone/email without short-lived code confirmation.
 */
export function resolveOrCreateWhatsAppUser(params: {
  waId: string;
  profileName?: string;
  phoneDisplay?: string;
}): { waUser: WhatsAppUserRecord; effectiveUser: SafeUser; isLinked: boolean } {
  const cleanWaId = normalizeWaId(params.waId);
  if (!cleanWaId) {
    throw new Error('Invalid WhatsApp sender ID.');
  }

  return withSqliteBusyRetry(() => {
    const now = new Date().toISOString();
    const cleanProfileName = (params.profileName || '').trim().slice(0, 100);
    const cleanPhoneDisplay = (params.phoneDisplay || maskWaId(cleanWaId)).slice(0, 32);

    // Fast read-only path when sender already exists and needs no profile/link mutation
    const existingFast = db
      .prepare(`SELECT * FROM whatsapp_users WHERE wa_id = ?`)
      .get(cleanWaId) as WhatsAppUserRecord | undefined;

    if (
      existingFast &&
      (!cleanProfileName || cleanProfileName === existingFast.profile_name)
    ) {
      if (existingFast.linked_user_id) {
        const linked = db
          .prepare(`SELECT * FROM users WHERE id = ? AND status = 'active'`)
          .get(existingFast.linked_user_id) as UserRecord | undefined;
        if (linked) {
          return {
            waUser: existingFast,
            effectiveUser: sanitizeUser(linked),
            isLinked: true,
          };
        }
      } else {
        const shadowRow = db
          .prepare(`SELECT * FROM users WHERE id = ?`)
          .get(existingFast.shadow_user_id) as UserRecord | undefined;
        if (shadowRow) {
          return {
            waUser: existingFast,
            effectiveUser: sanitizeUser(shadowRow),
            isLinked: false,
          };
        }
      }
    }

    // Short synchronous IMMEDIATE transaction acquires RESERVED write lock upfront,
    // avoiding SQLite DEFERRED snapshot-upgrade SQLITE_BUSY under concurrent webhooks/workers.
    const resolveTx = db.transaction((): { waUser: WhatsAppUserRecord; effectiveRow: UserRecord; isLinked: boolean } => {
      let waRow = db
        .prepare(`SELECT * FROM whatsapp_users WHERE wa_id = ?`)
        .get(cleanWaId) as WhatsAppUserRecord | undefined;

      if (!waRow) {
        const shadowUserId = crypto.randomUUID();
        // Virtual locked credential: cannot authenticate via web email/password login
        const lockedPasswordHash = `!wa_locked_${crypto.randomBytes(32).toString('hex')}`;
        const shadowEmail = `wa_${cleanWaId}@whatsapp.zapp.local`;
        const displayName = (cleanProfileName || `WhatsApp ${maskWaId(cleanWaId)}`).trim().slice(0, 100);

        db.prepare(`
          INSERT INTO users (
            id, email, password_hash, full_name, role, plan_tier, preferred_language,
            theme_preference, memory_enabled, status, created_at, last_login_at
          ) VALUES (?, ?, ?, ?, 'user', 'free', 'en', 'dark', 1, 'active', ?, ?)
        `).run(shadowUserId, shadowEmail, lockedPasswordHash, displayName, now, now);

        db.prepare(`
          INSERT INTO whatsapp_users (
            wa_id, phone_number_display, profile_name, shadow_user_id, linked_user_id,
            active_conversation_id, voice_replies_enabled, preferred_language, is_blocked,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, NULL, NULL, 0, 'en', 0, ?, ?)
        `).run(
          cleanWaId,
          cleanPhoneDisplay,
          cleanProfileName,
          shadowUserId,
          now,
          now
        );

        waRow = db
          .prepare(`SELECT * FROM whatsapp_users WHERE wa_id = ?`)
          .get(cleanWaId) as WhatsAppUserRecord;
      } else if (cleanProfileName && cleanProfileName !== waRow.profile_name) {
        db.prepare(`UPDATE whatsapp_users SET profile_name = ?, updated_at = ? WHERE wa_id = ?`).run(
          cleanProfileName,
          now,
          cleanWaId
        );
        waRow = db
          .prepare(`SELECT * FROM whatsapp_users WHERE wa_id = ?`)
          .get(cleanWaId) as WhatsAppUserRecord;
      }

      let effectiveRow: UserRecord | undefined;
      let isLinked = false;

      if (waRow.linked_user_id) {
        const linked = db
          .prepare(`SELECT * FROM users WHERE id = ? AND status = 'active'`)
          .get(waRow.linked_user_id) as UserRecord | undefined;
        if (linked) {
          effectiveRow = linked;
          isLinked = true;
        } else {
          // Clear stale or suspended link safely
          db.prepare(`UPDATE whatsapp_users SET linked_user_id = NULL, active_conversation_id = NULL, updated_at = ? WHERE wa_id = ?`).run(
            now,
            cleanWaId
          );
          waRow = db
            .prepare(`SELECT * FROM whatsapp_users WHERE wa_id = ?`)
            .get(cleanWaId) as WhatsAppUserRecord;
        }
      }

      if (!effectiveRow) {
        effectiveRow = db
          .prepare(`SELECT * FROM users WHERE id = ?`)
          .get(waRow.shadow_user_id) as UserRecord | undefined;
      }

      if (!effectiveRow) {
        throw new Error(`Shadow user record missing for WhatsApp sender ${maskWaId(cleanWaId)}.`);
      }

      return { waUser: waRow, effectiveRow, isLinked };
    });

    const resolved = resolveTx.immediate();
    return {
      waUser: resolved.waUser,
      effectiveUser: sanitizeUser(resolved.effectiveRow),
      isLinked: resolved.isLinked,
    };
  });
}

export function touchWhatsAppInboundTimestamp(waId: string, nowIso = new Date().toISOString()): void {
  withSqliteBusyRetry(() => {
    db.prepare(`UPDATE whatsapp_users SET last_inbound_at = ?, updated_at = ? WHERE wa_id = ?`).run(
      nowIso,
      nowIso,
      waId
    );
  });
}

export function touchWhatsAppOutboundTimestamp(waId: string, nowIso = new Date().toISOString()): void {
  withSqliteBusyRetry(() => {
    db.prepare(`UPDATE whatsapp_users SET last_outbound_at = ?, updated_at = ? WHERE wa_id = ?`).run(
      nowIso,
      nowIso,
      waId
    );
  });
}

export function setWhatsAppActiveConversation(waId: string, conversationId: string | null): void {
  withSqliteBusyRetry(() => {
    db.prepare(`UPDATE whatsapp_users SET active_conversation_id = ?, updated_at = ? WHERE wa_id = ?`).run(
      conversationId,
      new Date().toISOString(),
      waId
    );
  });
}

export function setWhatsAppVoicePreference(waId: string, enabled: boolean): void {
  withSqliteBusyRetry(() => {
    db.prepare(`UPDATE whatsapp_users SET voice_replies_enabled = ?, updated_at = ? WHERE wa_id = ?`).run(
      enabled ? 1 : 0,
      new Date().toISOString(),
      waId
    );
  });
}

export function setWhatsAppLanguagePreference(waId: string, language: LanguageCode): void {
  withSqliteBusyRetry(() => {
    db.prepare(`UPDATE whatsapp_users SET preferred_language = ?, updated_at = ? WHERE wa_id = ?`).run(
      language,
      new Date().toISOString(),
      waId
    );
  });
}

export function setWhatsAppBlocked(waId: string, blocked: boolean): void {
  withSqliteBusyRetry(() => {
    db.prepare(`UPDATE whatsapp_users SET is_blocked = ?, updated_at = ? WHERE wa_id = ?`).run(
      blocked ? 1 : 0,
      new Date().toISOString(),
      waId
    );
  });
}

/**
 * Generates a short-lived single-use verification code for the authenticated web user to send via WhatsApp.
 */
export function createWhatsAppLinkCode(params: {
  userId: string;
  targetWaId?: string;
}): { code: string; expiresAt: string; instruction: string } {
  const now = Date.now();
  const createdAt = new Date(now).toISOString();
  const expiresAt = new Date(now + LINK_CODE_TTL_MS).toISOString();
  const targetWa = params.targetWaId ? normalizeWaId(params.targetWaId) : null;
  if (params.targetWaId && !targetWa) {
    throw new WhatsAppLinkError('Invalid WhatsApp phone number format (use E.164 digits, e.g. 27821234567).', 400, 'INVALID_PHONE');
  }

  const code = generateReadableCode(8);
  const codeHash = hashToken(`wa-link:${normalizeLinkCode(code)}`);

  const tx = db.transaction(() => {
    // Expire any previous unconsumed codes for this user so only the latest code works
    db.prepare(`
      UPDATE whatsapp_link_codes
      SET consumed_at = ?
      WHERE user_id = ? AND consumed_at IS NULL
    `).run(createdAt, params.userId);

    db.prepare(`
      INSERT INTO whatsapp_link_codes (id, code_hash, user_id, wa_id, expires_at, consumed_at, attempts, created_at)
      VALUES (?, ?, ?, ?, ?, NULL, 0, ?)
    `).run(crypto.randomUUID(), codeHash, params.userId, targetWa, expiresAt, createdAt);
  });

  withSqliteBusyRetry(() => tx.immediate());

  return {
    code,
    expiresAt,
    instruction: `Send "LINK ${code}" to Zapp AI on WhatsApp within 10 minutes to link your account.`,
  };
}

/**
 * Redeems a verification code submitted from WhatsApp (`LINK <CODE>`).
 * Enforces expiry, single-use atomicity, phone lock (if specified), attempt caps, and thread isolation.
 */
export function redeemWhatsAppLinkCode(params: {
  waId: string;
  rawCode: string;
  profileName?: string;
}): { linkedUser: SafeUser; waId: string } {
  const cleanWaId = normalizeWaId(params.waId);
  if (!cleanWaId) {
    throw new WhatsAppLinkError('Invalid WhatsApp sender ID.', 400, 'INVALID_WA_ID');
  }

  const normalized = normalizeLinkCode(params.rawCode);
  if (normalized.length < 6 || normalized.length > 16) {
    throw new WhatsAppLinkError('Invalid verification code format. Send: LINK XXXX-XXXX', 400, 'INVALID_CODE_FORMAT');
  }

  // Ensure a whatsapp_users row exists before linking
  resolveOrCreateWhatsAppUser({ waId: cleanWaId, profileName: params.profileName });

  const nowIso = new Date().toISOString();
  const codeHash = hashToken(`wa-link:${normalized}`);

  const codeRow = withSqliteBusyRetry(() =>
    db
      .prepare(`SELECT * FROM whatsapp_link_codes WHERE code_hash = ?`)
      .get(codeHash) as WhatsAppLinkCodeRow | undefined
  );

  if (!codeRow) {
    // Increment attempt counter on any recent active code targeting this wa_id if applicable
    withSqliteBusyRetry(() => {
      db.prepare(`
        UPDATE whatsapp_link_codes
        SET attempts = attempts + 1
        WHERE wa_id = ? AND consumed_at IS NULL AND expires_at > ?
      `).run(cleanWaId, nowIso);
    });
    throw new WhatsAppLinkError('That verification code was not recognised. Request a new code in Zapp AI web settings.', 404, 'CODE_NOT_FOUND');
  }

  if (codeRow.consumed_at) {
    throw new WhatsAppLinkError('This verification code has already been used.', 409, 'CODE_ALREADY_USED');
  }
  if (codeRow.attempts >= MAX_LINK_ATTEMPTS) {
    throw new WhatsAppLinkError('This verification code is locked due to too many failed attempts. Please generate a new one.', 429, 'CODE_LOCKED');
  }
  if (codeRow.expires_at <= nowIso) {
    throw new WhatsAppLinkError('This verification code has expired. Please generate a fresh code inside Zapp AI.', 410, 'CODE_EXPIRED');
  }
  if (codeRow.wa_id && codeRow.wa_id !== cleanWaId) {
    withSqliteBusyRetry(() => {
      db.prepare(`UPDATE whatsapp_link_codes SET attempts = attempts + 1 WHERE id = ?`).run(codeRow.id);
    });
    throw new WhatsAppLinkError('This verification code belongs to a different phone number.', 403, 'PHONE_MISMATCH');
  }

  const targetUser = withSqliteBusyRetry(() =>
    db
      .prepare(`SELECT * FROM users WHERE id = ? AND status = 'active'`)
      .get(codeRow.user_id) as UserRecord | undefined
  );

  if (!targetUser) {
    throw new WhatsAppLinkError('Target Zapp AI account is inactive or unavailable.', 403, 'ACCOUNT_UNAVAILABLE');
  }

  const linkTx = db.transaction(() => {
    const upd = db
      .prepare(`UPDATE whatsapp_link_codes SET consumed_at = ?, wa_id = ? WHERE id = ? AND consumed_at IS NULL`)
      .run(nowIso, cleanWaId, codeRow.id);
    if (upd.changes !== 1) {
      throw new WhatsAppLinkError('Verification code was already redeemed.', 409, 'CODE_ALREADY_USED');
    }

    // Enforce 1:1 isolation: unlink any previous WhatsApp sender linked to this web account
    db.prepare(`
      UPDATE whatsapp_users
      SET linked_user_id = NULL, active_conversation_id = NULL, updated_at = ?
      WHERE linked_user_id = ? AND wa_id != ?
    `).run(nowIso, targetUser.id, cleanWaId);

    // Attach this wa_id and reset active_conversation_id so shadow chat does not bleed into web account
    db.prepare(`
      UPDATE whatsapp_users
      SET linked_user_id = ?, active_conversation_id = NULL, updated_at = ?
      WHERE wa_id = ?
    `).run(targetUser.id, nowIso, cleanWaId);
  });

  withSqliteBusyRetry(() => linkTx.immediate());

  recordAuditLog({
    actorUserId: targetUser.id,
    actorEmail: targetUser.email,
    actorRole: targetUser.role,
    action: 'whatsapp.account.link',
    resourceType: 'whatsapp_user',
    resourceId: maskWaId(cleanWaId),
    status: 'success',
  });

  return { linkedUser: sanitizeUser(targetUser), waId: cleanWaId };
}

export function unlinkWhatsAppForUser(userId: string): boolean {
  const nowIso = new Date().toISOString();
  const rows = withSqliteBusyRetry(() =>
    db.transaction(() => {
      const linkedRows = db
        .prepare(`SELECT wa_id FROM whatsapp_users WHERE linked_user_id = ?`)
        .all(userId) as Array<{ wa_id: string }>;

      if (linkedRows.length === 0) return linkedRows;

      db.prepare(`
        UPDATE whatsapp_users
        SET linked_user_id = NULL, active_conversation_id = NULL, updated_at = ?
        WHERE linked_user_id = ?
      `).run(nowIso, userId);

      return linkedRows;
    }).immediate()
  );

  if (rows.length === 0) return false;

  for (const r of rows) {
    recordAuditLog({
      actorUserId: userId,
      action: 'whatsapp.account.unlink',
      resourceType: 'whatsapp_user',
      resourceId: maskWaId(r.wa_id),
      status: 'success',
    });
  }
  return true;
}

export function unlinkWhatsAppByWaId(waId: string): boolean {
  const cleanWaId = normalizeWaId(waId);
  if (!cleanWaId) return false;

  const prevLinkedUserId = withSqliteBusyRetry(() =>
    db.transaction(() => {
      const existing = db
        .prepare(`SELECT linked_user_id FROM whatsapp_users WHERE wa_id = ?`)
        .get(cleanWaId) as { linked_user_id: string | null } | undefined;

      if (!existing || !existing.linked_user_id) return null;

      db.prepare(`
        UPDATE whatsapp_users
        SET linked_user_id = NULL, active_conversation_id = NULL, updated_at = ?
        WHERE wa_id = ?
      `).run(new Date().toISOString(), cleanWaId);

      return existing.linked_user_id;
    }).immediate()
  );

  if (!prevLinkedUserId) return false;

  recordAuditLog({
    actorUserId: prevLinkedUserId,
    action: 'whatsapp.account.unlink',
    resourceType: 'whatsapp_user',
    resourceId: maskWaId(cleanWaId),
    status: 'success',
  });
  return true;
}

export function getWhatsAppStatusForUser(userId: string): {
  linked: boolean;
  maskedPhone: string | null;
  voiceRepliesEnabled: boolean;
  preferredLanguage: string | null;
  lastInboundAt: string | null;
} {
  const row = withSqliteBusyRetry(() =>
    db
      .prepare(`SELECT * FROM whatsapp_users WHERE linked_user_id = ?`)
      .get(userId) as WhatsAppUserRecord | undefined
  );

  if (!row) {
    return {
      linked: false,
      maskedPhone: null,
      voiceRepliesEnabled: false,
      preferredLanguage: null,
      lastInboundAt: null,
    };
  }

  return {
    linked: true,
    maskedPhone: maskWaId(row.wa_id),
    voiceRepliesEnabled: Boolean(row.voice_replies_enabled),
    preferredLanguage: row.preferred_language,
    lastInboundAt: row.last_inbound_at,
  };
}
