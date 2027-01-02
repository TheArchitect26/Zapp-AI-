import { clearGoogleWorkspaceAccessToken, getGoogleWorkspaceAccessToken } from './firebase';
import type {
  AgentCapabilityTag,
  AgentDefinition,
  AgentWorkspace,
  AutomationWorkflowItem,
  AutomationWorkflowRunItem,
  AutomationWorkflowStep,
  BillingOverviewResponse,
  Citation,
  ComplianceReminder,
  ConnectorMarketplaceItem,
  ConversationItem,
  CreditSummary,
  DocumentItem,
  ExecutionStrategy,
  ExportFormat,
  KnowledgeMode,
  LanguageCode,
  McpServerItem,
  MemoryItem,
  ModelPresetInfo,
  OrchestrationMode,
  OrchestrationRunSnapshot,
  PlanTier,
  PresetId,
  ProjectItem,
  ProjectTask,
  ProviderId,
  ResponseIntentCategory,
  ResponseLayoutMode,
  ResponseUIEnvelope,
  ReviewMode,
  RoutingSimulationResult,
  SafeUser,
  SessionHandoffSummary,
  SubscriptionPlanInfo,
  TaskStatus,
  ToolApprovalItem,
  ToolApprovalRecord,
  ToolDefinition,
  ToolExecutionLogItem,
  ToolExecutionOutcome,
  UnifiedToolInfo,
  UserPersonaProfile,
  WorkspaceLimits,
  WorkspaceToolPermission,
  AdminWorkspacesGovernanceOverview,
  MasterWorkspaceItem,
  MasterWorkspaceTaskItem,
  MasterWorkspaceType,
  WorkspaceActivityItem,
  WorkspaceArtifactItem,
  WorkspaceDetailSnapshot,
  WorkspaceFeatureStatusInfo,
  WorkspaceFileItem,
  WorkspaceKnowledgeItem,
  WorkspaceTaskPriority,
  WorkspaceTaskStatus,
  WorkspaceTeamConfigItem,
  WorkspaceTypeDefaultInfo,
  WorkspaceUsageSummaryData,
} from '../types';

export class ChatApiError extends Error {
  status: number;
  code?: string;
  canUseBasicAlternative: boolean;
  credits?: CreditSummary;

  constructor(
    message: string,
    opts: { status: number; code?: string; canUseBasicAlternative?: boolean; credits?: CreditSummary }
  ) {
    super(message);
    this.name = 'ChatApiError';
    this.status = opts.status;
    this.code = opts.code;
    this.canUseBasicAlternative = Boolean(opts.canUseBasicAlternative);
    this.credits = opts.credits;
  }
}

const DEFAULT_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'X-Requested-With': 'ZappAI',
};

let memorySessionToken: string | null = null;

export function getStoredSessionToken(): string | null {
  return memorySessionToken;
}

export function setStoredSessionToken(token: string | null): void {
  memorySessionToken = token;
}

function notifyUnauthorizedIfNeeded(url: string, status: number): void {
  if (status === 401 && !url.startsWith('/api/auth/login') && !url.startsWith('/api/auth/register') && !url.startsWith('/api/auth/me')) {
    setStoredSessionToken(null);
    window.dispatchEvent(new CustomEvent('zapp:unauthorized'));
  }
}

async function triggerAuthenticatedDownload(url: string, fallbackFilename: string): Promise<void> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'ZappAI',
  };
  const token = getStoredSessionToken();
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  const res = await fetch(url, {
    method: 'GET',
    headers,
    credentials: 'include',
  });
  if (!res.ok) {
    notifyUnauthorizedIfNeeded(url, res.status);
    let errMsg = `Download failed (${res.status})`;
    try {
      const json = (await res.json()) as { error?: string };
      if (json?.error) errMsg = json.error;
    } catch {
      // ignore non-JSON error
    }
    throw new Error(errMsg);
  }
  const blob = await res.blob();
  const disposition = res.headers.get('Content-Disposition') || '';
  const match = /filename\*=UTF-8''([^;]+)|filename="([^"]+)"/i.exec(disposition);
  const resolvedName = match?.[1]
    ? decodeURIComponent(match[1])
    : match?.[2] || fallbackFilename || 'download';

  const objectUrl = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = resolvedName;
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
}

async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'ZappAI',
    ...(options.headers as Record<string, string> | undefined),
  };

  const token = getStoredSessionToken();
  if (token && !headers['Authorization']) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const wsToken = getGoogleWorkspaceAccessToken();
  if (wsToken && !headers['X-Google-Workspace-Token']) {
    headers['X-Google-Workspace-Token'] = wsToken;
  }

  if (!(options.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  let res: Response;
  try {
    res = await fetch(url, {
      ...options,
      headers,
      credentials: 'include',
    });
  } catch {
    throw new Error(
      'Unable to connect to server. Please check your network connection or try again in a moment.'
    );
  }

  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = {};
  }

  if (!res.ok) {
    notifyUnauthorizedIfNeeded(url, res.status);
    const parsedMsg =
      (typeof data.error === 'string' && data.error.trim()) ||
      (typeof data.message === 'string' && data.message.trim()) ||
      '';
    const fallbackMsg =
      res.status === 403
        ? 'Access or plan limit blocked this request (403). Switch to Zapp Fast or sign in again.'
        : `Request failed (${res.status})`;
    throw new Error(parsedMsg || fallbackMsg);
  }

  return data as T;
}

