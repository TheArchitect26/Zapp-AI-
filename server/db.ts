import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { KNOWLEDGE_CONNECTORS } from '../shared/zkn-connectors.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const UPLOADS_DIR = path.resolve(DATA_DIR, 'uploads');

const WORKSPACE_ARTIFACTS_DIR = path.resolve(DATA_DIR, 'workspace-artifacts');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}
if (!fs.existsSync(WORKSPACE_ARTIFACTS_DIR)) {
  fs.mkdirSync(WORKSPACE_ARTIFACTS_DIR, { recursive: true });
}

function resolveDatabaseFilePath(): string {
  const raw = process.env.DATABASE_URL?.trim();
  if (!raw) {
    return path.resolve(DATA_DIR, 'zapp.db');
  }
  if (raw.startsWith('file://')) {
    try {
      return path.resolve(new URL(raw).pathname);
    } catch {
      return path.resolve(DATA_DIR, 'zapp.db');
    }
  }
  const stripped = raw.replace(/^file:/, '').trim();
  return path.resolve(process.cwd(), stripped || path.join('data', 'zapp.db'));
}

export const dbPath = resolveDatabaseFilePath();
const DB_PARENT_DIR = path.dirname(dbPath);
if (!fs.existsSync(DB_PARENT_DIR)) {
  fs.mkdirSync(DB_PARENT_DIR, { recursive: true });
}
export const uploadsRootDir = UPLOADS_DIR;
export const workspaceArtifactsRootDir = WORKSPACE_ARTIFACTS_DIR;

export function isSqliteBusyError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = 'code' in err ? String((err as { code?: unknown }).code || '') : '';
  const msg = err instanceof Error ? err.message : String(err);
  return (
    code === 'SQLITE_BUSY' ||
    code === 'SQLITE_BUSY_SNAPSHOT' ||
    code === 'SQLITE_BUSY_RECOVERY' ||
    code === 'SQLITE_LOCKED' ||
    /database is locked|database is busy|SQLITE_BUSY/i.test(msg)
  );
}

function sleepSync(ms: number): void {
  const clamped = Math.max(1, Math.min(2000, Math.round(ms)));
  try {
    const buf = new Int32Array(new SharedArrayBuffer(4));
    Atomics.wait(buf, 0, 0, clamped);
  } catch {
    const deadline = Date.now() + clamped;
    while (Date.now() < deadline) {
      // bounded synchronous wait fallback
    }
  }
}

export function withSqliteBusyRetry<T>(
  fn: () => T,
  options?: {
    maxRetries?: number;
    baseDelayMs?: number;
    maxDelayMs?: number;
    sleepFn?: (ms: number) => void;
  }
): T {
  const maxRetries = Math.max(0, Math.min(20, options?.maxRetries ?? 8));
  const baseDelayMs = Math.max(1, options?.baseDelayMs ?? 15);
  const maxDelayMs = Math.max(baseDelayMs, options?.maxDelayMs ?? 350);
  const sleep = options?.sleepFn ?? sleepSync;

  let attempt = 0;
  while (true) {
    try {
      return fn();
    } catch (err) {
      if (!isSqliteBusyError(err) || attempt >= maxRetries) {
        throw err;
      }
      const exp = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt));
      const jitter = Math.floor(Math.random() * Math.max(2, Math.floor(exp * 0.5)));
      sleep(Math.min(maxDelayMs, exp + jitter));
      attempt += 1;
    }
  }
}

export const db = new Database(dbPath, { timeout: 15000 });
withSqliteBusyRetry(() => {
  db.pragma('busy_timeout = 15000');
  if (String(db.pragma('journal_mode', { simple: true })).toLowerCase() !== 'wal') {
    db.pragma('journal_mode = WAL');
  }
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
});

export function enforceStrictDataPermissions(): void {
  const dirs = [DATA_DIR, UPLOADS_DIR, WORKSPACE_ARTIFACTS_DIR, path.resolve(DATA_DIR, 'backups')];
  for (const dir of dirs) {
    try {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      }
      fs.chmodSync(dir, 0o700);
    } catch {
      // ignore on non-POSIX filesystems
    }
  }
  const dbFiles = [dbPath, `${dbPath}-wal`, `${dbPath}-shm`, path.resolve(DATA_DIR, '.vault_key')];
  for (const file of dbFiles) {
    try {
      if (fs.existsSync(file)) {
        fs.chmodSync(file, 0o600);
      }
    } catch {
      // ignore on non-POSIX filesystems
    }
  }
}

