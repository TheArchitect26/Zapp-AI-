import type { Citation, KnowledgeMode, PresetId, ProviderConfig, ProviderId } from '../types.ts';
export type { ProviderConfig, ProviderId };

export interface ChatTurnInput {
  role: 'user' | 'assistant';
  content: string;
}

export interface AttachedDocumentRow {
  id: string;
  user_id: string;
  filename: string;
  mime_type: string;
  extracted_text: string;
  storage_path: string | null;
}

export type TaskCategory =
  | 'conversational'
  | 'coding'
  | 'reasoning'
  | 'research'
  | 'vision'
  | 'document_analysis';

export type ComplexityTier = 'low' | 'medium' | 'high';
export type SpeedTier = 'fast' | 'balanced' | 'deliberate';
export type CostTier = 'economy' | 'standard' | 'premium';
export type CircuitState = 'closed' | 'open' | 'half_open';

export interface RequestClassification {
  taskType: TaskCategory;
  complexity: ComplexityTier;
  latencySensitivity: 'low' | 'normal' | 'relaxed';
  requiresVision: boolean;
  requiresBinaryDocuments: boolean;
  requiresTextDocuments: boolean;
  requiresWebSearch: boolean;
  estimatedInputTokens: number;
  expectedOutputTokens: number;
  signals: string[];
}

export interface ModelCapabilityRecord {
  id: string;
  provider_id: ProviderId;
  model_id: string;
  display_name: string;
  capabilities_json: string;
  context_window: number;
  supports_vision: number;
  supports_documents: number;
  supports_streaming: number;
  supports_search: number;
  coding_score: number;
  reasoning_score: number;
  speed_tier: SpeedTier;
  cost_tier: CostTier;
  input_cost_per_1m_usd: number;
  output_cost_per_1m_usd: number;
  is_enabled: number;
  updated_at: string;
}

export interface ModelCapabilityInfo extends Omit<ModelCapabilityRecord, 'capabilities_json'> {
  capabilities: string[];
  provider_enabled: boolean;
  provider_configured: boolean;
  circuit_state: CircuitState;
  available: boolean;
}

export interface ProviderHealthSnapshot {
  provider_id: ProviderId;
  display_name: string;
  configured: boolean;
  enabled: boolean;
  state: CircuitState;
  consecutive_failures: number;
  total_requests: number;
  total_failures: number;
  avg_latency_ms: number;
  last_success_at: string | null;
  last_failure_at: string | null;
  last_error: string | null;
  cooldown_until: string | null;
}

export interface NormalizedChatRequest {
  provider: ProviderConfig;
  model: string;
  thinkingLevel: string;
  enableSearch: boolean;
  systemInstruction: string;
  history: ChatTurnInput[];
  userMessage: string;
  userId: string;
  attachments: AttachedDocumentRow[];
  signal?: AbortSignal;
  timeoutMs?: number;
}

export type ModalityType = 'text' | 'image' | 'pdf' | 'audio' | 'search' | 'streaming';

export interface ProviderGenerateResult {
  fullText: string;
  citations: Citation[];
  searchExecuted?: boolean;
  promptTokens: number;
  completionTokens: number;
  latencyMs?: number;
  providerId?: ProviderId;
  model?: string;
}

export interface ProviderStreamResult {
  fullText: string;
  citations: Citation[];
  searchExecuted?: boolean;
  promptTokens: number;
  completionTokens: number;
}

export interface ProviderHealthCheckResult {
  providerId: ProviderId;
  configured: boolean;
  enabled: boolean;
  reachable: boolean;
  circuitState: CircuitState;
  latencyMs?: number;
  detail?: string;
}

export interface AIProviderAdapter {
  readonly id: ProviderId;
  readonly supportsStreaming: boolean;
  checkAvailability: (provider: ProviderConfig) => boolean;
  supportsModality: (modality: ModalityType, modelId?: string) => boolean;
  healthCheck: (provider: ProviderConfig) => Promise<ProviderHealthCheckResult>;
  generate: (request: NormalizedChatRequest) => Promise<ProviderGenerateResult>;
  generateStream: (
    request: NormalizedChatRequest,
    onChunk: (text: string) => void
  ) => Promise<ProviderStreamResult>;
  streamChat: (
    request: NormalizedChatRequest,
    onChunk: (text: string) => void
  ) => Promise<ProviderStreamResult>;
}

export interface RoutingCandidate {
  capability: ModelCapabilityInfo;
  provider: ProviderConfig;
  score: number;
  estimatedCostUsd: number;
  isFreeEligible: boolean;
  reason: string;
}

export interface StreamCallbacks {
  onMeta: (meta: {
    preset: string;
    saDomains: string[];
    searchActive: boolean;
    knowledgeMode?: KnowledgeMode;
    provider?: string;
    model?: string;
  }) => void;
  onChunk: (text: string) => void;
  onDone: (result: {
    fullText: string;
    citations: Citation[];
    searchExecuted: boolean;
    knowledgeMode: KnowledgeMode;
    provider: ProviderId;
    model: string;
    promptTokens: number;
    completionTokens: number;
    latencyMs: number;
    costUsd?: number;
    costSource?: 'reported' | 'estimated';
  }) => void;
}

export class ProviderNotConfiguredError extends Error {
  providerId: string;
  envVarName: string;
  constructor(providerId: string, envVarName: string, message: string) {
    super(message);
    this.name = 'ProviderNotConfiguredError';
    this.providerId = providerId;
    this.envVarName = envVarName;
  }
}

export class ProviderRateLimitError extends Error {
  providerId: string;
  statusCode: number;
  isHardQuota: boolean;
  constructor(providerId: string, message: string, statusCode = 429, isHardQuota = false) {
    super(message);
    this.name = 'ProviderRateLimitError';
    this.providerId = providerId;
    this.statusCode = statusCode;
    this.isHardQuota = isHardQuota;
  }
}

export class ProviderUnavailableError extends Error {
  providerId: string;
  statusCode?: number;
  constructor(providerId: string, message: string, statusCode?: number) {
    super(message);
    this.name = 'ProviderUnavailableError';
    this.providerId = providerId;
    this.statusCode = statusCode;
  }
}
