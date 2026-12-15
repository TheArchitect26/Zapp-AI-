export type OrchestrationMode = 'auto' | 'single' | 'parallel' | 'sequential' | 'consensus';
export type ExecutionStrategy = Exclude<OrchestrationMode, 'auto'>;
export type ReviewMode = 'none' | 'single' | 'multiple' | 'peer' | 'hybrid';

export type OrchestrationRunStatus =
  | 'queued'
  | 'planning'
  | 'running'
  | 'reviewing'
  | 'synthesizing'
  | 'completed'
  | 'partial'
  | 'failed'
  | 'cancelled';

export type AgentExecutionStatus =
  | 'queued'
  | 'running'
  | 'retrying'
  | 'completed'
  | 'failed'
  | 'skipped'
  | 'cancelled';

export type AgentCapabilityTag =
  | 'architecture'
  | 'planning'
  | 'research'
  | 'coding'
  | 'debugging'
  | 'business'
  | 'creative'
  | 'data_analysis'
  | 'math'
  | 'qa_audit'
  | 'education'
  | 'writing';

export type WorkspaceToolPermission =
  | 'web_research'
  | 'project_documents'
  | 'project_tracker'
  | 'memory_read'
  | 'sa_compliance'
  | 'visual_blocks';

export interface AgentDefinition {
  id: string;
  userId: string | null;
  slug: string;
  name: string;
  role: string;
  description: string;
  systemInstructions: string;
  preferredProviderId: string | null;
  preferredModelId: string | null;
  fallbackProviderId: string | null;
  fallbackModelId: string | null;
  capabilities: AgentCapabilityTag[];
  toolPermissions: WorkspaceToolPermission[];
  allowedToolIds?: string[];
  expectedOutputFormat: string;
  maxTokens: number;
  timeoutMs: number;
  maxRetries: number;
  evaluationCriteria: string[];
  isSystem: boolean;
  isEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceLimits {
  maxAgents: number;
  maxConcurrentCalls: number;
  maxBudgetUsd: number;
  maxReviews: number;
  maxDurationMs: number;
}

export interface AgentWorkspace {
  id: string;
  userId: string | null;
  slug: string;
  name: string;
  description: string;
  category:
    | 'general'
    | 'engineering'
    | 'research'
    | 'business'
    | 'creative'
    | 'education'
    | 'custom';
  activeAgentIds: string[];
  defaultMode: OrchestrationMode;
  reviewMode: ReviewMode;
  preferredProviderId: string | null;
  preferredModels: Record<string, { providerId: string; modelId?: string }>;
  toolPermissions: WorkspaceToolPermission[];
  limits: WorkspaceLimits;
  customInstructions: string;
  isSystem: boolean;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PlannedToolCall {
  toolId: string;
  args: Record<string, unknown>;
  reason?: string;
}

export interface PlannedSubtask {
  id: string;
  title: string;
  description: string;
  agentId: string;
  agentName: string;
  agentRole: string;
  dependsOn: string[];
  priority: number;
  canRunInParallel: boolean;
  requiredTools: WorkspaceToolPermission[];
  plannedToolCalls?: PlannedToolCall[];
  successCriteria: string;
}

export interface ExecutionPlan {
  strategy: Exclude<OrchestrationMode, 'auto'>;
  rationale: string;
  complexity: 'low' | 'medium' | 'high';
  requiresReview: boolean;
  subtasks: PlannedSubtask[];
  estimatedCostUsd: number;
}

export interface AgentExecutionRecord {
  id: string;
  runId: string;
  subtaskId: string;
  agentId: string;
  agentName: string;
  agentRole: string;
  taskTitle: string;
  dependsOn: string[];
  providerId: string | null;
  modelId: string | null;
  status: AgentExecutionStatus;
  attemptCount: number;
  promptTokens: number;
  completionTokens: number;
  reportedCostUsd: number | null;
  estimatedCostUsd: number;
  durationMs: number;
  summary: string;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
}

export interface JudgeCriterionScore {
  criterion: string;
  score: number;
  note: string;
}

export interface JudgeReport {
  id: string;
  round: number;
  reviewMode: ReviewMode;
  reviewerLabel: string;
  providerId: string | null;
  modelId: string | null;
  verdict: 'pass' | 'revise' | 'fail';
  overallScore: number;
  criteria: JudgeCriterionScore[];
  issues: string[];
  revisionTargets: Array<{
    agentId: string;
    instruction: string;
  }>;
  summary: string;
  conflictsDetected?: string[];
  evidenceGaps?: string[];
  agreementIsInsufficient?: boolean;
  durationMs: number;
  createdAt: string;
}

export interface RunUsageSummary {
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalReportedCostUsd: number;
  totalEstimatedCostUsd: number;
  effectiveCostUsd: number;
  totalDurationMs: number;
  agentCallsCompleted: number;
  agentCallsFailed: number;
  reviewCount: number;
  budgetCapUsd: number;
  budgetReached: boolean;
}

export interface OrchestrationStepItem {
  id: string;
  label: string;
  status: 'pending' | 'in_progress' | 'done' | 'failed' | 'skipped';
  detail?: string;
  durationMs?: number;
}

export interface OrchestrationRunSnapshot {
  runId: string;
  conversationId: string;
  workspaceId: string;
  workspaceName: string;
  requestedMode: OrchestrationMode;
  effectiveMode: Exclude<OrchestrationMode, 'auto'>;
  reviewMode: ReviewMode;
  status: OrchestrationRunStatus;
  plan: ExecutionPlan | null;
  steps: OrchestrationStepItem[];
  agents: AgentExecutionRecord[];
  reviews: JudgeReport[];
  usage: RunUsageSummary;
  routingTraces?: Array<{
    stage?: string;
    agentId?: string;
    modelId: string;
    providerId: string;
    selectionReason?: string;
    rationale?: string;
    estimatedCostUsd?: number;
    actualCostUsd?: number;
    costUsd?: number;
    latencyMs?: number;
    wasFallback?: boolean;
  }>;
  toolsUsed?: Array<{
    toolId: string;
    toolName?: string;
    status?: string;
    summary: string;
    timestamp?: string;
  }>;
  errorMessage?: string | null;
  startedAt: string;
  completedAt?: string | null;
}

export type OrchestrationSseEventName =
  | 'task_created'
  | 'task_started'
  | 'planning_started'
  | 'plan_completed'
  | 'agent_assigned'
  | 'agent_started'
  | 'agent_progress'
  | 'agent_retrying'
  | 'agent_completed'
  | 'agent_failed'
  | 'review_started'
  | 'review_completed'
  | 'synthesis_started'
  | 'response_chunk'
  | 'task_completed'
  | 'task_cancelled';

export const DEFAULT_WORKSPACE_LIMITS: WorkspaceLimits = {
  maxAgents: 4,
  maxConcurrentCalls: 3,
  maxBudgetUsd: 0.25,
  maxReviews: 2,
  maxDurationMs: 75000,
};

export const ALL_WORKSPACE_TOOLS: Array<{ id: WorkspaceToolPermission; label: string; description: string }> = [
  { id: 'web_research', label: 'Web Research', description: 'Live web search & verified citations' },
  { id: 'project_documents', label: 'Project Documents', description: 'Uploaded PDFs, DOCX, images & project files' },
  { id: 'project_tracker', label: 'Task Tracker', description: 'Project checklist & handoff action tracking' },
  { id: 'memory_read', label: 'Adaptive Memory', description: 'User preferences & cross-conversation context' },
  { id: 'sa_compliance', label: 'SA Intelligence', description: 'South African tax, CIPC, labour & statutory guidance' },
  { id: 'visual_blocks', label: 'Visual Blocks', description: 'Charts, KPI strips, roadmaps & flashcards' },
];
