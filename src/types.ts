import type { AgentDefinition, AgentWorkspace } from '../shared/orchestration';
import type { ResponseUIEnvelope } from '../shared/response-ui';

export type { AgentDefinition, AgentWorkspace };
export * from '../shared/response-ui';
export type UserRole = 'user' | 'admin';
export type PlanTier = 'free' | 'starter' | 'plus' | 'pro';
export type LanguageCode = 'en' | 'zu' | 'xh' | 'af' | 'st' | 'tn';
export type PresetId = 'zapp-fast' | 'zapp-reason' | 'zapp-research' | 'zapp-vision';
export type ProviderId =
  | 'gemini'
  | 'deepseek'
  | 'grok'
  | 'openrouter'
  | 'groq'
  | 'openai'
  | 'anthropic'
  | 'foundry'
  | 'qwen'
  | 'llama'
  | 'cloudflare'
  | 'cohere'
  | 'mistral';
export type SubscriptionStatus = 'active' | 'past_due' | 'cancelled' | 'expired';
export type WarningLevel = 'none' | 'notice_75' | 'warning_90' | 'exhausted_100';

export interface CreditSummary {
  planId: PlanTier;
  planName: string;
  subscriptionStatus: SubscriptionStatus;
  cancelAtPeriodEnd: boolean;
  monthlyAllocated: number;
  monthlyRemaining: number;
  monthlyUsed: number;
  topupRemaining: number;
  topupExpiresAt: string | null;
  totalRemaining: number;
  usagePercent: number;
  warningLevel: WarningLevel;
  resetAt: string;
  graceUntil: string | null;
}

export interface SafeUser {
  id: string;
  email: string;
  full_name: string;
  role: UserRole;
  plan_tier: PlanTier;
  preferred_language: LanguageCode;
  theme_preference: 'dark' | 'light';
  memory_enabled: boolean;
  status: 'active' | 'suspended';
  created_at: string;
  last_login_at: string | null;
  credits?: CreditSummary;
}

export interface SubscriptionPlanInfo {
  id: PlanTier;
  name: string;
  tagline: string;
  monthly_price_zar: number;
  monthly_credits: number;
  features: string[];
  allowed_presets: PresetId[];
  allow_vision: boolean;
  allow_heavy_docs: boolean;
  allow_complex_reasoning: boolean;
  is_recommended: boolean;
}

export interface TopupPackageInfo {
  id: string;
  name: string;
  description: string;
  price_zar: number;
  credits: number;
  expiry_days: number;
}

export interface UserLedgerEntry {
  id: string;
  transaction_type: string;
  bucket: string;
  amount: number;
  balance_before: number;
  balance_after: number;
  reason: string;
  status: string;
  created_at: string;
}

export interface UserPaymentRecord {
  id: string;
  kind: 'subscription' | 'renewal' | 'topup';
  target_id: string;
  gateway: string;
  gateway_reference: string | null;
  amount_zar: number;
  status: 'pending' | 'paid' | 'failed' | 'refunded' | 'cancelled';
  failure_reason: string | null;
  created_at: string;
}

export interface BillingOverviewResponse {
  summary: CreditSummary;
  plans: SubscriptionPlanInfo[];
  topups: TopupPackageInfo[];
  ledger: UserLedgerEntry[];
  payments: UserPaymentRecord[];
  gateway: {
    activeProvider: string;
    configured: boolean;
  };
}

export interface ModelPresetInfo {
  preset_id: PresetId;
  display_name: string;
  description: string;
  available: boolean;
  plan_allowed?: boolean;
  enable_search: boolean;
}

export interface ProjectItem {
  id: string;
  name: string;
  description: string;
  instructions: string;
  category: string;
  conversation_count?: number;
  document_count?: number;
  created_at: string;
  updated_at: string;
}

export * from '../shared/orchestration';
import type { OrchestrationMode, OrchestrationRunSnapshot } from '../shared/orchestration';

export type KnowledgeMode = 'live_data' | 'baseline_knowledge';

export interface ComplianceReminder {
  id: string;
  keywordGroup: string;
  title: string;
  statute: string;
  institutionName: string;
  actionSummary: string;
  disclaimer: string;
}

