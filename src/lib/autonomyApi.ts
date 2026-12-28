import { getStoredSessionToken } from './api';

async function autonomyRequest<T>(url: string, init?: RequestInit): Promise<T> {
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
    const errMsg = typeof data.error === 'string' ? data.error : `Request failed (${res.status})`;
    const err = new Error(errMsg) as Error & { payload?: Record<string, unknown>; status?: number };
    err.payload = data;
    err.status = res.status;
    throw err;
  }
  return data as T;
}

export interface RiskPolicyConfig {
  maxPortfolioExposurePct: number;
  maxAssetExposurePct: number;
  maxPositionSizePct: number;
  maxPositionNotionalUsd: number;
  maxDrawdownPct: number;
  maxDailyLossPct: number;
  maxSlippageBps: number;
  minLiquidityAdvUsd: number;
  maxOrderPctOfAdv: number;
  maxStaleDataSeconds: number;
  executionTimeoutMs: number;
  allowShortSelling: boolean;
  allowMargin: boolean;
}

export interface AutonomyOverview {
  executionMode: string;
  pythonRiskEngine: { ok: boolean; engine?: string; version?: string; python?: string; error?: string };
  riskState: {
    killSwitchActive: boolean;
    killSwitchReason: string;
    policy: RiskPolicyConfig;
    version: number;
    updatedAt: string;
  };
  account: {
    cashBalanceUsd: number;
    accountEquityUsd: number;
    peakEquityUsd: number;
    dailyStartEquityUsd: number;
    dailyRealizedPnlUsd: number;
  };
  openPositions: number;
  counts: {
    backtests: number;
    securityReports: number;
    technicalMemory: number;
    improvementProposals: number;
    qcEvaluations: number;
    systemAgents: number;
  };
  agents: Array<{ id: string; slug: string; name: string; role: string; is_enabled: number }>;
}

