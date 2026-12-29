import { getStoredSessionToken } from './api';
import type {
  AdaptiveRoutingDecision,
  AlgorithmAuditReport,
  BayesianCalibrationStat,
  CalibrationEvidenceType,
  IntelligenceMode,
  OwnerMessageItem,
  OwnerUpgradeReport,
  ResearchIndexEntry,
} from '../../shared/intelligence';
import type {
  EvidenceRecord,
  KnowledgeConnectorId,
  KnowledgeConnectorInfo,
  KnowledgeDomain,
  KnowledgeEvidenceClass,
  KnowledgeOverviewPayload,
  KnowledgeRetrievalResponse,
  KnowledgeSyncResult,
  MathVerificationResult,
  ReproducibleExperiment,
  ScientificToolId,
} from '../../shared/knowledge';
import type { DeepHealthReport, DeploymentStatusPayload } from '../../shared/deployment';
import type {
  CerebralApiStatus,
  CerebralArchitectureMap,
  CerebralBridgeLogEntry,
  CerebralBridgeRequestType,
  CerebralDefectFinding,
  CerebralImprovementRecord,
  CerebralLifecycleStatus,
  CerebralMemoryCategory,
  CerebralMemoryEntry,
  CerebralMessage,
  CerebralNotification,
  CerebralOverviewPayload,
  CerebralPatchOperation,
  CerebralPredictionMetrics,
  CerebralPredictionRecord,
  CerebralProviderEvaluation,
} from '../../shared/cerebral';
import type { FullDiscoveryReport, GeminiCerebralCollabResult, McyTaskTier } from '../../shared/mcy';
import type {
  McyPartnerEcosystemStatus,
  McyPartnerId,
  PartnerCollaborationResult,
  PartnerJointAuditResult,
  PartnerProposalReviewResult,
} from '../../shared/mcy-partners';
import type { ZciMode, ZciSessionResult } from '../../shared/collective';

export interface OwnerOverviewPayload {
  generatedAt: string;
  appHealth: {
    dbHealthy: boolean;
    memoryHeapUsedMb: number | null;
    memoryRssMb: number | null;
    cpuLoad1m: number | null;
    eventLoopLagMs: number | null;
    openIncidentsCount: number;
    criticalIncidentsCount: number;
    backupsCount: number;
  };
  algorithmHealth: {
    latestAuditScore: number | null;
    latestAuditAt: string | null;
    latestAuditStatus: string;
    latestAuditFindings: number;
    calibratedPairsCount: number;
    totalCalibrationPairs: number;
    decisionModeDistribution: Record<string, number>;
    researchIndexCount: number;
  };
  providers: {
    configuredCount: number;
    totalCount: number;
    list: Array<{
      id: string;
      displayName: string;
      configured: boolean;
      enabled: boolean;
      healthy: boolean;
      priority: number;
    }>;
  };
  usage: {
    totalCalls: number;
    totalCostUsd: number;
    avgLatencyMs: number;
    errorCalls: number;
  };
  upgrades: {
    pendingCount: number;
    approvedCount: number;
    rejectedCount: number;
    rolledBackCount: number;
  };
  zciSummary: {
    recentSessionsCount: number;
    trackedProviders: number;
  };
  recentIncidents: Array<{
    id: string;
    severity: string;
    component: string;
    errorMessage: string;
    resolutionStatus: string;
    lastSeenAt: string;
  }>;
  recentDecisions: Array<AdaptiveRoutingDecision & { userId: string | null; messagePreview: string }>;
  calibrationStats: BayesianCalibrationStat[];
}

async function ownerRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'ZappAI',
    ...(init?.headers as Record<string, string> | undefined),
  };
  const token = getStoredSessionToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(url, {
    ...init,
    headers,
    credentials: 'include',
  });
  if (res.status === 401) {
    window.dispatchEvent(new CustomEvent('zapp:unauthorized'));
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(typeof data.error === 'string' ? data.error : `Request failed (${res.status})`);
  }
  return data as T;
}