export interface ConversationItem {
  id: string;
  project_id: string | null;
  workspace_id?: string | null;
  orchestration_mode?: OrchestrationMode | null;
  title: string;
  preset: PresetId;
  tool_id: string | null;
  research_enabled?: number;
  is_pinned: number;
  is_archived: number;
  created_at: string;
  updated_at: string;
}

export interface Citation {
  title: string;
  url: string;
  sourceName?: string;
  accessedAt?: string;
  isOfficialSa?: boolean;
  snippet?: string;
  publishedAt?: string;
}

export interface AttachmentMeta {
  id: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  summary?: string;
  previewUrl?: string;
}

export interface PastedContentItem {
  id: string;
  title: string;
  content: string;
  charCount: number;
  wordCount: number;
  lineCount: number;
  createdAt: string;
}

export interface ChatMessage {
  id: string;
  conversation_id: string;
  role: 'user' | 'assistant';
  content: string;
  knowledge_mode?: KnowledgeMode;
  compliance_triggers?: ComplianceReminder[];
  citations?: Citation[];
  attachments?: AttachmentMeta[];
  pasted_contents?: PastedContentItem[];
  orchestration_run_id?: string | null;
  orchestration_run?: OrchestrationRunSnapshot | null;
  response_ui?: ResponseUIEnvelope | null;
  feedback?: number;
  latency_ms?: number;
  created_at: string;
}

export interface DocumentItem {
  id: string;
  project_id: string | null;
  conversation_id: string | null;
  filename: string;
  mime_type: string;
  size_bytes: number;
  summary: string;
  created_at: string;
}

export interface MemoryItem {
  id: string;
  category: string;
  content: string;
  mention_count?: number;
  confidence?: number;
  last_seen_at?: string | null;
  updated_at?: string | null;
  created_at: string;
}

export interface UserPersonaProfile {
  user_id: string;
  interaction_count: number;
  preferred_tone: 'balanced' | 'formal' | 'casual' | 'direct';
  preferred_detail: 'concise' | 'balanced' | 'detailed';
  preferred_format: 'structured' | 'bullet_points' | 'step_by_step' | 'code_first' | 'prose';
  expertise_level: 'general' | 'intermediate' | 'technical' | 'executive';
  avg_user_msg_chars: number;
  primary_topics: Array<{ topic: string; score: number }>;
  persona_notes: string;
  maturity_stage: 'initial' | 'adapting' | 'personalized';
  updated_at: string;
}

export interface ToolDefinition {
  id: string;
  name: string;
  category: string;
  description: string;
  recommendedPreset: PresetId;
  starterPrompt: string;
  suggestedInputs: string[];
  visualCapabilities?: string[];
}

export type TaskStatus = 'open' | 'in_progress' | 'done';

