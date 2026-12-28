export type IntelligenceMode =
  | 'friendly'
  | 'quick_answer'
  | 'professional'
  | 'research'
  | 'technical'
  | 'collective_intelligence'
  | 'owner_mode';

export type EpistemicLabel =
  | 'verified_fact'
  | 'strongly_supported'
  | 'estimate'
  | 'prediction'
  | 'unverified'
  | 'model_disagreement';

export interface AdaptiveRoutingDecision {
  id: string;
  primaryMode: IntelligenceMode;
  combinedModes: IntelligenceMode[];
  complexity: 'trivial' | 'low' | 'medium' | 'high' | 'critical';
  estimatedCostTier: 'minimal' | 'low' | 'moderate' | 'high';
  requiresWebVerification: boolean;
  requiresMultiModel: boolean;
  ownerKeywordDetected: boolean;
  ownerAuthorized: boolean;
  confidence: number;
  confidenceBasis: 'calibrated_bayesian' | 'heuristic_intent' | 'rbac_verified';
  rationale: string;
  signals: string[];
  createdAt: string;
}

export type CalibrationEvidenceType =
  | 'verified_test'
  | 'verified_fact'
  | 'independent_judge'
  | 'benchmark'
  | 'user_feedback';

export interface BayesianCalibrationStat {
  providerId: string;
  taskType: string;
  sampleSize: number;
  objectiveCount: number;
  opinionCount: number;
  alpha: number;
  beta: number;
  calibrated: boolean;
  posteriorMean: number | null;
  credibleIntervalLow: number | null;
  credibleIntervalHigh: number | null;
  brierScore: number | null;
  expectedCalibrationError: number | null;
  basis: 'bayesian_empirical' | 'insufficient_data';
}

export type AuditSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export interface AlgorithmAuditFinding {
  id: string;
  category:
    | 'security'
    | 'bug_risk'
    | 'architecture'
    | 'testing'
    | 'calibration'
    | 'cost_efficiency'
    | 'duplicate_logic'
    | 'prompt_or_routing'
    | 'self_audit'
    | 'database'
    | 'runtime_health';
  severity: AuditSeverity;
  title: string;
  file: string;
  detail: string;
  remediation: string;
  evidenceType: 'static_scan' | 'db_check' | 'runtime_metric' | 'security_engine';
}

export interface AlgorithmAuditReport {
  id: string;
  triggerType: 'owner_manual' | 'scheduled' | 'post_change';
  triggeredBy: string | null;
  status: 'completed' | 'partial' | 'failed';
  overallScore: number;
  filesScanned: number;
  summary: {
    critical: number;
    high: number;
    medium: number;
    low: number;
    info: number;
    totalFindings: number;
    securityFindings: number;
    serverFilesScanned: number;
    frontendFilesScanned: number;
    testFilesFound: number;
    missingTestModules: number;
    selfAuditChecksPassed: number;
    selfAuditChecksTotal: number;
    dbHealthy: boolean;
    walModeActive: boolean;
  };
  findings: AlgorithmAuditFinding[];
  inaccessible: string[];
  durationMs: number;
  createdAt: string;
}

export interface ResearchIndexEntry {
  id: string;
  topic: string;
  category: string;
  title: string;
  sourceUrl: string;
  sourceType:
    | 'official_docs'
    | 'github'
    | 'academic'
    | 'standard'
    | 'open_source'
    | 'technical_article'
    | 'news_or_web';
  publishedAt: string;
  versionTag: string;
  reliabilityTier: 'high' | 'medium' | 'low' | 'unverified';
  summary: string;
  verifiedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface OwnerMessageItem {
  id: string;
  ownerUserId: string;
  role: 'owner' | 'assistant';
  content: string;
  providerUsed: string;
  modelUsed: string;
  isFallback: boolean;
  evidenceRefs: Array<{ label: string; detail: string; epistemic: EpistemicLabel }>;
  createdAt: string;
}

export interface OwnerUpgradeReport {
  id: string;
  source: 'dev_loop' | 'improvement_proposal' | 'zci_experiment';
  title: string;
  status: string;
  whatWillChange: string;
  whyItShouldChange: string;
  filesAffected: string[];
  reviewers: string[];
  researchSupport: string[];
  testResults: { executed: boolean; summary: string; passed?: number; failed?: number };
  benchmarkComparison: { before: Record<string, unknown>; after: Record<string, unknown>; hasMeasuredImprovement: boolean };
  securityImplications: string;
  expectedBenefits: string;
  knownRisks: string;
  versionTag: string;
  parentVersionTag: string;
  approvedBy: string | null;
  createdAt: string;
}
