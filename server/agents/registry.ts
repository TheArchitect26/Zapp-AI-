import crypto from 'crypto';
import { db } from '../db.ts';
import type {
  AgentCapabilityTag,
  AgentDefinition,
  AgentWorkspace,
  OrchestrationMode,
  ReviewMode,
  WorkspaceLimits,
  WorkspaceToolPermission,
} from '../../shared/orchestration.ts';
import { ALL_WORKSPACE_TOOLS, DEFAULT_WORKSPACE_LIMITS } from '../../shared/orchestration.ts';

const VALID_MODES = new Set<OrchestrationMode>(['auto', 'single', 'parallel', 'sequential', 'consensus']);
const VALID_REVIEWS = new Set<ReviewMode>(['none', 'single', 'multiple', 'peer', 'hybrid']);
const VALID_TOOLS = new Set<string>(ALL_WORKSPACE_TOOLS.map((t) => t.id));
const VALID_CATEGORIES = new Set([
  'general',
  'engineering',
  'research',
  'business',
  'creative',
  'education',
  'custom',
]);
const VALID_PROVIDERS = new Set([
  'gemini',
  'deepseek',
  'grok',
  'openrouter',
  'groq',
  'openai',
  'anthropic',
  'foundry',
  'qwen',
  'llama',
  'cloudflare',
  'cohere',
  'mistral',
]);

interface RawAgentRow {
  id: string;
  user_id: string | null;
  slug: string;
  name: string;
  role: string;
  description: string;
  system_instructions: string;
  preferred_provider_id: string | null;
  preferred_model_id: string | null;
  fallback_provider_id: string | null;
  fallback_model_id: string | null;
  capabilities_json: string;
  tool_permissions_json: string;
  allowed_tool_ids_json?: string | null;
  expected_output_format: string;
  max_tokens: number;
  timeout_ms: number;
  max_retries: number;
  evaluation_criteria_json: string;
  is_system: number;
  is_enabled: number;
  created_at: string;
  updated_at: string;
}

