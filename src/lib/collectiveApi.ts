import { getStoredSessionToken } from './api';
import type {
  ZciMode,
  ZciProviderPerformanceRow,
  ZciSessionResult,
  ZciStreamEvent,
  ZciTaskType,
  ZciUnavailableProvider,
} from '../../shared/collective';

export interface ZciProviderStatus {
  providerId: string;
  displayName: string;
  model: string;
  eligible: boolean;
  configured: boolean;
  enabled: boolean;
  circuitState: string;
  learnedWeight: number;
  priority: number;
  unavailableReason?: ZciUnavailableProvider['reason'];
  unavailableDetail?: string;
}

export interface ZciExperiment {
  id: string;
  userId: string;
  name: string;
  hypothesis: string;
  configBefore: Record<string, unknown>;
  configAfter: Record<string, unknown>;
  benchmarkBefore: Record<string, unknown>;
  benchmarkAfter: Record<string, unknown>;
  status: 'proposed' | 'benchmarked' | 'approved' | 'rejected';
  approvedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

function buildHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'ZappAI',
  };
  const token = getStoredSessionToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return headers;
}

async function zciRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...buildHeaders(),
      ...(init?.headers as Record<string, string> | undefined),
    },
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

export const collectiveApi = {
  getProviders(taskType: ZciTaskType = 'general') {
    return zciRequest<{
      taskType: ZciTaskType;
      eligibleCount: number;
      totalCount: number;
      providers: ZciProviderStatus[];
    }>(`/api/zci/providers?taskType=${encodeURIComponent(taskType)}`);
  },

  async streamCollective(
    payload: { question: string; mode: ZciMode; budgetUsd?: number; enableWebSearch?: boolean },
    onEvent: (event: ZciStreamEvent) => void,
    signal?: AbortSignal
  ): Promise<ZciSessionResult | null> {
    const res = await fetch('/api/zci/stream', {
      method: 'POST',
      headers: buildHeaders(),
      credentials: 'include',
      body: JSON.stringify(payload),
      signal,
    });
    if (res.status === 401) {
      window.dispatchEvent(new CustomEvent('zapp:unauthorized'));
      throw new Error('Authentication required.');
    }
    if (!res.ok || !res.body) {
      const errData = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(errData.error || `Collective stream failed (${res.status})`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finalSession: ZciSessionResult | null = null;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() || '';
      for (const block of blocks) {
        const line = block
          .split('\n')
          .find((l) => l.startsWith('data:'));
        if (!line) continue;
        const jsonStr = line.slice(5).trim();
        if (!jsonStr) continue;
        try {
          const event = JSON.parse(jsonStr) as ZciStreamEvent;
          onEvent(event);
          if (event.stage === 'done' && event.session) {
            finalSession = event.session;
          }
          if (event.stage === 'error') {
            throw new Error(event.error || event.message);
          }
        } catch (err) {
          if (err instanceof Error && err.message && !(err instanceof SyntaxError)) {
            throw err;
          }
        }
      }
    }
    return finalSession;
  },

  getSessions(limit = 25) {
    return zciRequest<{ sessions: ZciSessionResult[] }>(`/api/zci/sessions?limit=${limit}`);
  },

  getSession(id: string) {
    return zciRequest<{ session: ZciSessionResult }>(`/api/zci/sessions/${encodeURIComponent(id)}`);
  },

  submitFeedback(sessionId: string, rating: 1 | -1, comment = '') {
    return zciRequest<{ ok: boolean; rating: 1 | -1; sessionId: string }>(
      `/api/zci/sessions/${encodeURIComponent(sessionId)}/feedback`,
      {
        method: 'POST',
        body: JSON.stringify({ rating, comment }),
      }
    );
  },

  getMetrics(taskType?: ZciTaskType) {
    const q = taskType ? `?taskType=${encodeURIComponent(taskType)}` : '';
    return zciRequest<{ taskType: string; metrics: ZciProviderPerformanceRow[] }>(
      `/api/zci/evolution/metrics${q}`
    );
  },

  getExperiments() {
    return zciRequest<{ experiments: ZciExperiment[] }>('/api/zci/evolution/experiments');
  },

  createExperiment(payload: {
    name: string;
    hypothesis: string;
    configBefore?: Record<string, unknown>;
    configAfter?: Record<string, unknown>;
    benchmarkBefore?: Record<string, unknown>;
    benchmarkAfter?: Record<string, unknown>;
  }) {
    return zciRequest<{ experiment: ZciExperiment }>('/api/zci/evolution/experiments', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  decideExperiment(id: string, decision: 'approved' | 'rejected') {
    return zciRequest<{ experiment: ZciExperiment }>(
      `/api/zci/evolution/experiments/${encodeURIComponent(id)}/decision`,
      {
        method: 'POST',
        body: JSON.stringify({ decision }),
      }
    );
  },
};
