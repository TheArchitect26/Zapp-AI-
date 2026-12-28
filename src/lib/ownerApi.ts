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
};
