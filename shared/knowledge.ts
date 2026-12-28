export type KnowledgeDomain =
  | 'software_engineering'
  | 'mathematics_stats'
  | 'ml_neural_networks'
  | 'ai_agents_orchestration'
  | 'data_scientific_computing'
  | 'oss_dependencies'
  | 'latest_tech_ai'
  | 'cybersecurity_threats'
  | 'academic_research';

export const ALL_KNOWLEDGE_DOMAINS: KnowledgeDomain[] = [
  'software_engineering',
  'mathematics_stats',
  'ml_neural_networks',
  'ai_agents_orchestration',
  'data_scientific_computing',
  'oss_dependencies',
  'latest_tech_ai',
  'cybersecurity_threats',
  'academic_research',
];

export type KnowledgeConnectorId =
  | 'github_rest'
  | 'github_graphql'
  | 'github_docs'
  | 'github_advisories'
  | 'stack_exchange'
  | 'hf_hub'
  | 'hf_papers'
  | 'arxiv'
  | 'openalex'
  | 'semantic_scholar'
  | 'crossref'
  | 'osv_dev'
  | 'nvd'
  | 'cisa_kev'
  | 'first_epss'
  | 'official_rss';

export type KnowledgeSourceType =
  | 'primary_source'
  | 'official_docs'
  | 'official_advisory'
  | 'peer_reviewed'
  | 'preprint'
  | 'community_discussion'
  | 'news_report'
  | 'repository_metadata'
  | 'unknown';

export type KnowledgeLicenceClass =
  | 'open_source'
  | 'open_access'
  | 'public_domain'
  | 'creative_commons'
  | 'commercial_docs'
  | 'restricted_copyright'
  | 'api_terms_restricted'
  | 'unknown';

export type KnowledgeReusePolicy =
  | 'full_index'
  | 'metadata_and_excerpt'
  | 'link_and_cite_only'
  | 'block';

export type KnowledgeFreshnessStatus = 'fresh' | 'aging' | 'stale' | 'superseded' | 'unknown';

export type KnowledgeEvidenceClass =
  | 'raw_info'
  | 'ai_hypothesis'
  | 'unverified_suggestion'
  | 'independently_verified'
  | 'confirmed_test'
  | 'rejected_disproven';

export type ScientificToolId =
  | 'sympy'
  | 'numpy'
  | 'scipy'
  | 'pandas'
  | 'scikit_learn'
  | 'pytorch'
  | 'tensorflow'
  | 'jax';

export interface KnowledgeConnectorInfo {
  id: KnowledgeConnectorId;
  displayName: string;
  baseEndpoint: string;
  domains: KnowledgeDomain[];
  sourceType: KnowledgeSourceType;
  defaultLicenceClass: KnowledgeLicenceClass;
  defaultLicenceId: string;
  authEnvVar: string | null;
  authRequired: boolean;
  authConfigured: boolean;
  rateLimitPerMinute: number;
  scheduleIntervalMinutes: number;
  baseTrustScore: number;
  enabled: boolean;
  lastSyncedAt: string | null;
  lastStatus: 'never' | 'ok' | 'rate_limited' | 'auth_missing' | 'error';
  lastError: string;
  totalDocuments: number;
  staleDocuments: number;
  consecutiveErrors: number;
  apiTermsNote: string;
}

export interface KnowledgeDocument {
  id: string;
  connectorId: KnowledgeConnectorId;
  externalId: string;
  contentHash: string;
  domain: KnowledgeDomain;
  title: string;
  authorOrPublisher: string;
  originalUrl: string;
  publishedAt: string;
  updatedAt: string;
  retrievedAt: string;
  lastCheckedAt: string;
  versionTag: string;
  supersededByUrl: string;
  sourceType: KnowledgeSourceType;
  trustScore: number;
  trustRationale: string;
  licenceClass: KnowledgeLicenceClass;
  licenceId: string;
  reusePolicy: KnowledgeReusePolicy;
  attributionText: string;
  summary: string;
  excerpt: string;
  keywords: string[];
  freshnessStatus: KnowledgeFreshnessStatus;
  staleWarning: string;
  isUnverifiedCommunity: boolean;
}

export interface KnowledgeSearchResult {
  document: KnowledgeDocument;
  keywordScore: number;
  vectorScore: number;
  combinedScore: number;
  freshnessNote: string;
}

export interface KnowledgeRetrievalPlan {
  domains: KnowledgeDomain[];
  selectedConnectors: KnowledgeConnectorId[];
  needsFreshInfo: boolean;
  needsMultipleIndependentSources: boolean;
  needsMathComputation: boolean;
  needsCodeExecutionCheck: boolean;
  needsSecurityCheck: boolean;
  rationale: string[];
}