export interface ProjectTask {
  id: string;
  user_id: string;
  project_id: string | null;
  conversation_id: string | null;
  title: string;
  status: TaskStatus;
  owner_label: string | null;
  due_date: string | null;
  sort_order: number;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SessionHandoffSummary {
  title: string;
  generatedAt: string;
  generatedAtSa: string;
  completed: ProjectTask[];
  outstanding: ProjectTask[];
  nextSteps: string[];
  responsiblePeople: Array<{ owner: string; openCount: number; doneCount: number }>;
  markdownSummary: string;
}

export type ToolRiskLevel =
  | 'read_only'
  | 'low_risk_reversible'
  | 'data_mutation'
  | 'external_comms'
  | 'financial_sensitive'
  | 'destructive';

export type ToolCategory =
  | 'productivity'
  | 'development'
  | 'research'
  | 'compute'
  | 'data'
  | 'creative'
  | 'business'
  | 'knowledge'
  | 'workspace'
  | 'integrations';

export interface UnifiedToolInfo {
  id: string;
  name: string;
  version: string;
  provider: string;
  category: ToolCategory;
  riskLevel: ToolRiskLevel;
  description: string;
  authRequirement: 'none' | 'user_oauth' | 'user_api_key' | 'workspace_oauth' | 'server_env' | 'mcp_server';
  connectionProviderId?: string;
  requiredPermissions: string[];
  supportedAgentTypes: string[];
  timeoutMs: number;
  executionLimits: {
    maxCallsPerMin: number;
    maxTimeoutMs: number;
  };
  inputSchema: Record<string, string>;
  outputSchema?: Record<string, string>;
  requiredWorkspacePermission?: string;
  isEnabled: boolean;
  requiresApproval: boolean;
  allowedRoles: Array<'admin' | 'user'>;
  rateLimitPerMin: number;
  isMcp?: boolean;
  mcpServerId?: string;
  stats?: {
    callsCount: number;
    errorRate: number;
    avgLatencyMs: number;
  };
  updatedAt: string;
}

export interface ConnectorMarketplaceItem {
  id: string;
  name: string;
  category: string;
  description: string;
  authMode: 'built_in' | 'oauth2' | 'api_key' | 'workspace_oauth' | 'manual_approval' | 'mcp';
  status: 'connected' | 'requires_credentials' | 'requires_oauth' | 'manual_approval' | 'expired' | 'error';
  oauthConfigured?: boolean;
  accountLabel?: string;
  grantedScopes?: string[];
  requiredScopes?: string[];
  expiresAt?: string | null;
  lastTestedAt?: string | null;
  lastError?: string | null;
  requiredEnvVars: string[];
  credentialFields?: Array<{ key: string; label: string; placeholder: string; secret?: boolean }>;
  toolIds?: string[];
  setupNote: string;
}

export interface McpServerToolItem {
  id: string;
  serverId: string;
  toolName: string;
  registeredToolId: string;
  description: string;
  inputSchema: Record<string, string>;
  riskLevel: ToolRiskLevel;
  isApproved: boolean;
  isEnabled: boolean;
  allowedAgentIds: string[];
}

export interface McpServerItem {
  id: string;
  name: string;
  slug: string;
  description: string;
  endpointUrl: string;
  transport: 'http_jsonrpc' | 'sse_http';
  authType: 'none' | 'bearer' | 'api_key' | 'custom_header';
  authHeaderName: string;
  hasAuthSecret: boolean;
  maskedSecret: string;
  approvalStatus: 'pending' | 'approved' | 'rejected';
  isEnabled: boolean;
  allowedAgentIds: string[];
  rateLimitPerMin: number;
  timeoutMs: number;
  capabilities: Record<string, unknown>;
  lastDiscoveredAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  tools: McpServerToolItem[];
}

export interface AutomationWorkflowStep {
  id: string;
  toolId: string;
  label?: string;
  args: Record<string, unknown>;
}

export interface AutomationWorkflowItem {
  id: string;
  userId: string;
  name: string;
  description: string;
  triggerType: 'manual' | 'webhook' | 'schedule';
  triggerConfig: Record<string, unknown>;
  steps: AutomationWorkflowStep[];
  isEnabled: boolean;
  lastRunAt: string | null;
  lastStatus: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AutomationWorkflowRunItem {
  id: string;
  workflow_id: string;
  status: 'running' | 'completed' | 'pending_approval' | 'failed';
  duration_ms: number;
  error_message: string | null;
  started_at: string;
  completed_at: string | null;
  stepResults: Array<{
    stepId: string;
    toolId: string;
    status: string;
    summary: string;
    approvalId?: string;
    durationMs: number;
  }>;
}

export interface ToolExecutionLogItem {
  id: string;
  user_id: string;
  tool_id: string;
  risk_level: ToolRiskLevel;
  status: string;
  summary: string;
  error_message: string | null;
  duration_ms: number;
  created_at: string;
}

export interface ToolApprovalItem {
  id: string;
  user_id: string;
  conversation_id: string | null;
  run_id: string | null;
  agent_id: string | null;
  tool_id: string;
  args_json: string;
  args: Record<string, unknown>;
  risk_level: ToolRiskLevel;
  reason: string;
  status: 'pending' | 'approved' | 'denied' | 'expired';
  decision_note: string | null;
  decided_by: string | null;
  result_json: string | null;
  created_at: string;
  decided_at: string | null;
}

export interface ToolExecutionOutcome {
  toolId: string;
  riskLevel: ToolRiskLevel;
  status: 'executed' | 'pending_approval' | 'denied' | 'blocked' | 'failed' | 'requires_credentials';
  summary: string;
  data?: unknown;
  wrappedOutput?: string;
  approvalId?: string;
  error?: string;
  code?: string;
  durationMs: number;
}

export interface RoutingSimulationResult {
  winningCandidate: {
    providerId: string;
    modelId: string;
    score: number;
    reason: string;
    estimatedCostUsd: number;
  };
  classification: {
    taskType: string;
    complexity: string;
    sensitivity: string;
    requiresTools: boolean;
    requiresStructuredOutput: boolean;
  };
  candidatesEvaluated: Array<{
    providerId: string;
    modelId: string;
    score: number;
    reason: string;
    disqualified?: boolean;
    disqualificationReason?: string;
  }>;
}

export type ExportFormat = 'csv' | 'pdf' | 'json' | 'docx' | 'markdown' | 'txt';
export type ToolApprovalRecord = ToolApprovalItem;

export type MasterWorkspaceType =
  | 'business'
  | 'software_development'
  | 'research'
  | 'education'
  | 'content_creation'
  | 'personal_productivity'
  | 'finance_planning'
  | 'custom';

export type MasterWorkspaceStatus = 'active' | 'archived' | 'suspended';

export type WorkspaceTaskStatus =
  | 'draft'
  | 'queued'
  | 'planning'
  | 'running'
  | 'awaiting_approval'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type WorkspaceTaskPriority = 'low' | 'medium' | 'high' | 'urgent';

export interface WorkspaceTypeDefaultInfo {
  workspaceType: MasterWorkspaceType;
  label: string;
  summary: string;
  defaultObjective: string;
  workingStyle: string;
  agentPresetId: string;
  recommendedAgents: string[];
  recommendedTools: string[];
  defaultInstructions: string;
  defaultBudgetUsd: number;
}

export interface WorkspaceFeatureStatusInfo {
  enabled: boolean;
  killSwitchActive: boolean;
  rolloutStage: 'internal' | 'testing' | 'invite_beta' | 'percentage' | 'ga';
  rolloutPct: number;
  maxWorkspacesPerUser: number;
  maxBudgetUsd: number;
  reason?: string;
}

export interface MasterWorkspaceItem {
  id: string;
  userId: string;
  name: string;
  description: string;
  objective: string;
  workspaceType: MasterWorkspaceType;
  workingStyle: string;
  customInstructions: string;
  budgetLimitUsd: number;
  spentUsd: number;
  dailyLimitUsd: number;
  maxAutonomousSteps: number;
  retentionDays: number;
  status: MasterWorkspaceStatus;
  suspendedReason: string | null;
  agentPresetId: string;
  allowedAgentIds: string[];
  allowedToolIds: string[];
  preferredModels: Record<string, { providerId?: string; modelId?: string }>;
  approvalPolicy: {
    autoApproveReadOnly: boolean;
    requireApprovalForToolIds: string[];
    requireApprovalBeforeTeamPlan: boolean;
  };
  lastResumedAt: string | null;
  createdAt: string;
  updatedAt: string;
  stats?: {
    tasksTotal: number;
    tasksCompleted: number;
    tasksRunning: number;
    tasksAwaitingApproval: number;
    filesCount: number;
    artifactsCount: number;
    knowledgeCount: number;
  };
}

export interface MasterWorkspaceTaskItem {
  id: string;
  workspaceId: string;
  userId: string;
  parentTaskId: string | null;
  title: string;
  description: string;
  objective: string;
  status: WorkspaceTaskStatus;
  priority: WorkspaceTaskPriority;
  dueDate: string | null;
  assignedAgentId: string | null;
  assignedAgentName: string | null;
  selectedToolIds: string[];
  dependsOnTaskIds: string[];
  retryCount: number;
  maxRetries: number;
  timeoutMs: number;
  checkpoint: Record<string, unknown>;
  budgetCapUsd: number;
  estimatedCostUsd: number;
  actualCostUsd: number;
  promptTokens: number;
  completionTokens: number;
  outputSummary: string;
  errorMessage: string | null;
  cancelRequested: boolean;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceKnowledgeItem {
  id: string;
  workspaceId: string;
  userId: string;
  kind: 'instruction' | 'note' | 'decision' | 'summary' | 'task_result' | 'document_ref';
  title: string;
  content: string;
  sourceType: 'user_confirmed' | 'ai_suggested' | 'task_output';
  isConfirmed: boolean;
  sourceTaskId: string | null;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceFileItem {
  id: string;
  workspaceId: string;
  userId: string;
  documentId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  versionNumber: number;
  parentFileId: string | null;
  category: string;
  summary: string;
  createdAt: string;
}

export interface WorkspaceArtifactItem {
  id: string;
  workspaceId: string;
  userId: string;
  sourceTaskId: string | null;
  name: string;
  artifactType: string;
  mimeType: string;
  fileExt: string;
  storageRelPath: string;
  sizeBytes: number;
  versionNumber: number;
  summary: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface WorkspaceTeamConfigItem {
  id: string;
  workspaceId: string;
  userId: string;
  name: string;
  description: string;
  agentIds: string[];
  agentResponsibilities: Record<string, string>;
  preferredModels: Record<string, { providerId?: string; modelId?: string }>;
  allowedToolIds: string[];
  isReusableTemplate: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceActivityItem {
  id: string;
  workspaceId: string;
  userId: string;
  actorType: 'user' | 'agent' | 'system' | 'admin';
  actorId: string | null;
  eventType: string;
  title: string;
  summary: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface WorkspaceUsageSummaryData {
  workspaceId: string;
  budgetLimitUsd: number;
  spentUsd: number;
  remainingUsd: number;
  dailyLimitUsd: number;
  todaySpentUsd: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  estimatedEntriesCount: number;
  actualEntriesCount: number;
  pricingUnavailableEntriesCount: number;
  byModel: Array<{
    providerId: string;
    modelId: string;
    promptTokens: number;
    completionTokens: number;
    costUsd: number;
    calls: number;
    isEstimated: boolean;
  }>;
  recentEntries: Array<{
    id: string;
    taskId: string | null;
    agentId: string | null;
    providerId: string | null;
    modelId: string | null;
    toolId: string | null;
    promptTokens: number;
    completionTokens: number;
    costUsd: number;
    isEstimated: boolean;
    durationMs: number;
    createdAt: string;
  }>;
}

export interface WorkspaceDetailSnapshot {
  workspace: MasterWorkspaceItem;
  tasks: MasterWorkspaceTaskItem[];
  files: WorkspaceFileItem[];
  artifacts: WorkspaceArtifactItem[];
  knowledge: WorkspaceKnowledgeItem[];
  activity: WorkspaceActivityItem[];
  usage: WorkspaceUsageSummaryData;
  agentsAndIntegrations: {
    availableAgents: AgentDefinition[];
    agentPresets: AgentWorkspace[];
    teamConfigs: WorkspaceTeamConfigItem[];
    tools: Array<
      UnifiedToolInfo & {
        enabledInWorkspace: boolean;
        mandatoryHumanApproval: boolean;
        workspaceRequiresApproval: boolean;
      }
    >;
    connections: Array<
      ConnectorMarketplaceItem & {
        enabledInWorkspace: boolean;
      }
    >;
  };
  pendingApprovals: ToolApprovalItem[];
}

export interface AdminWorkspacesGovernanceOverview {
  config: WorkspaceFeatureStatusInfo;
  summary: {
    totalWorkspaces: number;
    activeWorkspaces: number;
    archivedWorkspaces: number;
    suspendedWorkspaces: number;
    totalSpentUsd: number;
  };
  queueHealth: {
    totalTasks: number;
    activeQueue: number;
    awaitingApproval: number;
    completedTasks: number;
    failedTasks: number;
  };
  directory: Array<{
    id: string;
    userId: string;
    ownerEmail: string;
    workspaceType: string;
    status: string;
    suspendedReason: string | null;
    budgetLimitUsd: number;
    spentUsd: number;
    tasksCount: number;
    createdAt: string;
    updatedAt: string;
  }>;
  recentFailedExecutions: Array<{
    id: string;
    task_id: string;
    workspace_id: string;
    attempt_number: number;
    provider_id: string | null;
    model_id: string | null;
    status: string;
    error_message: string | null;
    duration_ms: number;
    started_at: string;
    completed_at: string | null;
  }>;
}