function safeAddColumn(table: string, column: string, columnDef: string): void {
  try {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${columnDef};`);
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!/duplicate column/i.test(msg)) {
      throw err;
    }
  }
}

export interface ZknSeedSummary {
  registeredCount: number;
  seededCount: number;
  enabledCount: number;
  authRequiredCount: number;
  missingConnectorIds: string[];
  ok: boolean;
  error?: string;
}

let dbInitialized = false;
let dbInitializing = false;
let lastDbInitError: string | null = null;
let lastZknSeedSummary: ZknSeedSummary | null = null;

export function getDatabaseInitStatus(): {
  initialized: boolean;
  initializing: boolean;
  lastInitError: string | null;
  zknSeed: ZknSeedSummary | null;
} {
  return {
    initialized: dbInitialized,
    initializing: dbInitializing,
    lastInitError: lastDbInitError,
    zknSeed: lastZknSeedSummary ? { ...lastZknSeedSummary, missingConnectorIds: [...lastZknSeedSummary.missingConnectorIds] } : null,
  };
}

/**
 * Idempotently seeds all configured ZKN connectors from KNOWLEDGE_CONNECTORS into zkn_sources
 * inside an atomic transaction, preserving runtime fields (enabled, cursor_token, etag, sync
 * history, error counters) on existing rows. Verifies persisted records after commit and logs a
 * clear diagnostic message on failure before re-throwing.
 */
export function seedKnowledgeConnectors(): ZknSeedSummary {
  const registeredIds = KNOWLEDGE_CONNECTORS.map((c) => c.id);
  const now = new Date().toISOString();

  try {
    const stmt = db.prepare(`
      INSERT INTO zkn_sources (
        id, display_name, base_endpoint, domains_json, source_type,
        default_licence_class, default_licence_id, auth_env_var, auth_required,
        rate_limit_per_min, schedule_interval_min, base_trust_score, enabled,
        api_terms_note, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        display_name = excluded.display_name,
        base_endpoint = excluded.base_endpoint,
        domains_json = excluded.domains_json,
        source_type = excluded.source_type,
        default_licence_class = excluded.default_licence_class,
        default_licence_id = excluded.default_licence_id,
        auth_env_var = excluded.auth_env_var,
        auth_required = excluded.auth_required,
        rate_limit_per_min = excluded.rate_limit_per_min,
        schedule_interval_min = excluded.schedule_interval_min,
        base_trust_score = excluded.base_trust_score,
        api_terms_note = excluded.api_terms_note,
        updated_at = excluded.updated_at
    `);

    withSqliteBusyRetry(
      () => {
        const tx = db.transaction(() => {
          for (const def of KNOWLEDGE_CONNECTORS) {
            stmt.run(
              def.id,
              def.displayName,
              def.baseEndpoint,
              JSON.stringify(def.domains),
              def.sourceType,
              def.defaultLicenceClass,
              def.defaultLicenceId,
              def.authEnvVar,
              def.authRequired ? 1 : 0,
              def.rateLimitPerMinute,
              def.scheduleIntervalMinutes,
              def.baseTrustScore,
              def.apiTermsNote,
              now
            );
          }
        });
        if (db.inTransaction) {
          tx();
        } else {
          tx.immediate();
        }
      },
      { maxRetries: 12, baseDelayMs: 20, maxDelayMs: 400 }
    );

    const rows = db
      .prepare('SELECT id, enabled, auth_required FROM zkn_sources')
      .all() as Array<{ id: string; enabled: number; auth_required: number }>;
    const persistedIds = new Set(rows.map((r) => String(r.id)));
    const missingConnectorIds = registeredIds.filter((id) => !persistedIds.has(id));
    const ok = missingConnectorIds.length === 0 && rows.length >= registeredIds.length;

    const summary: ZknSeedSummary = {
      registeredCount: registeredIds.length,
      seededCount: rows.length,
      enabledCount: rows.filter((r) => Boolean(r.enabled)).length,
      authRequiredCount: rows.filter((r) => Boolean(r.auth_required)).length,
      missingConnectorIds,
      ok,
      ...(ok ? {} : { error: `Missing persisted ZKN connectors: ${missingConnectorIds.join(', ')}` }),
    };
    lastZknSeedSummary = summary;

    if (!ok) {
      const msg = `[db:zkn-seed] Verification failed (${rows.length}/${registeredIds.length} persisted). Missing: ${missingConnectorIds.join(', ')}`;
      console.error(msg);
      throw new Error(msg);
    }

    return summary;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    lastZknSeedSummary = {
      registeredCount: registeredIds.length,
      seededCount: 0,
      enabledCount: 0,
      authRequiredCount: 0,
      missingConnectorIds: registeredIds,
      ok: false,
      error: message,
    };
    console.error(`[db:zkn-seed] Failed to seed ZKN connector registry into ${dbPath}: ${message}`);
    throw err;
  }
}

export function initDatabase(): void {
  enforceStrictDataPermissions();
  dbInitializing = true;
  try {
    withSqliteBusyRetry(
      () => {
        initDatabaseInner();
      },
      { maxRetries: 14, baseDelayMs: 20, maxDelayMs: 500 }
    );
    dbInitialized = true;
    lastDbInitError = null;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    dbInitialized = false;
    lastDbInitError = message;
    console.error(`[db:init] Database initialization failed (${dbPath}): ${message}`);
    throw err;
  } finally {
    dbInitializing = false;
  }
}

function initDatabaseInner(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      full_name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
      plan_tier TEXT NOT NULL DEFAULT 'free' CHECK (plan_tier IN ('free', 'starter', 'plus', 'pro')),
      preferred_language TEXT NOT NULL DEFAULT 'en',
      theme_preference TEXT NOT NULL DEFAULT 'dark' CHECK (theme_preference IN ('dark', 'light')),
      memory_enabled INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
      created_at TEXT NOT NULL,
      last_login_at TEXT
    );
  `);

  // Safe idempotent migration for pre-existing databases with ('free', 'plus', 'business') constraint
  const existingUsersTable = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'`)
    .get() as { sql?: string } | undefined;

  if (existingUsersTable?.sql && !existingUsersTable.sql.includes("'starter'")) {
    db.pragma('foreign_keys = OFF');
    const migrateUsers = db.transaction(() => {
      db.exec(`
        CREATE TABLE users_migrated (
          id TEXT PRIMARY KEY,
          email TEXT NOT NULL UNIQUE,
          password_hash TEXT NOT NULL,
          full_name TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
          plan_tier TEXT NOT NULL DEFAULT 'free' CHECK (plan_tier IN ('free', 'starter', 'plus', 'pro')),
          preferred_language TEXT NOT NULL DEFAULT 'en',
          theme_preference TEXT NOT NULL DEFAULT 'dark' CHECK (theme_preference IN ('dark', 'light')),
          memory_enabled INTEGER NOT NULL DEFAULT 1,
          status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
          created_at TEXT NOT NULL,
          last_login_at TEXT
        );

        INSERT INTO users_migrated (
          id, email, password_hash, full_name, role, plan_tier,
          preferred_language, theme_preference, memory_enabled, status, created_at, last_login_at
        )
        SELECT
          id, email, password_hash, full_name, role,
          CASE
            WHEN plan_tier = 'business' THEN 'pro'
            WHEN plan_tier IN ('free', 'starter', 'plus', 'pro') THEN plan_tier
            ELSE 'free'
          END,
          preferred_language, theme_preference, memory_enabled, status, created_at, last_login_at
        FROM users;

        DROP TABLE users;
        ALTER TABLE users_migrated RENAME TO users;
      `);
    });
    migrateUsers.immediate();
    db.pragma('foreign_keys = ON');
  }

  safeAddColumn('users', 'beta_access', 'INTEGER NOT NULL DEFAULT 0');

  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      instructions TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'General',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      preset TEXT NOT NULL DEFAULT 'zapp-fast',
      tool_id TEXT,
      is_pinned INTEGER NOT NULL DEFAULT 0,
      is_archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
      content TEXT NOT NULL,
      model_used TEXT,
      provider_used TEXT,
      citations_json TEXT,
      attachments_json TEXT,
      feedback INTEGER NOT NULL DEFAULT 0,
      prompt_tokens INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
      conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
      filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      extracted_text TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      storage_path TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_memories (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      category TEXT NOT NULL DEFAULT 'preference',
      content TEXT NOT NULL,
      source_conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ai_providers (
      id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      env_var_name TEXT NOT NULL,
      base_url TEXT NOT NULL DEFAULT '',
      is_enabled INTEGER NOT NULL DEFAULT 1,
      priority INTEGER NOT NULL DEFAULT 1,
      available_models_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS model_routing (
      preset_id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      description TEXT NOT NULL,
      primary_provider_id TEXT NOT NULL REFERENCES ai_providers(id),
      primary_model TEXT NOT NULL,
      fallback_provider_id TEXT REFERENCES ai_providers(id),
      fallback_model TEXT,
      thinking_level TEXT NOT NULL DEFAULT 'LOW',
      enable_search INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS usage_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      provider_id TEXT NOT NULL,
      model_id TEXT NOT NULL,
      preset_id TEXT NOT NULL,
      prompt_tokens INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      estimated_cost_usd REAL NOT NULL DEFAULT 0,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'success',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS error_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      source TEXT NOT NULL,
      provider_id TEXT,
      error_code TEXT,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS model_capabilities (
      id TEXT PRIMARY KEY,
      provider_id TEXT NOT NULL REFERENCES ai_providers(id) ON DELETE CASCADE,
      model_id TEXT NOT NULL,
      display_name TEXT NOT NULL,
      capabilities_json TEXT NOT NULL,
      context_window INTEGER NOT NULL DEFAULT 128000,
      supports_vision INTEGER NOT NULL DEFAULT 0,
      supports_documents INTEGER NOT NULL DEFAULT 1,
      supports_streaming INTEGER NOT NULL DEFAULT 1,
      supports_search INTEGER NOT NULL DEFAULT 0,
      coding_score INTEGER NOT NULL DEFAULT 75,
      reasoning_score INTEGER NOT NULL DEFAULT 75,
      speed_tier TEXT NOT NULL DEFAULT 'balanced' CHECK (speed_tier IN ('fast', 'balanced', 'deliberate')),
      cost_tier TEXT NOT NULL DEFAULT 'standard' CHECK (cost_tier IN ('economy', 'standard', 'premium')),
      input_cost_per_1m_usd REAL NOT NULL DEFAULT 0.15,
      output_cost_per_1m_usd REAL NOT NULL DEFAULT 0.60,
      is_enabled INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS routing_events (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      preset_id TEXT NOT NULL,
      task_type TEXT NOT NULL,
      complexity TEXT NOT NULL,
      selected_provider_id TEXT NOT NULL,
      selected_model_id TEXT NOT NULL,
      was_fallback INTEGER NOT NULL DEFAULT 0,
      fallback_from_provider TEXT,
      estimated_cost_usd REAL NOT NULL DEFAULT 0,
      actual_cost_usd REAL NOT NULL DEFAULT 0,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'success',
      reason_summary TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    -- Subscription Plans, Credit Wallets, Ledger, Reservations & South African Payments
    CREATE TABLE IF NOT EXISTS subscription_plans (
      id TEXT PRIMARY KEY CHECK (id IN ('free', 'starter', 'plus', 'pro')),
      name TEXT NOT NULL,
      tagline TEXT NOT NULL,
      monthly_price_zar REAL NOT NULL DEFAULT 0,
      monthly_credits INTEGER NOT NULL DEFAULT 100,
      ai_cost_target_zar REAL NOT NULL DEFAULT 2,
      features_json TEXT NOT NULL,
      allowed_presets_json TEXT NOT NULL,
      allow_vision INTEGER NOT NULL DEFAULT 0,
      allow_heavy_docs INTEGER NOT NULL DEFAULT 0,
      allow_complex_reasoning INTEGER NOT NULL DEFAULT 0,
      max_credits_per_request INTEGER NOT NULL DEFAULT 20,
      daily_request_limit INTEGER NOT NULL DEFAULT 40,
      is_recommended INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS topup_packages (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      price_zar REAL NOT NULL,
      credits INTEGER NOT NULL,
      expiry_days INTEGER NOT NULL DEFAULT 90,
      is_active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_subscriptions (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      plan_id TEXT NOT NULL REFERENCES subscription_plans(id),
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'past_due', 'cancelled', 'expired')),
      current_period_start TEXT NOT NULL,
      current_period_end TEXT NOT NULL,
      cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
      grace_until TEXT,
      last_payment_status TEXT NOT NULL DEFAULT 'none',
      pending_plan_id TEXT,
      gateway_subscription_ref TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS credit_wallets (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      monthly_credits_allocated INTEGER NOT NULL DEFAULT 0,
      monthly_credits_remaining INTEGER NOT NULL DEFAULT 0,
      monthly_credits_used INTEGER NOT NULL DEFAULT 0,
      topup_credits_remaining INTEGER NOT NULL DEFAULT 0,
      topup_expires_at TEXT,
      period_start TEXT NOT NULL,
      period_end TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS credit_ledger (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      transaction_type TEXT NOT NULL CHECK (transaction_type IN (
        'monthly_allocation', 'usage_deduction', 'refund', 'topup_purchase',
        'promo_credit', 'admin_adjustment', 'expiration'
      )),
      bucket TEXT NOT NULL DEFAULT 'monthly' CHECK (bucket IN ('monthly', 'topup', 'mixed')),
      amount INTEGER NOT NULL,
      balance_before INTEGER NOT NULL,
      balance_after INTEGER NOT NULL,
      reason TEXT NOT NULL,
      user_visible_label TEXT NOT NULL,
      request_id TEXT,
      idempotency_key TEXT UNIQUE,
      status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('pending', 'completed', 'reversed', 'failed')),
      metadata_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS credit_reservations (
      request_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      estimated_credits INTEGER NOT NULL,
      reserved_monthly INTEGER NOT NULL DEFAULT 0,
      reserved_topup INTEGER NOT NULL DEFAULT 0,
      actual_credits INTEGER,
      actual_cost_usd REAL,
      task_category TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'settled', 'refunded', 'expired')),
      created_at TEXT NOT NULL,
      settled_at TEXT
    );

    CREATE TABLE IF NOT EXISTS payment_transactions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('subscription', 'renewal', 'topup')),
      target_id TEXT NOT NULL,
      gateway TEXT NOT NULL,
      gateway_reference TEXT UNIQUE,
      amount_zar REAL NOT NULL,
      fee_zar REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'failed', 'refunded', 'cancelled')),
      failure_reason TEXT,
      verified_at TEXT,
      metadata_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS subscription_history (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      from_plan TEXT,
      to_plan TEXT NOT NULL,
      event_type TEXT NOT NULL,
      status TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_persona_profiles (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      interaction_count INTEGER NOT NULL DEFAULT 0,
      preferred_tone TEXT NOT NULL DEFAULT 'balanced',
      preferred_detail TEXT NOT NULL DEFAULT 'balanced',
      preferred_format TEXT NOT NULL DEFAULT 'structured',
      expertise_level TEXT NOT NULL DEFAULT 'general',
      avg_user_msg_chars INTEGER NOT NULL DEFAULT 0,
      primary_topics_json TEXT NOT NULL DEFAULT '{}',
      persona_notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS project_tasks (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
      conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'done')),
      owner_label TEXT,
      due_date TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      completed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS conversation_summaries (
      conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      summary TEXT NOT NULL DEFAULT '',
      summarized_message_count INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS integration_hooks (
      id TEXT PRIMARY KEY,
      hook_key TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      target_url TEXT NOT NULL DEFAULT '',
      auth_header_name TEXT NOT NULL DEFAULT 'Authorization',
      env_secret_name TEXT NOT NULL DEFAULT '',
      signing_secret_env TEXT NOT NULL DEFAULT '',
      allowed_roles_json TEXT NOT NULL DEFAULT '["admin"]',
      requires_consent INTEGER NOT NULL DEFAULT 1,
      is_enabled INTEGER NOT NULL DEFAULT 0,
      timeout_ms INTEGER NOT NULL DEFAULT 8000,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS webhook_endpoints (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      events_json TEXT NOT NULL DEFAULT '["integration.invoked"]',
      secret_env_var TEXT NOT NULL DEFAULT 'MCY_WEBHOOK_SECRET',
      is_enabled INTEGER NOT NULL DEFAULT 1,
      last_status INTEGER,
      last_triggered_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admin_audit_logs (
      id TEXT PRIMARY KEY,
      actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      actor_email TEXT NOT NULL DEFAULT '',
      actor_role TEXT NOT NULL DEFAULT 'user',
      action TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT,
      ip_address TEXT,
      status TEXT NOT NULL DEFAULT 'success' CHECK (status IN ('success', 'denied', 'failed')),
      details_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS integration_delivery_logs (
      id TEXT PRIMARY KEY,
      hook_key TEXT,
      webhook_id TEXT REFERENCES webhook_endpoints(id) ON DELETE SET NULL,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      direction TEXT NOT NULL DEFAULT 'outbound' CHECK (direction IN ('outbound', 'inbound')),
      status_code INTEGER,
      success INTEGER NOT NULL DEFAULT 0,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      error_message TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS whatsapp_users (
      wa_id TEXT PRIMARY KEY,
      phone_number_display TEXT NOT NULL DEFAULT '',
      profile_name TEXT NOT NULL DEFAULT '',
      shadow_user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      linked_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      active_conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
      voice_replies_enabled INTEGER NOT NULL DEFAULT 0,
      preferred_language TEXT NOT NULL DEFAULT 'en',
      is_blocked INTEGER NOT NULL DEFAULT 0,
      last_inbound_at TEXT,
      last_outbound_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS whatsapp_link_codes (
      id TEXT PRIMARY KEY,
      code_hash TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      wa_id TEXT,
      expires_at TEXT NOT NULL,
      consumed_at TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS whatsapp_messages (
      id TEXT PRIMARY KEY,
      wa_message_id TEXT UNIQUE,
      wa_id TEXT NOT NULL,
      direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
      message_type TEXT NOT NULL,
      conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
      media_id TEXT,
      transcript TEXT,
      body_preview TEXT NOT NULL DEFAULT '',
      delivery_status TEXT NOT NULL DEFAULT 'received',
      error_code TEXT,
      error_message TEXT,
      provider_used TEXT,
      model_used TEXT,
      voice_used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_definitions (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
      slug TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      system_instructions TEXT NOT NULL DEFAULT '',
      preferred_provider_id TEXT,
      preferred_model_id TEXT,
      fallback_provider_id TEXT,
      fallback_model_id TEXT,
      capabilities_json TEXT NOT NULL DEFAULT '[]',
      tool_permissions_json TEXT NOT NULL DEFAULT '[]',
      allowed_tool_ids_json TEXT NOT NULL DEFAULT '[]',
      expected_output_format TEXT NOT NULL DEFAULT 'structured_markdown',
      max_tokens INTEGER NOT NULL DEFAULT 1800,
      timeout_ms INTEGER NOT NULL DEFAULT 30000,
      max_retries INTEGER NOT NULL DEFAULT 1,
      evaluation_criteria_json TEXT NOT NULL DEFAULT '[]',
      is_system INTEGER NOT NULL DEFAULT 1,
      is_enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_workspaces (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
      slug TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'general',
      active_agent_ids_json TEXT NOT NULL DEFAULT '[]',
      default_mode TEXT NOT NULL DEFAULT 'auto' CHECK (default_mode IN ('auto', 'single', 'parallel', 'sequential', 'consensus')),
      review_mode TEXT NOT NULL DEFAULT 'single' CHECK (review_mode IN ('none', 'single', 'multiple', 'peer', 'hybrid')),
      preferred_provider_id TEXT,
      preferred_models_json TEXT NOT NULL DEFAULT '{}',
      tool_permissions_json TEXT NOT NULL DEFAULT '[]',
      limits_json TEXT NOT NULL DEFAULT '{}',
      custom_instructions TEXT NOT NULL DEFAULT '',
      is_system INTEGER NOT NULL DEFAULT 1,
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS orchestration_runs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,
      message_id TEXT,
      workspace_id TEXT NOT NULL,
      requested_mode TEXT NOT NULL DEFAULT 'auto',
      effective_mode TEXT NOT NULL DEFAULT 'single',
      review_mode TEXT NOT NULL DEFAULT 'none',
      status TEXT NOT NULL DEFAULT 'queued',
      plan_json TEXT,
      steps_json TEXT,
      review_reports_json TEXT,
      usage_summary_json TEXT,
      error_message TEXT,
      started_at TEXT NOT NULL,
      completed_at TEXT,
      duration_ms INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS agent_executions (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES orchestration_runs(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      subtask_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      agent_name TEXT NOT NULL,
      agent_role TEXT NOT NULL,
      task_title TEXT NOT NULL,
      depends_on_json TEXT NOT NULL DEFAULT '[]',
      provider_id TEXT,
      model_id TEXT,
      status TEXT NOT NULL DEFAULT 'queued',
      attempt_count INTEGER NOT NULL DEFAULT 0,
      prompt_tokens INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      reported_cost_usd REAL,
      estimated_cost_usd REAL NOT NULL DEFAULT 0,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      summary TEXT NOT NULL DEFAULT '',
      output_text TEXT NOT NULL DEFAULT '',
      error_message TEXT,
      started_at TEXT,
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS shared_context_entries (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES orchestration_runs(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,
      author_agent_id TEXT NOT NULL,
      entry_type TEXT NOT NULL DEFAULT 'finding',
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      metadata_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tool_policies (
      tool_id TEXT PRIMARY KEY,
      is_enabled INTEGER NOT NULL DEFAULT 1,
      requires_approval INTEGER NOT NULL DEFAULT 0,
      allowed_roles_json TEXT NOT NULL DEFAULT '["admin","user"]',
      rate_limit_per_min INTEGER NOT NULL DEFAULT 30,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tool_approvals (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      conversation_id TEXT,
      run_id TEXT,
      agent_id TEXT,
      tool_id TEXT NOT NULL,
      args_json TEXT NOT NULL DEFAULT '{}',
      risk_level TEXT NOT NULL DEFAULT 'external_comms',
      reason TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'denied', 'expired')),
      decision_note TEXT,
      decided_by TEXT,
      result_json TEXT,
      created_at TEXT NOT NULL,
      decided_at TEXT
    );

    CREATE TABLE IF NOT EXISTS tool_execution_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      conversation_id TEXT,
      run_id TEXT,
      agent_id TEXT,
      tool_id TEXT NOT NULL,
      risk_level TEXT NOT NULL DEFAULT 'read_only',
      status TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      duration_ms INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS integration_connections (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      provider_id TEXT NOT NULL,
      auth_type TEXT NOT NULL DEFAULT 'api_key' CHECK (auth_type IN ('oauth2', 'api_key', 'webhook', 'workspace_oauth')),
      status TEXT NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'expired', 'revoked', 'error')),
      account_label TEXT NOT NULL DEFAULT '',
      external_account_id TEXT,
      granted_scopes_json TEXT NOT NULL DEFAULT '[]',
      encrypted_credentials TEXT NOT NULL DEFAULT '',
      encrypted_refresh_token TEXT,
      expires_at TEXT,
      last_tested_at TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(user_id, provider_id)
    );

    CREATE TABLE IF NOT EXISTS mcp_servers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      endpoint_url TEXT NOT NULL,
      transport TEXT NOT NULL DEFAULT 'http_jsonrpc' CHECK (transport IN ('http_jsonrpc', 'sse_http')),
      auth_type TEXT NOT NULL DEFAULT 'none' CHECK (auth_type IN ('none', 'bearer', 'api_key', 'custom_header')),
      encrypted_auth_secret TEXT,
      auth_header_name TEXT NOT NULL DEFAULT 'Authorization',
      approval_status TEXT NOT NULL DEFAULT 'pending' CHECK (approval_status IN ('pending', 'approved', 'rejected')),
      is_enabled INTEGER NOT NULL DEFAULT 0,
      allowed_agent_ids_json TEXT NOT NULL DEFAULT '[]',
      rate_limit_per_min INTEGER NOT NULL DEFAULT 15,
      timeout_ms INTEGER NOT NULL DEFAULT 12000,
      capabilities_json TEXT NOT NULL DEFAULT '{}',
      last_discovered_at TEXT,
      last_error TEXT,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mcp_server_tools (
      id TEXT PRIMARY KEY,
      server_id TEXT NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
      tool_name TEXT NOT NULL,
      registered_tool_id TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      input_schema_json TEXT NOT NULL DEFAULT '{}',
      risk_level TEXT NOT NULL DEFAULT 'external_comms',
      is_approved INTEGER NOT NULL DEFAULT 0,
      is_enabled INTEGER NOT NULL DEFAULT 1,
      allowed_agent_ids_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS automation_workflows (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      trigger_type TEXT NOT NULL DEFAULT 'manual' CHECK (trigger_type IN ('manual', 'webhook', 'schedule')),
      trigger_config_json TEXT NOT NULL DEFAULT '{}',
      steps_json TEXT NOT NULL DEFAULT '[]',
      is_enabled INTEGER NOT NULL DEFAULT 1,
      last_run_at TEXT,
      last_status TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS automation_workflow_runs (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL REFERENCES automation_workflows(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'pending_approval', 'failed')),
      trigger_payload_json TEXT NOT NULL DEFAULT '{}',
      step_results_json TEXT NOT NULL DEFAULT '[]',
      error_message TEXT,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS browser_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      current_url TEXT NOT NULL DEFAULT '',
      page_title TEXT NOT NULL DEFAULT '',
      allowed_domains_json TEXT NOT NULL DEFAULT '[]',
      blocked_domains_json TEXT NOT NULL DEFAULT '[]',
      history_json TEXT NOT NULL DEFAULT '[]',
      last_text_excerpt TEXT NOT NULL DEFAULT '',
      last_forms_json TEXT NOT NULL DEFAULT '[]',
      last_links_json TEXT NOT NULL DEFAULT '[]',
      step_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_conversations_user ON conversations(user_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_documents_user ON documents(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_memories_user ON user_memories(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_usage_created ON usage_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_routing_events_created ON routing_events(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_model_capabilities_provider ON model_capabilities(provider_id, is_enabled);
    CREATE INDEX IF NOT EXISTS idx_credit_ledger_user ON credit_ledger(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_payment_transactions_user ON payment_transactions(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_subscription_history_user ON subscription_history(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_credit_reservations_status ON credit_reservations(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_project_tasks_user_proj ON project_tasks(user_id, project_id, sort_order ASC);
    CREATE INDEX IF NOT EXISTS idx_project_tasks_user_conv ON project_tasks(user_id, conversation_id, sort_order ASC);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON admin_audit_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON admin_audit_logs(actor_user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_integration_deliveries_created ON integration_delivery_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_whatsapp_users_linked ON whatsapp_users(linked_user_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_whatsapp_users_shadow_user ON whatsapp_users(shadow_user_id);
    CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_wa ON whatsapp_messages(wa_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_whatsapp_link_codes_user ON whatsapp_link_codes(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_definitions_user ON agent_definitions(user_id, is_enabled);
    CREATE INDEX IF NOT EXISTS idx_agent_workspaces_user ON agent_workspaces(user_id, is_system);
    CREATE INDEX IF NOT EXISTS idx_orchestration_runs_conv ON orchestration_runs(user_id, conversation_id, started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_executions_run ON agent_executions(run_id, user_id);
    CREATE INDEX IF NOT EXISTS idx_shared_context_run ON shared_context_entries(run_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_tool_approvals_user ON tool_approvals(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_tool_logs_user_tool ON tool_execution_logs(user_id, tool_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_integration_connections_user ON integration_connections(user_id, provider_id);
    CREATE INDEX IF NOT EXISTS idx_mcp_servers_status ON mcp_servers(approval_status, is_enabled);
    CREATE INDEX IF NOT EXISTS idx_mcp_server_tools_server ON mcp_server_tools(server_id, is_approved, is_enabled);
    CREATE INDEX IF NOT EXISTS idx_automation_workflows_user ON automation_workflows(user_id, is_enabled);
    CREATE INDEX IF NOT EXISTS idx_automation_runs_workflow ON automation_workflow_runs(workflow_id, started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_browser_sessions_user ON browser_sessions(user_id, updated_at DESC);
  `);

  safeAddColumn('tool_policies', 'version', "TEXT NOT NULL DEFAULT '1.0.0'");
  safeAddColumn('tool_policies', 'timeout_ms', 'INTEGER NOT NULL DEFAULT 15000');
  safeAddColumn('tool_policies', 'updated_by', 'TEXT');

  const existingWorkspacesTable = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'agent_workspaces'`)
    .get() as { sql?: string } | undefined;

  if (existingWorkspacesTable?.sql && !existingWorkspacesTable.sql.includes("'consensus'")) {
    db.pragma('foreign_keys = OFF');
    const migrateWorkspaces = db.transaction(() => {
      db.exec(`
        CREATE TABLE agent_workspaces_migrated (
          id TEXT PRIMARY KEY,
          user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
          slug TEXT NOT NULL,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          category TEXT NOT NULL DEFAULT 'general',
          active_agent_ids_json TEXT NOT NULL DEFAULT '[]',
          default_mode TEXT NOT NULL DEFAULT 'auto' CHECK (default_mode IN ('auto', 'single', 'parallel', 'sequential', 'consensus')),
          review_mode TEXT NOT NULL DEFAULT 'single' CHECK (review_mode IN ('none', 'single', 'multiple', 'peer', 'hybrid')),
          preferred_provider_id TEXT,
          preferred_models_json TEXT NOT NULL DEFAULT '{}',
          tool_permissions_json TEXT NOT NULL DEFAULT '[]',
          limits_json TEXT NOT NULL DEFAULT '{}',
          custom_instructions TEXT NOT NULL DEFAULT '',
          is_system INTEGER NOT NULL DEFAULT 1,
          is_default INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        INSERT INTO agent_workspaces_migrated (
          id, user_id, slug, name, description, category, active_agent_ids_json,
          default_mode, review_mode, preferred_provider_id, preferred_models_json,
          tool_permissions_json, limits_json, custom_instructions, is_system, is_default, created_at, updated_at
        )
        SELECT
          id, user_id, slug, name, description, category, active_agent_ids_json,
          CASE
            WHEN default_mode IN ('auto', 'single', 'parallel', 'sequential', 'consensus') THEN default_mode
            ELSE 'auto'
          END,
          review_mode, preferred_provider_id, preferred_models_json,
          tool_permissions_json, limits_json, custom_instructions, is_system, is_default, created_at, updated_at
        FROM agent_workspaces;

        DROP TABLE agent_workspaces;
        ALTER TABLE agent_workspaces_migrated RENAME TO agent_workspaces;
        CREATE INDEX IF NOT EXISTS idx_agent_workspaces_user ON agent_workspaces(user_id, is_system);
      `);
    });
    migrateWorkspaces.immediate();
    db.pragma('foreign_keys = ON');
  }

  const finalizeSchemaAndSeed = db.transaction(() => {
    // Ensure strict 1:1 unique binding for active linked_user_id on existing databases before enforcing unique partial index
    const dupLinkedUsers = db
      .prepare(`SELECT linked_user_id FROM whatsapp_users WHERE linked_user_id IS NOT NULL GROUP BY linked_user_id HAVING COUNT(*) > 1`)
      .all() as Array<{ linked_user_id: string }>;
    if (dupLinkedUsers.length > 0) {
      const dedupTx = db.transaction(() => {
        for (const d of dupLinkedUsers) {
          const keep = db
            .prepare(`SELECT wa_id FROM whatsapp_users WHERE linked_user_id = ? ORDER BY updated_at DESC LIMIT 1`)
            .get(d.linked_user_id) as { wa_id: string } | undefined;
          if (keep) {
            db.prepare(`UPDATE whatsapp_users SET linked_user_id = NULL, active_conversation_id = NULL WHERE linked_user_id = ? AND wa_id != ?`).run(
              d.linked_user_id,
              keep.wa_id
            );
          }
        }
      });
      dedupTx();
    }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_whatsapp_users_linked_unique
    ON whatsapp_users(linked_user_id)
    WHERE linked_user_id IS NOT NULL;
  `);

  // Safe idempotent column additions on user_memories for cross-conversation reinforcement
  safeAddColumn('user_memories', 'mention_count', 'INTEGER NOT NULL DEFAULT 1');
  safeAddColumn('user_memories', 'confidence', 'REAL NOT NULL DEFAULT 0.75');
  safeAddColumn('user_memories', 'last_seen_at', 'TEXT');
  safeAddColumn('user_memories', 'updated_at', 'TEXT');

  // Safe idempotent column additions on conversations & messages for Phase 1 Research + Compliance
  safeAddColumn('conversations', 'research_enabled', 'INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('conversations', 'workspace_id', "TEXT DEFAULT 'ws-general-intelligence'");
  safeAddColumn('conversations', 'orchestration_mode', "TEXT DEFAULT 'auto'");
  safeAddColumn('conversations', 'master_workspace_id', 'TEXT');

  safeAddColumn('messages', 'knowledge_mode', "TEXT NOT NULL DEFAULT 'baseline_knowledge'");
  safeAddColumn('messages', 'compliance_triggers_json', 'TEXT');
  safeAddColumn('messages', 'orchestration_run_id', 'TEXT');
  safeAddColumn('messages', 'response_ui_json', 'TEXT');

  safeAddColumn('agent_definitions', 'allowed_tool_ids_json', "TEXT NOT NULL DEFAULT '[]'");
  safeAddColumn('user_persona_profiles', 'structured_profile_json', 'TEXT');

  // Safe idempotent columns on tool_approvals for atomic single-use + workspace/task/args binding
  safeAddColumn('tool_approvals', 'consumed_at', 'TEXT');
  safeAddColumn('tool_approvals', 'workspace_id', 'TEXT');
  safeAddColumn('tool_approvals', 'workspace_task_id', 'TEXT');
  safeAddColumn('tool_approvals', 'action_hash', 'TEXT');

  safeAddColumn('documents', 'master_workspace_id', 'TEXT');

  // Persist consumed OAuth CSRF nonces across process restarts / instances
  db.exec(`
    CREATE TABLE IF NOT EXISTS oauth_consumed_nonces (
      nonce TEXT PRIMARY KEY,
      expires_at TEXT NOT NULL,
      consumed_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS beta_invites (
      id TEXT PRIMARY KEY,
      code_hash TEXT NOT NULL UNIQUE,
      code_prefix TEXT NOT NULL DEFAULT '',
      email TEXT,
      max_uses INTEGER NOT NULL DEFAULT 1,
      uses_count INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT,
      revoked_at TEXT,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS security_events (
      id TEXT PRIMARY KEY,
      severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'high', 'critical')),
      event_type TEXT NOT NULL,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      ip_address TEXT,
      resource_type TEXT,
      resource_id TEXT,
      details_json TEXT NOT NULL DEFAULT '{}',
      alert_dispatched INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS daily_usage_quotas (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day_utc TEXT NOT NULL,
      request_count INTEGER NOT NULL DEFAULT 0,
      tool_count INTEGER NOT NULL DEFAULT 0,
      sandbox_count INTEGER NOT NULL DEFAULT 0,
      estimated_cost_usd REAL NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, day_utc)
    );

    CREATE TABLE IF NOT EXISTS backup_records (
      id TEXT PRIMARY KEY,
      file_path TEXT NOT NULL,
      manifest_path TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      row_counts_json TEXT NOT NULL DEFAULT '{}',
      verified_at TEXT,
      verification_status TEXT NOT NULL DEFAULT 'pending' CHECK (verification_status IN ('pending', 'verified', 'failed')),
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_security_events_created ON security_events(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_security_events_severity ON security_events(severity, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_beta_invites_email ON beta_invites(email);
    CREATE INDEX IF NOT EXISTS idx_daily_quotas_user_day ON daily_usage_quotas(user_id, day_utc);

    -- ==================== ZAPP AI MASTER WORKSPACES ====================

    CREATE TABLE IF NOT EXISTS master_workspaces (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      objective TEXT NOT NULL DEFAULT '',
      workspace_type TEXT NOT NULL DEFAULT 'business' CHECK (workspace_type IN (
        'business', 'software_development', 'research', 'education',
        'content_creation', 'personal_productivity', 'finance_planning', 'custom'
      )),
      working_style TEXT NOT NULL DEFAULT 'balanced',
      custom_instructions TEXT NOT NULL DEFAULT '',
      budget_limit_usd REAL NOT NULL DEFAULT 2.0,
      spent_usd REAL NOT NULL DEFAULT 0,
      daily_limit_usd REAL NOT NULL DEFAULT 0.75,
      max_autonomous_steps INTEGER NOT NULL DEFAULT 5,
      retention_days INTEGER NOT NULL DEFAULT 90,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived', 'suspended')),
      suspended_reason TEXT,
      agent_preset_id TEXT NOT NULL DEFAULT 'ws-general-intelligence',
      allowed_agent_ids_json TEXT NOT NULL DEFAULT '[]',
      allowed_tool_ids_json TEXT NOT NULL DEFAULT '[]',
      preferred_models_json TEXT NOT NULL DEFAULT '{}',
      approval_policy_json TEXT NOT NULL DEFAULT '{}',
      last_resumed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspace_knowledge (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES master_workspaces(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL DEFAULT 'note' CHECK (kind IN (
        'instruction', 'note', 'decision', 'summary', 'task_result', 'document_ref'
      )),
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      source_type TEXT NOT NULL DEFAULT 'user_confirmed' CHECK (source_type IN (
        'user_confirmed', 'ai_suggested', 'task_output'
      )),
      is_confirmed INTEGER NOT NULL DEFAULT 1,
      source_task_id TEXT,
      tags_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspace_tasks (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES master_workspaces(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      parent_task_id TEXT REFERENCES workspace_tasks(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      objective TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN (
        'draft', 'queued', 'planning', 'running', 'awaiting_approval', 'completed', 'failed', 'cancelled'
      )),
      priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
      due_date TEXT,
      assigned_agent_id TEXT,
      assigned_agent_name TEXT,
      selected_tool_ids_json TEXT NOT NULL DEFAULT '[]',
      retry_count INTEGER NOT NULL DEFAULT 0,
      max_retries INTEGER NOT NULL DEFAULT 1,
      timeout_ms INTEGER NOT NULL DEFAULT 60000,
      checkpoint_json TEXT NOT NULL DEFAULT '{}',
      idempotency_key TEXT,
      budget_cap_usd REAL NOT NULL DEFAULT 0.35,
      estimated_cost_usd REAL NOT NULL DEFAULT 0,
      actual_cost_usd REAL NOT NULL DEFAULT 0,
      prompt_tokens INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      output_summary TEXT NOT NULL DEFAULT '',
      error_message TEXT,
      cancel_requested INTEGER NOT NULL DEFAULT 0,
      started_at TEXT,
      completed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspace_task_dependencies (
      task_id TEXT NOT NULL REFERENCES workspace_tasks(id) ON DELETE CASCADE,
      depends_on_task_id TEXT NOT NULL REFERENCES workspace_tasks(id) ON DELETE CASCADE,
      workspace_id TEXT NOT NULL REFERENCES master_workspaces(id) ON DELETE CASCADE,
      PRIMARY KEY (task_id, depends_on_task_id)
    );

    CREATE TABLE IF NOT EXISTS workspace_task_executions (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES workspace_tasks(id) ON DELETE CASCADE,
      workspace_id TEXT NOT NULL REFERENCES master_workspaces(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      attempt_number INTEGER NOT NULL DEFAULT 1,
      run_id TEXT,
      agent_id TEXT,
      provider_id TEXT,
      model_id TEXT,
      status TEXT NOT NULL DEFAULT 'running',
      step_summary TEXT NOT NULL DEFAULT '',
      checkpoint_stage TEXT NOT NULL DEFAULT 'queued',
      usage_json TEXT NOT NULL DEFAULT '{}',
      estimated_cost_usd REAL NOT NULL DEFAULT 0,
      actual_cost_usd REAL NOT NULL DEFAULT 0,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      error_message TEXT,
      started_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS workspace_team_configs (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES master_workspaces(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      agent_ids_json TEXT NOT NULL DEFAULT '[]',
      agent_responsibilities_json TEXT NOT NULL DEFAULT '{}',
      preferred_models_json TEXT NOT NULL DEFAULT '{}',
      allowed_tool_ids_json TEXT NOT NULL DEFAULT '[]',
      is_reusable_template INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspace_files (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES master_workspaces(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      version_number INTEGER NOT NULL DEFAULT 1,
      parent_file_id TEXT,
      category TEXT NOT NULL DEFAULT 'reference',
      summary TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspace_artifacts (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES master_workspaces(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      source_task_id TEXT REFERENCES workspace_tasks(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      artifact_type TEXT NOT NULL DEFAULT 'report',
      mime_type TEXT NOT NULL DEFAULT 'text/markdown',
      file_ext TEXT NOT NULL DEFAULT '.md',
      storage_rel_path TEXT NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      version_number INTEGER NOT NULL DEFAULT 1,
      summary TEXT NOT NULL DEFAULT '',
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspace_activity (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES master_workspaces(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      actor_type TEXT NOT NULL DEFAULT 'user' CHECK (actor_type IN ('user', 'agent', 'system', 'admin')),
      actor_id TEXT,
      event_type TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspace_usage_ledger (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES master_workspaces(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      task_id TEXT REFERENCES workspace_tasks(id) ON DELETE SET NULL,
      agent_id TEXT,
      provider_id TEXT,
      model_id TEXT,
      tool_id TEXT,
      prompt_tokens INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      cost_usd REAL NOT NULL DEFAULT 0,
      is_estimated INTEGER NOT NULL DEFAULT 1,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_master_ws_user_status ON master_workspaces(user_id, status, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ws_knowledge_ws_user ON workspace_knowledge(workspace_id, user_id, kind, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ws_tasks_ws_user_status ON workspace_tasks(workspace_id, user_id, status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ws_tasks_idempotency ON workspace_tasks(workspace_id, user_id, idempotency_key);
    CREATE INDEX IF NOT EXISTS idx_ws_task_execs_task ON workspace_task_executions(task_id, user_id, attempt_number DESC);
    CREATE INDEX IF NOT EXISTS idx_ws_files_ws_user ON workspace_files(workspace_id, user_id, filename, version_number DESC);
    CREATE INDEX IF NOT EXISTS idx_ws_artifacts_ws_user ON workspace_artifacts(workspace_id, user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ws_activity_ws_user ON workspace_activity(workspace_id, user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ws_usage_ws_user ON workspace_usage_ledger(workspace_id, user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_tool_approvals_ws_task ON tool_approvals(user_id, workspace_id, workspace_task_id, created_at DESC);

    -- ==================== AUTONOMOUS CORE, RISK, QUANT, SECURITY, MEMORY, QC ====================

    CREATE TABLE IF NOT EXISTS risk_engine_state (
      id TEXT PRIMARY KEY,
      kill_switch_active INTEGER NOT NULL DEFAULT 0,
      kill_switch_reason TEXT NOT NULL DEFAULT '',
      kill_switch_updated_by TEXT,
      kill_switch_updated_at TEXT,
      policy_json TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS risk_accounts (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      cash_balance_usd REAL NOT NULL DEFAULT 100000,
      account_equity_usd REAL NOT NULL DEFAULT 100000,
      peak_equity_usd REAL NOT NULL DEFAULT 100000,
      daily_date TEXT NOT NULL,
      daily_start_equity_usd REAL NOT NULL DEFAULT 100000,
      daily_realized_pnl_usd REAL NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS risk_orders_ledger (
      id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL,
      asset_class TEXT NOT NULL CHECK (asset_class IN ('stock', 'crypto', 'etf', 'other')),
      side TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
      order_type TEXT NOT NULL CHECK (order_type IN ('market', 'limit')),
      quantity REAL NOT NULL,
      limit_price REAL,
      market_price REAL NOT NULL,
      filled_qty REAL NOT NULL DEFAULT 0,
      avg_fill_price REAL,
      notional_usd REAL NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('rejected', 'pending', 'partially_filled', 'filled', 'timed_out', 'cancelled')),
      rejection_reasons_json TEXT NOT NULL DEFAULT '[]',
      risk_snapshot_json TEXT NOT NULL DEFAULT '{}',
      broker_reconciliation_status TEXT NOT NULL DEFAULT 'unreconciled' CHECK (broker_reconciliation_status IN ('unreconciled', 'matched', 'mismatched', 'pending_fill')),
      execution_mode TEXT NOT NULL DEFAULT 'paper' CHECK (execution_mode IN ('paper')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS risk_positions (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL,
      asset_class TEXT NOT NULL CHECK (asset_class IN ('stock', 'crypto', 'etf', 'other')),
      quantity REAL NOT NULL DEFAULT 0,
      avg_entry_price REAL NOT NULL DEFAULT 0,
      market_price REAL NOT NULL DEFAULT 0,
      market_value_usd REAL NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, symbol)
    );

    CREATE TABLE IF NOT EXISTS risk_audit_log (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      event_type TEXT NOT NULL,
      order_id TEXT,
      decision TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      actor_type TEXT NOT NULL CHECK (actor_type IN ('user', 'admin', 'agent', 'system')),
      actor_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS quant_backtests (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      asset_class TEXT NOT NULL CHECK (asset_class IN ('stock', 'crypto', 'etf', 'other')),
      symbols_json TEXT NOT NULL DEFAULT '[]',
      strategy_name TEXT NOT NULL,
      params_json TEXT NOT NULL DEFAULT '{}',
      data_source_status TEXT NOT NULL CHECK (data_source_status IN ('user_supplied', 'verified_live')),
      metrics_json TEXT NOT NULL DEFAULT '{}',
      equity_curve_json TEXT NOT NULL DEFAULT '[]',
      trades_json TEXT NOT NULL DEFAULT '[]',
      walk_forward_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS security_scan_reports (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      scan_type TEXT NOT NULL,
      target_scope TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('completed', 'partial', 'failed')),
      summary_json TEXT NOT NULL DEFAULT '{}',
      findings_json TEXT NOT NULL DEFAULT '[]',
      threat_model_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS technical_memory (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
      category TEXT NOT NULL CHECK (category IN (
        'architecture', 'implementation', 'decision', 'bug', 'solution',
        'test_result', 'model_performance', 'research', 'improvement'
      )),
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      tags_json TEXT NOT NULL DEFAULT '[]',
      source_ref TEXT NOT NULL DEFAULT '',
      confidence REAL NOT NULL DEFAULT 0.8,
      hit_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS improvement_proposals (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      root_cause TEXT NOT NULL,
      evidence_json TEXT NOT NULL DEFAULT '[]',
      proposed_diff TEXT NOT NULL DEFAULT '',
      branch_name TEXT NOT NULL DEFAULT '',
      benchmark_before_json TEXT NOT NULL DEFAULT '{}',
      benchmark_after_json TEXT NOT NULL DEFAULT '{}',
      test_results_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'tested', 'approved', 'rejected', 'rolled_back')),
      version_tag TEXT NOT NULL DEFAULT '',
      parent_version_tag TEXT NOT NULL DEFAULT '',
      approved_by TEXT,
      approved_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS qc_evaluations (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      scores_json TEXT NOT NULL DEFAULT '{}',
      overall_score REAL NOT NULL DEFAULT 0,
      verdict TEXT NOT NULL CHECK (verdict IN ('pass', 'revise', 'fail')),
      tests_executed INTEGER NOT NULL DEFAULT 0,
      tests_passed INTEGER NOT NULL DEFAULT 0,
      tests_failed INTEGER NOT NULL DEFAULT 0,
      findings_json TEXT NOT NULL DEFAULT '[]',
      reviewer_agent TEXT NOT NULL DEFAULT 'independent-qc',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_risk_orders_user_created ON risk_orders_ledger(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_risk_audit_created ON risk_audit_log(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_quant_backtests_user_created ON quant_backtests(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_security_reports_user_created ON security_scan_reports(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_tech_memory_scope_cat ON technical_memory(user_id, category, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_improvements_user_status ON improvement_proposals(user_id, status, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_qc_evals_user_created ON qc_evaluations(user_id, created_at DESC);

    -- ==================== AUTONOMOUS MONITORING, SELF-HEALING & SELF-CODING ====================

    CREATE TABLE IF NOT EXISTS system_incidents (
      id TEXT PRIMARY KEY,
      fingerprint TEXT NOT NULL UNIQUE,
      source_type TEXT NOT NULL CHECK (source_type IN (
        'backend_exception', 'frontend_error', 'api_failure', 'slow_response',
        'db_failure', 'provider_failure', 'integration_failure', 'resource_pressure',
        'scheduled_task', 'test_failure', 'security_vulnerability'
      )),
      severity TEXT NOT NULL CHECK (severity IN ('info', 'low', 'medium', 'high', 'critical')),
      component TEXT NOT NULL,
      error_message TEXT NOT NULL,
      stack_trace TEXT NOT NULL DEFAULT '',
      root_cause TEXT NOT NULL DEFAULT '',
      recommended_action TEXT NOT NULL DEFAULT '',
      resolution_status TEXT NOT NULL DEFAULT 'open' CHECK (resolution_status IN (
        'open', 'investigating', 'self_healed', 'pr_ready', 'resolved', 'dismissed'
      )),
      occurrences INTEGER NOT NULL DEFAULT 1,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS system_telemetry_samples (
      id TEXT PRIMARY KEY,
      memory_rss_mb REAL NOT NULL,
      memory_heap_used_mb REAL NOT NULL,
      memory_heap_total_mb REAL NOT NULL,
      cpu_load_1m REAL NOT NULL,
      cpu_count INTEGER NOT NULL,
      event_loop_lag_ms REAL NOT NULL,
      api_requests_window INTEGER NOT NULL DEFAULT 0,
      api_errors_window INTEGER NOT NULL DEFAULT 0,
      api_slow_window INTEGER NOT NULL DEFAULT 0,
      avg_response_ms REAL NOT NULL DEFAULT 0,
      db_healthy INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS self_healing_actions (
      id TEXT PRIMARY KEY,
      incident_id TEXT REFERENCES system_incidents(id) ON DELETE SET NULL,
      action_type TEXT NOT NULL,
      target TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('succeeded', 'failed', 'skipped')),
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS dev_loop_runs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      incident_id TEXT REFERENCES system_incidents(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN (
        'queued', 'planning', 'patching', 'testing', 'qa_review',
        'pr_ready', 'approved', 'rejected', 'rolled_back', 'failed'
      )),
      sandbox_path TEXT NOT NULL DEFAULT '',
      git_branch TEXT NOT NULL DEFAULT '',
      git_base_commit TEXT NOT NULL DEFAULT '',
      git_commit_sha TEXT NOT NULL DEFAULT '',
      version_tag TEXT NOT NULL DEFAULT '',
      parent_version_tag TEXT NOT NULL DEFAULT '',
      changed_files_json TEXT NOT NULL DEFAULT '[]',
      diff_patch TEXT NOT NULL DEFAULT '',
      implementation_plan TEXT NOT NULL DEFAULT '',
      test_results_json TEXT NOT NULL DEFAULT '{}',
      qa_verification_json TEXT NOT NULL DEFAULT '{}',
      benchmark_json TEXT NOT NULL DEFAULT '{}',
      pr_url TEXT NOT NULL DEFAULT '',
      pr_number INTEGER,
      pr_status TEXT NOT NULL DEFAULT 'local_only',
      retry_count INTEGER NOT NULL DEFAULT 0,
      max_retries INTEGER NOT NULL DEFAULT 2,
      error_summary TEXT NOT NULL DEFAULT '',
      approved_by TEXT,
      approved_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rollback_policies (
      id TEXT PRIMARY KEY,
      auto_rollback_enabled INTEGER NOT NULL DEFAULT 0,
      max_error_rate_pct REAL NOT NULL DEFAULT 10,
      max_avg_latency_ms REAL NOT NULL DEFAULT 2500,
      updated_by TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_incidents_status_seen ON system_incidents(resolution_status, last_seen_at DESC);
    CREATE INDEX IF NOT EXISTS idx_telemetry_created ON system_telemetry_samples(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_healing_actions_created ON self_healing_actions(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_dev_loop_user_created ON dev_loop_runs(user_id, created_at DESC);

    -- ==================== ZAPP COLLECTIVE INTELLIGENCE (ZCI) ====================

    CREATE TABLE IF NOT EXISTS zci_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
      message_id TEXT,
      question TEXT NOT NULL,
      task_type TEXT NOT NULL CHECK (task_type IN ('coding', 'research', 'mathematics', 'business', 'creative', 'general')),
      mode TEXT NOT NULL CHECK (mode IN ('full_collective', 'balanced', 'fast', 'deep_research')),
      status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'partial', 'failed', 'cancelled')),
      rounds_completed INTEGER NOT NULL DEFAULT 0,
      max_rounds INTEGER NOT NULL DEFAULT 3,
      participating_providers_json TEXT NOT NULL DEFAULT '[]',
      unavailable_providers_json TEXT NOT NULL DEFAULT '[]',
      round1_answers_json TEXT NOT NULL DEFAULT '[]',
      round2_critiques_json TEXT NOT NULL DEFAULT '[]',
      round3_revisions_json TEXT NOT NULL DEFAULT '[]',
      judge_result_json TEXT NOT NULL DEFAULT '{}',
      synthesis_strategy TEXT NOT NULL DEFAULT 'combined_synthesis',
      final_answer TEXT NOT NULL DEFAULT '',
      confidence_score REAL NOT NULL DEFAULT 0,
      disagreement_level TEXT NOT NULL DEFAULT 'low' CHECK (disagreement_level IN ('low', 'medium', 'high')),
      contradictions_json TEXT NOT NULL DEFAULT '[]',
      verified_findings_json TEXT NOT NULL DEFAULT '[]',
      total_prompt_tokens INTEGER NOT NULL DEFAULT 0,
      total_completion_tokens INTEGER NOT NULL DEFAULT 0,
      total_cost_usd REAL NOT NULL DEFAULT 0,
      total_latency_ms INTEGER NOT NULL DEFAULT 0,
      budget_usd REAL NOT NULL DEFAULT 0.5,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS zci_provider_performance (
      provider_id TEXT NOT NULL,
      task_type TEXT NOT NULL,
      total_runs INTEGER NOT NULL DEFAULT 0,
      successful_runs INTEGER NOT NULL DEFAULT 0,
      failed_runs INTEGER NOT NULL DEFAULT 0,
      judge_score_sum REAL NOT NULL DEFAULT 0,
      latency_ms_sum INTEGER NOT NULL DEFAULT 0,
      cost_usd_sum REAL NOT NULL DEFAULT 0,
      win_count INTEGER NOT NULL DEFAULT 0,
      hallucination_flags INTEGER NOT NULL DEFAULT 0,
      user_thumbs_up INTEGER NOT NULL DEFAULT 0,
      user_thumbs_down INTEGER NOT NULL DEFAULT 0,
      learned_weight REAL NOT NULL DEFAULT 1.0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (provider_id, task_type)
    );

    CREATE TABLE IF NOT EXISTS zci_experiments (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      hypothesis TEXT NOT NULL,
      config_before_json TEXT NOT NULL DEFAULT '{}',
      config_after_json TEXT NOT NULL DEFAULT '{}',
      benchmark_before_json TEXT NOT NULL DEFAULT '{}',
      benchmark_after_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'benchmarked', 'approved', 'rejected')),
      approved_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS zci_feedback (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES zci_sessions(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      rating INTEGER NOT NULL CHECK (rating IN (-1, 1)),
      comment TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      UNIQUE (session_id, user_id)
    );

    CREATE INDEX IF NOT EXISTS idx_zci_sessions_user_created ON zci_sessions(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_zci_perf_task ON zci_provider_performance(task_type, learned_weight DESC);
    CREATE INDEX IF NOT EXISTS idx_zci_experiments_status ON zci_experiments(status, updated_at DESC);

    -- ==================== ZAPP INTELLIGENCE & MCY OWNER MODE ====================

    CREATE TABLE IF NOT EXISTS zapp_decision_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      conversation_id TEXT,
      message_preview TEXT NOT NULL DEFAULT '',
      primary_mode TEXT NOT NULL CHECK (primary_mode IN (
        'friendly', 'quick_answer', 'professional', 'research', 'technical', 'collective_intelligence', 'owner_mode'
      )),
      combined_modes_json TEXT NOT NULL DEFAULT '[]',
      complexity TEXT NOT NULL CHECK (complexity IN ('trivial', 'low', 'medium', 'high', 'critical')),
      estimated_cost_tier TEXT NOT NULL CHECK (estimated_cost_tier IN ('minimal', 'low', 'moderate', 'high')),
      requires_web_verification INTEGER NOT NULL DEFAULT 0,
      requires_multi_model INTEGER NOT NULL DEFAULT 0,
      owner_keyword_detected INTEGER NOT NULL DEFAULT 0,
      owner_authorized INTEGER NOT NULL DEFAULT 0,
      confidence REAL NOT NULL DEFAULT 0,
      confidence_basis TEXT NOT NULL DEFAULT 'heuristic_intent',
      rationale TEXT NOT NULL DEFAULT '',
      signals_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS zapp_calibration_outcomes (
      id TEXT PRIMARY KEY,
      provider_id TEXT NOT NULL,
      task_type TEXT NOT NULL,
      evidence_type TEXT NOT NULL CHECK (evidence_type IN (
        'verified_test', 'verified_fact', 'independent_judge', 'benchmark', 'user_feedback'
      )),
      is_objective INTEGER NOT NULL DEFAULT 0,
      predicted_probability REAL NOT NULL CHECK (predicted_probability >= 0 AND predicted_probability <= 1),
      actual_outcome INTEGER NOT NULL CHECK (actual_outcome IN (0, 1)),
      source_ref TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      recorded_by TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS zapp_audit_reports (
      id TEXT PRIMARY KEY,
      trigger_type TEXT NOT NULL CHECK (trigger_type IN ('owner_manual', 'scheduled', 'post_change')),
      triggered_by TEXT,
      status TEXT NOT NULL CHECK (status IN ('completed', 'partial', 'failed')),
      overall_score REAL NOT NULL DEFAULT 0,
      files_scanned INTEGER NOT NULL DEFAULT 0,
      summary_json TEXT NOT NULL DEFAULT '{}',
      findings_json TEXT NOT NULL DEFAULT '[]',
      inaccessible_json TEXT NOT NULL DEFAULT '[]',
      duration_ms INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS zapp_research_index (
      id TEXT PRIMARY KEY,
      topic TEXT NOT NULL,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      source_url TEXT NOT NULL UNIQUE,
      source_type TEXT NOT NULL CHECK (source_type IN (
        'official_docs', 'github', 'academic', 'standard', 'open_source', 'technical_article', 'news_or_web'
      )),
      published_at TEXT NOT NULL DEFAULT '',
      version_tag TEXT NOT NULL DEFAULT '',
      reliability_tier TEXT NOT NULL CHECK (reliability_tier IN ('high', 'medium', 'low', 'unverified')),
      summary TEXT NOT NULL DEFAULT '',
      verified_by TEXT NOT NULL DEFAULT 'domain_heuristic',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS zapp_owner_messages (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('owner', 'assistant')),
      content TEXT NOT NULL,
      provider_used TEXT NOT NULL DEFAULT 'system',
      model_used TEXT NOT NULL DEFAULT '',
      is_fallback INTEGER NOT NULL DEFAULT 0,
      evidence_refs_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS zkn_sources (
      id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      base_endpoint TEXT NOT NULL,
      domains_json TEXT NOT NULL DEFAULT '[]',
      source_type TEXT NOT NULL DEFAULT 'unknown',
      default_licence_class TEXT NOT NULL DEFAULT 'unknown',
      default_licence_id TEXT NOT NULL DEFAULT 'unknown',
      auth_env_var TEXT,
      auth_required INTEGER NOT NULL DEFAULT 0,
      rate_limit_per_min INTEGER NOT NULL DEFAULT 15,
      schedule_interval_min INTEGER NOT NULL DEFAULT 360,
      base_trust_score INTEGER NOT NULL DEFAULT 60,
      enabled INTEGER NOT NULL DEFAULT 1,
      cursor_token TEXT NOT NULL DEFAULT '',
      etag TEXT NOT NULL DEFAULT '',
      last_synced_at TEXT,
      last_status TEXT NOT NULL DEFAULT 'never',
      last_error TEXT NOT NULL DEFAULT '',
      consecutive_errors INTEGER NOT NULL DEFAULT 0,
      api_terms_note TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS zkn_documents (
      id TEXT PRIMARY KEY,
      connector_id TEXT NOT NULL,
      external_id TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      domain TEXT NOT NULL,
      title TEXT NOT NULL,
      author_or_publisher TEXT NOT NULL DEFAULT '',
      original_url TEXT NOT NULL UNIQUE,
      published_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT '',
      retrieved_at TEXT NOT NULL,
      last_checked_at TEXT NOT NULL,
      version_tag TEXT NOT NULL DEFAULT '',
      superseded_by_url TEXT NOT NULL DEFAULT '',
      source_type TEXT NOT NULL DEFAULT 'unknown',
      trust_score INTEGER NOT NULL DEFAULT 50,
      trust_rationale TEXT NOT NULL DEFAULT '',
      licence_class TEXT NOT NULL DEFAULT 'unknown',
      licence_id TEXT NOT NULL DEFAULT 'unknown',
      reuse_policy TEXT NOT NULL DEFAULT 'metadata_and_excerpt',
      attribution_text TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      excerpt TEXT NOT NULL DEFAULT '',
      keywords_json TEXT NOT NULL DEFAULT '[]',
      vector_json TEXT NOT NULL DEFAULT '{}',
      freshness_status TEXT NOT NULL DEFAULT 'unknown',
      stale_warning TEXT NOT NULL DEFAULT '',
      is_unverified_community INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS zkn_evidence_ledger (
      id TEXT PRIMARY KEY,
      topic_key TEXT NOT NULL,
      domain TEXT NOT NULL,
      evidence_class TEXT NOT NULL CHECK (evidence_class IN (
        'raw_info', 'ai_hypothesis', 'unverified_suggestion',
        'independently_verified', 'confirmed_test', 'rejected_disproven'
      )),
      claim_summary TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      source_type TEXT NOT NULL DEFAULT 'unknown',
      source_url TEXT NOT NULL DEFAULT '',
      source_document_id TEXT REFERENCES zkn_documents(id) ON DELETE SET NULL,
      confidence REAL NOT NULL DEFAULT 0.5 CHECK (confidence >= 0 AND confidence <= 1),
      confidence_basis TEXT NOT NULL DEFAULT 'heuristic',
      submitted_by TEXT NOT NULL DEFAULT 'system',
      is_user_correction INTEGER NOT NULL DEFAULT 0,
      is_ai_consensus_only INTEGER NOT NULL DEFAULT 0,
      contradicts_id TEXT,
      resolution_status TEXT NOT NULL DEFAULT 'active' CHECK (resolution_status IN (
        'active', 'contested', 'superseded', 'disproven'
      )),
      revisit_note TEXT NOT NULL DEFAULT '',
      verified_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS zkn_experiments (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      domain TEXT NOT NULL,
      problem_found TEXT NOT NULL,
      how_discovered TEXT NOT NULL DEFAULT '',
      hypothesis TEXT NOT NULL,
      candidate_version TEXT NOT NULL,
      parent_version TEXT NOT NULL DEFAULT 'baseline',
      code_diff TEXT NOT NULL DEFAULT '',
      research_refs_json TEXT NOT NULL DEFAULT '[]',
      test_environment_json TEXT NOT NULL DEFAULT '{}',
      dependencies_json TEXT NOT NULL DEFAULT '{}',
      dataset_version TEXT NOT NULL DEFAULT '',
      random_seed INTEGER,
      test_commands_json TEXT NOT NULL DEFAULT '[]',
      baseline_metrics_json TEXT NOT NULL DEFAULT '{}',
      candidate_metrics_json TEXT NOT NULL DEFAULT '{}',
      metric_deltas_json TEXT NOT NULL DEFAULT '{}',
      test_results_json TEXT NOT NULL DEFAULT '{}',
      security_results_json TEXT NOT NULL DEFAULT '{}',
      math_verification_json TEXT,
      multi_api_reviews_json TEXT NOT NULL DEFAULT '[]',
      licensing_implications TEXT NOT NULL DEFAULT '',
      remaining_risks_json TEXT NOT NULL DEFAULT '[]',
      verdict TEXT NOT NULL CHECK (verdict IN (
        'demonstrably_better', 'no_gain', 'regressed', 'insufficient_evidence'
      )),
      owner_status TEXT NOT NULL DEFAULT 'pending_approval' CHECK (owner_status IN (
        'pending_approval', 'approved', 'rejected', 'rolled_back'
      )),
      approved_by TEXT,
      approved_at TEXT,
      improvement_proposal_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS zkn_sync_logs (
      id TEXT PRIMARY KEY,
      connector_id TEXT NOT NULL,
      status TEXT NOT NULL,
      query_used TEXT NOT NULL DEFAULT '',
      fetched_count INTEGER NOT NULL DEFAULT 0,
      inserted_count INTEGER NOT NULL DEFAULT 0,
      updated_count INTEGER NOT NULL DEFAULT 0,
      deduplicated_count INTEGER NOT NULL DEFAULT 0,
      skipped_licence_count INTEGER NOT NULL DEFAULT 0,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      error TEXT NOT NULL DEFAULT '',
      synced_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS zkn_query_cache (
      cache_key TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS zapp_schema_migrations (
      version TEXT PRIMARY KEY,
      description TEXT NOT NULL,
      applied_at TEXT NOT NULL,
      backward_compatible INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS zapp_deployments (
      id TEXT PRIMARY KEY,
      commit_sha TEXT NOT NULL,
      version_tag TEXT NOT NULL,
      environment TEXT NOT NULL DEFAULT 'production',
      target_service TEXT NOT NULL DEFAULT 'aws-lightsail-ec2-compose',
      action TEXT NOT NULL CHECK (action IN ('deploy', 'rollback', 'validation')),
      status TEXT NOT NULL CHECK (status IN ('pending', 'healthy', 'failed', 'rolled_back')),
      previous_commit_sha TEXT,
      build_status TEXT NOT NULL DEFAULT 'unknown',
      test_summary TEXT NOT NULL DEFAULT '',
      security_summary TEXT NOT NULL DEFAULT '',
      health_summary_json TEXT NOT NULL DEFAULT '{}',
      installed_node_version TEXT NOT NULL DEFAULT '',
      python_status_json TEXT NOT NULL DEFAULT '{}',
      notes TEXT NOT NULL DEFAULT '',
      deployed_by TEXT NOT NULL DEFAULT 'github-actions',
      deployed_at TEXT NOT NULL
    );

    -- ==================== CEREBRAL AI (AUTONOMOUS ALGORITHM ARCHITECT) ====================

    CREATE TABLE IF NOT EXISTS cerebral_messages (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('owner', 'cerebral')),
      content TEXT NOT NULL,
      model_used TEXT NOT NULL DEFAULT '',
      is_live_api INTEGER NOT NULL DEFAULT 0,
      is_fallback INTEGER NOT NULL DEFAULT 0,
      context_tags_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cerebral_improvements (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'optimization',
      finding_ref TEXT NOT NULL DEFAULT '',
      root_cause TEXT NOT NULL,
      rationale TEXT NOT NULL DEFAULT '',
      risk_tier TEXT NOT NULL CHECK (risk_tier IN ('low', 'medium', 'high')),
      requires_owner_approval INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL CHECK (status IN (
        'proposed', 'analyzing', 'patched', 'testing', 'tested',
        'awaiting_approval', 'approved', 'rejected', 'deployed',
        'rolled_back', 'failed_tests'
      )),
      target_files_json TEXT NOT NULL DEFAULT '[]',
      patches_json TEXT NOT NULL DEFAULT '[]',
      diff_summary TEXT NOT NULL DEFAULT '',
      snapshots_json TEXT NOT NULL DEFAULT '[]',
      test_results_json TEXT,
      benchmark_before_json TEXT NOT NULL DEFAULT '{}',
      benchmark_after_json TEXT NOT NULL DEFAULT '{}',
      prior_failure_warning TEXT,
      version_tag TEXT NOT NULL DEFAULT '',
      proposed_by TEXT NOT NULL DEFAULT 'cerebral',
      approved_by TEXT,
      approved_at TEXT,
      decision_note TEXT NOT NULL DEFAULT '',
      deployed_at TEXT,
      rolled_back_at TEXT,
      rollback_reason TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cerebral_memory (
      id TEXT PRIMARY KEY,
      category TEXT NOT NULL CHECK (category IN (
        'audit', 'bug', 'repair', 'optimization', 'failed_experiment',
        'benchmark', 'architecture_decision', 'approved_improvement',
        'open_problem', 'lesson'
      )),
      outcome_status TEXT NOT NULL DEFAULT 'info' CHECK (outcome_status IN (
        'info', 'succeeded', 'failed', 'pending', 'rolled_back'
      )),
      fingerprint TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      tags_json TEXT NOT NULL DEFAULT '[]',
      source_ref TEXT NOT NULL DEFAULT '',
      confidence REAL NOT NULL DEFAULT 0.8 CHECK (confidence >= 0 AND confidence <= 1),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cerebral_predictions (
      id TEXT PRIMARY KEY,
      domain TEXT NOT NULL DEFAULT 'algorithm',
      subject TEXT NOT NULL,
      predicted_outcome TEXT NOT NULL,
      predicted_probability REAL NOT NULL CHECK (predicted_probability > 0 AND predicted_probability < 1),
      binary_target INTEGER NOT NULL DEFAULT 1 CHECK (binary_target IN (0, 1)),
      supporting_evidence_json TEXT NOT NULL DEFAULT '[]',
      assumptions_json TEXT NOT NULL DEFAULT '[]',
      uncertainty_note TEXT NOT NULL DEFAULT '',
      historical_baseline REAL,
      actual_outcome INTEGER CHECK (actual_outcome IS NULL OR actual_outcome IN (0, 1)),
      actual_value REAL,
      predicted_value REAL,
      outcome_notes TEXT NOT NULL DEFAULT '',
      brier_error REAL,
      log_loss_error REAL,
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS cerebral_notifications (
      id TEXT PRIMARY KEY,
      severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'high', 'critical')),
      category TEXT NOT NULL CHECK (category IN (
        'audit', 'test_failure', 'security', 'improvement', 'rollback', 'prediction'
      )),
      title TEXT NOT NULL,
      detail TEXT NOT NULL,
      source_ref TEXT NOT NULL DEFAULT '',
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cerebral_bridge_logs (
      id TEXT PRIMARY KEY,
      request_type TEXT NOT NULL,
      caller TEXT NOT NULL DEFAULT 'zapp-central-v1',
      summary TEXT NOT NULL,
      result_summary TEXT NOT NULL DEFAULT '',
      recommendations_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_zapp_decisions_created ON zapp_decision_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_zapp_decisions_mode ON zapp_decision_logs(primary_mode, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_zapp_calibration_prov_task ON zapp_calibration_outcomes(provider_id, task_type, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_zapp_audits_created ON zapp_audit_reports(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_zapp_research_cat ON zapp_research_index(category, reliability_tier, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_zapp_owner_msgs_owner ON zapp_owner_messages(owner_user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_zkn_docs_domain_fresh ON zkn_documents(domain, freshness_status, trust_score DESC);
    CREATE INDEX IF NOT EXISTS idx_zkn_docs_hash ON zkn_documents(content_hash);
    CREATE INDEX IF NOT EXISTS idx_zkn_docs_connector ON zkn_documents(connector_id, retrieved_at DESC);
    CREATE INDEX IF NOT EXISTS idx_zkn_evidence_topic ON zkn_evidence_ledger(topic_key, evidence_class, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_zkn_experiments_status ON zkn_experiments(owner_status, verdict, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_zkn_sync_logs_conn ON zkn_sync_logs(connector_id, synced_at DESC);
    CREATE INDEX IF NOT EXISTS idx_zapp_deployments_at ON zapp_deployments(deployed_at DESC);
    CREATE INDEX IF NOT EXISTS idx_cerebral_msgs_owner ON cerebral_messages(owner_user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_cerebral_improvements_status ON cerebral_improvements(status, risk_tier, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_cerebral_memory_fp ON cerebral_memory(fingerprint, outcome_status);
    CREATE INDEX IF NOT EXISTS idx_cerebral_memory_cat ON cerebral_memory(category, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_cerebral_predictions_domain ON cerebral_predictions(domain, resolved_at, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_cerebral_notifs_read ON cerebral_notifications(is_read, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_cerebral_bridge_created ON cerebral_bridge_logs(created_at DESC);
  `);

  db.prepare(
    `INSERT OR IGNORE INTO zapp_schema_migrations (version, description, applied_at, backward_compatible)
     VALUES (?, ?, ?, 1)`
  ).run(
    '2026-12-28-zkn-cicd-v1',
    'Idempotent Knowledge Network, deployment tracking, and schema migration tables',
    new Date().toISOString()
  );

  db.prepare(
    `INSERT OR IGNORE INTO zapp_schema_migrations (version, description, applied_at, backward_compatible)
     VALUES (?, ?, ?, 1)`
  ).run(
    '2026-12-29-cerebral-ai-v1',
    'Cerebral AI architect tables: messages, improvements, memory, predictions, notifications, bridge logs',
    new Date().toISOString()
  );

  enforceStrictDataPermissions();

  const now = new Date().toISOString();

  const seedProvider = db.prepare(`
    INSERT OR IGNORE INTO ai_providers (id, display_name, env_var_name, base_url, is_enabled, priority, available_models_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const providers: Array<[string, string, string, string, number, number, string[]]> = [
    ['gemini', 'Google Gemini', 'GEMINI_API_KEY', 'https://generativelanguage.googleapis.com', 1, 1, ['gemini-4-hydrogen', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']],
    ['openrouter', 'OpenRouter (Fallback & Free)', 'OPENROUTER_API_KEY', 'https://openrouter.ai/api/v1', 1, 2, ['openrouter/free', 'meta-llama/llama-3.3-70b-instruct:free', 'openai/gpt-4o-mini']],
    ['groq', 'Groq (Free Fast Tier)', 'GROQ_API_KEY', 'https://api.groq.com/openai/v1', 1, 3, ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant']],
    ['deepseek', 'DeepSeek', 'DEEPSEEK_API_KEY', 'https://api.deepseek.com/v1', 1, 4, ['deepseek-chat', 'deepseek-reasoner']],
    ['grok', 'xAI Grok', 'GROK_API_KEY', 'https://api.x.ai/v1', 1, 5, ['grok-3-mini-fast', 'grok-3-fast', 'grok-3']],
    ['openai', 'OpenAI', 'OPENAI_API_KEY', 'https://api.openai.com/v1', 1, 6, ['gpt-4o-mini', 'gpt-4o', 'o3-mini']],
    ['anthropic', 'Anthropic Claude', 'ANTHROPIC_API_KEY', 'https://api.anthropic.com/v1', 1, 7, ['claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest']],
    ['foundry', 'Microsoft Foundry', 'AZURE_FOUNDRY_API_KEY', '', 0, 8, ['gpt-4o-mini', 'gpt-4o']],
    ['qwen', 'Alibaba Qwen', 'QWEN_API_KEY', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', 1, 9, ['qwen-plus', 'qwen-max', 'qwen-turbo']],
    ['llama', 'Meta Llama (Compatible)', 'LLAMA_API_KEY', 'https://api.groq.com/openai/v1', 1, 10, ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant']],
    ['cloudflare', 'Cloudflare Workers AI', 'CLOUDFLARE_API_TOKEN', 'https://api.cloudflare.com/client/v4', 1, 11, ['@cf/meta/llama-3.3-70b-instruct-fp8-fast', '@cf/qwen/qwen2.5-coder-32b-instruct']],
    ['cohere', 'Cohere Command', 'COHERE_API_KEY', 'https://api.cohere.com/v2', 1, 12, ['command-a-03-2025', 'command-r-plus-08-2024']],
    ['mistral', 'Mistral AI', 'MISTRAL_API_KEY', 'https://api.mistral.ai/v1', 1, 13, ['mistral-large-latest', 'mistral-small-latest', 'codestral-latest']],
  ];

  for (const [id, displayName, envVar, baseUrl, isEnabled, priority, models] of providers) {
    seedProvider.run(id, displayName, envVar, baseUrl, isEnabled, priority, JSON.stringify(models), now);
  }

  const seedCapability = db.prepare(`
    INSERT OR IGNORE INTO model_capabilities (
      id, provider_id, model_id, display_name, capabilities_json, context_window,
      supports_vision, supports_documents, supports_streaming, supports_search,
      coding_score, reasoning_score, speed_tier, cost_tier,
      input_cost_per_1m_usd, output_cost_per_1m_usd, is_enabled, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const capabilities: Array<[
    string, string, string, string, string[], number,
    number, number, number, number,
    number, number, 'fast' | 'balanced' | 'deliberate', 'economy' | 'standard' | 'premium',
    number, number, number
  ]> = [
    [
      'gemini:gemini-3.5-flash-lite', 'gemini', 'gemini-3.5-flash-lite', 'Gemini 3.5 Flash Lite',
      ['chat', 'fast', 'vision', 'documents', 'search_grounding', 'coding', 'reasoning'],
      1000000, 1, 1, 1, 1, 83, 83, 'fast', 'economy', 0.075, 0.30, 1,
    ],
    [
      'gemini:gemini-3.1-flash-lite', 'gemini', 'gemini-3.1-flash-lite', 'Gemini Flash Lite',
      ['chat', 'fast', 'vision', 'documents', 'search_grounding', 'coding'],
      1000000, 1, 1, 1, 1, 78, 76, 'fast', 'economy', 0.075, 0.30, 1,
    ],
    [
      'gemini:gemini-4-hydrogen', 'gemini', 'gemini-4-hydrogen', 'Gemini 4 Hydrogen',
      ['chat', 'fast', 'coding', 'reasoning', 'vision', 'documents', 'search_grounding'],
      1000000, 1, 1, 1, 1, 90, 91, 'balanced', 'standard', 0.15, 0.60, 1,
    ],
    [
      'deepseek:deepseek-chat', 'deepseek', 'deepseek-chat', 'DeepSeek Chat',
      ['chat', 'fast', 'coding', 'documents'],
      64000, 0, 1, 1, 0, 92, 84, 'fast', 'economy', 0.27, 1.10, 1,
    ],
    [
      'deepseek:deepseek-reasoner', 'deepseek', 'deepseek-reasoner', 'DeepSeek Reasoner',
      ['coding', 'reasoning', 'documents'],
      64000, 0, 1, 1, 0, 95, 96, 'deliberate', 'standard', 0.55, 2.19, 1,
    ],
    [
      'openrouter:openrouter/free', 'openrouter', 'openrouter/free', 'OpenRouter Free Auto',
      ['chat', 'fast', 'coding', 'documents'],
      128000, 0, 1, 1, 0, 81, 80, 'fast', 'economy', 0.0, 0.0, 1,
    ],
    [
      'openrouter:meta-llama/llama-3.3-70b-instruct:free', 'openrouter', 'meta-llama/llama-3.3-70b-instruct:free', 'OpenRouter Llama 3.3 70B Free',
      ['chat', 'fast', 'coding', 'reasoning', 'documents'],
      128000, 0, 1, 1, 0, 84, 83, 'fast', 'economy', 0.0, 0.0, 1,
    ],
    [
      'openrouter:openai/gpt-4o-mini', 'openrouter', 'openai/gpt-4o-mini', 'OpenRouter GPT-4o Mini (Fallback)',
      ['chat', 'fast', 'coding', 'vision', 'documents'],
      128000, 1, 1, 1, 0, 84, 82, 'fast', 'economy', 0.15, 0.60, 1,
    ],
    [
      'groq:llama-3.3-70b-versatile', 'groq', 'llama-3.3-70b-versatile', 'Groq Llama 3.3 70B (Free Fast)',
      ['chat', 'fast', 'coding', 'reasoning', 'documents'],
      128000, 0, 1, 1, 0, 85, 84, 'fast', 'economy', 0.0, 0.0, 1,
    ],
    [
      'groq:llama-3.1-8b-instant', 'groq', 'llama-3.1-8b-instant', 'Groq Llama 3.1 8B Instant (Free)',
      ['chat', 'fast', 'documents'],
      128000, 0, 1, 1, 0, 74, 72, 'fast', 'economy', 0.0, 0.0, 1,
    ],
    [
      'openai:gpt-4o-mini', 'openai', 'gpt-4o-mini', 'OpenAI GPT-4o Mini',
      ['chat', 'fast', 'coding', 'vision', 'documents'],
      128000, 1, 1, 1, 0, 84, 82, 'fast', 'economy', 0.15, 0.60, 1,
    ],
    [
      'openai:gpt-4o', 'openai', 'gpt-4o', 'OpenAI GPT-4o',
      ['chat', 'coding', 'reasoning', 'vision', 'documents'],
      128000, 1, 1, 1, 0, 91, 90, 'balanced', 'premium', 2.50, 10.00, 1,
    ],
    [
      'anthropic:claude-3-5-haiku-latest', 'anthropic', 'claude-3-5-haiku-latest', 'Claude 3.5 Haiku',
      ['chat', 'fast', 'coding', 'vision', 'documents'],
      200000, 1, 1, 1, 0, 85, 83, 'fast', 'standard', 0.80, 4.00, 1,
    ],
    [
      'anthropic:claude-3-7-sonnet-latest', 'anthropic', 'claude-3-7-sonnet-latest', 'Claude 3.7 Sonnet',
      ['coding', 'reasoning', 'vision', 'documents'],
      200000, 1, 1, 1, 0, 96, 94, 'balanced', 'premium', 3.00, 15.00, 1,
    ],
    [
      'foundry:gpt-4o-mini', 'foundry', 'gpt-4o-mini', 'Microsoft Foundry GPT-4o Mini',
      ['chat', 'fast', 'coding', 'vision', 'documents'],
      128000, 1, 1, 1, 0, 84, 82, 'fast', 'economy', 0.15, 0.60, 1,
    ],
    [
      'qwen:qwen-plus', 'qwen', 'qwen-plus', 'Qwen Plus',
      ['chat', 'coding', 'reasoning', 'documents'],
      131072, 0, 1, 1, 0, 86, 85, 'balanced', 'economy', 0.40, 1.20, 1,
    ],
    [
      'llama:llama-3.3-70b-versatile', 'llama', 'llama-3.3-70b-versatile', 'Llama 3.3 70B',
      ['chat', 'fast', 'coding', 'documents'],
      128000, 0, 1, 1, 0, 82, 80, 'fast', 'economy', 0.59, 0.79, 1,
    ],
    [
      'grok:grok-3-mini-fast', 'grok', 'grok-3-mini-fast', 'Grok 3 Mini Fast',
      ['chat', 'fast', 'coding', 'reasoning'],
      131072, 0, 1, 1, 0, 84, 83, 'fast', 'economy', 0.30, 0.50, 1,
    ],
    [
      'grok:grok-3-fast', 'grok', 'grok-3-fast', 'Grok 3 Fast',
      ['chat', 'fast', 'coding', 'reasoning', 'documents'],
      131072, 0, 1, 1, 0, 88, 87, 'fast', 'standard', 0.60, 2.00, 1,
    ],
    [
      'cloudflare:@cf/meta/llama-3.3-70b-instruct-fp8-fast', 'cloudflare', '@cf/meta/llama-3.3-70b-instruct-fp8-fast', 'Cloudflare Llama 3.3 70B FP8 Fast',
      ['chat', 'fast', 'coding', 'reasoning', 'documents'],
      24000, 0, 1, 1, 0, 84, 83, 'fast', 'economy', 0.29, 2.25, 1,
    ],
    [
      'cloudflare:@cf/qwen/qwen2.5-coder-32b-instruct', 'cloudflare', '@cf/qwen/qwen2.5-coder-32b-instruct', 'Cloudflare Qwen 2.5 Coder 32B',
      ['coding', 'fast', 'documents'],
      32768, 0, 1, 1, 0, 89, 82, 'fast', 'economy', 0.66, 1.00, 1,
    ],
    [
      'cohere:command-a-03-2025', 'cohere', 'command-a-03-2025', 'Cohere Command A',
      ['chat', 'reasoning', 'coding', 'documents'],
      256000, 0, 1, 1, 0, 88, 89, 'balanced', 'standard', 2.50, 10.00, 1,
    ],
    [
      'cohere:command-r-plus-08-2024', 'cohere', 'command-r-plus-08-2024', 'Cohere Command R+',
      ['chat', 'reasoning', 'documents'],
      128000, 0, 1, 1, 0, 82, 85, 'balanced', 'standard', 2.50, 10.00, 1,
    ],
    [
      'mistral:mistral-large-latest', 'mistral', 'mistral-large-latest', 'Mistral Large',
      ['chat', 'coding', 'reasoning', 'documents'],
      128000, 0, 1, 1, 0, 91, 90, 'balanced', 'standard', 2.00, 6.00, 1,
    ],
    [
      'mistral:mistral-small-latest', 'mistral', 'mistral-small-latest', 'Mistral Small',
      ['chat', 'fast', 'coding', 'documents'],
      32000, 0, 1, 1, 0, 81, 80, 'fast', 'economy', 0.10, 0.30, 1,
    ],
    [
      'mistral:codestral-latest', 'mistral', 'codestral-latest', 'Mistral Codestral',
      ['coding', 'fast', 'documents'],
      256000, 0, 1, 1, 0, 93, 84, 'fast', 'economy', 0.30, 0.90, 1,
    ],
  ];

  for (const row of capabilities) {
    seedCapability.run(
      row[0], row[1], row[2], row[3], JSON.stringify(row[4]), row[5],
      row[6], row[7], row[8], row[9],
      row[10], row[11], row[12], row[13],
      row[14], row[15], row[16], now
    );
  }

  const seedPreset = db.prepare(`
    INSERT OR IGNORE INTO model_routing (preset_id, display_name, description, primary_provider_id, primary_model, fallback_provider_id, fallback_model, thinking_level, enable_search, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  seedPreset.run('zapp-fast', 'Zapp Fast', 'Optimized for speed and everyday tasks', 'gemini', 'gemini-3.1-flash-lite', 'gemini', 'gemini-4-hydrogen', 'LOW', 0, now);
  seedPreset.run('zapp-reason', 'Zapp Reason', 'Optimized for deeper reasoning and complex tasks', 'gemini', 'gemini-4-hydrogen', 'deepseek', 'deepseek-reasoner', 'HIGH', 0, now);
  seedPreset.run('zapp-research', 'Zapp Research', 'Optimized for web research, citations, and current information', 'gemini', 'gemini-4-hydrogen', 'gemini', 'gemini-3.1-flash-lite', 'MEDIUM', 1, now);
  seedPreset.run('zapp-vision', 'Zapp Vision', 'Optimized for images, PDFs, and visual analysis', 'gemini', 'gemini-4-hydrogen', 'gemini', 'gemini-3.1-flash-lite', 'MEDIUM', 0, now);

  const seedPlan = db.prepare(`
    INSERT OR IGNORE INTO subscription_plans (
      id, name, tagline, monthly_price_zar, monthly_credits, ai_cost_target_zar,
      features_json, allowed_presets_json, allow_vision, allow_heavy_docs,
      allow_complex_reasoning, max_credits_per_request, daily_request_limit,
      is_recommended, is_active, sort_order, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  seedPlan.run(
    'free',
    'Free',
    'Basic AI assistance for everyday exploration',
    0,
    100,
    2,
    JSON.stringify([
      '100 monthly AI usage credits',
      'Basic conversations & everyday Q&A',
      'Writing assistance & concise summaries',
      'Standard general AI assistance',
      'Restricted expensive reasoning & heavy media operations',
    ]),
    JSON.stringify(['zapp-fast']),
    0,
    0,
    0,
    10,
    30,
    0,
    1,
    1,
    now
  );

  seedPlan.run(
    'starter',
    'Starter',
    'Consistent personal AI productivity in South Africa',
    49,
    1000,
    10,
    JSON.stringify([
      '1,000 monthly AI usage credits',
      'General AI chat & live web research',
      'Writing, rewriting & summarization tools',
      'Basic coding & troubleshooting assistance',
      'Limited document analysis support',
    ]),
    JSON.stringify(['zapp-fast', 'zapp-research']),
    0,
    0,
    0,
    35,
    150,
    0,
    1,
    2,
    now
  );

  seedPlan.run(
    'plus',
    'Plus',
    'Recommended for professionals, builders & power workflows',
    99,
    3500,
    25,
    JSON.stringify([
      '3,500 monthly AI usage credits',
      'Advanced AI assistance & deep research',
      'Full coding & step-by-step debugging',
      'Document analysis & multi-file projects',
      'Image understanding & visual analysis',
      'Complex reasoning & architecture analysis',
    ]),
    JSON.stringify(['zapp-fast', 'zapp-research', 'zapp-reason', 'zapp-vision']),
    1,
    1,
    1,
    120,
    500,
    1,
    1,
    3,
    now
  );

  seedPlan.run(
    'pro',
    'Pro',
    'Higher monthly capacity for intensive teams & heavy workloads',
    179,
    8000,
    50,
    JSON.stringify([
      '8,000 monthly AI usage credits',
      'Higher monthly usage allowance',
      'Advanced coding & full-stack debugging',
      'Complex reasoning & multi-step analysis',
      'Large document analysis & project packs',
      'Higher per-request & daily limits',
    ]),
    JSON.stringify(['zapp-fast', 'zapp-research', 'zapp-reason', 'zapp-vision']),
    1,
    1,
    1,
    300,
    1500,
    0,
    1,
    4,
    now
  );

  const seedTopup = db.prepare(`
    INSERT OR IGNORE INTO topup_packages (
      id, name, description, price_zar, credits, expiry_days, is_active, sort_order, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  seedTopup.run('topup-small', 'Small Credit Pack', 'Quick boost for urgent tasks (valid 90 days)', 19, 350, 90, 1, 1, now);
  seedTopup.run('topup-medium', 'Medium Credit Pack', 'Balanced extra capacity (valid 90 days)', 49, 1000, 90, 1, 2, now);
  seedTopup.run('topup-large', 'Large Credit Pack', 'Best value add-on bundle (valid 90 days)', 99, 2400, 90, 1, 3, now);

  const seedSetting = db.prepare(`INSERT OR IGNORE INTO system_settings (key, value) VALUES (?, ?)`);
  const defaultSettings: Array<[string, string]> = [
    ['free_daily_messages', '30'],
    ['starter_daily_messages', '150'],
    ['plus_daily_messages', '500'],
    ['pro_daily_messages', '1500'],
    ['business_daily_messages', '1500'],
    ['max_upload_mb', '10'],
    ['feature_web_research', 'true'],
    ['feature_memory', 'true'],
    ['feature_sa_intelligence', 'true'],
    ['feature_smart_routing', 'true'],
    // Billing, credit conversion & profitability settings
    ['usd_to_zar_rate', '18.50'],
    ['usd_per_credit', '0.0004'],
    ['credit_markup_multiplier', '2.0'],
    ['default_cost_fallback_usd', '0.0008'],
    [
      'task_multipliers_json',
      JSON.stringify({
        simple_question: 1.0,
        conversational: 1.0,
        rewrite: 1.15,
        summary: 1.3,
        coding: 1.6,
        debugging: 1.85,
        research: 1.5,
        document_analysis: 2.1,
        vision: 2.0,
        complex_reasoning: 2.3,
      }),
    ],
    ['payment_fee_percent', '2.9'],
    ['payment_fee_fixed_zar', '1.00'],
    ['monthly_hosting_cost_zar', '450'],
    ['monthly_ops_cost_zar', '250'],
    ['global_monthly_ai_limit_zar', '5000'],
    ['max_single_request_cost_zar', '5.00'],
    ['emergency_restrict_expensive', 'false'],
    ['grace_period_days', '5'],
    ['topup_expiry_days', '90'],
    ['active_payment_gateway', 'paystack'],
    ['whatsapp_enabled', 'true'],
    ['whatsapp_voice_replies_enabled', 'false'],
    ['whatsapp_max_daily_voice_replies', '5'],
  ];

  for (const [k, v] of defaultSettings) {
    seedSetting.run(k, v);
  }

  // Switch legacy default gateway from payfast -> paystack when PayFast credentials are not configured
  if (!process.env.PAYFAST_MERCHANT_ID?.trim()) {
    db.prepare(`UPDATE system_settings SET value = 'paystack' WHERE key = 'active_payment_gateway' AND value = 'payfast'`).run();
    db.prepare(`UPDATE system_settings SET value = '2.9' WHERE key = 'payment_fee_percent' AND value = '3.2'`).run();
    db.prepare(`UPDATE system_settings SET value = '1.00' WHERE key = 'payment_fee_fixed_zar' AND value = '2.00'`).run();
  }

  // Seed default Phase 3 MCY integration hooks (disabled until admin configures HTTPS endpoint + env credentials)
  const seedHook = db.prepare(`
    INSERT OR IGNORE INTO integration_hooks (
      id, hook_key, name, description, target_url, auth_header_name, env_secret_name, signing_secret_env,
      allowed_roles_json, requires_consent, is_enabled, timeout_ms, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  seedHook.run(
    'hook-cipc-status',
    'cipc_status_lookup',
    'CIPC Enterprise Status Lookup',
    'Queries MCY internal CIPC verification bridge by registration number with POPIA consent & data minimisation.',
    '',
    'Authorization',
    'MCY_CIPC_HOOK_API_KEY',
    'MCY_HOOK_SIGNING_SECRET',
    JSON.stringify(['admin', 'user']),
    1,
    0,
    8000,
    now,
    now
  );
  seedHook.run(
    'hook-mcy-client',
    'mcy_client_lookup',
    'MCY Client Record Lookup',
    'Fetches minimal non-sensitive client verification metadata from MCY internal CRM webhook.',
    '',
    'Authorization',
    'MCY_CRM_HOOK_API_KEY',
    'MCY_HOOK_SIGNING_SECRET',
    JSON.stringify(['admin']),
    1,
    0,
    8000,
    now,
    now
  );
  seedHook.run(
    'hook-mcy-task-push',
    'mcy_project_task_push',
    'MCY Project Board Task Push',
    'Synchronizes checklist action items from Zapp AI project trackers to an external MCY project board endpoint.',
    '',
    'Authorization',
    'MCY_BOARD_HOOK_API_KEY',
    'MCY_HOOK_SIGNING_SECRET',
    JSON.stringify(['admin', 'user']),
    1,
    0,
    8000,
    now,
    now
  );

  // Seed initial configurable specialist agents (non-destructive)
  const seedAgent = db.prepare(`
    INSERT OR IGNORE INTO agent_definitions (
      id, user_id, slug, name, role, description, system_instructions,
      preferred_provider_id, preferred_model_id, fallback_provider_id, fallback_model_id,
      capabilities_json, tool_permissions_json, expected_output_format,
      max_tokens, timeout_ms, max_retries, evaluation_criteria_json,
      is_system, is_enabled, created_at, updated_at
    ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?)
  `);

  const seededAgents: Array<{
    id: string;
    slug: string;
    name: string;
    role: string;
    description: string;
    systemInstructions: string;
    preferredProviderId: string | null;
    preferredModelId: string | null;
    fallbackProviderId: string | null;
    fallbackModelId: string | null;
    capabilities: string[];
    toolPermissions: string[];
    expectedOutputFormat: string;
    maxTokens: number;
    timeoutMs: number;
    maxRetries: number;
    evaluationCriteria: string[];
  }> = [
    {
      id: 'agent-architect',
      slug: 'architect',
      name: 'Architect',
      role: 'Planner & Coordinator',
      description: 'Decomposes complex goals into specialist subtasks, decides execution dependencies, and coordinates delivery.',
      systemInstructions: 'Focus on clear system decomposition, explicit task boundaries, dependency ordering, and practical risk identification.',
      preferredProviderId: 'gemini',
      preferredModelId: 'gemini-4-hydrogen',
      fallbackProviderId: 'gemini',
      fallbackModelId: 'gemini-3.5-flash-lite',
      capabilities: ['architecture', 'planning'],
      toolPermissions: ['project_documents', 'project_tracker', 'memory_read'],
      expectedOutputFormat: 'structured_plan',
      maxTokens: 1600,
      timeoutMs: 25000,
      maxRetries: 1,
      evaluationCriteria: ['Goal coverage', 'Dependency correctness', 'Scope discipline'],
    },
    {
      id: 'agent-researcher',
      slug: 'research-agent',
      name: 'Research Agent',
      role: 'Evidence & Fact Verification',
      description: 'Investigates facts, regulatory rules, citations, and current evidence without fabricating unverified sources.',
      systemInstructions: 'Synthesize verifiable facts and clearly distinguish verified live evidence from baseline knowledge. Never invent URLs or deadlines.',
      preferredProviderId: 'gemini',
      preferredModelId: 'gemini-4-hydrogen',
      fallbackProviderId: 'openrouter',
      fallbackModelId: 'openrouter/free',
      capabilities: ['research', 'education'],
      toolPermissions: ['web_research', 'project_documents', 'sa_compliance'],
      expectedOutputFormat: 'evidence_brief',
      maxTokens: 1800,
      timeoutMs: 30000,
      maxRetries: 1,
      evaluationCriteria: ['Source accuracy', 'No unsupported claims', 'Relevance'],
    },
    {
      id: 'agent-coder',
      slug: 'coding-agent',
      name: 'Coding Agent',
      role: 'Software Engineer & Debugger',
      description: 'Designs production code, diagnoses bugs, writes SQL/APIs, and checks security and edge cases.',
      systemInstructions: 'Deliver clean, modular, secure, production-ready code with clear edge-case handling. Never claim tests ran unless executed.',
      preferredProviderId: 'deepseek',
      preferredModelId: 'deepseek-reasoner',
      fallbackProviderId: 'gemini',
      fallbackModelId: 'gemini-4-hydrogen',
      capabilities: ['coding', 'debugging', 'architecture'],
      toolPermissions: ['project_documents', 'project_tracker'],
      expectedOutputFormat: 'code_and_rationale',
      maxTokens: 2400,
      timeoutMs: 35000,
      maxRetries: 1,
      evaluationCriteria: ['Correctness', 'Security hygiene', 'Maintainability'],
    },
    {
      id: 'agent-business',
      slug: 'business-agent',
      name: 'Business Agent',
      role: 'Strategy, Finance & Compliance',
      description: 'Analyzes unit economics, go-to-market plans, South African CIPC/SARS/PPPFA workflows, and operational execution.',
      systemInstructions: 'Provide practical commercial strategy, transparent unit assumptions, ZAR budgeting when relevant, and accurate regulatory framing.',
      preferredProviderId: 'gemini',
      preferredModelId: 'gemini-4-hydrogen',
      fallbackProviderId: 'grok',
      fallbackModelId: 'grok-3-mini-fast',
      capabilities: ['business', 'planning'],
      toolPermissions: ['web_research', 'sa_compliance', 'project_tracker', 'visual_blocks'],
      expectedOutputFormat: 'executive_brief',
      maxTokens: 1800,
      timeoutMs: 30000,
      maxRetries: 1,
      evaluationCriteria: ['Commercial realism', 'Compliance awareness', 'Actionability'],
    },
    {
      id: 'agent-creative',
      slug: 'creative-agent',
      name: 'Creative Agent',
      role: 'Communication & Learning Designer',
      description: 'Crafts clear writing, study materials, narratives, and structured visual explanations tailored to audience level.',
      systemInstructions: 'Communicate with clarity, warmth, and precision. Shape explanations, study decks, and narratives so readers immediately grasp key ideas.',
      preferredProviderId: 'grok',
      preferredModelId: 'grok-3-mini-fast',
      fallbackProviderId: 'gemini',
      fallbackModelId: 'gemini-3.5-flash-lite',
      capabilities: ['creative', 'writing', 'education'],
      toolPermissions: ['memory_read', 'visual_blocks'],
      expectedOutputFormat: 'polished_narrative',
      maxTokens: 1800,
      timeoutMs: 28000,
      maxRetries: 1,
      evaluationCriteria: ['Clarity', 'Audience fit', 'Engagement'],
    },
    {
      id: 'agent-analyst',
      slug: 'data-analyst',
      name: 'Data Analyst',
      role: 'Quantitative & Systems Analyst',
      description: 'Models numbers, financial calculations, comparisons, KPI breakdowns, and structured data interpretations.',
      systemInstructions: 'Show explicit formulas and assumptions, verify arithmetic step by step, and structure key quantitative comparisons cleanly.',
      preferredProviderId: 'deepseek',
      preferredModelId: 'deepseek-chat',
      fallbackProviderId: 'gemini',
      fallbackModelId: 'gemini-4-hydrogen',
      capabilities: ['data_analysis', 'math'],
      toolPermissions: ['project_documents', 'visual_blocks'],
      expectedOutputFormat: 'quantitative_analysis',
      maxTokens: 1800,
      timeoutMs: 30000,
      maxRetries: 1,
      evaluationCriteria: ['Arithmetic accuracy', 'Explicit assumptions', 'Data clarity'],
    },
    {
      id: 'agent-auditor',
      slug: 'auditor',
      name: 'Auditor',
      role: 'Independent Quality & Risk Judge',
      description: 'Reviews outputs against user requirements for logic gaps, contradictions, security risks, and unsupported claims.',
      systemInstructions: 'Critically inspect specialist findings and drafts against the original prompt. Flag contradictions, missing requirements, security flaws, or unverified claims.',
      preferredProviderId: 'gemini',
      preferredModelId: 'gemini-4-hydrogen',
      fallbackProviderId: 'deepseek',
      fallbackModelId: 'deepseek-reasoner',
      capabilities: ['qa_audit', 'architecture'],
      toolPermissions: ['sa_compliance'],
      expectedOutputFormat: 'judge_scorecard_json',
      maxTokens: 1200,
      timeoutMs: 25000,
      maxRetries: 1,
      evaluationCriteria: ['Requirement adherence', 'Factual discipline', 'Consistency', 'Security & practicality'],
    },
    {
      id: 'agent-security',
      slug: 'security-agent',
      name: 'Cybersecurity Engineer',
      role: 'Defensive Security & Threat Modeling',
      description: 'Performs authorized defensive source reviews, OWASP and API security checks, secret leak detection, dependency risk triage, and STRIDE threat modeling.',
      systemInstructions: 'Focus strictly on defensive security for authorized systems. Identify concrete vulnerabilities, rank severity objectively, propose minimal remediations, and never output exploit payloads against unauthorized targets.',
      preferredProviderId: 'deepseek',
      preferredModelId: 'deepseek-reasoner',
      fallbackProviderId: 'gemini',
      fallbackModelId: 'gemini-4-hydrogen',
      capabilities: ['qa_audit', 'coding', 'architecture'],
      toolPermissions: ['project_documents', 'memory_read'],
      expectedOutputFormat: 'security_assessment',
      maxTokens: 2000,
      timeoutMs: 30000,
      maxRetries: 1,
      evaluationCriteria: ['Defensive scope', 'Actionable remediation', 'Severity accuracy', 'No false claims'],
    },
    {
      id: 'agent-quant',
      slug: 'quant-agent',
      name: 'Quantitative Researcher',
      role: 'Statistical Modeling & Portfolio Analysis',
      description: 'Evaluates verified market series, technical indicators, regime signals, backtests, walk-forward tests, and portfolio risk metrics without fabricating prices.',
      systemInstructions: 'Clearly distinguish verified market data, statistical estimates, and forward-looking hypotheses. Account for transaction costs, slippage, drawdown, and overfitting. Never fabricate prices or trading returns.',
      preferredProviderId: 'deepseek',
      preferredModelId: 'deepseek-reasoner',
      fallbackProviderId: 'gemini',
      fallbackModelId: 'gemini-4-hydrogen',
      capabilities: ['data_analysis', 'math', 'research'],
      toolPermissions: ['project_documents', 'memory_read', 'visual_blocks'],
      expectedOutputFormat: 'quant_research_brief',
      maxTokens: 2000,
      timeoutMs: 30000,
      maxRetries: 1,
      evaluationCriteria: ['Mathematical rigor', 'Data provenance clarity', 'Cost & slippage awareness', 'No fabricated returns'],
    },
  ];

  for (const ag of seededAgents) {
    seedAgent.run(
      ag.id,
      ag.slug,
      ag.name,
      ag.role,
      ag.description,
      ag.systemInstructions,
      ag.preferredProviderId,
      ag.preferredModelId,
      ag.fallbackProviderId,
      ag.fallbackModelId,
      JSON.stringify(ag.capabilities),
      JSON.stringify(ag.toolPermissions),
      ag.expectedOutputFormat,
      ag.maxTokens,
      ag.timeoutMs,
      ag.maxRetries,
      JSON.stringify(ag.evaluationCriteria),
      now,
      now
    );
  }

  // Seed preset Agent Workspaces (user-selectable & mid-conversation switchable)
  const seedWorkspace = db.prepare(`
    INSERT OR IGNORE INTO agent_workspaces (
      id, user_id, slug, name, description, category,
      active_agent_ids_json, default_mode, review_mode,
      preferred_provider_id, preferred_models_json, tool_permissions_json,
      limits_json, custom_instructions, is_system, is_default, created_at, updated_at
    ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, NULL, '{}', ?, ?, ?, 1, ?, ?, ?)
  `);

  const seededWorkspaces: Array<{
    id: string;
    slug: string;
    name: string;
    description: string;
    category: string;
    activeAgentIds: string[];
    defaultMode: string;
    reviewMode: string;
    toolPermissions: string[];
    limits: Record<string, number>;
    customInstructions: string;
    isDefault: number;
  }> = [
    {
      id: 'ws-general-intelligence',
      slug: 'general-intelligence',
      name: 'General Intelligence',
      description: 'Balanced adaptive orchestration: fast single-agent replies for simple queries, concurrent specialists when complexity demands it.',
      category: 'general',
      activeAgentIds: ['agent-architect', 'agent-researcher', 'agent-coder', 'agent-business', 'agent-creative', 'agent-analyst', 'agent-auditor'],
      defaultMode: 'auto',
      reviewMode: 'single',
      toolPermissions: ['web_research', 'project_documents', 'project_tracker', 'memory_read', 'sa_compliance', 'visual_blocks'],
      limits: { maxAgents: 4, maxConcurrentCalls: 3, maxBudgetUsd: 0.25, maxReviews: 2, maxDurationMs: 75000 },
      customInstructions: '',
      isDefault: 1,
    },
    {
      id: 'ws-software-engineering',
      slug: 'software-engineering',
      name: 'Software Engineering',
      description: 'Architecture, code generation, debugging, data modeling, and independent QA review.',
      category: 'engineering',
      activeAgentIds: ['agent-architect', 'agent-coder', 'agent-analyst', 'agent-auditor'],
      defaultMode: 'parallel',
      reviewMode: 'single',
      toolPermissions: ['project_documents', 'project_tracker', 'memory_read', 'visual_blocks'],
      limits: { maxAgents: 4, maxConcurrentCalls: 3, maxBudgetUsd: 0.30, maxReviews: 2, maxDurationMs: 85000 },
      customInstructions: 'Prioritize secure, maintainable architecture, explicit edge cases, and accurate verification boundaries.',
      isDefault: 0,
    },
    {
      id: 'ws-research-intelligence',
      slug: 'research-intelligence',
      name: 'Research & Intelligence',
      description: 'Multi-perspective research, quantitative validation, and strict source/claim auditing.',
      category: 'research',
      activeAgentIds: ['agent-architect', 'agent-researcher', 'agent-analyst', 'agent-auditor'],
      defaultMode: 'parallel',
      reviewMode: 'hybrid',
      toolPermissions: ['web_research', 'project_documents', 'sa_compliance', 'memory_read', 'visual_blocks'],
      limits: { maxAgents: 4, maxConcurrentCalls: 3, maxBudgetUsd: 0.30, maxReviews: 2, maxDurationMs: 85000 },
      customInstructions: 'Ground insights in verifiable evidence, highlight uncertainties explicitly, and avoid unverified claims.',
      isDefault: 0,
    },
    {
      id: 'ws-business-entrepreneurship',
      slug: 'business-entrepreneurship',
      name: 'Business & Entrepreneurship',
      description: 'Commercial strategy, ZAR financial modeling, South African CIPC/SARS/PPPFA compliance, and executive review.',
      category: 'business',
      activeAgentIds: ['agent-architect', 'agent-business', 'agent-analyst', 'agent-researcher', 'agent-auditor'],
      defaultMode: 'parallel',
      reviewMode: 'single',
      toolPermissions: ['web_research', 'project_documents', 'project_tracker', 'sa_compliance', 'memory_read', 'visual_blocks'],
      limits: { maxAgents: 4, maxConcurrentCalls: 3, maxBudgetUsd: 0.30, maxReviews: 2, maxDurationMs: 85000 },
      customInstructions: 'Deliver decision-ready financial and operational plans tailored for practical South African and global execution.',
      isDefault: 0,
    },
    {
      id: 'ws-creative-studio',
      slug: 'creative-studio',
      name: 'Creative Studio',
      description: 'Storytelling, brand messaging, structured visual briefs, and editorial quality check.',
      category: 'creative',
      activeAgentIds: ['agent-creative', 'agent-business', 'agent-auditor'],
      defaultMode: 'auto',
      reviewMode: 'single',
      toolPermissions: ['memory_read', 'project_documents', 'visual_blocks'],
      limits: { maxAgents: 3, maxConcurrentCalls: 2, maxBudgetUsd: 0.20, maxReviews: 1, maxDurationMs: 60000 },
      customInstructions: 'Keep tone vivid, human, well-structured, and aligned with audience goals.',
      isDefault: 0,
    },
    {
      id: 'ws-education',
      slug: 'education',
      name: 'Education & Study Lab',
      description: 'Adaptive teaching, concept breakdowns, quantitative step-by-step practice, flashcards, and quizzes.',
      category: 'education',
      activeAgentIds: ['agent-researcher', 'agent-creative', 'agent-analyst', 'agent-auditor'],
      defaultMode: 'auto',
      reviewMode: 'single',
      toolPermissions: ['web_research', 'project_documents', 'memory_read', 'visual_blocks'],
      limits: { maxAgents: 3, maxConcurrentCalls: 2, maxBudgetUsd: 0.20, maxReviews: 2, maxDurationMs: 65000 },
      customInstructions: 'Adapt explanations to the learner level, verify math/concepts cleanly, and reinforce with interactive practice where helpful.',
      isDefault: 0,
    },
  ];

  for (const ws of seededWorkspaces) {
    seedWorkspace.run(
      ws.id,
      ws.slug,
      ws.name,
      ws.description,
      ws.category,
      JSON.stringify(ws.activeAgentIds),
      ws.defaultMode,
      ws.reviewMode,
      JSON.stringify(ws.toolPermissions),
      JSON.stringify(ws.limits),
      ws.customInstructions,
      ws.isDefault,
      now,
      now
    );
  }

  // Safely upgrade untouched built-in QA-enabled preset workspaces from maxReviews: 1 -> 2
  const upgradeWsIds = [
    'ws-general-intelligence',
    'ws-software-engineering',
    'ws-research-intelligence',
    'ws-business-entrepreneurship',
    'ws-education',
  ];
  for (const wsId of upgradeWsIds) {
    const row = db
      .prepare(`SELECT limits_json FROM agent_workspaces WHERE id = ? AND is_system = 1`)
      .get(wsId) as { limits_json: string } | undefined;
    if (row?.limits_json) {
      try {
        const parsedLimits = JSON.parse(row.limits_json) as Record<string, number>;
        if (parsedLimits.maxReviews === 1) {
          parsedLimits.maxReviews = 2;
          db.prepare(`UPDATE agent_workspaces SET limits_json = ?, updated_at = ? WHERE id = ? AND is_system = 1`).run(
            JSON.stringify(parsedLimits),
            now,
            wsId
          );
        }
      } catch {
        // leave unmodified on parse failure
      }
    }
  }

  // Seed default institutional risk policy (strict fail-closed defaults, non-destructive)
  const defaultRiskPolicy = {
    maxPortfolioExposurePct: 0.85,
    maxAssetExposurePct: 0.25,
    maxPositionSizePct: 0.15,
    maxPositionNotionalUsd: 25000,
    maxDrawdownPct: 0.15,
    maxDailyLossPct: 0.05,
    maxSlippageBps: 50,
    minLiquidityAdvUsd: 100000,
    maxOrderPctOfAdv: 0.05,
    maxStaleDataSeconds: 120,
    executionTimeoutMs: 10000,
    allowShortSelling: false,
    allowMargin: false,
  };
  db.prepare(`
    INSERT OR IGNORE INTO risk_engine_state (
      id, kill_switch_active, kill_switch_reason, kill_switch_updated_by, kill_switch_updated_at,
      policy_json, version, updated_at
    ) VALUES ('global', 0, '', NULL, NULL, ?, 1, ?)
  `).run(JSON.stringify(defaultRiskPolicy), now);

  db.prepare(`
    INSERT OR IGNORE INTO rollback_policies (
      id, auto_rollback_enabled, max_error_rate_pct, max_avg_latency_ms, updated_by, updated_at
    ) VALUES ('global', 0, 10, 2500, NULL, ?)
  `).run(now);

  // Seed all configured ZKN source connectors strictly AFTER all tables and migrations finish
  const zknSeed = seedKnowledgeConnectors();
  if (zknSeed.ok) {
    db.prepare(
      `INSERT OR IGNORE INTO zapp_schema_migrations (version, description, applied_at, backward_compatible)
       VALUES (?, ?, ?, 1)`
    ).run(
      '2026-12-28-zkn-connectors-seed-v1',
      'Idempotent ZKN connector registry seeding executed during initDatabase()',
      now
    );
  }
  });
  finalizeSchemaAndSeed.immediate();
}

export function getSetting(key: string, fallback = ''): string {
  const row = db.prepare('SELECT value FROM system_settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? row.value : fallback;
}
