import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const UPLOADS_DIR = path.resolve(DATA_DIR, 'uploads');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

export const dbPath = path.resolve(DATA_DIR, 'zapp.db');
export const uploadsRootDir = UPLOADS_DIR;

export const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

export function initDatabase(): void {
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
    migrateUsers();
    db.pragma('foreign_keys = ON');
  }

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
  `);

  // Safe idempotent column additions on user_memories for cross-conversation reinforcement
  const memoryCols = db
    .prepare(`PRAGMA table_info(user_memories)`)
    .all() as Array<{ name: string }>;
  const memoryColSet = new Set(memoryCols.map((c) => c.name));
  if (!memoryColSet.has('mention_count')) {
    db.exec(`ALTER TABLE user_memories ADD COLUMN mention_count INTEGER NOT NULL DEFAULT 1;`);
  }
  if (!memoryColSet.has('confidence')) {
    db.exec(`ALTER TABLE user_memories ADD COLUMN confidence REAL NOT NULL DEFAULT 0.75;`);
  }
  if (!memoryColSet.has('last_seen_at')) {
    db.exec(`ALTER TABLE user_memories ADD COLUMN last_seen_at TEXT;`);
  }
  if (!memoryColSet.has('updated_at')) {
    db.exec(`ALTER TABLE user_memories ADD COLUMN updated_at TEXT;`);
  }

  const now = new Date().toISOString();

  const seedProvider = db.prepare(`
    INSERT OR IGNORE INTO ai_providers (id, display_name, env_var_name, base_url, is_enabled, priority, available_models_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const providers: Array<[string, string, string, string, number, number, string[]]> = [
    ['gemini', 'Google Gemini', 'GEMINI_API_KEY', 'https://generativelanguage.googleapis.com', 1, 1, ['gemini-4-hydrogen', 'gemini-3.1-flash-lite']],
    ['deepseek', 'DeepSeek', 'DEEPSEEK_API_KEY', 'https://api.deepseek.com/v1', 1, 2, ['deepseek-chat', 'deepseek-reasoner']],
    ['openrouter', 'OpenRouter', 'OPENROUTER_API_KEY', 'https://openrouter.ai/api/v1', 1, 3, ['openrouter/free', 'meta-llama/llama-3.3-70b-instruct:free', 'openai/gpt-4o-mini']],
    ['openai', 'OpenAI', 'OPENAI_API_KEY', 'https://api.openai.com/v1', 1, 4, ['gpt-4o-mini', 'gpt-4o', 'o3-mini']],
    ['anthropic', 'Anthropic Claude', 'ANTHROPIC_API_KEY', 'https://api.anthropic.com/v1', 1, 5, ['claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest']],
    ['foundry', 'Microsoft Foundry', 'AZURE_FOUNDRY_API_KEY', '', 0, 6, ['gpt-4o-mini', 'gpt-4o']],
    ['qwen', 'Alibaba Qwen', 'QWEN_API_KEY', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', 1, 7, ['qwen-plus', 'qwen-max', 'qwen-turbo']],
    ['llama', 'Meta Llama (Compatible)', 'LLAMA_API_KEY', 'https://api.groq.com/openai/v1', 1, 8, ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant']],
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
      128000, 0, 1, 1, 0, 80, 79, 'fast', 'economy', 0.0, 0.0, 1,
    ],
    [
      'openrouter:openai/gpt-4o-mini', 'openrouter', 'openai/gpt-4o-mini', 'OpenRouter GPT-4o Mini (Fallback)',
      ['chat', 'fast', 'coding', 'vision', 'documents'],
      128000, 1, 1, 1, 0, 84, 82, 'fast', 'economy', 0.15, 0.60, 1,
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
}

export function getSetting(key: string, fallback = ''): string {
  const row = db.prepare('SELECT value FROM system_settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? row.value : fallback;
}