export const api = {
  bootstrapStatus: () => apiFetch<{ hasAdmin: boolean; requiresPasscode: boolean }>('/api/auth/bootstrap-status'),

  me: () => apiFetch<{ user: SafeUser }>('/api/auth/me'),

  register: async (payload: {
    email: string;
    password: string;
    fullName: string;
    claimAdmin?: boolean;
    adminPasscode?: string;
  }) => {
    const res = await apiFetch<{ user: SafeUser; sessionToken?: string }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (res.sessionToken) setStoredSessionToken(res.sessionToken);
    return res;
  },

  login: async (payload: { email: string; password: string }) => {
    const res = await apiFetch<{ user: SafeUser; sessionToken?: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (res.sessionToken) setStoredSessionToken(res.sessionToken);
    return res;
  },

  loginWithFirebase: async (idToken: string) => {
    const res = await apiFetch<{ user: SafeUser; sessionToken?: string }>('/api/auth/firebase', {
      method: 'POST',
      body: JSON.stringify({ idToken }),
    });
    if (res.sessionToken) setStoredSessionToken(res.sessionToken);
    return res;
  },

  hydrateWorkspace: (payload: {
    projects?: ProjectItem[];
    conversations?: ConversationItem[];
    memories?: MemoryItem[];
    messages?: Array<{
      id: string;
      conversation_id: string;
      role: string;
      content: string;
      created_at?: string;
    }>;
  }) =>
    apiFetch<{ ok: boolean }>('/api/workspace/hydrate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  logout: async () => {
    try {
      return await apiFetch<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
    } finally {
      setStoredSessionToken(null);
      clearGoogleWorkspaceAccessToken();
    }
  },

  updateProfile: (payload: {
    full_name?: string;
    preferred_language?: LanguageCode;
    theme_preference?: 'dark' | 'light';
    memory_enabled?: boolean;
  }) =>
    apiFetch<{ user: SafeUser }>('/api/auth/profile', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  changePassword: async (payload: { currentPassword: string; newPassword: string }) => {
    const res = await apiFetch<{ ok: boolean; sessionToken?: string }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (res.sessionToken) setStoredSessionToken(res.sessionToken);
    return res;
  },

  requestReset: (email: string) =>
    apiFetch<{ ok: boolean; emailDeliveryConfigured: boolean; message: string }>('/api/auth/request-reset', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),

  completeReset: (payload: { email: string; resetCode: string; newPassword: string }) =>
    apiFetch<{ ok: boolean }>('/api/auth/complete-reset', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getModelsAndTools: () =>
    apiFetch<{
      presets: ModelPresetInfo[];
      features: { webResearch: boolean; memory: boolean; saIntelligence: boolean };
      tools: ToolDefinition[];
    }>('/api/models/presets'),

  getAdminProviders: () =>
    apiFetch<{
      policy: { defaultProvider: string; enableFreeModelRouting: boolean; allowPaidFallback: boolean };
      providers: Array<{
        id: ProviderId;
        displayName: string;
        enabled: boolean;
        configured: boolean;
        priority: number;
        supportsStreaming: boolean;
        modalities: string[];
      }>;
      capabilities: Array<{
        id: string;
        provider_id: ProviderId;
        model_id: string;
        display_name: string;
        available: boolean;
        supports_vision: boolean;
        supports_search: boolean;
        is_free_tier: boolean;
        speed_tier: string;
      }>;
    }>('/api/providers'),

  getConversations: (params?: { q?: string; archived?: boolean; projectId?: string }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    if (params?.archived) qs.set('archived', '1');
    if (params?.projectId) qs.set('projectId', params.projectId);
    const query = qs.toString();
    return apiFetch<{ conversations: ConversationItem[] }>(`/api/conversations${query ? `?${query}` : ''}`);
  },

  createConversation: (payload: {
    title?: string;
    preset?: PresetId;
    projectId?: string | null;
    toolId?: string | null;
    research_enabled?: boolean;
    workspaceId?: string | null;
    orchestrationMode?: OrchestrationMode;
  }) =>
    apiFetch<{ conversation: ConversationItem }>('/api/conversations', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateConversation: (
    id: string,
    payload: {
      title?: string;
      is_pinned?: boolean;
      is_archived?: boolean;
      preset?: PresetId;
      project_id?: string | null;
      workspace_id?: string | null;
      orchestration_mode?: OrchestrationMode;
      research_enabled?: boolean;
    }
  ) =>
    apiFetch<{ conversation: ConversationItem }>(`/api/conversations/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  getWorkspaces: () =>
    apiFetch<{
      workspaces: AgentWorkspace[];
      agents: AgentDefinition[];
      tools: Array<{ id: WorkspaceToolPermission; label: string; description: string }>;
    }>('/api/workspaces'),

  createWorkspace: (payload: {
    name: string;
    description?: string;
    category?: AgentWorkspace['category'];
    activeAgentIds?: string[];
    defaultMode?: OrchestrationMode;
    reviewMode?: ReviewMode;
    preferredProviderId?: string | null;
    preferredModels?: Record<string, { providerId: string; modelId?: string }>;
    toolPermissions?: WorkspaceToolPermission[];
    limits?: Partial<WorkspaceLimits>;
    customInstructions?: string;
  }) =>
    apiFetch<{ workspace: AgentWorkspace }>('/api/workspaces', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  duplicateWorkspace: (id: string, name?: string) =>
    apiFetch<{ workspace: AgentWorkspace }>(`/api/workspaces/${encodeURIComponent(id)}/duplicate`, {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),

  updateWorkspace: (
    id: string,
    payload: Partial<{
      name: string;
      description: string;
      activeAgentIds: string[];
      defaultMode: OrchestrationMode;
      reviewMode: ReviewMode;
      preferredProviderId: string | null;
      preferredModels: Record<string, { providerId: string; modelId?: string }>;
      toolPermissions: WorkspaceToolPermission[];
      limits: Partial<WorkspaceLimits>;
      customInstructions: string;
    }>
  ) =>
    apiFetch<{ workspace: AgentWorkspace }>(`/api/workspaces/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteWorkspace: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/workspaces/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  createAgent: (payload: {
    name: string;
    role: string;
    description?: string;
    systemInstructions: string;
    preferredProviderId?: string | null;
    preferredModelId?: string | null;
    capabilities?: AgentCapabilityTag[];
    toolPermissions?: WorkspaceToolPermission[];
    maxTokens?: number;
    timeoutMs?: number;
    maxRetries?: number;
  }) =>
    apiFetch<{ agent: AgentDefinition }>('/api/agents', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getOrchestrationRun: (runId: string) =>
    apiFetch<{ run: OrchestrationRunSnapshot }>(`/api/orchestration/runs/${encodeURIComponent(runId)}`),

  getConversationRuns: (conversationId: string) =>
    apiFetch<{ workspace: AgentWorkspace; orchestrationMode: OrchestrationMode; runs: OrchestrationRunSnapshot[] }>(
      `/api/conversations/${encodeURIComponent(conversationId)}/runs`
    ),

  deleteConversation: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/conversations/${id}`, { method: 'DELETE' }),

  getMessages: (conversationId: string) =>
    apiFetch<{ messages: Array<Record<string, unknown>> }>(`/api/conversations/${conversationId}/messages`),

  submitFeedback: (messageId: string, feedback: -1 | 0 | 1) =>
    apiFetch<{ ok: boolean }>(`/api/messages/${messageId}/feedback`, {
      method: 'POST',
      body: JSON.stringify({ feedback }),
    }),

  // Project Tracker Checklist & Handoff
  getTasks: (params?: { projectId?: string | null; conversationId?: string | null; status?: TaskStatus | 'all' }) => {
    const qs = new URLSearchParams();
    if (params?.projectId) qs.set('projectId', params.projectId);
    if (params?.conversationId) qs.set('conversationId', params.conversationId);
    if (params?.status) qs.set('status', params.status);
    const q = qs.toString();
    return apiFetch<{ tasks: ProjectTask[] }>(`/api/tasks${q ? `?${q}` : ''}`);
  },

  createTask: (payload: {
    title: string;
    projectId?: string | null;
    conversationId?: string | null;
    owner_label?: string | null;
    due_date?: string | null;
    status?: TaskStatus;
  }) =>
    apiFetch<{ task: ProjectTask }>('/api/tasks', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateTask: (
    id: string,
    payload: {
      title?: string;
      status?: TaskStatus;
      owner_label?: string | null;
      due_date?: string | null;
      sort_order?: number;
    }
  ) =>
    apiFetch<{ task: ProjectTask }>(`/api/tasks/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  reorderTasks: (orderedIds: string[]) =>
    apiFetch<{ ok: boolean }>('/api/tasks/reorder', {
      method: 'POST',
      body: JSON.stringify({ orderedIds }),
    }),

  deleteTask: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/tasks/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  generateHandoff: (payload: { projectId?: string | null; conversationId?: string | null; title?: string }) =>
    apiFetch<{ handoff: SessionHandoffSummary }>('/api/tracker/handoff', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  exportArtifact: async (payload: {
    format: ExportFormat;
    sourceType: 'message' | 'handoff' | 'tracker';
    messageId?: string;
    conversationId?: string | null;
    projectId?: string | null;
    title?: string;
  }) => {
    const headers: Record<string, string> = { ...DEFAULT_HEADERS };
    const token = getStoredSessionToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await fetch('/api/export', {
      method: 'POST',
      headers,
      credentials: 'include',
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      notifyUnauthorizedIfNeeded('/api/export', res.status);
      const errText = await res.text();
      let msg = `Export failed (${res.status})`;
      try {
        const parsed = JSON.parse(errText) as { error?: string };
        if (parsed.error) msg = parsed.error;
      } catch {
        // ignore
      }
      throw new Error(msg);
    }

    const blob = await res.blob();
    const disposition = res.headers.get('Content-Disposition') || '';
    const match = disposition.match(/filename="([^"]+)"/i);
    const filename = match?.[1] || `zapp-ai-export.${payload.format}`;

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return { filename };
  },

  getProjects: () => apiFetch<{ projects: ProjectItem[] }>('/api/projects'),

  createProject: (payload: { name: string; description?: string; instructions?: string; category?: string }) =>
    apiFetch<{ project: ProjectItem }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateProject: (
    id: string,
    payload: { name?: string; description?: string; instructions?: string; category?: string }
  ) =>
    apiFetch<{ project: ProjectItem }>(`/api/projects/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteProject: (id: string) => apiFetch<{ ok: boolean }>(`/api/projects/${id}`, { method: 'DELETE' }),

  getDocuments: (projectId?: string) =>
    apiFetch<{ documents: DocumentItem[] }>(`/api/documents${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''}`),

  uploadDocument: async (file: File, options?: { projectId?: string | null; conversationId?: string | null }) => {
    const form = new FormData();
    form.append('file', file);
    if (options?.projectId) form.append('projectId', options.projectId);
    if (options?.conversationId) form.append('conversationId', options.conversationId);
    return apiFetch<{ document: DocumentItem }>('/api/documents/upload', {
      method: 'POST',
      body: form,
    });
  },

  deleteDocument: (id: string) => apiFetch<{ ok: boolean }>(`/api/documents/${id}`, { method: 'DELETE' }),

  getMemories: () => apiFetch<{ memories: MemoryItem[]; personaProfile?: UserPersonaProfile }>('/api/memories'),

  getMemoryProfile: () =>
    apiFetch<{ personaProfile: UserPersonaProfile; memories: MemoryItem[] }>('/api/memories/profile'),

  resetMemoryPersona: () =>
    apiFetch<{ ok: boolean; personaProfile: UserPersonaProfile }>('/api/memories/reset-persona', {
      method: 'POST',
    }),

  createMemory: (payload: { content: string; category?: string; sourceConversationId?: string | null }) =>
    apiFetch<{ memory: MemoryItem }>('/api/memories', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateMemory: (id: string, payload: { content: string; category?: string }) =>
    apiFetch<{ memory: MemoryItem }>(`/api/memories/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteMemory: (id: string) => apiFetch<{ ok: boolean }>(`/api/memories/${id}`, { method: 'DELETE' }),

  clearAllMemories: () =>
    apiFetch<{ ok: boolean; deletedCount: number }>('/api/memories', { method: 'DELETE' }),

  // Tools & Connectors
  getToolsCatalog: () =>
    apiFetch<{ tools: UnifiedToolInfo[]; connectors: ConnectorMarketplaceItem[] }>('/api/tools/catalog'),

  executeTool: (payload: { toolId: string; args?: Record<string, unknown>; conversationId?: string | null; approvalId?: string }) =>
    apiFetch<{ outcome: ToolExecutionOutcome }>('/api/tools/execute', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getToolApprovals: () => apiFetch<{ approvals: ToolApprovalItem[] }>('/api/tools/approvals'),

  decideToolApproval: (approvalId: string, payload: { decision: 'approved' | 'denied'; note?: string; executeOnApprove?: boolean }) =>
    apiFetch<{ approval: ToolApprovalRecord; execution?: ToolExecutionOutcome }>(
      `/api/tools/approvals/${encodeURIComponent(approvalId)}/decide`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  getToolLogs: (limit?: number) =>
    apiFetch<{ logs: ToolExecutionLogItem[] }>(`/api/tools/logs${limit ? `?limit=${limit}` : ''}`),

  // Connections & OAuth Manager
  getConnections: () =>
    apiFetch<{ connections: ConnectorMarketplaceItem[] }>('/api/connections'),

  updateGoogleWorkspaceStatus: (payload: { connected: boolean; accountLabel?: string; scopes?: string[] }) =>
    apiFetch<{ ok: boolean; connections: ConnectorMarketplaceItem[] }>('/api/connections/google-workspace/status', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getOAuthUrl: (providerId: string) =>
    apiFetch<{ url: string }>(`/api/oauth/${encodeURIComponent(providerId)}/url`),

  connectProviderCredentials: (
    providerId: string,
    payload: { accountLabel?: string; credentials: Record<string, string> }
  ) =>
    apiFetch<{
      ok: boolean;
      testResult: { ok: boolean; status: string; message: string; latencyMs: number };
      connections: ConnectorMarketplaceItem[];
    }>(`/api/connections/${encodeURIComponent(providerId)}/connect`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  testConnection: (providerId: string) =>
    apiFetch<{
      ok: boolean;
      status: string;
      message: string;
      latencyMs: number;
      connections: ConnectorMarketplaceItem[];
    }>(`/api/connections/${encodeURIComponent(providerId)}/test`, { method: 'POST' }),

  refreshConnection: (providerId: string) =>
    apiFetch<{ ok: boolean; message: string; connections: ConnectorMarketplaceItem[] }>(
      `/api/connections/${encodeURIComponent(providerId)}/refresh`,
      { method: 'POST' }
    ),

  disconnectConnection: (providerId: string) =>
    apiFetch<{ ok: boolean; revokedUpstream?: boolean; message: string; connections: ConnectorMarketplaceItem[] }>(
      `/api/connections/${encodeURIComponent(providerId)}`,
      { method: 'DELETE' }
    ),

  // User Automation Workflows
  getWorkflows: () =>
    apiFetch<{ workflows: AutomationWorkflowItem[]; runs: AutomationWorkflowRunItem[] }>('/api/workflows'),

  createWorkflow: (payload: {
    name: string;
    description?: string;
    triggerType?: 'manual' | 'webhook' | 'schedule';
    steps: AutomationWorkflowStep[];
  }) =>
    apiFetch<{ workflow: AutomationWorkflowItem }>('/api/workflows', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  runWorkflow: (workflowId: string, payload?: Record<string, unknown>) =>
    apiFetch<{
      run: {
        runId: string;
        workflowId: string;
        status: string;
        stepResults: AutomationWorkflowRunItem['stepResults'];
        errorMessage: string | null;
        durationMs: number;
      };
    }>(`/api/workflows/${encodeURIComponent(workflowId)}/run`, {
      method: 'POST',
      body: JSON.stringify({ payload }),
    }),

  deleteWorkflow: (workflowId: string) =>
    apiFetch<{ ok: boolean }>(`/api/workflows/${encodeURIComponent(workflowId)}`, { method: 'DELETE' }),

  // User Billing, Subscriptions & Top-Ups
  getBillingPlans: () => apiFetch<{ plans: SubscriptionPlanInfo[] }>('/api/billing/plans'),

  getBillingOverview: () => apiFetch<BillingOverviewResponse>('/api/billing/overview'),

  selectSubscriptionPlan: (planId: PlanTier) =>
    apiFetch<{
      ok: boolean;
      mode: 'checkout' | 'scheduled_downgrade' | 'unchanged';
      message?: string;
      summary?: CreditSummary;
      checkout?: {
        transactionId: string;
        gateway: string;
        gatewayReference: string;
        checkoutUrl: string;
        method: 'GET' | 'POST';
        formFields?: Record<string, string>;
        amountZar: number;
      };
    }>('/api/billing/subscription/select', {
      method: 'POST',
      body: JSON.stringify({ planId }),
    }),

  cancelSubscription: () =>
    apiFetch<{ ok: boolean; summary: CreditSummary }>('/api/billing/subscription/cancel', { method: 'POST' }),

  reactivateSubscription: () =>
    apiFetch<{ ok: boolean; summary: CreditSummary }>('/api/billing/subscription/reactivate', { method: 'POST' }),

  checkoutTopup: (packageId: string) =>
    apiFetch<{
      ok: boolean;
      checkout: {
        transactionId: string;
        gateway: string;
        gatewayReference: string;
        checkoutUrl: string;
        method: 'GET' | 'POST';
        formFields?: Record<string, string>;
        amountZar: number;
      };
    }>('/api/billing/topups/checkout', {
      method: 'POST',
      body: JSON.stringify({ packageId }),
    }),

  verifyPaystackTransaction: (reference: string) =>
    apiFetch<{
      ok: boolean;
      status: string;
      alreadyVerified?: boolean;
      kind?: 'subscription' | 'renewal' | 'topup';
      targetId?: string;
      message?: string;
      summary: CreditSummary;
    }>('/api/billing/paystack/verify', {
      method: 'POST',
      body: JSON.stringify({ reference }),
    }),

  // Admin endpoints
  adminOverview: () => apiFetch<Record<string, unknown>>('/api/admin/overview'),
  adminBillingOverview: () => apiFetch<Record<string, unknown>>('/api/admin/billing'),
  adminUpdatePlan: (planId: PlanTier, payload: Record<string, unknown>) =>
    apiFetch<{ ok: boolean; plans: Array<Record<string, unknown>> }>(`/api/admin/plans/${planId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  adminUpdateTopup: (packageId: string, payload: Record<string, unknown>) =>
    apiFetch<{ ok: boolean; topups: Array<Record<string, unknown>> }>(`/api/admin/topups/${encodeURIComponent(packageId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  adminAdjustCredits: (payload: {
    userId: string;
    transactionType: 'promo_credit' | 'admin_adjustment' | 'refund';
    bucket: 'monthly' | 'topup';
    amount: number;
    reason: string;
  }) =>
    apiFetch<{ ok: boolean; summary: CreditSummary }>('/api/admin/credits/adjust', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  adminAssignUserSubscription: (userId: string, payload: { planId: PlanTier; reason?: string }) =>
    apiFetch<{ ok: boolean; summary: CreditSummary }>(`/api/admin/users/${encodeURIComponent(userId)}/subscription`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  adminUsers: () => apiFetch<{ users: Array<Record<string, unknown>> }>('/api/admin/users'),
  adminUpdateUser: (id: string, payload: { role?: string; plan_tier?: string; status?: string }) =>
    apiFetch<{ user: Record<string, unknown> }>(`/api/admin/users/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  adminIssueResetCode: (id: string) =>
    apiFetch<{ email: string; resetCode: string; expiresInMinutes: number }>(`/api/admin/users/${id}/reset-code`, {
      method: 'POST',
    }),
  adminUpdateProvider: (id: string, payload: { is_enabled?: boolean; base_url?: string; priority?: number }) =>
    apiFetch<{ ok: boolean }>(`/api/admin/providers/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  adminUpdateRouting: (
    presetId: string,
    payload: {
      primary_provider_id?: string;
      primary_model?: string;
      fallback_provider_id?: string | null;
      fallback_model?: string | null;
      thinking_level?: string;
      enable_search?: boolean;
    }
  ) =>
    apiFetch<{ ok: boolean }>(`/api/admin/routing/${presetId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  adminUpdateCapability: (
    id: string,
    payload: {
      is_enabled?: boolean;
      coding_score?: number;
      reasoning_score?: number;
      speed_tier?: string;
      cost_tier?: string;
      input_cost_per_1m_usd?: number;
      output_cost_per_1m_usd?: number;
      context_window?: number;
      supports_tools?: boolean;
      supports_structured_output?: boolean;
      quality_benchmark?: number;
    }
  ) =>
    apiFetch<{ ok: boolean }>(`/api/admin/capabilities/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  adminResetProviderHealth: (providerId: string) =>
    apiFetch<{ ok: boolean }>(`/api/admin/health/reset/${encodeURIComponent(providerId)}`, {
      method: 'POST',
    }),
  adminUpdateSettings: (payload: Record<string, string | number | boolean>) =>
    apiFetch<{ ok: boolean }>('/api/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  adminGetTools: () => apiFetch<{ tools: UnifiedToolInfo[]; connectors: ConnectorMarketplaceItem[] }>('/api/admin/tools'),
  adminUpdateToolPolicy: (
    toolId: string,
    payload: {
      isEnabled?: boolean;
      requiresApproval?: boolean;
      allowedRoles?: Array<'admin' | 'user'>;
      rateLimitPerMin?: number;
      timeoutMs?: number;
    }
  ) =>
    apiFetch<{ tool: UnifiedToolInfo }>(`/api/admin/tools/${encodeURIComponent(toolId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  adminGetToolLogs: (limit?: number) =>
    apiFetch<{ logs: ToolExecutionLogItem[] }>(`/api/admin/tool-logs${limit ? `?limit=${limit}` : ''}`),
  adminGetMcpServers: () =>
    apiFetch<{ servers: McpServerItem[] }>('/api/admin/mcp/servers'),
  adminCreateMcpServer: (payload: {
    name: string;
    description?: string;
    endpointUrl: string;
    transport?: 'http_jsonrpc' | 'sse_http';
    authType?: 'none' | 'bearer' | 'api_key' | 'custom_header';
    authSecret?: string;
    authHeaderName?: string;
    allowedAgentIds?: string[];
    rateLimitPerMin?: number;
    timeoutMs?: number;
  }) =>
    apiFetch<{ server: McpServerItem }>('/api/admin/mcp/servers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  adminUpdateMcpServer: (
    serverId: string,
    payload: Partial<{
      name: string;
      description: string;
      endpointUrl: string;
      authType: 'none' | 'bearer' | 'api_key' | 'custom_header';
      authSecret: string;
      authHeaderName: string;
      approvalStatus: 'pending' | 'approved' | 'rejected';
      isEnabled: boolean;
      allowedAgentIds: string[];
      rateLimitPerMin: number;
      timeoutMs: number;
    }>
  ) =>
    apiFetch<{ server: McpServerItem }>(`/api/admin/mcp/servers/${encodeURIComponent(serverId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  adminDiscoverMcpServer: (serverId: string) =>
    apiFetch<{
      ok: boolean;
      toolsDiscovered?: number;
      resourcesDiscovered?: number;
      error?: string;
      server?: McpServerItem;
    }>(`/api/admin/mcp/servers/${encodeURIComponent(serverId)}/discover`, { method: 'POST' }),
  adminUpdateMcpTool: (
    toolRowId: string,
    payload: Partial<{
      isApproved: boolean;
      isEnabled: boolean;
      riskLevel: string;
      allowedAgentIds: string[];
    }>
  ) =>
    apiFetch<{ tool: Record<string, unknown> }>(`/api/admin/mcp/tools/${encodeURIComponent(toolRowId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  adminDeleteMcpServer: (serverId: string) =>
    apiFetch<{ ok: boolean }>(`/api/admin/mcp/servers/${encodeURIComponent(serverId)}`, { method: 'DELETE' }),
  adminHealthProbe: () =>
    apiFetch<{
      ok: boolean;
      checkedAt: string;
      liveProbes?: Array<{
        providerId: string;
        configured: boolean;
        enabled: boolean;
        reachable: boolean;
        circuitState: string;
        latencyMs?: number;
        detail?: string;
      }>;
    }>('/api/ai/health?probe=1'),
  adminTestProvider: (providerId: string) =>
    apiFetch<{
      ok: boolean;
      latencyMs: number;
      model?: string;
      error?: string;
      status?: 'ready' | 'unconfigured' | 'disabled';
      requiredEnvVars?: string[];
      missingEnvVars?: string[];
    }>(`/api/admin/providers/${encodeURIComponent(providerId)}/test`, { method: 'POST' }),
  adminSimulateRouting: (payload: {
    prompt?: string;
    preset?: PresetId;
    executionStrategy?: ExecutionStrategy;
    preferredProvider?: ProviderId;
    requireTools?: boolean;
    requireStructuredOutput?: boolean;
    maxEstimatedCostUsd?: number;
  }) =>
    apiFetch<RoutingSimulationResult>('/api/admin/routing/simulate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  adminUpdateAgent: (agentId: string, patch: Record<string, unknown>) =>
    apiFetch<{ agent: AgentDefinition }>(`/api/admin/agents/${encodeURIComponent(agentId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  // ==================== MASTER WORKSPACES ====================

  getMasterWorkspacesStatus: () =>
    apiFetch<{
      status: WorkspaceFeatureStatusInfo;
      typeDefaults: Record<MasterWorkspaceType, WorkspaceTypeDefaultInfo>;
    }>('/api/master-workspaces/status'),

  listMasterWorkspaces: (filters?: {
    status?: 'active' | 'archived' | 'suspended' | 'all';
    workspaceType?: string;
    search?: string;
  }) => {
    const qs = new URLSearchParams();
    if (filters?.status) qs.set('status', filters.status);
    if (filters?.workspaceType) qs.set('workspaceType', filters.workspaceType);
    if (filters?.search) qs.set('search', filters.search);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<{
      workspaces: MasterWorkspaceItem[];
      featureStatus: WorkspaceFeatureStatusInfo;
    }>(`/api/master-workspaces${suffix}`);
  },

  createMasterWorkspace: (payload: {
    name: string;
    description?: string;
    objective?: string;
    workspaceType?: MasterWorkspaceType;
    workingStyle?: string;
    customInstructions?: string;
    budgetLimitUsd?: number;
    dailyLimitUsd?: number;
    maxAutonomousSteps?: number;
    retentionDays?: number;
  }) =>
    apiFetch<{ workspace: MasterWorkspaceItem }>('/api/master-workspaces', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getMasterWorkspaceDetail: (workspaceId: string) =>
    apiFetch<WorkspaceDetailSnapshot>(`/api/master-workspaces/${encodeURIComponent(workspaceId)}`),

  updateMasterWorkspace: (
    workspaceId: string,
    patch: Partial<{
      name: string;
      description: string;
      objective: string;
      workspaceType: MasterWorkspaceType;
      workingStyle: string;
      customInstructions: string;
      budgetLimitUsd: number;
      dailyLimitUsd: number;
      maxAutonomousSteps: number;
      retentionDays: number;
      agentPresetId: string;
      allowedAgentIds: string[];
      allowedToolIds: string[];
      preferredModels: Record<string, { providerId?: string; modelId?: string }>;
      approvalPolicy: Partial<MasterWorkspaceItem['approvalPolicy']>;
    }>
  ) =>
    apiFetch<{ workspace: MasterWorkspaceItem }>(`/api/master-workspaces/${encodeURIComponent(workspaceId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  archiveMasterWorkspace: (workspaceId: string) =>
    apiFetch<{ workspace: MasterWorkspaceItem }>(`/api/master-workspaces/${encodeURIComponent(workspaceId)}/archive`, {
      method: 'POST',
    }),

  restoreMasterWorkspace: (workspaceId: string) =>
    apiFetch<{ workspace: MasterWorkspaceItem }>(`/api/master-workspaces/${encodeURIComponent(workspaceId)}/restore`, {
      method: 'POST',
    }),

  resumeMasterWorkspace: (workspaceId: string) =>
    apiFetch<{ workspace: MasterWorkspaceItem }>(`/api/master-workspaces/${encodeURIComponent(workspaceId)}/resume`, {
      method: 'POST',
    }),

  deleteMasterWorkspace: (workspaceId: string) =>
    apiFetch<{ ok: boolean }>(`/api/master-workspaces/${encodeURIComponent(workspaceId)}`, {
      method: 'DELETE',
    }),

  // Tasks & Project Team Execution
  createMasterWorkspaceTask: (
    workspaceId: string,
    payload: {
      title: string;
      description?: string;
      priority?: WorkspaceTaskPriority;
      dueDate?: string | null;
      assignedAgentId?: string | null;
      selectedToolIds?: string[];
      dependsOnTaskIds?: string[];
      initialStatus?: 'draft' | 'queued';
    }
  ) =>
    apiFetch<{ task: MasterWorkspaceTaskItem }>(`/api/master-workspaces/${encodeURIComponent(workspaceId)}/tasks`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getMasterWorkspaceTaskDetail: (workspaceId: string, taskId: string) =>
    apiFetch<{
      task: MasterWorkspaceTaskItem;
      executions: Array<Record<string, unknown>>;
      pendingApprovals: ToolApprovalItem[];
      artifacts: WorkspaceArtifactItem[];
      subtasks: MasterWorkspaceTaskItem[];
    }>(`/api/master-workspaces/${encodeURIComponent(workspaceId)}/tasks/${encodeURIComponent(taskId)}`),

  updateMasterWorkspaceTask: (
    workspaceId: string,
    taskId: string,
    patch: Partial<{
      title: string;
      description: string;
      priority: WorkspaceTaskPriority;
      dueDate: string | null;
      assignedAgentId: string | null;
      selectedToolIds: string[];
      dependsOnTaskIds: string[];
      status: WorkspaceTaskStatus;
    }>
  ) =>
    apiFetch<{ task: MasterWorkspaceTaskItem }>(
      `/api/master-workspaces/${encodeURIComponent(workspaceId)}/tasks/${encodeURIComponent(taskId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }
    ),

  runMasterWorkspaceTask: (
    workspaceId: string,
    taskId: string,
    payload?: {
      presetId?: PresetId;
      approvalId?: string;
      forceRetry?: boolean;
      toolInvocations?: Array<{ toolId: string; args: Record<string, unknown> }>;
    }
  ) =>
    apiFetch<{
      task: MasterWorkspaceTaskItem;
      executionStatus: string;
      approvalId?: string;
      artifactId?: string;
      outputText?: string;
    }>(`/api/master-workspaces/${encodeURIComponent(workspaceId)}/tasks/${encodeURIComponent(taskId)}/run`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),

  retryMasterWorkspaceTask: (workspaceId: string, taskId: string) =>
    apiFetch<{ task: MasterWorkspaceTaskItem; executionStatus: string }>(
      `/api/master-workspaces/${encodeURIComponent(workspaceId)}/tasks/${encodeURIComponent(taskId)}/retry`,
      { method: 'POST' }
    ),

  cancelMasterWorkspaceTask: (workspaceId: string, taskId: string) =>
    apiFetch<{ task: MasterWorkspaceTaskItem }>(
      `/api/master-workspaces/${encodeURIComponent(workspaceId)}/tasks/${encodeURIComponent(taskId)}/cancel`,
      { method: 'POST' }
    ),

  launchMasterWorkspaceTeamGoal: (workspaceId: string, payload: { goalPrompt: string; autoExecute?: boolean }) =>
    apiFetch<{
      parentTask: MasterWorkspaceTaskItem;
      tasks: MasterWorkspaceTaskItem[];
    }>(`/api/master-workspaces/${encodeURIComponent(workspaceId)}/team-run`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  decideMasterWorkspaceApproval: (
    workspaceId: string,
    approvalId: string,
    payload: { decision: 'approved' | 'denied'; note?: string }
  ) =>
    apiFetch<{ approvalStatus: string; task?: MasterWorkspaceTaskItem }>(
      `/api/master-workspaces/${encodeURIComponent(workspaceId)}/approvals/${encodeURIComponent(approvalId)}/decide`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  // Knowledge
  addWorkspaceKnowledge: (
    workspaceId: string,
    payload: {
      kind?: WorkspaceKnowledgeItem['kind'];
      title: string;
      content: string;
      tags?: string[];
    }
  ) =>
    apiFetch<{ item: WorkspaceKnowledgeItem }>(`/api/master-workspaces/${encodeURIComponent(workspaceId)}/knowledge`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateWorkspaceKnowledge: (
    workspaceId: string,
    itemId: string,
    patch: Partial<{
      title: string;
      content: string;
      kind: WorkspaceKnowledgeItem['kind'];
      isConfirmed: boolean;
      tags: string[];
    }>
  ) =>
    apiFetch<{ item: WorkspaceKnowledgeItem }>(
      `/api/master-workspaces/${encodeURIComponent(workspaceId)}/knowledge/${encodeURIComponent(itemId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }
    ),

  deleteWorkspaceKnowledge: (workspaceId: string, itemId: string) =>
    apiFetch<{ ok: boolean }>(
      `/api/master-workspaces/${encodeURIComponent(workspaceId)}/knowledge/${encodeURIComponent(itemId)}`,
      { method: 'DELETE' }
    ),

  // Files & Artifacts
  uploadWorkspaceFile: (workspaceId: string, file: File, category = 'reference') => {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('category', category);
    return apiFetch<{ file: WorkspaceFileItem }>(
      `/api/master-workspaces/${encodeURIComponent(workspaceId)}/files`,
      {
        method: 'POST',
        body: fd,
      }
    );
  },

  previewWorkspaceFile: (workspaceId: string, fileId: string) =>
    apiFetch<{ file: WorkspaceFileItem; extractedText: string; versions: WorkspaceFileItem[] }>(
      `/api/master-workspaces/${encodeURIComponent(workspaceId)}/files/${encodeURIComponent(fileId)}/preview`
    ),

  downloadWorkspaceFile: (workspaceId: string, fileId: string, fallbackFilename: string) =>
    triggerAuthenticatedDownload(
      `/api/master-workspaces/${encodeURIComponent(workspaceId)}/files/${encodeURIComponent(fileId)}/download`,
      fallbackFilename
    ),

  deleteWorkspaceFile: (workspaceId: string, fileId: string) =>
    apiFetch<{ ok: boolean }>(
      `/api/master-workspaces/${encodeURIComponent(workspaceId)}/files/${encodeURIComponent(fileId)}`,
      { method: 'DELETE' }
    ),

  createWorkspaceArtifact: (
    workspaceId: string,
    payload: {
      name: string;
      artifactType: 'report' | 'summary' | 'csv' | 'json' | 'pdf' | 'code' | 'chart_spec' | 'presentation' | 'plan';
      content: string;
      summary?: string;
    }
  ) =>
    apiFetch<{ artifact: WorkspaceArtifactItem }>(
      `/api/master-workspaces/${encodeURIComponent(workspaceId)}/artifacts`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  previewWorkspaceArtifact: (workspaceId: string, artifactId: string) =>
    apiFetch<{ filename: string; mimeType: string; previewText: string }>(
      `/api/master-workspaces/${encodeURIComponent(workspaceId)}/artifacts/${encodeURIComponent(artifactId)}/download?preview=1`
    ),

  downloadWorkspaceArtifact: (workspaceId: string, artifactId: string, fallbackFilename: string) =>
    triggerAuthenticatedDownload(
      `/api/master-workspaces/${encodeURIComponent(workspaceId)}/artifacts/${encodeURIComponent(artifactId)}/download`,
      fallbackFilename
    ),

  deleteWorkspaceArtifact: (workspaceId: string, artifactId: string) =>
    apiFetch<{ ok: boolean }>(
      `/api/master-workspaces/${encodeURIComponent(workspaceId)}/artifacts/${encodeURIComponent(artifactId)}`,
      { method: 'DELETE' }
    ),

  // Teams, Integrations, Usage
  saveWorkspaceTeamConfig: (
    workspaceId: string,
    payload: {
      id?: string;
      name: string;
      description?: string;
      agentIds: string[];
      agentResponsibilities?: Record<string, string>;
      preferredModels?: Record<string, { providerId?: string; modelId?: string }>;
      allowedToolIds?: string[];
      isReusableTemplate?: boolean;
    }
  ) =>
    apiFetch<{ team: WorkspaceTeamConfigItem }>(`/api/master-workspaces/${encodeURIComponent(workspaceId)}/teams`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteWorkspaceTeamConfig: (workspaceId: string, teamId: string) =>
    apiFetch<{ ok: boolean }>(
      `/api/master-workspaces/${encodeURIComponent(workspaceId)}/teams/${encodeURIComponent(teamId)}`,
      { method: 'DELETE' }
    ),

  updateWorkspaceIntegrations: (
    workspaceId: string,
    patch: {
      allowedAgentIds?: string[];
      allowedToolIds?: string[];
      preferredModels?: Record<string, { providerId?: string; modelId?: string }>;
      approvalPolicy?: Partial<MasterWorkspaceItem['approvalPolicy']>;
    }
  ) =>
    apiFetch<{
      workspace: MasterWorkspaceItem;
      agentsAndIntegrations: WorkspaceDetailSnapshot['agentsAndIntegrations'];
    }>(`/api/master-workspaces/${encodeURIComponent(workspaceId)}/integrations`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  testWorkspaceIntegration: (workspaceId: string, providerId: string) =>
    apiFetch<{ ok: boolean; status: string; message: string }>(
      `/api/master-workspaces/${encodeURIComponent(workspaceId)}/integrations/${encodeURIComponent(providerId)}/test`,
      { method: 'POST' }
    ),

  getWorkspaceUsage: (workspaceId: string) =>
    apiFetch<{ usage: WorkspaceUsageSummaryData }>(`/api/master-workspaces/${encodeURIComponent(workspaceId)}/usage`),

  getWorkspaceActivity: (workspaceId: string, limit = 60) =>
    apiFetch<{ activity: WorkspaceActivityItem[] }>(
      `/api/master-workspaces/${encodeURIComponent(workspaceId)}/activity?limit=${limit}`
    ),

  // Admin Workspace Governance
  adminGetWorkspacesOverview: () =>
    apiFetch<AdminWorkspacesGovernanceOverview>('/api/admin/master-workspaces/overview'),

  adminUpdateWorkspacesSettings: (patch: Partial<{
    enabled: boolean;
    killSwitchActive: boolean;
    rolloutStage: WorkspaceFeatureStatusInfo['rolloutStage'];
    rolloutPct: number;
    maxWorkspacesPerUser: number;
    maxBudgetUsd: number;
  }>) =>
    apiFetch<AdminWorkspacesGovernanceOverview>('/api/admin/master-workspaces/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  adminSuspendWorkspace: (workspaceId: string, reason: string) =>
    apiFetch<{ id: string; status: string; suspendedReason: string | null }>(
      `/api/admin/master-workspaces/${encodeURIComponent(workspaceId)}/suspend`,
      {
        method: 'POST',
        body: JSON.stringify({ reason }),
      }
    ),

  adminUnsuspendWorkspace: (workspaceId: string) =>
    apiFetch<{ id: string; status: string; suspendedReason: string | null }>(
      `/api/admin/master-workspaces/${encodeURIComponent(workspaceId)}/unsuspend`,
      { method: 'POST' }
    ),
};

export async function openChatStream(params: {
  conversationId?: string;
  message: string;
  preset: PresetId;
  preferredProvider?: ProviderId | null;
  projectId?: string | null;
  toolId?: string | null;
  attachmentIds?: string[];
  webResearch?: boolean;
  regenerate?: boolean;
  editMessageId?: string;
  workspaceId?: string | null;
  orchestrationMode?: OrchestrationMode | null;
  executionStrategy?: ExecutionStrategy | null;
  signal: AbortSignal;
}): Promise<ReadableStream<Uint8Array>> {
  const headers: Record<string, string> = { ...DEFAULT_HEADERS };
  const token = getStoredSessionToken();
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  const wsToken = getGoogleWorkspaceAccessToken();
  if (wsToken) {
    headers['X-Google-Workspace-Token'] = wsToken;
  }

  let res: Response;
  try {
    res = await fetch('/api/chat/stream', {
      method: 'POST',
      headers,
      credentials: 'include',
      signal: params.signal,
      body: JSON.stringify({
        conversationId: params.conversationId,
        message: params.message,
        preset: params.preset,
        ...(params.preferredProvider ? { preferredProvider: params.preferredProvider } : {}),
        projectId: params.projectId,
        toolId: params.toolId,
        attachmentIds: params.attachmentIds,
        webResearch: params.webResearch,
        regenerate: params.regenerate,
        ...(params.editMessageId ? { editMessageId: params.editMessageId } : {}),
        workspaceId: params.workspaceId,
        orchestrationMode: params.orchestrationMode,
        executionStrategy: params.executionStrategy,
      }),
    });
  } catch {
    throw new Error(
      'Network connection failed while connecting to streaming AI endpoint. Please check your connection.'
    );
  }

  if (!res.ok) {
    notifyUnauthorizedIfNeeded('/api/chat/stream', res.status);
    const errText = await res.text();
    let msg =
      res.status === 403
        ? 'This mode or attachment requires an upgraded plan, or your request was blocked by security checks (403).'
        : `Request failed (${res.status})`;
    let code: string | undefined;
    let canUseBasicAlternative = res.status === 403;
    let credits: CreditSummary | undefined;
    try {
      const parsed = JSON.parse(errText) as {
        error?: string;
        message?: string;
        code?: string;
        canUseBasicAlternative?: boolean;
        credits?: CreditSummary;
      };
      if (parsed.error) msg = parsed.error;
      else if (parsed.message) msg = parsed.message;
      code = parsed.code;
      canUseBasicAlternative = Boolean(parsed.canUseBasicAlternative);
      credits = parsed.credits;
    } catch {
      // Non-JSON proxy/WAF/Express error body
    }
    throw new ChatApiError(msg, {
      status: res.status,
      code,
      canUseBasicAlternative,
      credits,
    });
  }

  if (!res.body) {
    throw new Error('Streaming response body unavailable.');
  }

  return res.body;
}

export async function streamChatRequest(params: {
  conversationId?: string;
  message: string;
  preset: PresetId;
  projectId?: string | null;
  toolId?: string | null;
  attachmentIds?: string[];
  webResearch?: boolean;
  regenerate?: boolean;
  signal: AbortSignal;
  onConversation: (conversationId: string) => void;
  onMeta: (meta: {
    preset: string;
    saDomains: string[];
    searchActive: boolean;
    knowledgeMode?: KnowledgeMode;
    complianceTriggers?: ComplianceReminder[];
    responseUiPlan?: {
      category: ResponseIntentCategory;
      layoutMode: ResponseLayoutMode;
      suppressVisuals: boolean;
    };
  }) => void;
  onDelta: (text: string) => void;
  onDone: (done: {
    messageId: string;
    conversationId: string;
    citations: Citation[];
    knowledgeMode?: KnowledgeMode;
    searchExecuted?: boolean;
    complianceTriggers?: ComplianceReminder[];
    response_ui?: ResponseUIEnvelope;
    trackerUpdated?: boolean;
    trackerAction?: string | null;
    tasks?: ProjectTask[];
    handoff?: SessionHandoffSummary;
    latencyMs: number;
    credits?: CreditSummary;
  }) => void;
}): Promise<void> {
  const body = await openChatStream(params);
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let currentEvent = 'message';

  const onAbort = () => {
    reader.cancel().catch(() => {});
  };
  if (params.signal.aborted) {
    onAbort();
    throw new DOMException('Generation stopped by user.', 'AbortError');
  }
  params.signal.addEventListener('abort', onAbort, { once: true });

  const processLine = (rawLine: string) => {
    if (params.signal.aborted) return;
    const line = rawLine.trimEnd();
    if (line === '') {
      currentEvent = 'message';
      return;
    }
    if (line.startsWith('event:')) {
      currentEvent = line.slice(6).trim();
    } else if (line.startsWith('data:')) {
      const jsonStr = line.slice(5).trim();
      if (!jsonStr) return;
      try {
        const payload = JSON.parse(jsonStr) as Record<string, unknown>;
        if (currentEvent === 'conversation' && payload.conversationId) {
          params.onConversation(String(payload.conversationId));
        } else if (currentEvent === 'meta') {
          params.onMeta(
            payload as {
              preset: string;
              saDomains: string[];
              searchActive: boolean;
              knowledgeMode?: KnowledgeMode;
              complianceTriggers?: ComplianceReminder[];
            }
          );
        } else if (currentEvent === 'delta' && typeof payload.text === 'string') {
          params.onDelta(payload.text);
        } else if (currentEvent === 'done') {
          params.onDone(
            payload as {
              messageId: string;
              conversationId: string;
              citations: Citation[];
              knowledgeMode?: KnowledgeMode;
              searchExecuted?: boolean;
              complianceTriggers?: ComplianceReminder[];
              response_ui?: ResponseUIEnvelope;
              latencyMs: number;
            }
          );
        } else if (currentEvent === 'error') {
          throw new Error(String(payload.error || 'AI generation failed.'));
        }
      } catch (err) {
        if (currentEvent === 'error' && err instanceof Error) {
          throw err;
        }
      }
    }
  };

  try {
    while (true) {
      if (params.signal.aborted) {
        throw new DOMException('Generation stopped by user.', 'AbortError');
      }
      const { done, value } = await reader.read();
      if (params.signal.aborted) {
        throw new DOMException('Generation stopped by user.', 'AbortError');
      }
      if (done) {
        buffer += decoder.decode();
        if (buffer.trim()) {
          for (const trailing of buffer.split('\n')) {
            if (params.signal.aborted) break;
            processLine(trailing);
          }
        }
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const rawLine of lines) {
        if (params.signal.aborted) {
          throw new DOMException('Generation stopped by user.', 'AbortError');
        }
        processLine(rawLine);
      }
    }
  } finally {
    params.signal.removeEventListener('abort', onAbort);
  }
}