export const ownerApi = {
  getOverview() {
    return ownerRequest<OwnerOverviewPayload>('/api/owner/overview');
  },
  getMessages(limit = 40) {
    return ownerRequest<{ messages: OwnerMessageItem[] }>(`/api/owner/messages?limit=${limit}`);
  },
  sendChat(message: string) {
    return ownerRequest<{ ownerMessage: OwnerMessageItem; assistantMessage: OwnerMessageItem }>(
      '/api/owner/chat',
      { method: 'POST', body: JSON.stringify({ message }) }
    );
  },
  getAudits(limit = 20) {
    return ownerRequest<{ audits: AlgorithmAuditReport[] }>(`/api/owner/audits?limit=${limit}`);
  },
  runAudit() {
    return ownerRequest<{ audit: AlgorithmAuditReport }>('/api/owner/audits/run', { method: 'POST' });
  },
  getDecisions(mode?: IntelligenceMode, limit = 50) {
    const q = new URLSearchParams({ limit: String(limit) });
    if (mode) q.set('mode', mode);
    return ownerRequest<{
      decisions: Array<AdaptiveRoutingDecision & { userId: string | null; messagePreview: string }>;
    }>(`/api/owner/decisions?${q.toString()}`);
  },
  getCalibration() {
    return ownerRequest<{ stats: BayesianCalibrationStat[] }>('/api/owner/calibration');
  },
  recordOutcome(payload: {
    providerId: string;
    taskType: string;
    evidenceType: CalibrationEvidenceType;
    predictedProbability: number;
    actualOutcome: 0 | 1;
    sourceRef?: string;
    notes?: string;
  }) {
    return ownerRequest<{ recorded: { id: string; isObjective: boolean } }>('/api/owner/calibration/outcome', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  getResearch(query = '', category = '') {
    const q = new URLSearchParams();
    if (query) q.set('q', query);
    if (category) q.set('category', category);
    return ownerRequest<{ entries: ResearchIndexEntry[] }>(`/api/owner/research?${q.toString()}`);
  },
  runResearchSearch(topic: string, category = 'ai_engineering') {
    return ownerRequest<{
      executed: boolean;
      topic: string;
      providersUsed: string[];
      indexedEntries: ResearchIndexEntry[];
      note: string;
    }>('/api/owner/research/search', {
      method: 'POST',
      body: JSON.stringify({ topic, category }),
    });
  },
  getUpgrades() {
    return ownerRequest<{ upgrades: OwnerUpgradeReport[] }>('/api/owner/upgrades');
  },
  decideUpgrade(
    source: OwnerUpgradeReport['source'],
    id: string,
    decision: 'approved' | 'rejected' | 'rolled_back'
  ) {
    return ownerRequest<{ ok: boolean }>(`/api/owner/upgrades/${encodeURIComponent(source)}/${encodeURIComponent(id)}/decision`, {
      method: 'POST',
      body: JSON.stringify({ decision }),
    });
  },
  challengeProposal(payload: {
    title: string;
    weakness: string;
    proposedSolution: string;
    affectedFiles?: string[];
  }) {
    return ownerRequest<{
      reviewers: string[];
      unavailableProviders: string[];
      critiquesFound: number;
      hasHighDisagreement: boolean;
    }>('/api/owner/proposals/challenge', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  // ==================== KNOWLEDGE & INTELLIGENCE NETWORK ====================
  getKnowledgeOverview() {
    return ownerRequest<KnowledgeOverviewPayload>('/api/owner/knowledge/overview');
  },
  getKnowledgeConnectors() {
    return ownerRequest<{ connectors: KnowledgeConnectorInfo[] }>('/api/owner/knowledge/connectors');
  },
  syncKnowledgeConnector(id: KnowledgeConnectorId, query?: string, limit?: number) {
    return ownerRequest<{ result: KnowledgeSyncResult }>(
      `/api/owner/knowledge/connectors/${encodeURIComponent(id)}/sync`,
      { method: 'POST', body: JSON.stringify({ query, limit }) }
    );
  },
  runKnowledgeSync(force = false) {
    return ownerRequest<{
      results: KnowledgeSyncResult[];
      freshnessRefreshed: Record<string, number>;
    }>('/api/owner/knowledge/sync', {
      method: 'POST',
      body: JSON.stringify({ force }),
    });
  },
  retrieveKnowledge(query: string, limit = 8, bypassCache = false) {
    return ownerRequest<KnowledgeRetrievalResponse>('/api/owner/knowledge/retrieve', {
      method: 'POST',
      body: JSON.stringify({ query, limit, bypassCache }),
    });
  },
  getKnowledgeFreshness() {
    return ownerRequest<{
      thresholdsDays: Record<string, { agingAfterDays: number; staleAfterDays: number }>;
      counts: Record<string, number>;
      flaggedDocuments: Array<{
        id: string;
        connectorId: string;
        domain: string;
        title: string;
        originalUrl: string;
        freshnessStatus: string;
        staleWarning: string;
      }>;
    }>('/api/owner/knowledge/freshness');
  },
  refreshKnowledgeFreshness() {
    return ownerRequest<{ refreshed: Record<string, number> }>('/api/owner/knowledge/freshness/refresh', {
      method: 'POST',
    });
  },
  getKnowledgeLicenses() {
    return ownerRequest<{
      breakdown: Array<{ licenceClass: string; reusePolicy: string; count: number }>;
      restrictedRecords: Array<{
        id: string;
        title: string;
        originalUrl: string;
        licenceClass: string;
        licenceId: string;
        reusePolicy: string;
        attributionText: string;
      }>;
    }>('/api/owner/knowledge/licenses');
  },
  getKnowledgeEvidence() {
    return ownerRequest<{
      records: EvidenceRecord[];
      contradictions: Array<{
        topicKey: string;
        claimA: string;
        claimB: string;
        status: string;
        recordId: string;
        contradictsId: string;
      }>;
    }>('/api/owner/knowledge/evidence');
  },
  recordKnowledgeEvidence(payload: {
    topicKey: string;
    domain: KnowledgeDomain;
    evidenceClass: KnowledgeEvidenceClass;
    claimSummary: string;
    detail?: string;
    sourceUrl?: string;
    isUserCorrection?: boolean;
    isAiConsensusOnly?: boolean;
  }) {
    return ownerRequest<{ record: EvidenceRecord; guardrailNotes: string[]; contradictionDetected: boolean }>(
      '/api/owner/knowledge/evidence',
      { method: 'POST', body: JSON.stringify(payload) }
    );
  },
  verifyCompute(payload: {
    operation: 'descriptive_stats' | 'linear_regression' | 'quadratic' | 'ml_heldout_check' | 'brier_score' | 'python_sandbox';
    toolRequested?: ScientificToolId;
    payload: Record<string, unknown>;
  }) {
    return ownerRequest<{ verification: MathVerificationResult }>('/api/owner/knowledge/compute/verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  getKnowledgeExperiments() {
    return ownerRequest<{ experiments: ReproducibleExperiment[] }>('/api/owner/knowledge/experiments');
  },
  decideKnowledgeExperiment(id: string, decision: 'approve' | 'reject' | 'rollback') {
    return ownerRequest<{ experiment: ReproducibleExperiment }>(
      `/api/owner/knowledge/experiments/${encodeURIComponent(id)}/decision`,
      { method: 'POST', body: JSON.stringify({ decision }) }
    );
  },
  // ==================== DEPLOYMENT & AWS CI/CD STATUS ====================
  getDeploymentStatus() {
    return ownerRequest<DeploymentStatusPayload>('/api/owner/deployment/status');
  },
  getDeploymentHealth() {
    return ownerRequest<DeepHealthReport>('/api/owner/deployment/health');
  },
  // ==================== CEREBRAL AI — AUTONOMOUS ALGORITHM ARCHITECT ====================
  getCerebralOverview() {
    return ownerRequest<CerebralOverviewPayload>('/api/owner/cerebral/overview');
  },
  getCerebralStatus() {
    return ownerRequest<{ apiStatus: CerebralApiStatus }>('/api/owner/cerebral/status');
  },
  verifyCerebralStatus() {
    return ownerRequest<{ apiStatus: CerebralApiStatus & { ok: boolean } }>(
      '/api/owner/cerebral/status/verify',
      { method: 'POST' }
    );
  },
  getCerebralMessages(limit = 60) {
    return ownerRequest<{ messages: CerebralMessage[] }>(`/api/owner/cerebral/messages?limit=${limit}`);
  },
  sendCerebralChat(message: string) {
    return ownerRequest<{ ownerMessage: CerebralMessage; cerebralMessage: CerebralMessage }>(
      '/api/owner/cerebral/chat',
      { method: 'POST', body: JSON.stringify({ message }) }
    );
  },
  getCerebralArchitecture() {
    return ownerRequest<{ architecture: CerebralArchitectureMap; defects: CerebralDefectFinding[] }>(
      '/api/owner/cerebral/architecture'
    );
  },
  listCerebralCodeFiles(subdir?: string) {
    const q = subdir ? `?subdir=${encodeURIComponent(subdir)}` : '';
    return ownerRequest<{ files: string[] }>(`/api/owner/cerebral/code/files${q}`);
  },
  readCerebralCodeFile(filePath: string) {
    return ownerRequest<{
      file: {
        filePath: string;
        sizeBytes: number;
        lineCount: number;
        sha256: string;
        truncated: boolean;
        content: string;
        redacted: boolean;
      };
    }>(`/api/owner/cerebral/code/read?path=${encodeURIComponent(filePath)}`);
  },
  searchCerebralCode(q: string) {
    return ownerRequest<{ matches: Array<{ filePath: string; line: number; preview: string }> }>(
      `/api/owner/cerebral/code/search?q=${encodeURIComponent(q)}`
    );
  },
  runCerebralAudit() {
    return ownerRequest<{
      auditedAt: string;
      architecture: CerebralArchitectureMap;
      defects: CerebralDefectFinding[];
      health: DeepHealthReport;
      providers: CerebralProviderEvaluation[];
      predictions: CerebralPredictionMetrics;
      algorithmAudit: AlgorithmAuditReport;
    }>('/api/owner/cerebral/audit', { method: 'POST' });
  },
  getCerebralImprovements(status?: CerebralLifecycleStatus) {
    const q = status ? `?status=${encodeURIComponent(status)}` : '';
    return ownerRequest<{ improvements: CerebralImprovementRecord[] }>(
      `/api/owner/cerebral/improvements${q}`
    );
  },
  proposeCerebralImprovement(payload: {
    title: string;
    category?: string;
    findingRef?: string;
    rootCause: string;
    rationale?: string;
    targetFiles?: string[];
    patches?: CerebralPatchOperation[];
    diffSummary?: string;
    benchmarkBefore?: Record<string, number>;
  }) {
    return ownerRequest<{ improvement: CerebralImprovementRecord }>('/api/owner/cerebral/improvements', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  testCerebralImprovement(id: string) {
    return ownerRequest<{ improvement: CerebralImprovementRecord }>(
      `/api/owner/cerebral/improvements/${encodeURIComponent(id)}/test`,
      { method: 'POST' }
    );
  },
  decideCerebralImprovement(id: string, decision: 'approved' | 'rejected' | 'rolled_back', note = '') {
    return ownerRequest<{ improvement: CerebralImprovementRecord }>(
      `/api/owner/cerebral/improvements/${encodeURIComponent(id)}/decide`,
      { method: 'POST', body: JSON.stringify({ decision, note }) }
    );
  },
  rollbackCerebralImprovement(id: string, reason: string) {
    return ownerRequest<{ improvement: CerebralImprovementRecord }>(
      `/api/owner/cerebral/improvements/${encodeURIComponent(id)}/rollback`,
      { method: 'POST', body: JSON.stringify({ reason }) }
    );
  },
  getCerebralPredictions(domain?: string) {
    const q = domain ? `?domain=${encodeURIComponent(domain)}` : '';
    return ownerRequest<{ predictions: CerebralPredictionRecord[]; metrics: CerebralPredictionMetrics }>(
      `/api/owner/cerebral/predictions${q}`
    );
  },
  recordCerebralPrediction(payload: {
    domain?: string;
    subject: string;
    predictedOutcome: string;
    predictedProbability: number;
    supportingEvidence?: string[];
    assumptions?: string[];
    uncertaintyNote?: string;
    predictedValue?: number | null;
  }) {
    return ownerRequest<{ prediction: CerebralPredictionRecord }>('/api/owner/cerebral/predictions', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  resolveCerebralPrediction(
    id: string,
    payload: { actualOutcome: 0 | 1; actualValue?: number | null; outcomeNotes?: string }
  ) {
    return ownerRequest<{ prediction: CerebralPredictionRecord }>(
      `/api/owner/cerebral/predictions/${encodeURIComponent(id)}/resolve`,
      { method: 'POST', body: JSON.stringify(payload) }
    );
  },
  evaluateCerebralProviders() {
    return ownerRequest<{ evaluations: CerebralProviderEvaluation[] }>(
      '/api/owner/cerebral/providers/evaluate'
    );
  },
  getCerebralMemory(q = '', category?: CerebralMemoryCategory) {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (category) params.set('category', category);
    const qs = params.toString();
    return ownerRequest<{ entries: CerebralMemoryEntry[] }>(
      `/api/owner/cerebral/memory${qs ? `?${qs}` : ''}`
    );
  },
  recordCerebralMemory(payload: {
    category?: CerebralMemoryCategory;
    title: string;
    content: string;
    tags?: string[];
    sourceRef?: string;
    outcomeStatus?: 'info' | 'succeeded' | 'failed' | 'pending' | 'rolled_back';
  }) {
    return ownerRequest<{ entry: CerebralMemoryEntry }>('/api/owner/cerebral/memory', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  getCerebralNotifications() {
    return ownerRequest<{ notifications: CerebralNotification[] }>('/api/owner/cerebral/notifications');
  },
  markCerebralNotificationRead(id: string) {
    return ownerRequest<{ ok: boolean }>(
      `/api/owner/cerebral/notifications/${encodeURIComponent(id)}/read`,
      { method: 'POST' }
    );
  },
  getCerebralBridgeLogs() {
    return ownerRequest<{ logs: CerebralBridgeLogEntry[] }>('/api/owner/cerebral/bridge/logs');
  },
  requestCerebralBridgeAnalysis(payload: {
    requestType: CerebralBridgeRequestType;
    summary: string;
    context?: Record<string, unknown>;
  }) {
    return ownerRequest<{
      id: string;
      requestType: CerebralBridgeRequestType;
      advisoryOnly: true;
      overridesCentralAlgorithm: false;
      summary: string;
      recommendations: string[];
      evidenceSnapshot: Record<string, unknown>;
      createdAt: string;
    }>('/api/owner/cerebral/bridge/request', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  // ==================== MCY ALGORITHM — MODEL DISCOVERY, COLLECTIVE DEBATE & GEMINI COLLAB ====================
  discoverModels(forceRefresh = false) {
    return ownerRequest<FullDiscoveryReport>('/api/owner/models/discover', {
      method: forceRefresh ? 'POST' : 'GET',
    });
  },
  getCollectiveSessions(limit = 15) {
    return ownerRequest<{ sessions: ZciSessionResult[] }>(`/api/owner/collective/sessions?limit=${limit}`);
  },
  runCollectiveDebate(payload: {
    question: string;
    mode?: ZciMode;
    includeCerebral?: boolean;
    budgetUsd?: number;
    enableWebSearch?: boolean;
  }) {
    return ownerRequest<{ session: ZciSessionResult }>('/api/owner/collective/run', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  runGeminiCerebralCollab(payload: { topic: string; taskTier?: McyTaskTier; codeContext?: string }) {
    return ownerRequest<{ result: GeminiCerebralCollabResult }>('/api/owner/cerebral/gemini-collaborate', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  // ==================== MCY ALGORITHM — PRIMARY PARTNERS (GEMINI + OPENROUTER) ====================
  getPartnerStatus(refresh = false) {
    return ownerRequest<McyPartnerEcosystemStatus>(`/api/owner/partners/status${refresh ? '?refresh=1' : ''}`);
  },
  runPartnerCollaboration(payload: {
    topic: string;
    taskTier?: McyTaskTier;
    targetFiles?: string[];
    includeCodeContext?: boolean;
  }) {
    return ownerRequest<{ result: PartnerCollaborationResult }>('/api/owner/partners/collaborate', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  runPartnerJointAudit(payload?: { focus?: string; taskTier?: McyTaskTier; targetFiles?: string[] }) {
    return ownerRequest<PartnerJointAuditResult>('/api/owner/partners/audit', {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    });
  },
  readPartnerCode(partner: McyPartnerId, filePath: string) {
    return ownerRequest<{
      partner: McyPartnerId;
      file: { filePath: string; sizeBytes: number; lineCount: number; content: string; redacted: boolean };
    }>(`/api/owner/partners/code/read?partner=${encodeURIComponent(partner)}&path=${encodeURIComponent(filePath)}`);
  },
  reviewProposalWithPartners(proposalId: string) {
    return ownerRequest<{ review: PartnerProposalReviewResult }>(
      `/api/owner/partners/proposals/${encodeURIComponent(proposalId)}/review`,
      { method: 'POST' }
    );
  },
};