export interface KnowledgeRetrievalResponse {
  query: string;
  plan: KnowledgeRetrievalPlan;
  results: KnowledgeSearchResult[];
  freshnessSummary: {
    freshCount: number;
    agingCount: number;
    staleCount: number;
    supersededCount: number;
    unknownCount: number;
    hasStaleWarning: boolean;
    warnings: string[];
  };
  verifiedEvidenceCount: number;
  contradictions: Array<{
    topicKey: string;
    claimA: string;
    claimB: string;
    status: string;
  }>;
  fromCache: boolean;
  retrievedAt: string;
}

export interface KnowledgeSyncResult {
  connectorId: KnowledgeConnectorId;
  status: 'ok' | 'rate_limited' | 'auth_missing' | 'error';
  queryUsed: string;
  fetchedCount: number;
  insertedCount: number;
  updatedCount: number;
  deduplicatedCount: number;
  skippedLicenceCount: number;
  durationMs: number;
  error: string;
  syncedAt: string;
}

export interface EvidenceRecord {
  id: string;
  topicKey: string;
  domain: KnowledgeDomain;
  evidenceClass: KnowledgeEvidenceClass;
  claimSummary: string;
  detail: string;
  sourceType: KnowledgeSourceType;
  sourceUrl: string;
  sourceDocumentId: string | null;
  confidence: number;
  confidenceBasis: 'empirical_test' | 'primary_source' | 'multi_source_verified' | 'heuristic' | 'unverified';
  submittedBy: string;
  isUserCorrection: boolean;
  isAiConsensusOnly: boolean;
  contradictsId: string | null;
  resolutionStatus: 'active' | 'contested' | 'superseded' | 'disproven';
  revisitNote: string;
  verifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScientificToolCapability {
  id: ScientificToolId;
  pythonModule: string;
  displayName: string;
  installed: boolean;
  version: string | null;
  purpose: string;
  fallbackAvailable: boolean;
}

export interface MathVerificationResult {
  executed: boolean;
  engine: 'python_sandbox' | 'builtin_fallback' | 'unavailable';
  toolRequested: ScientificToolId | 'builtin_math';
  packageInstalled: boolean;
  operation: string;
  passed: boolean | null;
  summary: string;
  result: Record<string, unknown>;
  warnings: string[];
  durationMs: number;
}

export type ExperimentVerdict =
  | 'demonstrably_better'
  | 'no_gain'
  | 'regressed'
  | 'insufficient_evidence';

export interface ReproducibleExperiment {
  id: string;
  title: string;
  domain: KnowledgeDomain;
  problemFound: string;
  howDiscovered: string;
  hypothesis: string;
  candidateVersion: string;
  parentVersion: string;
  codeDiff: string;
  researchRefs: Array<{ title: string; url: string; licenceId: string; freshnessStatus: KnowledgeFreshnessStatus }>;
  testEnvironment: {
    nodeVersion: string;
    pythonVersion: string;
    platform: string;
    installedScientificTools: string[];
    timestamp: string;
  };
  dependencies: Record<string, string>;
  datasetVersion: string;
  randomSeed: number | null;
  testCommands: string[];
  baselineMetrics: Record<string, number>;
  candidateMetrics: Record<string, number>;
  metricDeltas: Record<string, number>;
  testResults: {
    unitPassed: number;
    unitFailed: number;
    integrationPassed: number;
    integrationFailed: number;
    regressionPassed: number;
    regressionFailed: number;
    summary: string;
  };
  securityResults: {
    passed: boolean;
    findings: string[];
  };
  mathVerification: MathVerificationResult | null;
  multiApiReviews: Array<{
    providerId: string;
    role: string;
    position: 'support' | 'challenge' | 'inconclusive';
    summary: string;
    risks: string[];
  }>;
  licensingImplications: string;
  remainingRisks: string[];
  verdict: ExperimentVerdict;
  ownerStatus: 'pending_approval' | 'approved' | 'rejected' | 'rolled_back';
  approvedBy: string | null;
  approvedAt: string | null;
  improvementProposalId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeOverviewPayload {
  generatedAt: string;
  connectorsCount: number;
  connectorsHealthyCount: number;
  totalDocuments: number;
  freshness: {
    fresh: number;
    aging: number;
    stale: number;
    superseded: number;
    unknown: number;
  };
  licences: Record<string, number>;
  evidenceCounts: Record<string, number>;
  contestedEvidenceCount: number;
  experimentsCount: number;
  pendingExperimentsCount: number;
  scientificTools: ScientificToolCapability[];
  pythonVersion: string;
  recentSyncLogs: Array<{
    id: string;
    connectorId: string;
    status: string;
    fetchedCount: number;
    insertedCount: number;
    deduplicatedCount: number;
    skippedLicenceCount: number;
    durationMs: number;
    error: string;
    syncedAt: string;
  }>;
}