export const autonomyApi = {
  getOverview: () => autonomyRequest<AutonomyOverview>('/api/autonomy/overview'),

  getRiskState: () =>
    autonomyRequest<{
      state: AutonomyOverview['riskState'];
      account: AutonomyOverview['account'];
      positions: Array<{
        symbol: string;
        assetClass: string;
        quantity: number;
        avgEntryPrice: number;
        marketPrice: number;
        marketValueUsd: number;
      }>;
    }>('/api/autonomy/risk/state'),

  getRiskOrders: () =>
    autonomyRequest<{ orders: Array<Record<string, unknown>> }>('/api/autonomy/risk/orders'),

  getRiskAudit: () =>
    autonomyRequest<{ audit: Array<Record<string, unknown>> }>('/api/autonomy/risk/audit'),

  setKillSwitch: (active: boolean, reason: string) =>
    autonomyRequest<{ state: AutonomyOverview['riskState'] }>('/api/autonomy/risk/kill-switch', {
      method: 'POST',
      body: JSON.stringify({ active, reason }),
    }),

  updateRiskLimits: (policy: Partial<RiskPolicyConfig>) =>
    autonomyRequest<{ state: AutonomyOverview['riskState'] }>('/api/autonomy/risk/limits', {
      method: 'PATCH',
      body: JSON.stringify({ policy }),
    }),

  submitPaperOrder: (payload: Record<string, unknown>) =>
    autonomyRequest<{ result: Record<string, unknown>; account: AutonomyOverview['account'] }>(
      '/api/autonomy/risk/orders',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  reconcileBroker: (brokerCashUsd: number, brokerPositions: Array<{ symbol: string; quantity: number }>) =>
    autonomyRequest<{ reconciliation: Record<string, unknown> }>('/api/autonomy/risk/reconcile', {
      method: 'POST',
      body: JSON.stringify({ brokerCashUsd, brokerPositions }),
    }),

  analyzeQuant: (payload: Record<string, unknown>) =>
    autonomyRequest<{ analysis: Record<string, unknown> }>('/api/autonomy/quant/analyze', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  runBacktest: (payload: Record<string, unknown>) =>
    autonomyRequest<{ backtest: Record<string, unknown> }>('/api/autonomy/quant/backtest', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getBacktests: () =>
    autonomyRequest<{ backtests: Array<Record<string, unknown>> }>('/api/autonomy/quant/backtests'),

  runSecurityScan: (scanType: 'sast' | 'dependencies' | 'full_defensive', targetScope: string) =>
    autonomyRequest<{ report: Record<string, unknown> }>('/api/autonomy/security/scan', {
      method: 'POST',
      body: JSON.stringify({ scanType, targetScope }),
    }),

  getSecurityReports: () =>
    autonomyRequest<{ reports: Array<Record<string, unknown>> }>('/api/autonomy/security/reports'),

  getSecurityReport: (id: string) =>
    autonomyRequest<{ report: Record<string, unknown> }>(`/api/autonomy/security/reports/${encodeURIComponent(id)}`),

  getMemory: () =>
    autonomyRequest<{ items: Array<Record<string, unknown>> }>('/api/autonomy/memory'),

  addMemory: (payload: Record<string, unknown>) =>
    autonomyRequest<{ item: Record<string, unknown> }>('/api/autonomy/memory', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  retrieveMemory: (query: string) =>
    autonomyRequest<{ items: Array<Record<string, unknown>> }>('/api/autonomy/memory/retrieve', {
      method: 'POST',
      body: JSON.stringify({ query }),
    }),

  deleteMemory: (id: string) =>
    autonomyRequest<{ deleted: boolean }>(`/api/autonomy/memory/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  getImprovements: () =>
    autonomyRequest<{ proposals: Array<Record<string, unknown>> }>('/api/autonomy/improvements'),

  analyzeFailures: () =>
    autonomyRequest<{ analysis: Record<string, unknown> }>('/api/autonomy/improvements/analyze', { method: 'POST' }),

  createProposal: (payload: Record<string, unknown>) =>
    autonomyRequest<{ proposal: Record<string, unknown> }>('/api/autonomy/improvements', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  decideProposal: (id: string, decision: 'approve' | 'reject' | 'rollback') =>
    autonomyRequest<{ proposal: Record<string, unknown> }>(
      `/api/autonomy/improvements/${encodeURIComponent(id)}/decision`,
      { method: 'POST', body: JSON.stringify({ decision }) }
    ),

  getQcEvaluations: () =>
    autonomyRequest<{ evaluations: Array<Record<string, unknown>> }>('/api/autonomy/qc'),

  recordQcEvaluation: (payload: Record<string, unknown>) =>
    autonomyRequest<{ evaluation: Record<string, unknown> }>('/api/autonomy/qc/evaluate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Incidents, Telemetry, Self-Healing & Rollback Policy
  getIncidents: (status = 'all') =>
    autonomyRequest<{ incidents: Array<Record<string, unknown>> }>(
      `/api/autonomy/incidents?status=${encodeURIComponent(status)}`
    ),

  resolveIncident: (id: string, status: string) =>
    autonomyRequest<{ incident: Record<string, unknown> }>(
      `/api/autonomy/incidents/${encodeURIComponent(id)}/resolve`,
      { method: 'POST', body: JSON.stringify({ status }) }
    ),

  getTelemetry: () =>
    autonomyRequest<{ samples: Array<Record<string, unknown>> }>('/api/autonomy/telemetry'),

  sampleTelemetry: () =>
    autonomyRequest<{ sample: Record<string, unknown> }>('/api/autonomy/telemetry/sample', { method: 'POST' }),

  runSelfHealing: () =>
    autonomyRequest<{
      actions: Array<Record<string, unknown>>;
      telemetry: Record<string, unknown>;
      recoveredJobs: number;
      healedIncidentIds: string[];
    }>('/api/autonomy/self-heal/run', { method: 'POST' }),

  getHealingActions: () =>
    autonomyRequest<{ actions: Array<Record<string, unknown>> }>('/api/autonomy/self-heal/actions'),

  evaluateContinuous: () =>
    autonomyRequest<{ report: Record<string, unknown> }>('/api/autonomy/evaluate/continuous', { method: 'POST' }),

  getRollbackPolicy: () =>
    autonomyRequest<{ policy: Record<string, unknown> }>('/api/autonomy/rollback-policy'),

  updateRollbackPolicy: (payload: Record<string, unknown>) =>
    autonomyRequest<{ policy: Record<string, unknown> }>('/api/autonomy/rollback-policy', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  // Autonomous Self-Coding & QA Dev Loop
  getDevCapabilities: () =>
    autonomyRequest<{ capabilities: Record<string, unknown> }>('/api/autonomy/dev/capabilities'),

  getDevRuns: () =>
    autonomyRequest<{ runs: Array<Record<string, unknown>> }>('/api/autonomy/dev/runs'),

  startDevRun: (payload: Record<string, unknown>) =>
    autonomyRequest<{ run: Record<string, unknown> }>('/api/autonomy/dev/runs', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createDevRunPr: (id: string, owner: string, repo: string, baseBranch = 'main') =>
    autonomyRequest<{ status: string; prUrl?: string; message: string }>(
      `/api/autonomy/dev/runs/${encodeURIComponent(id)}/pr`,
      { method: 'POST', body: JSON.stringify({ owner, repo, baseBranch }) }
    ),

  decideDevRun: (id: string, decision: 'approve' | 'reject' | 'rollback') =>
    autonomyRequest<{ run: Record<string, unknown> }>(
      `/api/autonomy/dev/runs/${encodeURIComponent(id)}/decision`,
      { method: 'POST', body: JSON.stringify({ decision }) }
    ),
};
