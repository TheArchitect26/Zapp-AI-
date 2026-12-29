import type { ScientificToolCapability } from './knowledge.ts';

export interface EnvCheckItem {
  name: string;
  category: 'core' | 'security' | 'ai_provider' | 'knowledge_connector' | 'billing' | 'comms' | 'sandbox' | 'deploy';
  requiredInProduction: boolean;
  configured: boolean;
  note: string;
}

export interface EnvironmentValidationReport {
  mode: string;
  ok: boolean;
  requiredMissing: string[];
  optionalMissing: string[];
  items: EnvCheckItem[];
  checkedAt: string;
}

export interface DeepHealthReport {
  ok: boolean;
  status: 'ok' | 'degraded' | 'error';
  service: string;
  checkedAt: string;
  uptimeSeconds: number;
  version: string;
  commitSha: string;
  environment: string;
  checks: {
    database: { ok: boolean; journalMode: string; integrity: string; latencyMs: number; error?: string };
    knowledgeNetwork: {
      ok: boolean;
      connectorsRegistered: number;
      connectorsSeeded: number;
      connectorsEnabled: number;
      connectorsAuthRequired: number;
      connectorsAuthConfigured: number;
      connectorsMissing: string[];
      connectorsConfigErrors?: string[];
      authUnconfiguredConnectors?: string[];
      documentsIndexed: number;
      seedStatus: 'ok' | 'initializing' | 'missing' | 'partial' | 'failed' | 'db_unavailable' | 'config_error';
      dbPath?: string;
      error?: string;
    };
    centralAlgorithm: { ok: boolean; algorithmId: string; profilesCount: number };
    aiProviders: { ok: boolean; configuredCount: number; enabledCount: number; healthyCount: number };
    storage: { ok: boolean; dataDirWritable: boolean; backupsCount: number; error?: string };
    runtime: { ok: boolean; nodeVersion: string; memoryHeapUsedMb: number; memoryRssMb: number };
  };
}

export interface DeploymentRecord {
  id: string;
  commitSha: string;
  versionTag: string;
  environment: string;
  targetService: string;
  action: 'deploy' | 'rollback' | 'validation';
  status: 'pending' | 'healthy' | 'failed' | 'rolled_back';
  previousCommitSha: string | null;
  buildStatus: string;
  testSummary: string;
  securitySummary: string;
  healthSummary: Record<string, unknown>;
  installedNodeVersion: string;
  pythonStatus: Record<string, unknown>;
  notes: string;
  deployedBy: string;
  deployedAt: string;
}

export interface SchemaMigrationRecord {
  version: string;
  description: string;
  appliedAt: string;
  backwardCompatible: boolean;
}

export interface DeploymentStatusPayload {
  generatedAt: string;
  currentRelease: {
    commitSha: string;
    version: string;
    deployedAt: string;
    environment: string;
    targetService: string;
    nodeVersion: string;
  };
  environmentValidation: EnvironmentValidationReport;
  health: DeepHealthReport;
  dependencies: {
    nodeCoreVersions: Record<string, string>;
    lockfilePresent: boolean;
    lockfileType: string;
    pythonVersion: string;
    pythonVenvPresent: boolean;
    scientificTools: ScientificToolCapability[];
  };
  migrations: SchemaMigrationRecord[];
  history: DeploymentRecord[];
  rollbackHistory: DeploymentRecord[];
  failedDeployments: DeploymentRecord[];
}
