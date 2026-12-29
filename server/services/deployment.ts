import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isProviderHealthy } from '../ai/health.ts';
import { getProviderCatalog } from '../ai/registry.ts';
import { db, dbPath, getDatabaseInitStatus, withSqliteBusyRetry } from '../db.ts';
import { CENTRAL_ALGORITHM_ID } from '../intelligence/central-algorithm.ts';
import { probeScientificTools } from '../knowledge/compute-tools.ts';
import { redactSecretsInText } from '../tools/security.ts';
import { KNOWLEDGE_CONNECTORS } from '../../shared/zkn-connectors.ts';
import { ZAPP_PROFILES } from '../../shared/zapp-profiles.ts';
import type {
  DeepHealthReport,
  DeploymentRecord,
  DeploymentStatusPayload,
  EnvCheckItem,
  EnvironmentValidationReport,
  SchemaMigrationRecord,
} from '../../shared/deployment.ts';

const ENV_SPEC: Array<{
  name: string;
  category: EnvCheckItem['category'];
  requiredInProduction: boolean;
  note: string;
}> = [
  { name: 'GEMINI_API_KEY', category: 'ai_provider', requiredInProduction: true, note: 'Primary default AI provider' },
  { name: 'SESSION_SECRET', category: 'security', requiredInProduction: true, note: 'Signs HTTP sessions (64-char hex recommended)' },
  { name: 'APP_URL', category: 'core', requiredInProduction: true, note: 'Canonical HTTPS origin for OAuth/webhooks/CORS' },
  { name: 'DATABASE_URL', category: 'core', requiredInProduction: false, note: 'Defaults to file:./data/zapp.db' },
  { name: 'SANDBOX_WORKER_TOKEN', category: 'sandbox', requiredInProduction: false, note: 'Shared secret for isolated sandbox-worker sidecar' },
  { name: 'INTEGRATION_ENCRYPTION_KEY', category: 'security', requiredInProduction: false, note: 'Encrypts stored OAuth tokens (auto-fallback vault key)' },
  { name: 'BACKUP_ENCRYPTION_KEY', category: 'security', requiredInProduction: false, note: 'AES-256-GCM key for automated encrypted SQLite backups' },
  { name: 'DEEPSEEK_API_KEY', category: 'ai_provider', requiredInProduction: false, note: 'Optional collective/fallback provider' },
  { name: 'OPENAI_API_KEY', category: 'ai_provider', requiredInProduction: false, note: 'Optional collective/fallback provider' },
  { name: 'ANTHROPIC_API_KEY', category: 'ai_provider', requiredInProduction: false, note: 'Optional collective/fallback provider' },
  { name: 'OPENROUTER_API_KEY', category: 'ai_provider', requiredInProduction: false, note: 'Optional free/fallback routing' },
  { name: 'GROQ_API_KEY', category: 'ai_provider', requiredInProduction: false, note: 'Optional fast inference' },
  { name: 'GROK_API_KEY', category: 'ai_provider', requiredInProduction: false, note: 'Optional xAI provider' },
  { name: 'CLOUDFLARE_API_TOKEN', category: 'ai_provider', requiredInProduction: false, note: 'Optional Cloudflare Workers AI bearer token' },
  { name: 'CLOUDFLARE_ACCOUNT_ID', category: 'ai_provider', requiredInProduction: false, note: 'Required alongside CLOUDFLARE_API_TOKEN' },
  { name: 'COHERE_API_KEY', category: 'ai_provider', requiredInProduction: false, note: 'Optional Cohere Command API key' },
  { name: 'MISTRAL_API_KEY', category: 'ai_provider', requiredInProduction: false, note: 'Optional Mistral / Codestral API key' },
  { name: 'AZURE_FOUNDRY_API_KEY', category: 'ai_provider', requiredInProduction: false, note: 'Optional Microsoft Azure Foundry API key' },
  { name: 'QWEN_API_KEY', category: 'ai_provider', requiredInProduction: false, note: 'Optional Alibaba Qwen API key' },
  { name: 'LLAMA_API_KEY', category: 'ai_provider', requiredInProduction: false, note: 'Optional Llama OpenAI-compatible key' },
  { name: 'GITHUB_TOKEN', category: 'knowledge_connector', requiredInProduction: false, note: 'Required for github_graphql; boosts GitHub REST rate limits' },
  { name: 'NVD_API_KEY', category: 'knowledge_connector', requiredInProduction: false, note: 'Optional higher NIST NVD CVE rate limit' },
  { name: 'SEMANTIC_SCHOLAR_API_KEY', category: 'knowledge_connector', requiredInProduction: false, note: 'Optional dedicated Semantic Scholar quota' },
  { name: 'OPENALEX_EMAIL', category: 'knowledge_connector', requiredInProduction: false, note: 'Optional polite-pool email for OpenAlex/Crossref' },
  { name: 'HF_TOKEN', category: 'knowledge_connector', requiredInProduction: false, note: 'Optional Hugging Face Hub token' },
  { name: 'STACKEXCHANGE_KEY', category: 'knowledge_connector', requiredInProduction: false, note: 'Optional Stack Exchange quota boost' },
  { name: 'PAYSTACK_SECRET_KEY', category: 'billing', requiredInProduction: false, note: 'Optional SA billing gateway' },
  { name: 'PAYMENT_WEBHOOK_SECRET', category: 'billing', requiredInProduction: false, note: 'Optional payment webhook verification secret' },
  { name: 'WHATSAPP_ACCESS_TOKEN', category: 'comms', requiredInProduction: false, note: 'Optional Meta WhatsApp Cloud API' },
  { name: 'WHATSAPP_APP_SECRET', category: 'comms', requiredInProduction: false, note: 'Required alongside WHATSAPP_ACCESS_TOKEN for HMAC webhook verification' },
  { name: 'WHATSAPP_VERIFY_TOKEN', category: 'comms', requiredInProduction: false, note: 'Webhook subscribe verification token for Meta Cloud API' },
  { name: 'RESEND_API_KEY', category: 'comms', requiredInProduction: false, note: 'Optional password reset email delivery' },
  { name: 'CEREBRAL_API_KEY', category: 'ai_provider', requiredInProduction: false, note: 'Optional Cerebral AI Autonomous Algorithm Architect key (MCY Command Centre only)' },
  { name: 'DEPLOY_COMMIT_SHA', category: 'deploy', requiredInProduction: false, note: 'Injected by GitHub Actions CI/CD' },
  { name: 'DEPLOY_VERSION', category: 'deploy', requiredInProduction: false, note: 'Release version tag' },
];

