export type CerebralRiskTier = 'low' | 'medium' | 'high';

export type CerebralLifecycleStatus =
  | 'proposed'
  | 'analyzing'
  | 'patched'
  | 'testing'
  | 'tested'
  | 'awaiting_approval'
  | 'approved'
  | 'rejected'
  | 'deployed'
  | 'rolled_back'
  | 'failed_tests';

export type CerebralMemoryCategory =
  | 'audit'
  | 'bug'
  | 'repair'
  | 'optimization'
  | 'failed_experiment'
  | 'benchmark'
  | 'architecture_decision'
  | 'approved_improvement'
  | 'open_problem'
  | 'lesson';

export type CerebralBridgeRequestType =
  | 'audit'
  | 'diagnosis'
  | 'optimization'
  | 'prediction_eval'
  | 'code_review'
  | 'security_assessment'
  | 'performance_analysis'
  | 'failure_report';

export interface CerebralApiStatus {
  configured: boolean;
  providerName: string;
  endpointHost: string;
  model: string;
  authMode: 'bearer_api_key' | 'unconfigured';
  lastVerifiedAt: string | null;
  lastVerifyOk: boolean | null;
  lastError: string | null;
}

export interface CerebralMessage {
  id: string;
  ownerUserId: string;
  role: 'owner' | 'cerebral';
  content: string;
  modelUsed: string;
  isLiveApi: boolean;
  isFallback: boolean;
  contextTags: string[];
  createdAt: string;
}

export interface CerebralNotification {
  id: string;
  severity: 'info' | 'warning' | 'high' | 'critical';
  category: 'audit' | 'test_failure' | 'security' | 'improvement' | 'rollback' | 'prediction';
  title: string;
  detail: string;
  sourceRef: string;
  isRead: boolean;
  createdAt: string;
}

export interface CerebralDefectFinding {
  id: string;
  filePath: string;
  line: number;
  severity: 'low' | 'medium' | 'high' | 'critical';
  category: 'security' | 'reliability' | 'performance' | 'maintainability' | 'error_handling';
  summary: string;
  evidence: string;
  recommendation: string;
}

export interface CerebralArchitectureSubsystem {
  id: string;
  label: string;
  paths: string[];
  fileCount: number;
  present: boolean;
  summary: string;
}

export interface CerebralArchitectureMap {
  scannedAt: string;
  workspaceRootName: string;
  totalAuthorizedFiles: number;
  subsystems: CerebralArchitectureSubsystem[];
  providersIntegrated: Array<{ id: string; displayName: string; configured: boolean; enabled: boolean }>;
  defectsSampleCount: number;
}

export interface CerebralPatchOperation {
  filePath: string;
  action: 'create' | 'modify';
  content: string;
}

export interface CerebralPatchSnapshot {
  filePath: string;
  existed: boolean;
  previousContentHash: string | null;
  previousContent: string | null;
  capturedAt: string;
}

export interface CerebralPatchTestSummary {
  executed: boolean;
  isolatedDirUsed: boolean;
  typecheckPassed: boolean | null;
  securityScanPassed: boolean;
  securityFindings: string[];
  testsPassed: number;
  testsFailed: number;
  durationMs: number;
  output: string;
  regressionDetected: boolean;
}

export interface CerebralImprovementRecord {
  id: string;
  title: string;
  category: string;
  findingRef: string;
  rootCause: string;
  rationale: string;
  riskTier: CerebralRiskTier;
  requiresOwnerApproval: boolean;
  status: CerebralLifecycleStatus;
  targetFiles: string[];
  patches: CerebralPatchOperation[];
  diffSummary: string;
  snapshots: CerebralPatchSnapshot[];
  testResults: CerebralPatchTestSummary | null;
  benchmarkBefore: Record<string, number>;
  benchmarkAfter: Record<string, number>;
  priorFailureWarning: string | null;
  versionTag: string;
  proposedBy: string;
  approvedBy: string | null;
  approvedAt: string | null;
  decisionNote: string;
  deployedAt: string | null;
  rolledBackAt: string | null;
  rollbackReason: string;
  createdAt: string;
  updatedAt: string;
}

export interface CerebralMemoryEntry {
  id: string;
  category: CerebralMemoryCategory;
  outcomeStatus: 'info' | 'succeeded' | 'failed' | 'pending' | 'rolled_back';
  fingerprint: string;
  title: string;
  content: string;
  tags: string[];
  sourceRef: string;
  confidence: number;
  createdAt: string;
  updatedAt: string;
}

export interface CerebralPredictionRecord {
  id: string;
  domain: string;
  subject: string;
  predictedOutcome: string;
  predictedProbability: number;
  binaryTarget: 0 | 1;
  supportingEvidence: string[];
  assumptions: string[];
  uncertaintyNote: string;
  historicalBaseline: number | null;
  actualOutcome: 0 | 1 | null;
  actualValue: number | null;
  predictedValue: number | null;
  outcomeNotes: string;
  brierError: number | null;
  logLossError: number | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface CerebralPredictionMetrics {
  totalPredictions: number;
  resolvedCount: number;
  pendingCount: number;
  brierScore: number | null;
  logLoss: number | null;
  precision: number | null;
  recall: number | null;
  calibrationError: number | null;
  mae: number | null;
  rmse: number | null;
  driftDetected: boolean;
  driftDetail: string;
  disclaimer: string;
}

export interface CerebralProviderEvaluation {
  providerId: string;
  displayName: string;
  configured: boolean;
  enabled: boolean;
  healthy: boolean;
  requestCount: number;
  errorRate: number;
  avgLatencyMs: number | null;
  totalEstimatedCostUsd: number;
  avgCostPerRequestUsd: number | null;
  calibratedPosterior: number | null;
  sampleBasis: 'telemetry' | 'insufficient_data';
  recommendation: string;
}

export interface CerebralBridgeLogEntry {
  id: string;
  requestType: CerebralBridgeRequestType;
  caller: string;
  summary: string;
  resultSummary: string;
  recommendations: string[];
  createdAt: string;
}

export interface CerebralOverviewPayload {
  generatedAt: string;
  identity: {
    name: string;
    role: string;
    creator: string;
    organization: string;
  };
  apiStatus: CerebralApiStatus;
  systemHealth: {
    ok: boolean;
    status: 'ok' | 'degraded' | 'error';
    dbOk: boolean;
    zknSeeded: number;
    zknRegistered: number;
    centralAlgorithmId: string;
  };
  lastAuditAt: string | null;
  activeAssignment: string;
  improvementCounts: {
    total: number;
    pendingApproval: number;
    tested: number;
    approved: number;
    deployed: number;
    rolledBack: number;
    failedTests: number;
  };
  unreadNotificationsCount: number;
  predictionMetrics: CerebralPredictionMetrics;
  providerEvaluations: CerebralProviderEvaluation[];
  recentMemory: CerebralMemoryEntry[];
  recentNotifications: CerebralNotification[];
  recentImprovements: CerebralImprovementRecord[];
  recentBridgeLogs: CerebralBridgeLogEntry[];
  architecture: CerebralArchitectureMap;
}
