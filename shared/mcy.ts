export type McyTaskTier = 'deep_reasoning' | 'coding' | 'multimodal' | 'fast' | 'general';

export type McyDiscoverySource = 'live_api' | 'catalog_fallback' | 'unconfigured';

export interface DiscoveredModelEntry {
  providerId: string;
  modelId: string;
  displayName: string;
  capabilityTier: McyTaskTier;
  supportsVision: boolean;
  supportsAudioVideo: boolean;
  supportsCoding: boolean;
  supportsReasoning: boolean;
  contextWindow: number | null;
  deprecated: boolean;
  available: boolean;
  unavailableReason: string | null;
  inputCostPer1mUsd: number | null;
  outputCostPer1mUsd: number | null;
  source: McyDiscoverySource;
  lastDiscoveredAt: string;
}

export interface ProviderDiscoverySummary {
  providerId: string;
  displayName: string;
  configured: boolean;
  enabled: boolean;
  healthy: boolean;
  discoverySupported: boolean;
  source: McyDiscoverySource;
  bestModels: Record<McyTaskTier, string | null>;
  models: DiscoveredModelEntry[];
  latencyMs: number | null;
  errorRate: number;
  requestCount: number;
  totalEstimatedCostUsd: number;
  error: string | null;
  lastDiscoveredAt: string;
}

export interface FullDiscoveryReport {
  generatedAt: string;
  algorithmName: string;
  providers: ProviderDiscoverySummary[];
  totalProviders: number;
  configuredProviders: number;
  liveDiscoveredProviders: number;
  totalModelsDiscovered: number;
}

export interface GeminiCerebralCollabResult {
  id: string;
  topic: string;
  taskTier: McyTaskTier;
  geminiModelUsed: string;
  geminiIsLiveApi: boolean;
  cerebralModelUsed: string;
  cerebralIsLiveApi: boolean;
  geminiFindings: string;
  cerebralFindings: string;
  synthesizedRecommendations: string[];
  honestyNotice: string | null;
  latencyMs: number;
  createdAt: string;
}