export function validateEnvironmentConfig(mode = process.env.NODE_ENV || 'development'): EnvironmentValidationReport {
  const isProd = mode === 'production';
  const items: EnvCheckItem[] = ENV_SPEC.map((spec) => {
    const raw = process.env[spec.name];
    const configured = Boolean(raw && raw.trim().length > 0 && !raw.trim().startsWith('MY_'));
    return {
      ...spec,
      configured,
    };
  });

  const requiredMissing = isProd
    ? items.filter((i) => i.requiredInProduction && !i.configured).map((i) => i.name)
    : [];
  const optionalMissing = items
    .filter((i) => !i.requiredInProduction && !i.configured)
    .map((i) => i.name);

  return {
    mode,
    ok: requiredMissing.length === 0,
    requiredMissing,
    optionalMissing,
    items,
    checkedAt: new Date().toISOString(),
  };
}

export function getCurrentReleaseMetadata() {
  return {
    commitSha: (process.env.DEPLOY_COMMIT_SHA || process.env.GITHUB_SHA || 'local-dev').slice(0, 40),
    version: (process.env.DEPLOY_VERSION || '0.0.0').slice(0, 48),
    deployedAt: process.env.DEPLOY_TIMESTAMP || new Date().toISOString(),
    environment: process.env.DEPLOY_ENVIRONMENT || process.env.APP_ENV || process.env.NODE_ENV || 'development',
    targetService: process.env.DEPLOY_TARGET_SERVICE || 'aws-lightsail-ec2-compose',
    nodeVersion: process.version,
  };
}

