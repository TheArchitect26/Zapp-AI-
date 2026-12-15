import type { WorkspaceToolPermission } from '../../shared/orchestration.ts';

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

export type ToolAuthRequirement =
  | 'none'
  | 'user_oauth'
  | 'user_api_key'
  | 'workspace_oauth'
  | 'server_env'
  | 'mcp_server';

export interface ToolExecutionContext {
  userId: string;
  userRole: 'admin' | 'user';
  conversationId?: string | null;
  runId?: string | null;
  agentId?: string | null;
  workspaceId?: string | null;
  workspaceTaskId?: string | null;
  workspaceToolPermissions?: WorkspaceToolPermission[];
  approvalId?: string;
  googleWorkspaceToken?: string;
  skipConnectionCheck?: boolean;
  signal?: AbortSignal;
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

export interface ToolPolicyRecord {
  tool_id: string;
  is_enabled: number;
  requires_approval: number;
  allowed_roles_json: string;
  rate_limit_per_min: number;
  version?: string;
  timeout_ms?: number;
  updated_by?: string | null;
  updated_at: string;
}

export interface ToolApprovalRecord {
  id: string;
  user_id: string;
  conversation_id: string | null;
  run_id: string | null;
  agent_id: string | null;
  workspace_id?: string | null;
  workspace_task_id?: string | null;
  action_hash?: string | null;
  tool_id: string;
  args_json: string;
  risk_level: ToolRiskLevel;
  reason: string;
  status: 'pending' | 'approved' | 'denied' | 'expired';
  decision_note: string | null;
  decided_by: string | null;
  result_json: string | null;
  created_at: string;
  decided_at: string | null;
  consumed_at?: string | null;
}

export interface ToolDefinitionSpec {
  id: string;
  name: string;
  version: string;
  provider: string;
  category: ToolCategory;
  riskLevel: ToolRiskLevel;
  description: string;
  authRequirement: ToolAuthRequirement;
  connectionProviderId?: string;
  requiredPermissions?: string[];
  supportedAgentTypes?: string[];
  defaultRequiresApproval: boolean;
  defaultRateLimitPerMin: number;
  timeoutMs: number;
  executionLimits?: {
    maxCallsPerMin: number;
    maxPayloadBytes?: number;
    maxTimeoutMs: number;
  };
  requiredWorkspacePermission?: WorkspaceToolPermission;
  untrustedOutput?: boolean;
  inputSchema: Record<string, string>;
  outputSchema?: Record<string, string>;
  isMcp?: boolean;
  mcpServerId?: string;
  validateArgs: (args: Record<string, unknown>) => { ok: boolean; error?: string };
  isApprovalRequiredForArgs?: (args: Record<string, unknown>) => boolean;
  execute: (
    ctx: ToolExecutionContext,
    args: Record<string, unknown>
  ) => Promise<{
    status?: 'executed' | 'requires_credentials' | 'failed';
    summary: string;
    data?: unknown;
    rawExternalText?: string;
    code?: string;
    error?: string;
  }>;
}

export interface UnifiedToolInfo {
  id: string;
  name: string;
  version: string;
  provider: string;
  category: ToolCategory;
  riskLevel: ToolRiskLevel;
  description: string;
  authRequirement: ToolAuthRequirement;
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
