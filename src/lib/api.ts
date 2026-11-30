import type {
  BillingOverviewResponse,
  Citation,
  ConversationItem,
  CreditSummary,
  DocumentItem,
  LanguageCode,
  MemoryItem,
  ModelPresetInfo,
  PlanTier,
  PresetId,
  ProjectItem,
  SafeUser,
  SubscriptionPlanInfo,
  ToolDefinition,
  UserPersonaProfile,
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

function getStoredSessionToken(): string | null {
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

async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'ZappAI',
    ...(options.headers as Record<string, string> | undefined),
  };

  const token = getStoredSessionToken();
  if (token && !headers['Authorization']) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  if (!(options.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(url, {
    ...options,
    headers,
    credentials: 'include',
  });

  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = {};
  }

  if (!res.ok) {
    notifyUnauthorizedIfNeeded(url, res.status);
    throw new Error(String(data.error || `Request failed (${res.status})`));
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

  getConversations: (params?: { q?: string; archived?: boolean; projectId?: string }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    if (params?.archived) qs.set('archived', '1');
    if (params?.projectId) qs.set('projectId', params.projectId);
    const query = qs.toString();
    return apiFetch<{ conversations: ConversationItem[] }>(`/api/conversations${query ? `?${query}` : ''}`);
  },

  createConversation: (payload: { title?: string; preset?: PresetId; projectId?: string | null; toolId?: string | null }) =>
    apiFetch<{ conversation: ConversationItem }>('/api/conversations', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateConversation: (
    id: string,
    payload: { title?: string; is_pinned?: boolean; is_archived?: boolean; preset?: PresetId; project_id?: string | null }
  ) =>
    apiFetch<{ conversation: ConversationItem }>(`/api/conversations/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteConversation: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/conversations/${id}`, { method: 'DELETE' }),

  getMessages: (conversationId: string) =>
    apiFetch<{ messages: Array<Record<string, unknown>> }>(`/api/conversations/${conversationId}/messages`),

  submitFeedback: (messageId: string, feedback: -1 | 0 | 1) =>
    apiFetch<{ ok: boolean }>(`/api/messages/${messageId}/feedback`, {
      method: 'POST',
      body: JSON.stringify({ feedback }),
    }),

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
};

export async function openChatStream(params: {
  conversationId?: string;
  message: string;
  preset: PresetId;
  projectId?: string | null;
  toolId?: string | null;
  attachmentIds?: string[];
  webResearch?: boolean;
  regenerate?: boolean;
  signal: AbortSignal;
}): Promise<ReadableStream<Uint8Array>> {
  const headers: Record<string, string> = { ...DEFAULT_HEADERS };
  const token = getStoredSessionToken();
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const res = await fetch('/api/chat/stream', {
    method: 'POST',
    headers,
    credentials: 'include',
    signal: params.signal,
    body: JSON.stringify({
      conversationId: params.conversationId,
      message: params.message,
      preset: params.preset,
      projectId: params.projectId,
      toolId: params.toolId,
      attachmentIds: params.attachmentIds,
      webResearch: params.webResearch,
      regenerate: params.regenerate,
    }),
  });

  if (!res.ok) {
    notifyUnauthorizedIfNeeded('/api/chat/stream', res.status);
    const errText = await res.text();
    let msg = `Request failed (${res.status})`;
    let code: string | undefined;
    let canUseBasicAlternative = false;
    let credits: CreditSummary | undefined;
    try {
      const parsed = JSON.parse(errText) as {
        error?: string;
        code?: string;
        canUseBasicAlternative?: boolean;
        credits?: CreditSummary;
      };
      if (parsed.error) msg = parsed.error;
      code = parsed.code;
      canUseBasicAlternative = Boolean(parsed.canUseBasicAlternative);
      credits = parsed.credits;
    } catch {
      // ignore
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
  onMeta: (meta: { preset: string; saDomains: string[]; searchActive: boolean }) => void;
  onDelta: (text: string) => void;
  onDone: (done: {
    messageId: string;
    conversationId: string;
    citations: Citation[];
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
            payload as { preset: string; saDomains: string[]; searchActive: boolean }
          );
        } else if (currentEvent === 'delta' && typeof payload.text === 'string') {
          params.onDelta(payload.text);
        } else if (currentEvent === 'done') {
          params.onDone(
            payload as {
              messageId: string;
              conversationId: string;
              citations: Citation[];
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