export function runDeepHealthCheck(): DeepHealthReport {
  const checkedAt = new Date().toISOString();
  const rel = getCurrentReleaseMetadata();

  // 1. SQLite database connectivity, WAL mode, quick_check
  let dbCheck: DeepHealthReport['checks']['database'];
  const dbStart = Date.now();
  try {
    if (!db.open) {
      dbCheck = {
        ok: false,
        journalMode: 'closed',
        integrity: 'unavailable',
        latencyMs: Date.now() - dbStart,
        error: 'SQLite database connection is closed or unavailable.',
      };
    } else {
      const journalMode = String(db.pragma('journal_mode', { simple: true }) || 'unknown');
      const quick = String(db.pragma('quick_check', { simple: true }) || 'unknown');
      db.prepare('SELECT 1 AS ok').get();
      dbCheck = {
        ok: quick === 'ok',
        journalMode,
        integrity: quick,
        latencyMs: Date.now() - dbStart,
        ...(quick !== 'ok' ? { error: `SQLite quick_check returned: ${quick}` } : {}),
      };
    }
  } catch (err) {
    dbCheck = {
      ok: false,
      journalMode: 'error',
      integrity: 'error',
      latencyMs: Date.now() - dbStart,
      error: redactSecretsInText(err instanceof Error ? err.message : 'Database check failed'),
    };
  }

  // 2. Knowledge Network readiness (reads actual persisted zkn_sources on the shared db connection)
  const initStatus = getDatabaseInitStatus();
  const registeredIds = KNOWLEDGE_CONNECTORS.map((c) => c.id);
  let zknCheck: DeepHealthReport['checks']['knowledgeNetwork'];

  if (!dbCheck.ok) {
    zknCheck = {
      ok: false,
      connectorsRegistered: registeredIds.length,
      connectorsSeeded: 0,
      connectorsEnabled: 0,
      connectorsAuthRequired: 0,
      connectorsAuthConfigured: 0,
      connectorsMissing: registeredIds,
      connectorsConfigErrors: [],
      authUnconfiguredConnectors: [],
      documentsIndexed: 0,
      seedStatus: 'db_unavailable',
      dbPath,
      error: dbCheck.error || 'SQLite database is unavailable.',
    };
  } else if (initStatus.initializing) {
    zknCheck = {
      ok: false,
      connectorsRegistered: registeredIds.length,
      connectorsSeeded: 0,
      connectorsEnabled: 0,
      connectorsAuthRequired: 0,
      connectorsAuthConfigured: 0,
      connectorsMissing: registeredIds,
      connectorsConfigErrors: [],
      authUnconfiguredConnectors: [],
      documentsIndexed: 0,
      seedStatus: 'initializing',
      dbPath,
      error: 'Knowledge Network database initialization is currently in progress.',
    };
  } else {
    try {
      const sourceRows = db
        .prepare(
          `SELECT id, base_endpoint, domains_json, rate_limit_per_min, schedule_interval_min,
                  enabled, auth_required, auth_env_var
           FROM zkn_sources
           ORDER BY id ASC`
        )
        .all() as Array<{
        id: string;
        base_endpoint: string;
        domains_json: string;
        rate_limit_per_min: number;
        schedule_interval_min: number;
        enabled: number;
        auth_required: number;
        auth_env_var: string | null;
      }>;
      const docsRow = db.prepare('SELECT COUNT(*) AS cnt FROM zkn_documents').get() as { cnt: number };

      const persistedIds = new Set(sourceRows.map((r) => String(r.id)));
      const connectorsMissing = registeredIds.filter((id) => !persistedIds.has(id));
      const connectorsSeeded = sourceRows.length;
      const connectorsEnabled = sourceRows.filter((r) => Boolean(r.enabled)).length;
      const authRequiredRows = sourceRows.filter((r) => Boolean(r.auth_required));
      const connectorsAuthRequired = authRequiredRows.length;
      const authUnconfiguredConnectors: string[] = [];
      let connectorsAuthConfigured = 0;
      const connectorsConfigErrors: string[] = [];

      for (const r of sourceRows) {
        const id = String(r.id);
        const endpoint = String(r.base_endpoint || '').trim();
        let validUrl = false;
        try {
          const parsed = new URL(endpoint);
          validUrl = parsed.protocol === 'https:';
        } catch {
          validUrl = false;
        }
        if (!validUrl) {
          connectorsConfigErrors.push(`${id}: invalid or non-HTTPS base_endpoint`);
        }

        let validDomains = false;
        try {
          const domains = JSON.parse(String(r.domains_json || '[]'));
          validDomains = Array.isArray(domains) && domains.length > 0;
        } catch {
          validDomains = false;
        }
        if (!validDomains) {
          connectorsConfigErrors.push(`${id}: invalid or empty domains_json`);
        }

        if (Number(r.rate_limit_per_min || 0) <= 0 || Number(r.schedule_interval_min || 0) <= 0) {
          connectorsConfigErrors.push(`${id}: rate_limit_per_min and schedule_interval_min must be positive`);
        }

        if (Boolean(r.auth_required)) {
          const envName = String(r.auth_env_var || '').trim();
          if (!envName) {
            connectorsConfigErrors.push(`${id}: auth_required enabled but auth_env_var is empty`);
            authUnconfiguredConnectors.push(id);
          } else {
            const rawVal = process.env[envName]?.trim() || '';
            if (!rawVal) {
              authUnconfiguredConnectors.push(id);
            } else if (/^(MY_|REPLACE_|your_)/i.test(rawVal)) {
              connectorsConfigErrors.push(`${id}: ${envName} contains an unreplaced placeholder value`);
              authUnconfiguredConnectors.push(id);
            } else {
              connectorsAuthConfigured += 1;
            }
          }
        }
      }

      let seedStatus: DeepHealthReport['checks']['knowledgeNetwork']['seedStatus'];
      let errorMsg: string | undefined;
      if (initStatus.lastInitError || (initStatus.zknSeed && !initStatus.zknSeed.ok && connectorsMissing.length > 0)) {
        seedStatus = 'failed';
        errorMsg = redactSecretsInText(
          initStatus.lastInitError || initStatus.zknSeed?.error || 'ZKN connector seed verification failed'
        );
      } else if (!initStatus.initialized && connectorsSeeded === 0) {
        seedStatus = 'initializing';
        errorMsg = 'Knowledge Network database initialization has not completed yet.';
      } else if (connectorsSeeded === 0) {
        seedStatus = 'missing';
        errorMsg = 'No ZKN connectors are seeded in zkn_sources.';
      } else if (connectorsMissing.length > 0) {
        seedStatus = 'partial';
        errorMsg = `Missing ${connectorsMissing.length} registered connector(s): ${connectorsMissing.join(', ')}`;
      } else if (connectorsConfigErrors.length > 0) {
        seedStatus = 'config_error';
        errorMsg = `Connector configuration error(s): ${connectorsConfigErrors.join('; ')}`;
      } else {
        seedStatus = 'ok';
      }

      zknCheck = {
        ok:
          seedStatus === 'ok' &&
          connectorsSeeded >= registeredIds.length &&
          connectorsMissing.length === 0 &&
          connectorsConfigErrors.length === 0,
        connectorsRegistered: registeredIds.length,
        connectorsSeeded,
        connectorsEnabled,
        connectorsAuthRequired,
        connectorsAuthConfigured,
        connectorsMissing,
        connectorsConfigErrors,
        authUnconfiguredConnectors,
        documentsIndexed: Number(docsRow?.cnt || 0),
        seedStatus,
        dbPath,
        ...(errorMsg ? { error: errorMsg } : {}),
      };
    } catch (err) {
      const msg = redactSecretsInText(err instanceof Error ? err.message : 'ZKN check failed');
      const notInitializedYet =
        !initStatus.initialized && !initStatus.lastInitError && /no such table:\s*zkn_sources/i.test(msg);
      zknCheck = {
        ok: false,
        connectorsRegistered: registeredIds.length,
        connectorsSeeded: 0,
        connectorsEnabled: 0,
        connectorsAuthRequired: 0,
        connectorsAuthConfigured: 0,
        connectorsMissing: registeredIds,
        connectorsConfigErrors: [],
        authUnconfiguredConnectors: [],
        documentsIndexed: 0,
        seedStatus: notInitializedYet ? 'initializing' : 'failed',
        dbPath,
        error: notInitializedYet
          ? 'Knowledge Network schema initialization has not completed yet.'
          : msg,
      };
    }
  }

  // 3. Central Algorithm readiness
  const profilesCount = Object.keys(ZAPP_PROFILES).length;
  const centralCheck = {
    ok: profilesCount >= 4 && Boolean(CENTRAL_ALGORITHM_ID),
    algorithmId: CENTRAL_ALGORITHM_ID,
    profilesCount,
  };

  // 4. AI Providers readiness
  let aiCheck = {
    ok: false,
    configuredCount: 0,
    enabledCount: 0,
    healthyCount: 0,
  };
  if (dbCheck.ok && db.open) {
    try {
      const catalog = getProviderCatalog();
      const configuredCount = catalog.filter((p) => p.configured).length;
      const enabledCount = catalog.filter((p) => p.configured && p.is_enabled).length;
      const healthyCount = catalog.filter((p) => p.configured && p.is_enabled && isProviderHealthy(p.id)).length;
      aiCheck = {
        ok: configuredCount > 0,
        configuredCount,
        enabledCount,
        healthyCount,
      };
    } catch {
      // Tables may not exist yet during early initialization; report safely without crashing /readyz
    }
  }

  // 5. Persistent storage & backup directory
  let storageCheck: DeepHealthReport['checks']['storage'];
  try {
    const dataDir = path.resolve(process.cwd(), 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.accessSync(dataDir, fs.constants.W_OK);
    let backupsCount = 0;
    if (dbCheck.ok && db.open) {
      try {
        const bkp = db.prepare('SELECT COUNT(*) AS cnt FROM backup_records').get() as { cnt: number };
        backupsCount = Number(bkp?.cnt || 0);
      } catch {
        backupsCount = 0;
      }
    }
    storageCheck = {
      ok: true,
      dataDirWritable: true,
      backupsCount,
    };
  } catch (err) {
    storageCheck = {
      ok: false,
      dataDirWritable: false,
      backupsCount: 0,
      error: redactSecretsInText(err instanceof Error ? err.message : 'Storage check failed'),
    };
  }

  // 6. Runtime memory
  const mem = process.memoryUsage();
  const runtimeCheck = {
    ok: true,
    nodeVersion: process.version,
    memoryHeapUsedMb: Number((mem.heapUsed / 1_048_576).toFixed(1)),
    memoryRssMb: Number((mem.rss / 1_048_576).toFixed(1)),
  };

  const criticalOk = !initStatus.lastInitError && dbCheck.ok && zknCheck.ok && centralCheck.ok && storageCheck.ok;
  const allOk = criticalOk && aiCheck.ok;

  return {
    ok: criticalOk,
    status: !criticalOk ? 'error' : allOk ? 'ok' : 'degraded',
    service: 'Zapp AI',
    checkedAt,
    uptimeSeconds: Math.round(process.uptime()),
    version: rel.version,
    commitSha: rel.commitSha,
    environment: rel.environment,
    checks: {
      database: dbCheck,
      knowledgeNetwork: zknCheck,
      centralAlgorithm: centralCheck,
      aiProviders: aiCheck,
      storage: storageCheck,
      runtime: runtimeCheck,
    },
  };
}

function mapDeploymentRow(r: Record<string, unknown>): DeploymentRecord {
  return {
    id: String(r.id),
    commitSha: String(r.commit_sha),
    versionTag: String(r.version_tag),
    environment: String(r.environment),
    targetService: String(r.target_service),
    action: String(r.action) as DeploymentRecord['action'],
    status: String(r.status) as DeploymentRecord['status'],
    previousCommitSha: r.previous_commit_sha ? String(r.previous_commit_sha) : null,
    buildStatus: String(r.build_status || 'unknown'),
    testSummary: String(r.test_summary || ''),
    securitySummary: String(r.security_summary || ''),
    healthSummary: JSON.parse(String(r.health_summary_json || '{}')),
    installedNodeVersion: String(r.installed_node_version || ''),
    pythonStatus: JSON.parse(String(r.python_status_json || '{}')),
    notes: String(r.notes || ''),
    deployedBy: String(r.deployed_by || 'github-actions'),
    deployedAt: String(r.deployed_at),
  };
}

export function recordDeploymentEvent(input: {
  commitSha: string;
  versionTag: string;
  environment?: string;
  targetService?: string;
  action: DeploymentRecord['action'];
  status: DeploymentRecord['status'];
  previousCommitSha?: string | null;
  buildStatus?: string;
  testSummary?: string;
  securitySummary?: string;
  healthSummary?: Record<string, unknown>;
  pythonStatus?: Record<string, unknown>;
  notes?: string;
  deployedBy?: string;
}): DeploymentRecord {
  const id = crypto.randomUUID();
  const nowIso = new Date().toISOString();

  withSqliteBusyRetry(() => {
    db.prepare(
      `INSERT INTO zapp_deployments (
        id, commit_sha, version_tag, environment, target_service, action, status,
        previous_commit_sha, build_status, test_summary, security_summary,
        health_summary_json, installed_node_version, python_status_json,
        notes, deployed_by, deployed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      redactSecretsInText(String(input.commitSha || 'unknown')).slice(0, 64),
      redactSecretsInText(String(input.versionTag || '0.0.0')).slice(0, 64),
      String(input.environment || 'production').slice(0, 32),
      String(input.targetService || 'aws-lightsail-ec2-compose').slice(0, 64),
      input.action,
      input.status,
      input.previousCommitSha ? String(input.previousCommitSha).slice(0, 64) : null,
      String(input.buildStatus || 'unknown').slice(0, 32),
      redactSecretsInText(String(input.testSummary || '')).slice(0, 300),
      redactSecretsInText(String(input.securitySummary || '')).slice(0, 300),
      JSON.stringify(input.healthSummary || {}),
      process.version,
      JSON.stringify(input.pythonStatus || {}),
      redactSecretsInText(String(input.notes || '')).slice(0, 800),
      String(input.deployedBy || 'github-actions').slice(0, 120),
      nowIso
    );
  });

  const saved = db.prepare('SELECT * FROM zapp_deployments WHERE id = ?').get(id) as Record<string, unknown>;
  return mapDeploymentRow(saved);
}

export function listSchemaMigrations(): SchemaMigrationRecord[] {
  const rows = db
    .prepare('SELECT * FROM zapp_schema_migrations ORDER BY applied_at DESC LIMIT 50')
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    version: String(r.version),
    description: String(r.description),
    appliedAt: String(r.applied_at),
    backwardCompatible: Boolean(r.backward_compatible),
  }));
}

function readInstalledCoreNodeVersions(): Record<string, string> {
  const pkgs = [
    'express',
    'better-sqlite3',
    '@google/genai',
    'react',
    'react-dom',
    'vite',
    'tailwindcss',
    'typescript',
    'bcryptjs',
    'eslint',
  ];
  const out: Record<string, string> = {};
  for (const name of pkgs) {
    try {
      const p = path.resolve(process.cwd(), 'node_modules', name, 'package.json');
      if (fs.existsSync(p)) {
        const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as { version?: string };
        out[name] = String(parsed.version || 'installed');
      }
    } catch {
      // ignore unreadable manifest
    }
  }
  return out;
}

export async function getDeploymentStatusPayload(): Promise<DeploymentStatusPayload> {
  const health = runDeepHealthCheck();
  const envReport = validateEnvironmentConfig(process.env.NODE_ENV || 'development');
  const toolProbe = await probeScientificTools();
  const hasBunLock = fs.existsSync(path.resolve(process.cwd(), 'bun.lock'));
  const hasNpmLock = fs.existsSync(path.resolve(process.cwd(), 'package-lock.json'));
  const venvPresent = fs.existsSync(path.resolve(process.cwd(), '.venv', 'bin', 'python'));

  const historyRows = db
    .prepare('SELECT * FROM zapp_deployments ORDER BY deployed_at DESC LIMIT 40')
    .all() as Array<Record<string, unknown>>;
  const history = historyRows.map(mapDeploymentRow);

  return {
    generatedAt: new Date().toISOString(),
    currentRelease: getCurrentReleaseMetadata(),
    environmentValidation: envReport,
    health,
    dependencies: {
      nodeCoreVersions: readInstalledCoreNodeVersions(),
      lockfilePresent: hasBunLock || hasNpmLock,
      lockfileType: hasBunLock ? 'bun.lock' : hasNpmLock ? 'package-lock.json' : 'missing',
      pythonVersion: toolProbe.pythonVersion,
      pythonVenvPresent: venvPresent,
      scientificTools: toolProbe.tools,
    },
    migrations: listSchemaMigrations(),
    history,
    rollbackHistory: history.filter((h) => h.action === 'rollback' || h.status === 'rolled_back'),
    failedDeployments: history.filter((h) => h.status === 'failed'),
  };
}