interface RawWorkspaceRow {
  id: string;
  user_id: string | null;
  slug: string;
  name: string;
  description: string;
  category: string;
  active_agent_ids_json: string;
  default_mode: string;
  review_mode: string;
  preferred_provider_id: string | null;
  preferred_models_json: string;
  tool_permissions_json: string;
  limits_json: string;
  custom_instructions: string;
  is_system: number;
  is_default: number;
  created_at: string;
  updated_at: string;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function clampLimits(raw: Partial<WorkspaceLimits> | undefined): WorkspaceLimits {
  const maxAgentsRaw = Number(raw?.maxAgents);
  const maxConcurrentRaw = Number(raw?.maxConcurrentCalls);
  const maxBudgetRaw = Number(raw?.maxBudgetUsd);
  const maxReviewsRaw = Number(raw?.maxReviews);
  const maxDurationRaw = Number(raw?.maxDurationMs);

  const maxAgents = Number.isFinite(maxAgentsRaw) ? Math.max(1, Math.min(7, Math.round(maxAgentsRaw))) : DEFAULT_WORKSPACE_LIMITS.maxAgents;
  const maxConcurrentCalls = Number.isFinite(maxConcurrentRaw)
    ? Math.max(1, Math.min(maxAgents, Math.min(5, Math.round(maxConcurrentRaw))))
    : Math.min(maxAgents, DEFAULT_WORKSPACE_LIMITS.maxConcurrentCalls);
  const maxBudgetUsd = Number.isFinite(maxBudgetRaw) ? Math.max(0.01, Math.min(2.5, Number(maxBudgetRaw.toFixed(4)))) : DEFAULT_WORKSPACE_LIMITS.maxBudgetUsd;
  const maxReviews = Number.isFinite(maxReviewsRaw) ? Math.max(0, Math.min(3, Math.round(maxReviewsRaw))) : DEFAULT_WORKSPACE_LIMITS.maxReviews;
  const maxDurationMs = Number.isFinite(maxDurationRaw) ? Math.max(10000, Math.min(180000, Math.round(maxDurationRaw))) : DEFAULT_WORKSPACE_LIMITS.maxDurationMs;

  return {
    maxAgents,
    maxConcurrentCalls,
    maxBudgetUsd,
    maxReviews,
    maxDurationMs,
  };
}

function sanitizeToolPermissions(raw: unknown): WorkspaceToolPermission[] {
  if (!Array.isArray(raw)) {
    return ALL_WORKSPACE_TOOLS.map((t) => t.id);
  }
  return Array.from(new Set(raw.map((v) => String(v).trim()).filter((v) => VALID_TOOLS.has(v)))) as WorkspaceToolPermission[];
}

function mapAgentRow(row: RawAgentRow): AgentDefinition {
  return {
    id: row.id,
    userId: row.user_id,
    slug: row.slug,
    name: row.name,
    role: row.role,
    description: row.description,
    systemInstructions: row.system_instructions,
    preferredProviderId: row.preferred_provider_id,
    preferredModelId: row.preferred_model_id,
    fallbackProviderId: row.fallback_provider_id,
    fallbackModelId: row.fallback_model_id,
    capabilities: safeJsonParse<AgentCapabilityTag[]>(row.capabilities_json, []),
    toolPermissions: sanitizeToolPermissions(safeJsonParse<string[]>(row.tool_permissions_json, [])),
    allowedToolIds: Array.from(
      new Set(safeJsonParse<string[]>(row.allowed_tool_ids_json, []).map((v) => String(v).trim()).filter(Boolean))
    ),
    expectedOutputFormat: row.expected_output_format || 'structured_markdown',
    maxTokens: Math.max(300, Math.min(8000, Number(row.max_tokens || 1800))),
    timeoutMs: Math.max(5000, Math.min(120000, Number(row.timeout_ms || 30000))),
    maxRetries: Math.max(0, Math.min(3, Number(row.max_retries ?? 1))),
    evaluationCriteria: safeJsonParse<string[]>(row.evaluation_criteria_json, []),
    isSystem: Boolean(row.is_system),
    isEnabled: Boolean(row.is_enabled),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapWorkspaceRow(row: RawWorkspaceRow): AgentWorkspace {
  const rawMode = String(row.default_mode || 'auto') as OrchestrationMode;
  const rawReview = String(row.review_mode || 'single') as ReviewMode;
  const rawCategory = String(row.category || 'general');
  return {
    id: row.id,
    userId: row.user_id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    category: (VALID_CATEGORIES.has(rawCategory) ? rawCategory : 'custom') as AgentWorkspace['category'],
    activeAgentIds: safeJsonParse<string[]>(row.active_agent_ids_json, ['agent-architect', 'agent-researcher']),
    defaultMode: VALID_MODES.has(rawMode) ? rawMode : 'auto',
    reviewMode: VALID_REVIEWS.has(rawReview) ? rawReview : 'single',
    preferredProviderId: row.preferred_provider_id,
    preferredModels: safeJsonParse<Record<string, { providerId: string; modelId?: string }>>(row.preferred_models_json, {}),
    toolPermissions: sanitizeToolPermissions(safeJsonParse<string[]>(row.tool_permissions_json, [])),
    limits: clampLimits(safeJsonParse<Partial<WorkspaceLimits>>(row.limits_json, {})),
    customInstructions: row.custom_instructions || '',
    isSystem: Boolean(row.is_system),
    isDefault: Boolean(row.is_default),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listAgentsForUser(userId: string, includeDisabled = false): AgentDefinition[] {
  const sql = includeDisabled
    ? `SELECT * FROM agent_definitions WHERE (user_id IS NULL OR user_id = ?) ORDER BY is_system DESC, created_at ASC`
    : `SELECT * FROM agent_definitions WHERE (user_id IS NULL OR user_id = ?) AND is_enabled = 1 ORDER BY is_system DESC, created_at ASC`;
  const rows = db.prepare(sql).all(userId) as RawAgentRow[];
  return rows.map(mapAgentRow);
}

export function getAgentByIdForUser(userId: string, agentId: string): AgentDefinition | null {
  const row = db
    .prepare(`SELECT * FROM agent_definitions WHERE id = ? AND (user_id IS NULL OR user_id = ?)`)
    .get(agentId, userId) as RawAgentRow | undefined;
  return row ? mapAgentRow(row) : null;
}

export function createCustomAgent(
  userId: string,
  input: {
    name: string;
    role: string;
    description?: string;
    systemInstructions: string;
    preferredProviderId?: string | null;
    preferredModelId?: string | null;
    capabilities?: AgentCapabilityTag[];
    toolPermissions?: WorkspaceToolPermission[];
    allowedToolIds?: string[];
    maxTokens?: number;
    timeoutMs?: number;
    maxRetries?: number;
    evaluationCriteria?: string[];
  }
): AgentDefinition {
  const name = String(input.name || '').trim().slice(0, 64);
  const role = String(input.role || '').trim().slice(0, 80);
  const systemInstructions = String(input.systemInstructions || '').trim().slice(0, 3000);
  if (name.length < 2 || role.length < 2) {
    throw new Error('Agent name and role must each be at least 2 characters.');
  }
  const id = `agent-custom-${crypto.randomUUID().slice(0, 12)}`;
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48) || id;
  const preferredProviderId =
    input.preferredProviderId && VALID_PROVIDERS.has(input.preferredProviderId)
      ? input.preferredProviderId
      : null;
  const preferredModelId = input.preferredModelId ? String(input.preferredModelId).trim().slice(0, 100) || null : null;
  const now = new Date().toISOString();
  const allowedToolIds = Array.isArray(input.allowedToolIds)
    ? Array.from(new Set(input.allowedToolIds.map((v) => String(v).trim()).filter(Boolean))).slice(0, 80)
    : [];

  db.prepare(`
    INSERT INTO agent_definitions (
      id, user_id, slug, name, role, description, system_instructions,
      preferred_provider_id, preferred_model_id, fallback_provider_id, fallback_model_id,
      capabilities_json, tool_permissions_json, allowed_tool_ids_json, expected_output_format,
      max_tokens, timeout_ms, max_retries, evaluation_criteria_json,
      is_system, is_enabled, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'gemini', 'gemini-4-hydrogen', ?, ?, ?, 'structured_markdown', ?, ?, ?, ?, 0, 1, ?, ?)
  `).run(
    id,
    userId,
    slug,
    name,
    role,
    String(input.description || '').trim().slice(0, 300),
    systemInstructions || `Act as ${name} (${role}).`,
    preferredProviderId,
    preferredModelId,
    JSON.stringify(Array.isArray(input.capabilities) && input.capabilities.length > 0 ? input.capabilities.slice(0, 6) : ['planning']),
    JSON.stringify(sanitizeToolPermissions(input.toolPermissions)),
    JSON.stringify(allowedToolIds),
    Math.max(400, Math.min(4000, Number(input.maxTokens || 1800))),
    Math.max(5000, Math.min(90000, Number(input.timeoutMs || 30000))),
    Math.max(0, Math.min(2, Number(input.maxRetries ?? 1))),
    JSON.stringify(
      Array.isArray(input.evaluationCriteria) && input.evaluationCriteria.length > 0
        ? input.evaluationCriteria.slice(0, 6)
        : ['Accuracy', 'Clarity', 'Adherence to requirements']
    ),
    now,
    now
  );

  return getAgentByIdForUser(userId, id)!;
}

export function updateCustomAgent(
  userId: string,
  agentId: string,
  patch: Partial<{
    name: string;
    role: string;
    description: string;
    systemInstructions: string;
    preferredProviderId: string | null;
    preferredModelId: string | null;
    toolPermissions: WorkspaceToolPermission[];
    allowedToolIds: string[];
    maxTokens: number;
    timeoutMs: number;
    maxRetries: number;
    isEnabled: boolean;
  }>,
  isAdmin = false
): AgentDefinition {
  const existingRow = db.prepare(`SELECT * FROM agent_definitions WHERE id = ?`).get(agentId) as RawAgentRow | undefined;
  if (!existingRow) {
    throw new Error('Agent not found.');
  }
  if (existingRow.is_system && !isAdmin) {
    throw new Error('Built-in system agents can only be modified by administrators.');
  }
  if (!existingRow.is_system && existingRow.user_id !== userId) {
    throw new Error('Agent not found or access denied.');
  }

  const name = patch.name !== undefined ? String(patch.name).trim().slice(0, 64) || existingRow.name : existingRow.name;
  const role = patch.role !== undefined ? String(patch.role).trim().slice(0, 80) || existingRow.role : existingRow.role;
  const description = patch.description !== undefined ? String(patch.description).trim().slice(0, 300) : existingRow.description;
  const systemInstructions =
    patch.systemInstructions !== undefined
      ? String(patch.systemInstructions).trim().slice(0, 3000)
      : existingRow.system_instructions;
  const preferredProviderId =
    patch.preferredProviderId !== undefined
      ? patch.preferredProviderId && VALID_PROVIDERS.has(patch.preferredProviderId)
        ? patch.preferredProviderId
        : null
      : existingRow.preferred_provider_id;
  const preferredModelId =
    patch.preferredModelId !== undefined
      ? patch.preferredModelId
        ? String(patch.preferredModelId).trim().slice(0, 100) || null
        : null
      : existingRow.preferred_model_id;
  const toolPermissionsJson =
    patch.toolPermissions !== undefined
      ? JSON.stringify(sanitizeToolPermissions(patch.toolPermissions))
      : existingRow.tool_permissions_json;
  const allowedToolIdsJson =
    patch.allowedToolIds !== undefined
      ? JSON.stringify(
          Array.from(
            new Set(
              (Array.isArray(patch.allowedToolIds) ? patch.allowedToolIds : [])
                .map((v) => String(v).trim())
                .filter(Boolean)
            )
          ).slice(0, 80)
        )
      : existingRow.allowed_tool_ids_json || '[]';
  const maxTokens =
    patch.maxTokens !== undefined ? Math.max(400, Math.min(4000, Number(patch.maxTokens))) : existingRow.max_tokens;
  const timeoutMs =
    patch.timeoutMs !== undefined ? Math.max(5000, Math.min(90000, Number(patch.timeoutMs))) : existingRow.timeout_ms;
  const maxRetries =
    patch.maxRetries !== undefined ? Math.max(0, Math.min(2, Number(patch.maxRetries))) : existingRow.max_retries;
  const isEnabled = patch.isEnabled !== undefined ? (patch.isEnabled ? 1 : 0) : existingRow.is_enabled;

  db.prepare(`
    UPDATE agent_definitions
    SET name = ?, role = ?, description = ?, system_instructions = ?,
        preferred_provider_id = ?, preferred_model_id = ?, tool_permissions_json = ?, allowed_tool_ids_json = ?,
        max_tokens = ?, timeout_ms = ?, max_retries = ?, is_enabled = ?, updated_at = ?
    WHERE id = ?
  `).run(
    name,
    role,
    description,
    systemInstructions,
    preferredProviderId,
    preferredModelId,
    toolPermissionsJson,
    allowedToolIdsJson,
    maxTokens,
    timeoutMs,
    maxRetries,
    isEnabled,
    new Date().toISOString(),
    agentId
  );

  return mapAgentRow(db.prepare(`SELECT * FROM agent_definitions WHERE id = ?`).get(agentId) as RawAgentRow);
}

export function listWorkspacesForUser(userId: string): AgentWorkspace[] {
  const rows = db
    .prepare(`SELECT * FROM agent_workspaces WHERE (user_id IS NULL OR user_id = ?) ORDER BY is_system DESC, is_default DESC, created_at ASC`)
    .all(userId) as RawWorkspaceRow[];
  return rows.map(mapWorkspaceRow);
}

export function getWorkspaceByIdForUser(userId: string, workspaceId: string | null | undefined): AgentWorkspace {
  if (workspaceId) {
    const row = db
      .prepare(`SELECT * FROM agent_workspaces WHERE id = ? AND (user_id IS NULL OR user_id = ?)`)
      .get(workspaceId, userId) as RawWorkspaceRow | undefined;
    if (row) return mapWorkspaceRow(row);
  }
  const fallbackRow = db
    .prepare(`SELECT * FROM agent_workspaces WHERE id = 'ws-general-intelligence' OR is_default = 1 ORDER BY is_default DESC LIMIT 1`)
    .get() as RawWorkspaceRow | undefined;
  if (!fallbackRow) {
    throw new Error('Default agent workspace is not initialized.');
  }
  return mapWorkspaceRow(fallbackRow);
}

export function resolveActiveWorkspaceAgents(userId: string, workspace: AgentWorkspace): AgentDefinition[] {
  const allAgents = listAgentsForUser(userId, false);
  const byId = new Map(allAgents.map((a) => [a.id, a]));
  const selected = workspace.activeAgentIds.map((id) => byId.get(id)).filter((a): a is AgentDefinition => Boolean(a));
  if (selected.length > 0) return selected;
  return allAgents.slice(0, 3);
}

function validateActiveAgentIdsForUser(userId: string, agentIds: unknown): string[] {
  if (!Array.isArray(agentIds)) {
    return ['agent-architect', 'agent-researcher', 'agent-auditor'];
  }
  const available = new Set(listAgentsForUser(userId, false).map((a) => a.id));
  const filtered = Array.from(new Set(agentIds.map((id) => String(id).trim()).filter((id) => available.has(id))));
  if (filtered.length === 0) {
    throw new Error('Workspace must include at least one enabled agent.');
  }
  return filtered.slice(0, 7);
}

function sanitizePreferredModels(raw: unknown): Record<string, { providerId: string; modelId?: string }> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, { providerId: string; modelId?: string }> = {};
  for (const [agentId, val] of Object.entries(raw)) {
    if (!val || typeof val !== 'object') continue;
    const obj = val as { providerId?: unknown; modelId?: unknown };
    const prov = String(obj.providerId || '').trim().toLowerCase();
    if (!VALID_PROVIDERS.has(prov)) continue;
    const mod = obj.modelId ? String(obj.modelId).trim().slice(0, 100) : undefined;
    result[agentId] = mod ? { providerId: prov, modelId: mod } : { providerId: prov };
  }
  return result;
}

export function createWorkspaceForUser(
  userId: string,
  input: {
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
  }
): AgentWorkspace {
  const name = String(input.name || '').trim().slice(0, 80);
  if (name.length < 2) {
    throw new Error('Workspace name must be at least 2 characters.');
  }
  const id = `ws-custom-${crypto.randomUUID().slice(0, 12)}`;
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48) || id;

  const activeAgentIds = validateActiveAgentIdsForUser(userId, input.activeAgentIds);
  const defaultMode: OrchestrationMode = input.defaultMode && VALID_MODES.has(input.defaultMode) ? input.defaultMode : 'auto';
  const reviewMode: ReviewMode = input.reviewMode && VALID_REVIEWS.has(input.reviewMode) ? input.reviewMode : 'single';
  const category = input.category && VALID_CATEGORIES.has(input.category) ? input.category : 'custom';
  const preferredProviderId =
    input.preferredProviderId && VALID_PROVIDERS.has(input.preferredProviderId)
      ? input.preferredProviderId
      : null;
  const preferredModels = sanitizePreferredModels(input.preferredModels);
  const toolPermissions = sanitizeToolPermissions(input.toolPermissions);
  const limits = clampLimits(input.limits);
  const customInstructions = String(input.customInstructions || '').trim().slice(0, 3000);
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO agent_workspaces (
      id, user_id, slug, name, description, category,
      active_agent_ids_json, default_mode, review_mode,
      preferred_provider_id, preferred_models_json, tool_permissions_json,
      limits_json, custom_instructions, is_system, is_default, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)
  `).run(
    id,
    userId,
    slug,
    name,
    String(input.description || '').trim().slice(0, 300),
    category,
    JSON.stringify(activeAgentIds),
    defaultMode,
    reviewMode,
    preferredProviderId,
    JSON.stringify(preferredModels),
    JSON.stringify(toolPermissions),
    JSON.stringify(limits),
    customInstructions,
    now,
    now
  );

  return getWorkspaceByIdForUser(userId, id);
}

export function duplicateWorkspaceForUser(
  userId: string,
  sourceWorkspaceId: string,
  newName?: string
): AgentWorkspace {
  const sourceRow = db
    .prepare(`SELECT * FROM agent_workspaces WHERE id = ? AND (user_id IS NULL OR user_id = ?)`)
    .get(sourceWorkspaceId, userId) as RawWorkspaceRow | undefined;
  if (!sourceRow) {
    throw new Error('Source workspace not found.');
  }
  const source = mapWorkspaceRow(sourceRow);
  return createWorkspaceForUser(userId, {
    name: (newName || `${source.name} (Custom)`).slice(0, 80),
    description: source.description,
    category: 'custom',
    activeAgentIds: source.activeAgentIds,
    defaultMode: source.defaultMode,
    reviewMode: source.reviewMode,
    preferredProviderId: source.preferredProviderId,
    preferredModels: source.preferredModels,
    toolPermissions: source.toolPermissions,
    limits: source.limits,
    customInstructions: source.customInstructions,
  });
}

export function updateWorkspaceForUser(
  userId: string,
  workspaceId: string,
  patch: Partial<{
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
  }>,
  isAdmin = false
): AgentWorkspace {
  const existingRow = db.prepare(`SELECT * FROM agent_workspaces WHERE id = ?`).get(workspaceId) as RawWorkspaceRow | undefined;
  if (!existingRow) {
    throw new Error('Workspace not found.');
  }
  if (existingRow.is_system && !isAdmin) {
    throw new Error('Preset workspaces cannot be overwritten directly. Duplicate it to create a custom workspace.');
  }
  if (!existingRow.is_system && existingRow.user_id !== userId) {
    throw new Error('Workspace not found or access denied.');
  }

  const existing = mapWorkspaceRow(existingRow);
  const name = patch.name !== undefined ? String(patch.name).trim().slice(0, 80) || existing.name : existing.name;
  const description = patch.description !== undefined ? String(patch.description).trim().slice(0, 300) : existing.description;
  const activeAgentIds =
    patch.activeAgentIds !== undefined
      ? validateActiveAgentIdsForUser(userId, patch.activeAgentIds)
      : existing.activeAgentIds;
  const defaultMode =
    patch.defaultMode !== undefined && VALID_MODES.has(patch.defaultMode)
      ? patch.defaultMode
      : existing.defaultMode;
  const reviewMode =
    patch.reviewMode !== undefined && VALID_REVIEWS.has(patch.reviewMode)
      ? patch.reviewMode
      : existing.reviewMode;
  const preferredProviderId =
    patch.preferredProviderId !== undefined
      ? patch.preferredProviderId && VALID_PROVIDERS.has(patch.preferredProviderId)
        ? patch.preferredProviderId
        : null
      : existing.preferredProviderId;
  const preferredModels =
    patch.preferredModels !== undefined
      ? sanitizePreferredModels(patch.preferredModels)
      : existing.preferredModels;
  const toolPermissions =
    patch.toolPermissions !== undefined
      ? sanitizeToolPermissions(patch.toolPermissions)
      : existing.toolPermissions;
  const limits =
    patch.limits !== undefined
      ? clampLimits({ ...existing.limits, ...patch.limits })
      : existing.limits;
  const customInstructions =
    patch.customInstructions !== undefined
      ? String(patch.customInstructions).trim().slice(0, 3000)
      : existing.customInstructions;

  db.prepare(`
    UPDATE agent_workspaces
    SET name = ?, description = ?, active_agent_ids_json = ?, default_mode = ?, review_mode = ?,
        preferred_provider_id = ?, preferred_models_json = ?, tool_permissions_json = ?,
        limits_json = ?, custom_instructions = ?, updated_at = ?
    WHERE id = ?
  `).run(
    name,
    description,
    JSON.stringify(activeAgentIds),
    defaultMode,
    reviewMode,
    preferredProviderId,
    JSON.stringify(preferredModels),
    JSON.stringify(toolPermissions),
    JSON.stringify(limits),
    customInstructions,
    new Date().toISOString(),
    workspaceId
  );

  return getWorkspaceByIdForUser(userId, workspaceId);
}

export function deleteWorkspaceForUser(userId: string, workspaceId: string): boolean {
  const row = db
    .prepare(`SELECT id, user_id, is_system FROM agent_workspaces WHERE id = ?`)
    .get(workspaceId) as { id: string; user_id: string | null; is_system: number } | undefined;
  if (!row) return false;
  if (row.is_system) {
    throw new Error('Built-in preset workspaces cannot be deleted.');
  }
  if (row.user_id !== userId) {
    throw new Error('Workspace not found or access denied.');
  }
  const result = db.prepare(`DELETE FROM agent_workspaces WHERE id = ? AND user_id = ?`).run(workspaceId, userId);
  if (result.changes > 0) {
    db.prepare(`UPDATE conversations SET workspace_id = 'ws-general-intelligence' WHERE user_id = ? AND workspace_id = ?`).run(
      userId,
      workspaceId
    );
  }
  return result.changes > 0;
}
