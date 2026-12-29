import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db, getSetting, withSqliteBusyRetry, workspaceArtifactsRootDir } from '../db.ts';
import {
  deleteStoredDocumentFile,
  processAndStoreDocument,
  readStoredDocumentBuffer,
  searchDocumentChunksForUser,
} from '../documents.ts';
import { generateExportArtifact } from '../export.ts';
import {
  assertTenantUserId,
  confineUserFilePath,
} from '../security/tenant-db.ts';
import {
  getAllActiveToolSpecs,
  listToolPoliciesAndSpecs,
} from '../tools/registry.ts';
import { isMandatoryApprovalRisk } from '../tools/risk-policy.ts';
import { redactSecretsInText } from '../tools/security.ts';
import { listUserMarketplaceConnections } from './connections.ts';
import { recordAuditLog } from './audit-service.ts';
import { recordSecurityEvent } from './security-events.ts';
import { listAgentsForUser, listWorkspacesForUser } from '../agents/registry.ts';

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

export type KnowledgeKind =
  | 'instruction'
  | 'note'
  | 'decision'
  | 'summary'
  | 'task_result'
  | 'document_ref';

export type KnowledgeSourceType = 'user_confirmed' | 'ai_suggested' | 'task_output';

export type WorkspacesRolloutStage =
  | 'internal'
  | 'testing'
  | 'invite_beta'
  | 'percentage'
  | 'ga';

export interface WorkspaceFeatureStatus {
  enabled: boolean;
  killSwitchActive: boolean;
  rolloutStage: WorkspacesRolloutStage;
  rolloutPct: number;
  maxWorkspacesPerUser: number;
  maxBudgetUsd: number;
  reason?: string;
}

export interface WorkspaceApprovalPolicy {
  autoApproveReadOnly: boolean;
  requireApprovalForToolIds: string[];
  requireApprovalBeforeTeamPlan: boolean;
}

export interface MasterWorkspaceRecord {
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
  approvalPolicy: WorkspaceApprovalPolicy;
  lastResumedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceKnowledgeRecord {
  id: string;
  workspaceId: string;
  userId: string;
  kind: KnowledgeKind;
  title: string;
  content: string;
  sourceType: KnowledgeSourceType;
  isConfirmed: boolean;
  sourceTaskId: string | null;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceFileRecord {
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

export interface WorkspaceArtifactRecord {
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

export interface WorkspaceTeamConfigRecord {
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

export interface WorkspaceActivityRecord {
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

export interface WorkspaceUsageSummary {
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

export interface WorkspaceTypeDefault {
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

export const WORKSPACE_TYPE_DEFAULTS: Record<MasterWorkspaceType, WorkspaceTypeDefault> = {
  business: {
    workspaceType: 'business',
    label: 'Business Operations & Strategy',
    summary: 'Market strategy, vendor comparison, tenders, proposals, and client operations.',
    defaultObjective: 'Execute structured business analysis, vendor evaluations, and actionable operational deliverables.',
    workingStyle: 'executive_concise',
    agentPresetId: 'ws-business-strategy',
    recommendedAgents: ['agent-analyst', 'agent-researcher', 'agent-writer', 'agent-auditor'],
    recommendedTools: ['web_search', 'fetch_webpage', 'document_search', 'project_tracker', 'csv_analyzer', 'financial_calculator'],
    defaultInstructions: 'Use South African business context (ZAR, CIPC, SARS, POPIA) when relevant and produce decision-ready briefs.',
    defaultBudgetUsd: 2.5,
  },
  software_development: {
    workspaceType: 'software_development',
    label: 'Software Development',
    summary: 'Architecture design, code review, CI/CD checks, debugging, and technical documentation.',
    defaultObjective: 'Design, implement, review, and validate reliable software deliverables with clear engineering trade-offs.',
    workingStyle: 'technical_rigorous',
    agentPresetId: 'ws-coding-engineering',
    recommendedAgents: ['agent-architect', 'agent-coder', 'agent-auditor', 'agent-researcher'],
    recommendedTools: ['web_search', 'document_search', 'github_repo', 'github_issues', 'github_prs', 'code_review', 'python_eval', 'js_sandbox'],
    defaultInstructions: 'Prioritize security, modular boundaries, testable APIs, and explicit assumptions.',
    defaultBudgetUsd: 3.0,
  },
  research: {
    workspaceType: 'research',
    label: 'Research & Intelligence',
    summary: 'Competitive benchmarks, evidence synthesis, market scans, and cited briefing reports.',
    defaultObjective: 'Investigate primary and secondary sources, verify facts, and compile citation-backed reports.',
    workingStyle: 'evidence_first',
    agentPresetId: 'ws-deep-research',
    recommendedAgents: ['agent-researcher', 'agent-analyst', 'agent-auditor', 'agent-writer'],
    recommendedTools: ['web_search', 'fetch_webpage', 'document_search', 'browser_navigate', 'browser_extract', 'chart_spec'],
    defaultInstructions: 'Separate verified evidence from estimates, include source attributions, and flag contradictions.',
    defaultBudgetUsd: 2.5,
  },
  education: {
    workspaceType: 'education',
    label: 'Education & Study Hub',
    summary: 'Curriculum outlines, exam prep guides, structured notes, and concept mastery plans.',
    defaultObjective: 'Break complex topics into structured study modules, exercises, and clear explanations.',
    workingStyle: 'structured_pedagogical',
    agentPresetId: 'ws-learning-study',
    recommendedAgents: ['agent-researcher', 'agent-writer', 'agent-auditor'],
    recommendedTools: ['web_search', 'document_search', 'project_tracker', 'python_eval'],
    defaultInstructions: 'Explain concepts step by step, check comprehension, and keep study schedules realistic.',
    defaultBudgetUsd: 1.5,
  },
  content_creation: {
    workspaceType: 'content_creation',
    label: 'Content & Creative Studio',
    summary: 'Campaign plans, editorial calendars, copywriting, presentations, and brand messaging.',
    defaultObjective: 'Produce consistent, audience-tailored written and visual content assets from a persistent brand brief.',
    workingStyle: 'editorial_brand',
    agentPresetId: 'ws-creative-writing',
    recommendedAgents: ['agent-writer', 'agent-researcher', 'agent-auditor'],
    recommendedTools: ['web_search', 'document_search', 'project_tracker'],
    defaultInstructions: 'Follow confirmed brand voice guidelines and clearly flag unverified statistics.',
    defaultBudgetUsd: 2.0,
  },
  personal_productivity: {
    workspaceType: 'personal_productivity',
    label: 'Personal Productivity',
    summary: 'Goal execution, life admin checklists, email/calendar coordination, and weekly reviews.',
    defaultObjective: 'Turn priorities into clear milestones, schedules, and completed action items with minimal friction.',
    workingStyle: 'action_oriented',
    agentPresetId: 'ws-general-intelligence',
    recommendedAgents: ['agent-writer', 'agent-analyst', 'agent-researcher'],
    recommendedTools: ['document_search', 'project_tracker', 'gmail_messages', 'google_calendar', 'google_drive'],
    defaultInstructions: 'Keep recommendations practical, respect calendar constraints, and require approval before external dispatches.',
    defaultBudgetUsd: 1.25,
  },
  finance_planning: {
    workspaceType: 'finance_planning',
    label: 'Finance & Budgeting',
    summary: 'Cash-flow projections, unit economics, cost modeling, and variance reporting.',
    defaultObjective: 'Build auditable financial projections and cost comparisons with explicit assumptions.',
    workingStyle: 'quantitative_auditable',
    agentPresetId: 'ws-business-strategy',
    recommendedAgents: ['agent-analyst', 'agent-auditor', 'agent-writer'],
    recommendedTools: ['csv_analyzer', 'financial_calculator', 'document_search', 'chart_spec', 'python_eval'],
    defaultInstructions: 'Show formulas/assumptions, distinguish forecasts from historicals, and display ZAR or USD clearly.',
    defaultBudgetUsd: 2.0,
  },
  custom: {
    workspaceType: 'custom',
    label: 'Custom Workspace',
    summary: 'Tailored agent mix, tools, and rules configured from scratch.',
    defaultObjective: 'Execute custom project workflows using your chosen agents, knowledge base, and connected integrations.',
    workingStyle: 'balanced',
    agentPresetId: 'ws-general-intelligence',
    recommendedAgents: ['agent-researcher', 'agent-analyst', 'agent-writer', 'agent-auditor'],
    recommendedTools: ['web_search', 'fetch_webpage', 'document_search', 'project_tracker'],
    defaultInstructions: '',
    defaultBudgetUsd: 2.0,
  },
};

const VALID_WORKSPACE_TYPES = new Set<MasterWorkspaceType>(
  Object.keys(WORKSPACE_TYPE_DEFAULTS) as MasterWorkspaceType[]
);

const VALID_KNOWLEDGE_KINDS = new Set<KnowledgeKind>([
  'instruction',
  'note',
  'decision',
  'summary',
  'task_result',
  'document_ref',
]);

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function normalizeWorkspaceType(raw?: string | null): MasterWorkspaceType {
  const val = String(raw || '').trim().toLowerCase() as MasterWorkspaceType;
  return VALID_WORKSPACE_TYPES.has(val) ? val : 'custom';
}

function defaultApprovalPolicy(): WorkspaceApprovalPolicy {
  return {
    autoApproveReadOnly: true,
    requireApprovalForToolIds: [],
    requireApprovalBeforeTeamPlan: false,
  };
}

function deterministicRolloutBucket(userId: string): number {
  const digest = crypto.createHash('sha256').update(`ws-rollout:${userId}`).digest();
  return digest[0] % 100;
}

export function getWorkspaceFeatureConfig(): {
  enabled: boolean;
  killSwitchActive: boolean;
  rolloutStage: WorkspacesRolloutStage;
  rolloutPct: number;
  maxWorkspacesPerUser: number;
  maxBudgetUsd: number;
} {
  const enabled = getSetting('feature_workspaces', 'true') !== 'false';
  const killSwitchActive = getSetting('workspaces_kill_switch', 'false') === 'true';
  const rawStage = getSetting('workspaces_rollout_stage', 'ga') as WorkspacesRolloutStage;
  const rolloutStage: WorkspacesRolloutStage = ['internal', 'testing', 'invite_beta', 'percentage', 'ga'].includes(rawStage)
    ? rawStage
    : 'ga';
  const rawPct = getSetting('workspaces_rollout_pct', '100');
  const rolloutPct = Math.max(0, Math.min(100, rawPct !== undefined && rawPct !== '' && !isNaN(Number(rawPct)) ? Number(rawPct) : 100));
  const rawMaxWs = getSetting('workspaces_max_per_user', '25');
  const maxWorkspacesPerUser = Math.max(1, Math.min(200, rawMaxWs !== undefined && rawMaxWs !== '' && !isNaN(Number(rawMaxWs)) ? Number(rawMaxWs) : 25));
  const rawMaxBudget = getSetting('workspaces_max_budget_usd', '25.00');
  const maxBudgetUsd = Math.max(0.25, Math.min(100, rawMaxBudget !== undefined && rawMaxBudget !== '' && !isNaN(Number(rawMaxBudget)) ? Number(rawMaxBudget) : 25));

  return {
    enabled,
    killSwitchActive,
    rolloutStage,
    rolloutPct,
    maxWorkspacesPerUser,
    maxBudgetUsd,
  };
}

export function getWorkspacesStatusForUser(
  userId: string,
  userRole: 'admin' | 'user' = 'user'
): WorkspaceFeatureStatus {
  const cfg = getWorkspaceFeatureConfig();

  if (cfg.killSwitchActive) {
    return {
      ...cfg,
      enabled: false,
      reason: 'Workspaces execution is temporarily paused by administrator kill switch.',
    };
  }
  if (!cfg.enabled) {
    return {
      ...cfg,
      enabled: false,
      reason: 'Zapp AI Workspaces feature flag is currently disabled.',
    };
  }

  if (userRole === 'admin' || cfg.rolloutStage === 'ga') {
    return { ...cfg, enabled: true };
  }

  if (cfg.rolloutStage === 'internal') {
    return {
      ...cfg,
      enabled: false,
      reason: 'Workspaces is currently in internal admin rollout.',
    };
  }

  if (cfg.rolloutStage === 'testing' || cfg.rolloutStage === 'invite_beta') {
    const userRow = db
      .prepare(`SELECT beta_access, email FROM users WHERE id = ?`)
      .get(userId) as { beta_access?: number; email?: string } | undefined;
    const hasBeta = Boolean(userRow?.beta_access);
    if (!hasBeta) {
      return {
        ...cfg,
        enabled: false,
        reason: 'Workspaces is currently limited to invite-beta participants.',
      };
    }
    return { ...cfg, enabled: true };
  }

  if (cfg.rolloutStage === 'percentage') {
    const bucket = deterministicRolloutBucket(userId);
    if (bucket >= cfg.rolloutPct) {
      return {
        ...cfg,
        enabled: false,
        reason: `Workspaces progressive rollout is at ${cfg.rolloutPct}% capacity.`,
      };
    }
  }

  return { ...cfg, enabled: true };
}

export function assertWorkspacesEnabledForUser(userId: string, userRole: 'admin' | 'user' = 'user'): void {
  const status = getWorkspacesStatusForUser(userId, userRole);
  if (!status.enabled) {
    throw new Error(status.reason || 'Workspaces is unavailable.');
  }
}

interface RawMasterWorkspaceRow {
  id: string;
  user_id: string;
  name: string;
  description: string;
  objective: string;
  workspace_type: MasterWorkspaceType;
  working_style: string;
  custom_instructions: string;
  budget_limit_usd: number;
  spent_usd: number;
  daily_limit_usd: number;
  max_autonomous_steps: number;
  retention_days: number;
  status: MasterWorkspaceStatus;
  suspended_reason: string | null;
  agent_preset_id: string;
  allowed_agent_ids_json: string;
  allowed_tool_ids_json: string;
  preferred_models_json: string;
  approval_policy_json: string;
  last_resumed_at: string | null;
  created_at: string;
  updated_at: string;
}

function mapWorkspaceRow(row: RawMasterWorkspaceRow): MasterWorkspaceRecord {
  const parsedPolicy = safeJsonParse<Partial<WorkspaceApprovalPolicy>>(row.approval_policy_json, {});
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    description: row.description || '',
    objective: row.objective || '',
    workspaceType: normalizeWorkspaceType(row.workspace_type),
    workingStyle: row.working_style || 'balanced',
    customInstructions: row.custom_instructions || '',
    budgetLimitUsd: Number(row.budget_limit_usd || 0),
    spentUsd: Number(row.spent_usd || 0),
    dailyLimitUsd: Number(row.daily_limit_usd || 0),
    maxAutonomousSteps: Number(row.max_autonomous_steps || 5),
    retentionDays: Number(row.retention_days || 90),
    status: row.status,
    suspendedReason: row.suspended_reason || null,
    agentPresetId: row.agent_preset_id || 'ws-general-intelligence',
    allowedAgentIds: safeJsonParse<string[]>(row.allowed_agent_ids_json, []),
    allowedToolIds: safeJsonParse<string[]>(row.allowed_tool_ids_json, []),
    preferredModels: safeJsonParse<Record<string, { providerId?: string; modelId?: string }>>(row.preferred_models_json, {}),
    approvalPolicy: {
      autoApproveReadOnly: parsedPolicy.autoApproveReadOnly !== false,
      requireApprovalForToolIds: Array.isArray(parsedPolicy.requireApprovalForToolIds)
        ? parsedPolicy.requireApprovalForToolIds.map(String)
        : [],
      requireApprovalBeforeTeamPlan: Boolean(parsedPolicy.requireApprovalBeforeTeamPlan),
    },
    lastResumedAt: row.last_resumed_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function assertMasterWorkspaceOwnership(
  userId: string,
  workspaceId: string,
  options: { allowArchived?: boolean; allowSuspended?: boolean } = {}
): MasterWorkspaceRecord {
  const uid = assertTenantUserId(userId);
  const cleanId = String(workspaceId || '').trim();
  if (!cleanId) {
    throw new Error('Workspace ID is required.');
  }
  const row = db
    .prepare(`SELECT * FROM master_workspaces WHERE id = ? AND user_id = ?`)
    .get(cleanId, uid) as RawMasterWorkspaceRow | undefined;
  if (!row) {
    throw new Error('Workspace not found or access denied.');
  }
  const mapped = mapWorkspaceRow(row);
  if (!options.allowArchived && mapped.status === 'archived') {
    throw new Error('Workspace is archived. Restore it before modifying or running tasks.');
  }
  if (!options.allowSuspended && mapped.status === 'suspended') {
    throw new Error(
      mapped.suspendedReason
        ? `Workspace is suspended by administrator: ${mapped.suspendedReason}`
        : 'Workspace is suspended by administrator.'
    );
  }
  return mapped;
}

export function recordWorkspaceActivity(params: {
  workspaceId: string;
  userId: string;
  actorType?: 'user' | 'agent' | 'system' | 'admin';
  actorId?: string | null;
  eventType: string;
  title: string;
  summary?: string;
  metadata?: Record<string, unknown>;
}): WorkspaceActivityRecord {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const safeTitle = redactSecretsInText(String(params.title || '')).slice(0, 180);
  const safeSummary = redactSecretsInText(String(params.summary || '')).slice(0, 500);
  const safeMetaJson = redactSecretsInText(JSON.stringify(params.metadata || {})).slice(0, 2000);

  db.prepare(`
    INSERT INTO workspace_activity (
      id, workspace_id, user_id, actor_type, actor_id, event_type, title, summary, metadata_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    params.workspaceId,
    params.userId,
    params.actorType || 'system',
    params.actorId || null,
    String(params.eventType || 'event').slice(0, 80),
    safeTitle,
    safeSummary,
    safeMetaJson,
    now
  );

  return {
    id,
    workspaceId: params.workspaceId,
    userId: params.userId,
    actorType: params.actorType || 'system',
    actorId: params.actorId || null,
    eventType: String(params.eventType || 'event').slice(0, 80),
    title: safeTitle,
    summary: safeSummary,
    metadata: safeJsonParse<Record<string, unknown>>(safeMetaJson, {}),
    createdAt: now,
  };
}

export function listWorkspaceActivity(
  userId: string,
  workspaceId: string,
  limit = 60
): WorkspaceActivityRecord[] {
  assertMasterWorkspaceOwnership(userId, workspaceId, { allowArchived: true, allowSuspended: true });
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 60));
  const rows = db
    .prepare(
      `SELECT * FROM workspace_activity
       WHERE workspace_id = ? AND user_id = ?
       ORDER BY created_at DESC LIMIT ?`
    )
    .all(workspaceId, userId, safeLimit) as Array<{
    id: string;
    workspace_id: string;
    user_id: string;
    actor_type: 'user' | 'agent' | 'system' | 'admin';
    actor_id: string | null;
    event_type: string;
    title: string;
    summary: string;
    metadata_json: string;
    created_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    workspaceId: r.workspace_id,
    userId: r.user_id,
    actorType: r.actor_type,
    actorId: r.actor_id,
    eventType: r.event_type,
    title: r.title,
    summary: r.summary,
    metadata: safeJsonParse<Record<string, unknown>>(r.metadata_json, {}),
    createdAt: r.created_at,
  }));
}

export function listMasterWorkspaces(
  userId: string,
  filters: {
    status?: 'active' | 'archived' | 'suspended' | 'all';
    workspaceType?: string;
    search?: string;
  } = {}
): Array<
  MasterWorkspaceRecord & {
    stats: {
      tasksTotal: number;
      tasksCompleted: number;
      tasksRunning: number;
      tasksAwaitingApproval: number;
      filesCount: number;
      artifactsCount: number;
      knowledgeCount: number;
    };
  }
> {
  const uid = assertTenantUserId(userId);
  const where = ['user_id = ?'];
  const params: Array<string | number> = [uid];

  if (filters.status && filters.status !== 'all') {
    where.push('status = ?');
    params.push(filters.status);
  }
  if (filters.workspaceType && filters.workspaceType !== 'all') {
    where.push('workspace_type = ?');
    params.push(normalizeWorkspaceType(filters.workspaceType));
  }
  if (filters.search && filters.search.trim()) {
    const q = `%${filters.search.trim()}%`;
    where.push('(name LIKE ? OR description LIKE ? OR objective LIKE ?)');
    params.push(q, q, q);
  }

  const rows = db
    .prepare(
      `SELECT * FROM master_workspaces
       WHERE ${where.join(' AND ')}
       ORDER BY COALESCE(last_resumed_at, updated_at) DESC`
    )
    .all(...params) as RawMasterWorkspaceRow[];

  const taskStatsStmt = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed,
      SUM(CASE WHEN status IN ('queued', 'planning', 'running') THEN 1 ELSE 0 END) AS running,
      SUM(CASE WHEN status = 'awaiting_approval' THEN 1 ELSE 0 END) AS awaiting
    FROM workspace_tasks
    WHERE workspace_id = ? AND user_id = ?
  `);
  const countFilesStmt = db.prepare(`SELECT COUNT(*) AS c FROM workspace_files WHERE workspace_id = ? AND user_id = ?`);
  const countArtifactsStmt = db.prepare(`SELECT COUNT(*) AS c FROM workspace_artifacts WHERE workspace_id = ? AND user_id = ?`);
  const countKnowledgeStmt = db.prepare(`SELECT COUNT(*) AS c FROM workspace_knowledge WHERE workspace_id = ? AND user_id = ?`);

  return rows.map((row) => {
    const mapped = mapWorkspaceRow(row);
    const ts = taskStatsStmt.get(row.id, uid) as {
      total: number;
      completed: number | null;
      running: number | null;
      awaiting: number | null;
    };
    const fc = countFilesStmt.get(row.id, uid) as { c: number };
    const ac = countArtifactsStmt.get(row.id, uid) as { c: number };
    const kc = countKnowledgeStmt.get(row.id, uid) as { c: number };

    return {
      ...mapped,
      stats: {
        tasksTotal: Number(ts?.total || 0),
        tasksCompleted: Number(ts?.completed || 0),
        tasksRunning: Number(ts?.running || 0),
        tasksAwaitingApproval: Number(ts?.awaiting || 0),
        filesCount: Number(fc?.c || 0),
        artifactsCount: Number(ac?.c || 0),
        knowledgeCount: Number(kc?.c || 0),
      },
    };
  });
}

export function createMasterWorkspace(
  userId: string,
  userRole: 'admin' | 'user',
  input: {
    name: string;
    description?: string;
    objective?: string;
    workspaceType?: MasterWorkspaceType | string;
    workingStyle?: string;
    customInstructions?: string;
    budgetLimitUsd?: number;
    dailyLimitUsd?: number;
    maxAutonomousSteps?: number;
    retentionDays?: number;
    agentPresetId?: string;
    allowedAgentIds?: string[];
    allowedToolIds?: string[];
    preferredModels?: Record<string, { providerId?: string; modelId?: string }>;
    approvalPolicy?: Partial<WorkspaceApprovalPolicy>;
  }
): MasterWorkspaceRecord {
  const uid = assertTenantUserId(userId);
  assertWorkspacesEnabledForUser(uid, userRole);

  const cfg = getWorkspaceFeatureConfig();
  const countRow = db
    .prepare(`SELECT COUNT(*) AS c FROM master_workspaces WHERE user_id = ? AND status != 'archived'`)
    .get(uid) as { c: number };
  if (Number(countRow.c || 0) >= cfg.maxWorkspacesPerUser) {
    throw new Error(
      `Workspace limit reached (${cfg.maxWorkspacesPerUser} active workspaces). Archive an unused workspace first.`
    );
  }

  const name = String(input.name || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (name.length < 2) {
    throw new Error('Workspace name must be at least 2 characters.');
  }

  const workspaceType = normalizeWorkspaceType(input.workspaceType);
  const typeDefault = WORKSPACE_TYPE_DEFAULTS[workspaceType];
  const validToolIds = new Set(getAllActiveToolSpecs().map((t) => t.id));
  const validAgentIds = new Set(listAgentsForUser(uid).map((a) => a.id));

  const allowedAgentIds = Array.isArray(input.allowedAgentIds) && input.allowedAgentIds.length > 0
    ? Array.from(new Set(input.allowedAgentIds.map(String).filter((id) => validAgentIds.has(id))))
    : typeDefault.recommendedAgents.filter((id) => validAgentIds.has(id));

  const allowedToolIds = Array.isArray(input.allowedToolIds) && input.allowedToolIds.length > 0
    ? Array.from(new Set(input.allowedToolIds.map(String).filter((id) => validToolIds.has(id))))
    : typeDefault.recommendedTools.filter((id) => validToolIds.has(id));

  const budgetLimitUsd = Math.max(
    0.1,
    Math.min(
      cfg.maxBudgetUsd,
      Number.isFinite(Number(input.budgetLimitUsd)) ? Number(input.budgetLimitUsd) : typeDefault.defaultBudgetUsd
    )
  );
  const dailyLimitUsd = Math.max(
    0.05,
    Math.min(
      budgetLimitUsd,
      Number.isFinite(Number(input.dailyLimitUsd)) ? Number(input.dailyLimitUsd) : Math.min(budgetLimitUsd, 1.0)
    )
  );
  const maxAutonomousSteps = Math.max(
    1,
    Math.min(12, Math.round(Number(input.maxAutonomousSteps) || 5))
  );
  const retentionDays = Math.max(
    7,
    Math.min(365, Math.round(Number(input.retentionDays) || 90))
  );

  const policy: WorkspaceApprovalPolicy = {
    ...defaultApprovalPolicy(),
    ...(input.approvalPolicy || {}),
    requireApprovalForToolIds: Array.isArray(input.approvalPolicy?.requireApprovalForToolIds)
      ? input.approvalPolicy!.requireApprovalForToolIds.map(String).filter((id) => validToolIds.has(id))
      : [],
  };

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const objective = String(input.objective ?? typeDefault.defaultObjective).trim().slice(0, 2000);
  const description = String(input.description ?? typeDefault.summary).trim().slice(0, 1500);
  const customInstructions = String(input.customInstructions ?? typeDefault.defaultInstructions).trim().slice(0, 4000);

  db.prepare(`
    INSERT INTO master_workspaces (
      id, user_id, name, description, objective, workspace_type, working_style, custom_instructions,
      budget_limit_usd, spent_usd, daily_limit_usd, max_autonomous_steps, retention_days, status,
      agent_preset_id, allowed_agent_ids_json, allowed_tool_ids_json, preferred_models_json,
      approval_policy_json, last_resumed_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    uid,
    name,
    description,
    objective,
    workspaceType,
    String(input.workingStyle || typeDefault.workingStyle).slice(0, 60),
    customInstructions,
    Number(budgetLimitUsd.toFixed(4)),
    Number(dailyLimitUsd.toFixed(4)),
    maxAutonomousSteps,
    retentionDays,
    String(input.agentPresetId || typeDefault.agentPresetId).slice(0, 80),
    JSON.stringify(allowedAgentIds),
    JSON.stringify(allowedToolIds),
    JSON.stringify(input.preferredModels || {}),
    JSON.stringify(policy),
    now,
    now,
    now
  );

  if (customInstructions) {
    db.prepare(`
      INSERT INTO workspace_knowledge (
        id, workspace_id, user_id, kind, title, content, source_type, is_confirmed, tags_json, created_at, updated_at
      ) VALUES (?, ?, ?, 'instruction', ?, ?, 'user_confirmed', 1, ?, ?, ?)
    `).run(
      crypto.randomUUID(),
      id,
      uid,
      'Workspace Charter & Rules',
      customInstructions,
      JSON.stringify([workspaceType, 'charter']),
      now,
      now
    );
  }

  recordWorkspaceActivity({
    workspaceId: id,
    userId: uid,
    actorType: 'user',
    actorId: uid,
    eventType: 'workspace_created',
    title: `Created workspace "${name}"`,
    summary: `Type: ${typeDefault.label} · Budget cap: $${budgetLimitUsd.toFixed(2)}`,
    metadata: { workspaceType, budgetLimitUsd },
  });

  return assertMasterWorkspaceOwnership(uid, id);
}

export function updateMasterWorkspace(
  userId: string,
  workspaceId: string,
  patch: {
    name?: string;
    description?: string;
    objective?: string;
    workspaceType?: MasterWorkspaceType | string;
    workingStyle?: string;
    customInstructions?: string;
    budgetLimitUsd?: number;
    dailyLimitUsd?: number;
    maxAutonomousSteps?: number;
    retentionDays?: number;
    agentPresetId?: string;
    allowedAgentIds?: string[];
    allowedToolIds?: string[];
    preferredModels?: Record<string, { providerId?: string; modelId?: string }>;
    approvalPolicy?: Partial<WorkspaceApprovalPolicy>;
  }
): MasterWorkspaceRecord {
  const existing = assertMasterWorkspaceOwnership(userId, workspaceId, { allowArchived: true });
  const cfg = getWorkspaceFeatureConfig();
  const validToolIds = new Set(getAllActiveToolSpecs().map((t) => t.id));
  const validAgentIds = new Set(listAgentsForUser(userId).map((a) => a.id));

  const name =
    patch.name !== undefined ? String(patch.name).replace(/\s+/g, ' ').trim().slice(0, 120) : existing.name;
  if (name.length < 2) {
    throw new Error('Workspace name must be at least 2 characters.');
  }

  const workspaceType =
    patch.workspaceType !== undefined ? normalizeWorkspaceType(patch.workspaceType) : existing.workspaceType;
  const budgetLimitUsd =
    patch.budgetLimitUsd !== undefined && Number.isFinite(Number(patch.budgetLimitUsd))
      ? Math.max(0.1, Math.min(cfg.maxBudgetUsd, Number(patch.budgetLimitUsd)))
      : existing.budgetLimitUsd;
  const dailyLimitUsd =
    patch.dailyLimitUsd !== undefined && Number.isFinite(Number(patch.dailyLimitUsd))
      ? Math.max(0.05, Math.min(budgetLimitUsd, Number(patch.dailyLimitUsd)))
      : Math.min(budgetLimitUsd, existing.dailyLimitUsd);
  const maxAutonomousSteps =
    patch.maxAutonomousSteps !== undefined && Number.isFinite(Number(patch.maxAutonomousSteps))
      ? Math.max(1, Math.min(12, Math.round(Number(patch.maxAutonomousSteps))))
      : existing.maxAutonomousSteps;
  const retentionDays =
    patch.retentionDays !== undefined && Number.isFinite(Number(patch.retentionDays))
      ? Math.max(7, Math.min(365, Math.round(Number(patch.retentionDays))))
      : existing.retentionDays;

  const allowedAgentIds = Array.isArray(patch.allowedAgentIds)
    ? Array.from(new Set(patch.allowedAgentIds.map(String).filter((id) => validAgentIds.has(id))))
    : existing.allowedAgentIds;
  const allowedToolIds = Array.isArray(patch.allowedToolIds)
    ? Array.from(new Set(patch.allowedToolIds.map(String).filter((id) => validToolIds.has(id))))
    : existing.allowedToolIds;

  // Enforce non-downgrade invariant: mandatory approval tools cannot be opted out via policy
  const mergedApprovalPolicy: WorkspaceApprovalPolicy = {
    ...existing.approvalPolicy,
    ...(patch.approvalPolicy || {}),
    requireApprovalForToolIds: Array.isArray(patch.approvalPolicy?.requireApprovalForToolIds)
      ? patch.approvalPolicy!.requireApprovalForToolIds.map(String).filter((id) => validToolIds.has(id))
      : existing.approvalPolicy.requireApprovalForToolIds,
  };

  const now = new Date().toISOString();
  db.prepare(`
    UPDATE master_workspaces
    SET name = ?, description = ?, objective = ?, workspace_type = ?, working_style = ?,
        custom_instructions = ?, budget_limit_usd = ?, daily_limit_usd = ?, max_autonomous_steps = ?,
        retention_days = ?, agent_preset_id = ?, allowed_agent_ids_json = ?, allowed_tool_ids_json = ?,
        preferred_models_json = ?, approval_policy_json = ?, updated_at = ?
    WHERE id = ? AND user_id = ?
  `).run(
    name,
    patch.description !== undefined ? String(patch.description).trim().slice(0, 1500) : existing.description,
    patch.objective !== undefined ? String(patch.objective).trim().slice(0, 2000) : existing.objective,
    workspaceType,
    patch.workingStyle !== undefined ? String(patch.workingStyle).slice(0, 60) : existing.workingStyle,
    patch.customInstructions !== undefined
      ? String(patch.customInstructions).trim().slice(0, 4000)
      : existing.customInstructions,
    Number(budgetLimitUsd.toFixed(4)),
    Number(dailyLimitUsd.toFixed(4)),
    maxAutonomousSteps,
    retentionDays,
    patch.agentPresetId !== undefined ? String(patch.agentPresetId).slice(0, 80) : existing.agentPresetId,
    JSON.stringify(allowedAgentIds),
    JSON.stringify(allowedToolIds),
    JSON.stringify(patch.preferredModels !== undefined ? patch.preferredModels : existing.preferredModels),
    JSON.stringify(mergedApprovalPolicy),
    now,
    workspaceId,
    userId
  );

  recordWorkspaceActivity({
    workspaceId,
    userId,
    actorType: 'user',
    actorId: userId,
    eventType: 'workspace_updated',
    title: `Updated workspace "${name}"`,
    summary: `Configuration and permissions saved.`,
  });

  return assertMasterWorkspaceOwnership(userId, workspaceId, { allowArchived: true });
}

export function setMasterWorkspaceStatus(
  userId: string,
  workspaceId: string,
  nextStatus: 'active' | 'archived'
): MasterWorkspaceRecord {
  const ws = assertMasterWorkspaceOwnership(userId, workspaceId, { allowArchived: true });
  const now = new Date().toISOString();
  db.prepare(`UPDATE master_workspaces SET status = ?, updated_at = ? WHERE id = ? AND user_id = ?`).run(
    nextStatus,
    now,
    workspaceId,
    userId
  );
  recordWorkspaceActivity({
    workspaceId,
    userId,
    actorType: 'user',
    actorId: userId,
    eventType: nextStatus === 'archived' ? 'workspace_archived' : 'workspace_restored',
    title: nextStatus === 'archived' ? `Archived workspace "${ws.name}"` : `Restored workspace "${ws.name}"`,
    summary: `Workspace status changed to ${nextStatus}.`,
  });
  return assertMasterWorkspaceOwnership(userId, workspaceId, { allowArchived: true });
}

export function touchWorkspaceResume(userId: string, workspaceId: string): MasterWorkspaceRecord {
  const ws = assertMasterWorkspaceOwnership(userId, workspaceId, { allowArchived: false });
  const now = new Date().toISOString();
  db.prepare(`UPDATE master_workspaces SET last_resumed_at = ?, updated_at = ? WHERE id = ? AND user_id = ?`).run(
    now,
    now,
    workspaceId,
    userId
  );
  recordWorkspaceActivity({
    workspaceId,
    userId,
    actorType: 'user',
    actorId: userId,
    eventType: 'workspace_resumed',
    title: `Resumed workspace "${ws.name}"`,
    summary: 'Returned to active workspace session.',
  });
  return assertMasterWorkspaceOwnership(userId, workspaceId);
}

export function deleteMasterWorkspace(userId: string, workspaceId: string): boolean {
  const ws = assertMasterWorkspaceOwnership(userId, workspaceId, { allowArchived: true, allowSuspended: true });

  // Clean up stored files linked to workspace
  const fileRows = db
    .prepare(`SELECT d.id, d.storage_path FROM workspace_files wf JOIN documents d ON d.id = wf.document_id WHERE wf.workspace_id = ? AND wf.user_id = ?`)
    .all(workspaceId, userId) as Array<{ id: string; storage_path: string | null }>;
  for (const row of fileRows) {
    deleteStoredDocumentFile(userId, row.storage_path);
    db.prepare(`DELETE FROM documents WHERE id = ? AND user_id = ?`).run(row.id, userId);
  }

  // Clean up artifact files on disk strictly confined to user directory
  const artifactRows = db
    .prepare(`SELECT storage_rel_path FROM workspace_artifacts WHERE workspace_id = ? AND user_id = ?`)
    .all(workspaceId, userId) as Array<{ storage_rel_path: string }>;
  for (const art of artifactRows) {
    try {
      const target = confineUserFilePath(workspaceArtifactsRootDir, userId, art.storage_rel_path);
      if (fs.existsSync(target)) {
        fs.unlinkSync(target);
      }
    } catch {
      // ignore invalid rel path
    }
  }

  const res = db
    .prepare(`DELETE FROM master_workspaces WHERE id = ? AND user_id = ?`)
    .run(workspaceId, userId);

  if (res.changes > 0) {
    recordAuditLog({
      actorUserId: userId,
      actorRole: 'user',
      action: 'workspace.delete',
      resourceType: 'master_workspace',
      resourceId: workspaceId,
      details: { name: ws.name },
    });
  }
  return res.changes > 0;
}

// ==================== KNOWLEDGE MANAGER ====================

export function listWorkspaceKnowledge(
  userId: string,
  workspaceId: string,
  filters: { kind?: string; search?: string; confirmedOnly?: boolean } = {}
): WorkspaceKnowledgeRecord[] {
  assertMasterWorkspaceOwnership(userId, workspaceId, { allowArchived: true, allowSuspended: true });
  const kindFilter =
    filters.kind && VALID_KNOWLEDGE_KINDS.has(filters.kind as KnowledgeKind) ? filters.kind : null;
  const confirmedOnlyFlag = filters.confirmedOnly ? 1 : 0;
  const searchLike = filters.search && filters.search.trim() ? `%${filters.search.trim()}%` : null;

  const rows = db
    .prepare(
      `SELECT * FROM workspace_knowledge
       WHERE workspace_id = ? AND user_id = ?
         AND (? IS NULL OR kind = ?)
         AND (? = 0 OR is_confirmed = 1)
         AND (? IS NULL OR (title LIKE ? OR content LIKE ? OR tags_json LIKE ?))
       ORDER BY is_confirmed DESC, updated_at DESC LIMIT 200`
    )
    .all(
      workspaceId,
      userId,
      kindFilter,
      kindFilter,
      confirmedOnlyFlag,
      searchLike,
      searchLike,
      searchLike,
      searchLike
    ) as Array<{
    id: string;
    workspace_id: string;
    user_id: string;
    kind: KnowledgeKind;
    title: string;
    content: string;
    source_type: KnowledgeSourceType;
    is_confirmed: number;
    source_task_id: string | null;
    tags_json: string;
    created_at: string;
    updated_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    workspaceId: r.workspace_id,
    userId: r.user_id,
    kind: r.kind,
    title: r.title,
    content: r.content,
    sourceType: r.source_type,
    isConfirmed: Boolean(r.is_confirmed),
    sourceTaskId: r.source_task_id,
    tags: safeJsonParse<string[]>(r.tags_json, []),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

export function addWorkspaceKnowledge(
  userId: string,
  workspaceId: string,
  input: {
    kind?: KnowledgeKind;
    title: string;
    content: string;
    sourceType?: KnowledgeSourceType;
    isConfirmed?: boolean;
    sourceTaskId?: string | null;
    tags?: string[];
  }
): WorkspaceKnowledgeRecord {
  assertMasterWorkspaceOwnership(userId, workspaceId);
  const title = redactSecretsInText(String(input.title || '').trim()).slice(0, 180);
  const content = redactSecretsInText(String(input.content || '').trim()).slice(0, 12000);
  if (title.length < 2 || content.length < 2) {
    throw new Error('Knowledge title and content are required.');
  }

  const kind: KnowledgeKind = VALID_KNOWLEDGE_KINDS.has(input.kind as KnowledgeKind)
    ? (input.kind as KnowledgeKind)
    : 'note';
  const sourceType: KnowledgeSourceType =
    input.sourceType === 'ai_suggested' || input.sourceType === 'task_output'
      ? input.sourceType
      : 'user_confirmed';
  // Raw AI suggestions default to unconfirmed unless explicitly confirmed by the user
  const isConfirmed =
    sourceType === 'user_confirmed'
      ? true
      : input.isConfirmed === true;

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const cleanTags = Array.isArray(input.tags)
    ? Array.from(new Set(input.tags.map((t) => String(t).trim().slice(0, 32)).filter(Boolean))).slice(0, 10)
    : [];

  db.prepare(`
    INSERT INTO workspace_knowledge (
      id, workspace_id, user_id, kind, title, content, source_type, is_confirmed, source_task_id, tags_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    workspaceId,
    userId,
    kind,
    title,
    content,
    sourceType,
    isConfirmed ? 1 : 0,
    input.sourceTaskId || null,
    JSON.stringify(cleanTags),
    now,
    now
  );

  recordWorkspaceActivity({
    workspaceId,
    userId,
    actorType: sourceType === 'user_confirmed' ? 'user' : 'agent',
    actorId: userId,
    eventType: 'knowledge_added',
    title: `Added ${kind} knowledge: ${title}`,
    summary: isConfirmed ? 'Confirmed workspace truth.' : 'Recorded as pending confirmation.',
  });

  return listWorkspaceKnowledge(userId, workspaceId).find((k) => k.id === id)!;
}

export function updateWorkspaceKnowledge(
  userId: string,
  workspaceId: string,
  itemId: string,
  patch: {
    title?: string;
    content?: string;
    kind?: KnowledgeKind;
    isConfirmed?: boolean;
    tags?: string[];
  }
): WorkspaceKnowledgeRecord {
  assertMasterWorkspaceOwnership(userId, workspaceId);
  const existing = db
    .prepare(`SELECT * FROM workspace_knowledge WHERE id = ? AND workspace_id = ? AND user_id = ?`)
    .get(itemId, workspaceId, userId) as
    | {
        id: string;
        title: string;
        content: string;
        kind: KnowledgeKind;
        is_confirmed: number;
        tags_json: string;
      }
    | undefined;
  if (!existing) {
    throw new Error('Workspace knowledge entry not found.');
  }

  const nextTitle =
    patch.title !== undefined ? redactSecretsInText(String(patch.title).trim()).slice(0, 180) : existing.title;
  const nextContent =
    patch.content !== undefined
      ? redactSecretsInText(String(patch.content).trim()).slice(0, 12000)
      : existing.content;
  const nextKind =
    patch.kind && VALID_KNOWLEDGE_KINDS.has(patch.kind) ? patch.kind : existing.kind;
  const nextConfirmed =
    patch.isConfirmed !== undefined ? (patch.isConfirmed ? 1 : 0) : existing.is_confirmed;
  const nextTags =
    Array.isArray(patch.tags)
      ? JSON.stringify(patch.tags.map((t) => String(t).trim().slice(0, 32)).filter(Boolean).slice(0, 10))
      : existing.tags_json;

  db.prepare(`
    UPDATE workspace_knowledge
    SET title = ?, content = ?, kind = ?, is_confirmed = ?, tags_json = ?,
        source_type = CASE WHEN ? = 1 AND source_type = 'ai_suggested' THEN 'user_confirmed' ELSE source_type END,
        updated_at = ?
    WHERE id = ? AND workspace_id = ? AND user_id = ?
  `).run(
    nextTitle,
    nextContent,
    nextKind,
    nextConfirmed,
    nextTags,
    nextConfirmed,
    new Date().toISOString(),
    itemId,
    workspaceId,
    userId
  );

  return listWorkspaceKnowledge(userId, workspaceId).find((k) => k.id === itemId)!;
}

export function deleteWorkspaceKnowledge(userId: string, workspaceId: string, itemId: string): boolean {
  assertMasterWorkspaceOwnership(userId, workspaceId);
  const res = db
    .prepare(`DELETE FROM workspace_knowledge WHERE id = ? AND workspace_id = ? AND user_id = ?`)
    .run(itemId, workspaceId, userId);
  return res.changes > 0;
}

export function searchWorkspaceContextForExecution(
  userId: string,
  workspaceId: string,
  query: string
): {
  confirmedKnowledge: WorkspaceKnowledgeRecord[];
  documentExcerpts: Array<{ filename: string; text: string }>;
} {
  const confirmed = listWorkspaceKnowledge(userId, workspaceId, { confirmedOnly: true });
  const fileDocIds = (
    db
      .prepare(`SELECT document_id FROM workspace_files WHERE workspace_id = ? AND user_id = ?`)
      .all(workspaceId, userId) as Array<{ document_id: string }>
  ).map((r) => r.document_id);

  const chunks =
    fileDocIds.length > 0 && query.trim()
      ? searchDocumentChunksForUser({
          userId,
          query,
          docIds: fileDocIds,
          limit: 6,
        })
      : [];

  return {
    confirmedKnowledge: confirmed.slice(0, 15),
    documentExcerpts: chunks.map((c) => ({ filename: c.filename, text: c.chunkText.slice(0, 900) })),
  };
}

// ==================== FILES & ARTIFACTS MANAGER ====================

export function listWorkspaceFiles(
  userId: string,
  workspaceId: string,
  search?: string
): WorkspaceFileRecord[] {
  assertMasterWorkspaceOwnership(userId, workspaceId, { allowArchived: true, allowSuspended: true });
  const searchLike = search && search.trim() ? `%${search.trim()}%` : null;
  const rows = db
    .prepare(
      `SELECT * FROM workspace_files
       WHERE workspace_id = ? AND user_id = ?
         AND (? IS NULL OR (filename LIKE ? OR summary LIKE ? OR category LIKE ?))
       ORDER BY created_at DESC LIMIT 200`
    )
    .all(workspaceId, userId, searchLike, searchLike, searchLike, searchLike) as Array<{
    id: string;
    workspace_id: string;
    user_id: string;
    document_id: string;
    filename: string;
    mime_type: string;
    size_bytes: number;
    version_number: number;
    parent_file_id: string | null;
    category: string;
    summary: string;
    created_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    workspaceId: r.workspace_id,
    userId: r.user_id,
    documentId: r.document_id,
    filename: r.filename,
    mimeType: r.mime_type,
    sizeBytes: Number(r.size_bytes || 0),
    versionNumber: Number(r.version_number || 1),
    parentFileId: r.parent_file_id,
    category: r.category,
    summary: r.summary,
    createdAt: r.created_at,
  }));
}

export async function uploadWorkspaceFile(params: {
  userId: string;
  workspaceId: string;
  originalName: string;
  mimeType: string;
  buffer: Buffer;
  category?: string;
}): Promise<WorkspaceFileRecord> {
  assertMasterWorkspaceOwnership(params.userId, params.workspaceId);

  const stored = await processAndStoreDocument({
    userId: params.userId,
    projectId: null,
    conversationId: null,
    originalName: params.originalName,
    mimeType: params.mimeType,
    buffer: params.buffer,
  });

  db.prepare(`UPDATE documents SET master_workspace_id = ? WHERE id = ? AND user_id = ?`).run(
    params.workspaceId,
    stored.id,
    params.userId
  );

  const prevVersionRow = db
    .prepare(
      `SELECT id, version_number FROM workspace_files
       WHERE workspace_id = ? AND user_id = ? AND filename = ?
       ORDER BY version_number DESC LIMIT 1`
    )
    .get(params.workspaceId, params.userId, stored.filename) as
    | { id: string; version_number: number }
    | undefined;

  const id = crypto.randomUUID();
  const versionNumber = prevVersionRow ? Number(prevVersionRow.version_number) + 1 : 1;
  const now = new Date().toISOString();
  const category = String(params.category || 'reference').replace(/[^\w\- ]/g, '').slice(0, 40) || 'reference';

  db.prepare(`
    INSERT INTO workspace_files (
      id, workspace_id, user_id, document_id, filename, mime_type, size_bytes,
      version_number, parent_file_id, category, summary, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    params.workspaceId,
    params.userId,
    stored.id,
    stored.filename,
    stored.mime_type,
    stored.size_bytes,
    versionNumber,
    prevVersionRow?.id || null,
    category,
    stored.summary,
    now
  );

  recordWorkspaceActivity({
    workspaceId: params.workspaceId,
    userId: params.userId,
    actorType: 'user',
    actorId: params.userId,
    eventType: 'file_uploaded',
    title: `Uploaded "${stored.filename}" (v${versionNumber})`,
    summary: stored.summary,
    metadata: { fileId: id, documentId: stored.id, versionNumber },
  });

  return listWorkspaceFiles(params.userId, params.workspaceId).find((f) => f.id === id)!;
}

export function previewWorkspaceFile(
  userId: string,
  workspaceId: string,
  fileId: string
): {
  file: WorkspaceFileRecord;
  extractedText: string;
  versions: WorkspaceFileRecord[];
} {
  assertMasterWorkspaceOwnership(userId, workspaceId, { allowArchived: true, allowSuspended: true });
  const fileRow = db
    .prepare(`SELECT * FROM workspace_files WHERE id = ? AND workspace_id = ? AND user_id = ?`)
    .get(fileId, workspaceId, userId) as
    | {
        id: string;
        workspace_id: string;
        user_id: string;
        document_id: string;
        filename: string;
        mime_type: string;
        size_bytes: number;
        version_number: number;
        parent_file_id: string | null;
        category: string;
        summary: string;
        created_at: string;
      }
    | undefined;
  if (!fileRow) {
    throw new Error('Workspace file not found or access denied.');
  }
  const docRow = db
    .prepare(`SELECT extracted_text FROM documents WHERE id = ? AND user_id = ?`)
    .get(fileRow.document_id, userId) as { extracted_text?: string } | undefined;

  const versions = (
    db
      .prepare(
        `SELECT * FROM workspace_files WHERE workspace_id = ? AND user_id = ? AND filename = ? ORDER BY version_number DESC`
      )
      .all(workspaceId, userId, fileRow.filename) as Array<typeof fileRow>
  ).map((r) => ({
    id: r.id,
    workspaceId: r.workspace_id,
    userId: r.user_id,
    documentId: r.document_id,
    filename: r.filename,
    mimeType: r.mime_type,
    sizeBytes: Number(r.size_bytes || 0),
    versionNumber: Number(r.version_number || 1),
    parentFileId: r.parent_file_id,
    category: r.category,
    summary: r.summary,
    createdAt: r.created_at,
  }));

  return {
    file: versions.find((v) => v.id === fileId)!,
    extractedText: String(docRow?.extracted_text || '').slice(0, 30000),
    versions,
  };
}

export function readWorkspaceFileDownload(
  userId: string,
  workspaceId: string,
  fileId: string
): { filename: string; mimeType: string; buffer: Buffer } {
  assertMasterWorkspaceOwnership(userId, workspaceId, { allowArchived: true, allowSuspended: true });
  const row = db
    .prepare(
      `SELECT wf.filename, wf.mime_type, d.storage_path
       FROM workspace_files wf
       JOIN documents d ON d.id = wf.document_id AND d.user_id = wf.user_id
       WHERE wf.id = ? AND wf.workspace_id = ? AND wf.user_id = ?`
    )
    .get(fileId, workspaceId, userId) as
    | { filename: string; mime_type: string; storage_path: string }
    | undefined;
  if (!row) {
    throw new Error('Workspace file not found or access denied.');
  }
  const buffer = readStoredDocumentBuffer(userId, row.storage_path);
  if (!buffer) {
    throw new Error('Stored file payload could not be located.');
  }
  return { filename: row.filename, mimeType: row.mime_type, buffer };
}

export function deleteWorkspaceFile(userId: string, workspaceId: string, fileId: string): boolean {
  assertMasterWorkspaceOwnership(userId, workspaceId);
  const row = db
    .prepare(
      `SELECT wf.id, wf.document_id, wf.filename, d.storage_path
       FROM workspace_files wf
       JOIN documents d ON d.id = wf.document_id AND d.user_id = wf.user_id
       WHERE wf.id = ? AND wf.workspace_id = ? AND wf.user_id = ?`
    )
    .get(fileId, workspaceId, userId) as
    | { id: string; document_id: string; filename: string; storage_path: string | null }
    | undefined;
  if (!row) return false;

  deleteStoredDocumentFile(userId, row.storage_path);
  db.prepare(`DELETE FROM workspace_files WHERE id = ? AND workspace_id = ? AND user_id = ?`).run(
    fileId,
    workspaceId,
    userId
  );
  db.prepare(`DELETE FROM documents WHERE id = ? AND user_id = ?`).run(row.document_id, userId);

  recordWorkspaceActivity({
    workspaceId,
    userId,
    actorType: 'user',
    actorId: userId,
    eventType: 'file_deleted',
    title: `Deleted file "${row.filename}"`,
  });
  return true;
}

function artifactFormatMeta(artifactType: string): { ext: string; mimeType: string } {
  switch (artifactType) {
    case 'csv':
      return { ext: '.csv', mimeType: 'text/csv; charset=utf-8' };
    case 'json':
    case 'chart_spec':
      return { ext: '.json', mimeType: 'application/json; charset=utf-8' };
    case 'pdf':
      return { ext: '.pdf', mimeType: 'application/pdf' };
    case 'code':
      return { ext: '.txt', mimeType: 'text/plain; charset=utf-8' };
    case 'presentation':
    case 'summary':
    case 'plan':
    case 'report':
    default:
      return { ext: '.md', mimeType: 'text/markdown; charset=utf-8' };
  }
}

export async function createWorkspaceArtifact(params: {
  userId: string;
  workspaceId: string;
  sourceTaskId?: string | null;
  name: string;
  artifactType?: 'report' | 'summary' | 'csv' | 'json' | 'pdf' | 'code' | 'chart_spec' | 'presentation' | 'plan';
  content: string;
  summary?: string;
  metadata?: Record<string, unknown>;
}): Promise<WorkspaceArtifactRecord> {
  assertMasterWorkspaceOwnership(params.userId, params.workspaceId);
  const artifactType = params.artifactType || 'report';
  const meta = artifactFormatMeta(artifactType);
  const safeBaseName =
    String(params.name || 'workspace-deliverable')
      .replace(/[^\w.\- ]/g, '_')
      .trim()
      .slice(0, 90) || 'deliverable';

  const id = crypto.randomUUID();
  const prevRow = db
    .prepare(
      `SELECT MAX(version_number) AS max_v FROM workspace_artifacts WHERE workspace_id = ? AND user_id = ? AND name = ?`
    )
    .get(params.workspaceId, params.userId, safeBaseName) as { max_v: number | null } | undefined;
  const versionNumber = Number(prevRow?.max_v || 0) + 1;

  let buffer: Buffer;
  if (artifactType === 'pdf') {
    const generated = await generateExportArtifact({
      format: 'pdf',
      sourceType: 'message',
      title: safeBaseName,
      markdownContent: params.content,
    });
    buffer = generated.buffer;
  } else {
    buffer = Buffer.from(params.content, 'utf8');
  }

  const relPath = path.join(params.workspaceId, `${id}-v${versionNumber}${meta.ext}`);
  const fullPath = confineUserFilePath(workspaceArtifactsRootDir, params.userId, relPath);
  const dir = path.dirname(fullPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  fs.writeFileSync(fullPath, buffer, { mode: 0o600 });

  const now = new Date().toISOString();
  const safeSummary = redactSecretsInText(params.summary || `${artifactType.toUpperCase()} deliverable (${buffer.length} bytes)`).slice(0, 400);

  db.prepare(`
    INSERT INTO workspace_artifacts (
      id, workspace_id, user_id, source_task_id, name, artifact_type, mime_type, file_ext,
      storage_rel_path, size_bytes, version_number, summary, metadata_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    params.workspaceId,
    params.userId,
    params.sourceTaskId || null,
    safeBaseName,
    artifactType,
    meta.mimeType,
    meta.ext,
    relPath,
    buffer.length,
    versionNumber,
    safeSummary,
    JSON.stringify(params.metadata || {}),
    now
  );

  recordWorkspaceActivity({
    workspaceId: params.workspaceId,
    userId: params.userId,
    actorType: params.sourceTaskId ? 'agent' : 'user',
    actorId: params.sourceTaskId || params.userId,
    eventType: 'artifact_created',
    title: `Generated deliverable "${safeBaseName}${meta.ext}" (v${versionNumber})`,
    summary: safeSummary,
    metadata: { artifactId: id, sourceTaskId: params.sourceTaskId || null, artifactType },
  });

  return listWorkspaceArtifacts(params.userId, params.workspaceId).find((a) => a.id === id)!;
}

export function listWorkspaceArtifacts(userId: string, workspaceId: string): WorkspaceArtifactRecord[] {
  assertMasterWorkspaceOwnership(userId, workspaceId, { allowArchived: true, allowSuspended: true });
  const rows = db
    .prepare(`SELECT * FROM workspace_artifacts WHERE workspace_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 200`)
    .all(workspaceId, userId) as Array<{
    id: string;
    workspace_id: string;
    user_id: string;
    source_task_id: string | null;
    name: string;
    artifact_type: string;
    mime_type: string;
    file_ext: string;
    storage_rel_path: string;
    size_bytes: number;
    version_number: number;
    summary: string;
    metadata_json: string;
    created_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    workspaceId: r.workspace_id,
    userId: r.user_id,
    sourceTaskId: r.source_task_id,
    name: r.name,
    artifactType: r.artifact_type,
    mimeType: r.mime_type,
    fileExt: r.file_ext,
    storageRelPath: r.storage_rel_path,
    sizeBytes: Number(r.size_bytes || 0),
    versionNumber: Number(r.version_number || 1),
    summary: r.summary,
    metadata: safeJsonParse<Record<string, unknown>>(r.metadata_json, {}),
    createdAt: r.created_at,
  }));
}

export function readWorkspaceArtifactDownload(
  userId: string,
  workspaceId: string,
  artifactId: string
): { filename: string; mimeType: string; buffer: Buffer; previewText?: string } {
  assertMasterWorkspaceOwnership(userId, workspaceId, { allowArchived: true, allowSuspended: true });
  const row = db
    .prepare(`SELECT * FROM workspace_artifacts WHERE id = ? AND workspace_id = ? AND user_id = ?`)
    .get(artifactId, workspaceId, userId) as
    | {
        name: string;
        file_ext: string;
        mime_type: string;
        storage_rel_path: string;
      }
    | undefined;
  if (!row) {
    throw new Error('Artifact not found or access denied.');
  }
  const fullPath = confineUserFilePath(workspaceArtifactsRootDir, userId, row.storage_rel_path);
  if (!fs.existsSync(fullPath)) {
    throw new Error('Artifact file is missing on disk.');
  }
  const buffer = fs.readFileSync(fullPath);
  const isText = row.mime_type.startsWith('text/') || row.mime_type.includes('json');
  return {
    filename: `${row.name}${row.file_ext}`,
    mimeType: row.mime_type,
    buffer,
    previewText: isText ? buffer.toString('utf8').slice(0, 30000) : undefined,
  };
}

export function deleteWorkspaceArtifact(userId: string, workspaceId: string, artifactId: string): boolean {
  assertMasterWorkspaceOwnership(userId, workspaceId);
  const row = db
    .prepare(`SELECT id, name, storage_rel_path FROM workspace_artifacts WHERE id = ? AND workspace_id = ? AND user_id = ?`)
    .get(artifactId, workspaceId, userId) as { id: string; name: string; storage_rel_path: string } | undefined;
  if (!row) return false;
  try {
    const fullPath = confineUserFilePath(workspaceArtifactsRootDir, userId, row.storage_rel_path);
    if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
  } catch {
    // ignore path cleanup error
  }
  const res = db
    .prepare(`DELETE FROM workspace_artifacts WHERE id = ? AND workspace_id = ? AND user_id = ?`)
    .run(artifactId, workspaceId, userId);
  return res.changes > 0;
}

// ==================== AGENTS, TEAM CONFIGS & INTEGRATIONS ====================

export function listWorkspaceTeamConfigs(
  userId: string,
  workspaceId: string
): WorkspaceTeamConfigRecord[] {
  assertMasterWorkspaceOwnership(userId, workspaceId, { allowArchived: true, allowSuspended: true });
  const rows = db
    .prepare(
      `SELECT * FROM workspace_team_configs WHERE (workspace_id = ? OR is_reusable_template = 1) AND user_id = ? ORDER BY updated_at DESC`
    )
    .all(workspaceId, userId) as Array<{
    id: string;
    workspace_id: string;
    user_id: string;
    name: string;
    description: string;
    agent_ids_json: string;
    agent_responsibilities_json: string;
    preferred_models_json: string;
    allowed_tool_ids_json: string;
    is_reusable_template: number;
    created_at: string;
    updated_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    workspaceId: r.workspace_id,
    userId: r.user_id,
    name: r.name,
    description: r.description,
    agentIds: safeJsonParse<string[]>(r.agent_ids_json, []),
    agentResponsibilities: safeJsonParse<Record<string, string>>(r.agent_responsibilities_json, {}),
    preferredModels: safeJsonParse<Record<string, { providerId?: string; modelId?: string }>>(r.preferred_models_json, {}),
    allowedToolIds: safeJsonParse<string[]>(r.allowed_tool_ids_json, []),
    isReusableTemplate: Boolean(r.is_reusable_template),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

export function saveWorkspaceTeamConfig(
  userId: string,
  workspaceId: string,
  input: {
    id?: string;
    name: string;
    description?: string;
    agentIds: string[];
    agentResponsibilities?: Record<string, string>;
    preferredModels?: Record<string, { providerId?: string; modelId?: string }>;
    allowedToolIds?: string[];
    isReusableTemplate?: boolean;
  }
): WorkspaceTeamConfigRecord {
  assertMasterWorkspaceOwnership(userId, workspaceId);
  const name = String(input.name || '').trim().slice(0, 100);
  if (name.length < 2) {
    throw new Error('Team configuration name is required.');
  }
  const validAgents = new Set(listAgentsForUser(userId).map((a) => a.id));
  const validTools = new Set(getAllActiveToolSpecs().map((t) => t.id));
  const agentIds = Array.from(new Set((input.agentIds || []).map(String).filter((id) => validAgents.has(id))));
  const allowedToolIds = Array.from(new Set((input.allowedToolIds || []).map(String).filter((id) => validTools.has(id))));

  const id = input.id && input.id.trim() ? input.id.trim() : crypto.randomUUID();
  const now = new Date().toISOString();

  const existing = db
    .prepare(`SELECT id FROM workspace_team_configs WHERE id = ? AND workspace_id = ? AND user_id = ?`)
    .get(id, workspaceId, userId);

  if (existing) {
    db.prepare(`
      UPDATE workspace_team_configs
      SET name = ?, description = ?, agent_ids_json = ?, agent_responsibilities_json = ?,
          preferred_models_json = ?, allowed_tool_ids_json = ?, is_reusable_template = ?, updated_at = ?
      WHERE id = ? AND workspace_id = ? AND user_id = ?
    `).run(
      name,
      String(input.description || '').slice(0, 400),
      JSON.stringify(agentIds),
      JSON.stringify(input.agentResponsibilities || {}),
      JSON.stringify(input.preferredModels || {}),
      JSON.stringify(allowedToolIds),
      input.isReusableTemplate ? 1 : 0,
      now,
      id,
      workspaceId,
      userId
    );
  } else {
    db.prepare(`
      INSERT INTO workspace_team_configs (
        id, workspace_id, user_id, name, description, agent_ids_json,
        agent_responsibilities_json, preferred_models_json, allowed_tool_ids_json,
        is_reusable_template, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      workspaceId,
      userId,
      name,
      String(input.description || '').slice(0, 400),
      JSON.stringify(agentIds),
      JSON.stringify(input.agentResponsibilities || {}),
      JSON.stringify(input.preferredModels || {}),
      JSON.stringify(allowedToolIds),
      input.isReusableTemplate ? 1 : 0,
      now,
      now
    );
  }

  recordWorkspaceActivity({
    workspaceId,
    userId,
    actorType: 'user',
    actorId: userId,
    eventType: 'team_config_saved',
    title: `Saved agent team configuration "${name}"`,
    summary: `${agentIds.length} specialist(s), ${allowedToolIds.length} tool(s).`,
  });

  return listWorkspaceTeamConfigs(userId, workspaceId).find((t) => t.id === id)!;
}

export function deleteWorkspaceTeamConfig(userId: string, workspaceId: string, teamId: string): boolean {
  assertMasterWorkspaceOwnership(userId, workspaceId);
  const res = db
    .prepare(`DELETE FROM workspace_team_configs WHERE id = ? AND workspace_id = ? AND user_id = ?`)
    .run(teamId, workspaceId, userId);
  return res.changes > 0;
}

export function getWorkspaceAgentsAndIntegrations(userId: string, workspaceId: string) {
  const ws = assertMasterWorkspaceOwnership(userId, workspaceId, { allowArchived: true, allowSuspended: true });
  const availableAgents = listAgentsForUser(userId);
  const agentPresets = listWorkspacesForUser(userId);
  const teamConfigs = listWorkspaceTeamConfigs(userId, workspaceId);
  const toolsCatalog = listToolPoliciesAndSpecs();
  const connections = listUserMarketplaceConnections(userId);

  return {
    workspace: ws,
    availableAgents,
    agentPresets,
    teamConfigs,
    tools: toolsCatalog.map((tool) => ({
      ...tool,
      enabledInWorkspace:
        ws.allowedToolIds.length === 0 || ws.allowedToolIds.includes(tool.id),
      mandatoryHumanApproval: isMandatoryApprovalRisk(tool.riskLevel),
      workspaceRequiresApproval:
        isMandatoryApprovalRisk(tool.riskLevel) ||
        tool.requiresApproval ||
        ws.approvalPolicy.requireApprovalForToolIds.includes(tool.id),
    })),
    connections: connections.map((c) => ({
      id: c.id,
      name: c.name,
      category: c.category,
      description: c.description,
      authMode: c.authMode,
      status: c.status,
      oauthConfigured: c.oauthConfigured,
      accountLabel: c.accountLabel,
      lastTestedAt: c.lastTestedAt,
      lastError: c.lastError,
      toolIds: c.toolIds,
      setupNote: c.setupNote,
      enabledInWorkspace: c.toolIds.some(
        (tid) => ws.allowedToolIds.length === 0 || ws.allowedToolIds.includes(tid)
      ),
    })),
  };
}

// ==================== USAGE & COST TRACKING ====================

export function recordWorkspaceUsageEntry(params: {
  workspaceId: string;
  userId: string;
  taskId?: string | null;
  agentId?: string | null;
  providerId?: string | null;
  modelId?: string | null;
  toolId?: string | null;
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
  isEstimated: boolean;
  durationMs: number;
}): void {
  const now = new Date().toISOString();
  const cleanCost = Math.max(0, Number(params.costUsd || 0));

  withSqliteBusyRetry(() =>
    db.transaction(() => {
      db.prepare(`
        INSERT INTO workspace_usage_ledger (
          id, workspace_id, user_id, task_id, agent_id, provider_id, model_id, tool_id,
          prompt_tokens, completion_tokens, cost_usd, is_estimated, duration_ms, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        crypto.randomUUID(),
        params.workspaceId,
        params.userId,
        params.taskId || null,
        params.agentId || null,
        params.providerId || null,
        params.modelId || null,
        params.toolId || null,
        Math.max(0, Math.round(params.promptTokens || 0)),
        Math.max(0, Math.round(params.completionTokens || 0)),
        Number(cleanCost.toFixed(6)),
        params.isEstimated ? 1 : 0,
        Math.max(0, Math.round(params.durationMs || 0)),
        now
      );

      if (cleanCost > 0) {
        db.prepare(`
          UPDATE master_workspaces SET spent_usd = ROUND(spent_usd + ?, 6), updated_at = ?
          WHERE id = ? AND user_id = ?
        `).run(cleanCost, now, params.workspaceId, params.userId);
      }
    }).immediate()
  );
}

export function getWorkspaceDailySpentUsd(userId: string, workspaceId: string): number {
  const dayStart = new Date().toISOString().slice(0, 10);
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(cost_usd), 0) AS total
       FROM workspace_usage_ledger
       WHERE workspace_id = ? AND user_id = ? AND created_at >= ?`
    )
    .get(workspaceId, userId, `${dayStart}T00:00:00.000Z`) as { total: number } | undefined;
  return Number(row?.total || 0);
}

export function getWorkspaceUsageSummary(userId: string, workspaceId: string): WorkspaceUsageSummary {
  const ws = assertMasterWorkspaceOwnership(userId, workspaceId, { allowArchived: true, allowSuspended: true });
  const rows = db
    .prepare(
      `SELECT * FROM workspace_usage_ledger WHERE workspace_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 200`
    )
    .all(workspaceId, userId) as Array<{
    id: string;
    task_id: string | null;
    agent_id: string | null;
    provider_id: string | null;
    model_id: string | null;
    tool_id: string | null;
    prompt_tokens: number;
    completion_tokens: number;
    cost_usd: number;
    is_estimated: number;
    duration_ms: number;
    created_at: string;
  }>;

  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  let estimatedEntriesCount = 0;
  let actualEntriesCount = 0;
  let pricingUnavailableEntriesCount = 0;
  const byModelMap = new Map<
    string,
    {
      providerId: string;
      modelId: string;
      promptTokens: number;
      completionTokens: number;
      costUsd: number;
      calls: number;
      isEstimated: boolean;
    }
  >();

  for (const r of rows) {
    totalPromptTokens += Number(r.prompt_tokens || 0);
    totalCompletionTokens += Number(r.completion_tokens || 0);
    if (Number(r.cost_usd || 0) === 0 && (r.prompt_tokens > 0 || r.completion_tokens > 0)) {
      pricingUnavailableEntriesCount += 1;
    } else if (r.is_estimated) {
      estimatedEntriesCount += 1;
    } else {
      actualEntriesCount += 1;
    }

    if (r.provider_id || r.model_id) {
      const key = `${r.provider_id || 'unknown'}:${r.model_id || 'unknown'}`;
      const cur = byModelMap.get(key) || {
        providerId: r.provider_id || 'unknown',
        modelId: r.model_id || 'unknown',
        promptTokens: 0,
        completionTokens: 0,
        costUsd: 0,
        calls: 0,
        isEstimated: Boolean(r.is_estimated),
      };
      cur.promptTokens += Number(r.prompt_tokens || 0);
      cur.completionTokens += Number(r.completion_tokens || 0);
      cur.costUsd += Number(r.cost_usd || 0);
      cur.calls += 1;
      cur.isEstimated = cur.isEstimated || Boolean(r.is_estimated);
      byModelMap.set(key, cur);
    }
  }

  return {
    workspaceId,
    budgetLimitUsd: ws.budgetLimitUsd,
    spentUsd: ws.spentUsd,
    remainingUsd: Math.max(0, Number((ws.budgetLimitUsd - ws.spentUsd).toFixed(4))),
    dailyLimitUsd: ws.dailyLimitUsd,
    todaySpentUsd: Number(getWorkspaceDailySpentUsd(userId, workspaceId).toFixed(4)),
    totalPromptTokens,
    totalCompletionTokens,
    estimatedEntriesCount,
    actualEntriesCount,
    pricingUnavailableEntriesCount,
    byModel: Array.from(byModelMap.values()),
    recentEntries: rows.slice(0, 40).map((r) => ({
      id: r.id,
      taskId: r.task_id,
      agentId: r.agent_id,
      providerId: r.provider_id,
      modelId: r.model_id,
      toolId: r.tool_id,
      promptTokens: Number(r.prompt_tokens || 0),
      completionTokens: Number(r.completion_tokens || 0),
      costUsd: Number(r.cost_usd || 0),
      isEstimated: Boolean(r.is_estimated),
      durationMs: Number(r.duration_ms || 0),
      createdAt: r.created_at,
    })),
  };
}

// ==================== ADMIN GOVERNANCE (AGGREGATE & PRIVACY-PRESERVING) ====================

export function getAdminWorkspacesGovernanceOverview() {
  const cfg = getWorkspaceFeatureConfig();
  const countsRow = db
    .prepare(`
      SELECT
        COUNT(*) AS total_workspaces,
        SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active_workspaces,
        SUM(CASE WHEN status = 'archived' THEN 1 ELSE 0 END) AS archived_workspaces,
        SUM(CASE WHEN status = 'suspended' THEN 1 ELSE 0 END) AS suspended_workspaces,
        COALESCE(SUM(spent_usd), 0) AS total_spent_usd
      FROM master_workspaces
    `)
    .get() as {
    total_workspaces: number;
    active_workspaces: number | null;
    archived_workspaces: number | null;
    suspended_workspaces: number | null;
    total_spent_usd: number;
  };

  const queueRow = db
    .prepare(`
      SELECT
        COUNT(*) AS total_tasks,
        SUM(CASE WHEN status IN ('queued', 'planning', 'running') THEN 1 ELSE 0 END) AS active_queue,
        SUM(CASE WHEN status = 'awaiting_approval' THEN 1 ELSE 0 END) AS awaiting_approval,
        SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed_tasks,
        SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed_tasks
      FROM workspace_tasks
    `)
    .get() as {
    total_tasks: number;
    active_queue: number | null;
    awaiting_approval: number | null;
    completed_tasks: number | null;
    failed_tasks: number | null;
  };

  // Strict privacy boundary: expose ONLY operational metadata (never objective, instructions, knowledge, or private file names)
  const directory = db
    .prepare(`
      SELECT
        mw.id, mw.user_id, u.email AS owner_email, mw.workspace_type, mw.status,
        mw.suspended_reason, mw.budget_limit_usd, mw.spent_usd, mw.created_at, mw.updated_at,
        (SELECT COUNT(*) FROM workspace_tasks wt WHERE wt.workspace_id = mw.id) AS tasks_count
      FROM master_workspaces mw
      LEFT JOIN users u ON u.id = mw.user_id
      ORDER BY mw.updated_at DESC
      LIMIT 60
    `)
    .all() as Array<{
    id: string;
    user_id: string;
    owner_email: string | null;
    workspace_type: string;
    status: string;
    suspended_reason: string | null;
    budget_limit_usd: number;
    spent_usd: number;
    created_at: string;
    updated_at: string;
    tasks_count: number;
  }>;

  const recentFailedExecutions = db
    .prepare(`
      SELECT id, task_id, workspace_id, attempt_number, provider_id, model_id, status, error_message, duration_ms, started_at, completed_at
      FROM workspace_task_executions
      WHERE status = 'failed'
      ORDER BY started_at DESC
      LIMIT 25
    `)
    .all() as Array<{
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

  return {
    config: cfg,
    summary: {
      totalWorkspaces: Number(countsRow?.total_workspaces || 0),
      activeWorkspaces: Number(countsRow?.active_workspaces || 0),
      archivedWorkspaces: Number(countsRow?.archived_workspaces || 0),
      suspendedWorkspaces: Number(countsRow?.suspended_workspaces || 0),
      totalSpentUsd: Number((countsRow?.total_spent_usd || 0).toFixed(4)),
    },
    queueHealth: {
      totalTasks: Number(queueRow?.total_tasks || 0),
      activeQueue: Number(queueRow?.active_queue || 0),
      awaitingApproval: Number(queueRow?.awaiting_approval || 0),
      completedTasks: Number(queueRow?.completed_tasks || 0),
      failedTasks: Number(queueRow?.failed_tasks || 0),
    },
    directory: directory.map((d) => ({
      id: d.id,
      userId: d.user_id,
      ownerEmail: d.owner_email || 'unknown',
      workspaceType: d.workspace_type,
      status: d.status,
      suspendedReason: d.suspended_reason,
      budgetLimitUsd: Number(d.budget_limit_usd || 0),
      spentUsd: Number(d.spent_usd || 0),
      tasksCount: Number(d.tasks_count || 0),
      createdAt: d.created_at,
      updatedAt: d.updated_at,
    })),
    recentFailedExecutions: recentFailedExecutions.map((f) => ({
      ...f,
      error_message: redactSecretsInText(f.error_message || ''),
    })),
  };
}

export function updateAdminWorkspaceGovernanceSettings(
  patch: Partial<{
    enabled: boolean;
    killSwitchActive: boolean;
    rolloutStage: WorkspacesRolloutStage;
    rolloutPct: number;
    maxWorkspacesPerUser: number;
    maxBudgetUsd: number;
  }>,
  adminUserId: string,
  adminEmail?: string
) {
  const upsert = db.prepare(
    `INSERT INTO system_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  );
  withSqliteBusyRetry(() =>
    db.transaction(() => {
      if (patch.enabled !== undefined) upsert.run('feature_workspaces', String(Boolean(patch.enabled)));
      if (patch.killSwitchActive !== undefined) upsert.run('workspaces_kill_switch', String(Boolean(patch.killSwitchActive)));
      if (patch.rolloutStage && ['internal', 'testing', 'invite_beta', 'percentage', 'ga'].includes(patch.rolloutStage)) {
        upsert.run('workspaces_rollout_stage', patch.rolloutStage);
      }
      if (patch.rolloutPct !== undefined && Number.isFinite(Number(patch.rolloutPct))) {
        upsert.run('workspaces_rollout_pct', String(Math.max(0, Math.min(100, Math.round(Number(patch.rolloutPct))))));
      }
      if (patch.maxWorkspacesPerUser !== undefined && Number.isFinite(Number(patch.maxWorkspacesPerUser))) {
        upsert.run('workspaces_max_per_user', String(Math.max(1, Math.min(200, Math.round(Number(patch.maxWorkspacesPerUser))))));
      }
      if (patch.maxBudgetUsd !== undefined && Number.isFinite(Number(patch.maxBudgetUsd))) {
        upsert.run('workspaces_max_budget_usd', String(Math.max(0.25, Math.min(100, Number(patch.maxBudgetUsd)))));
      }
    }).immediate()
  );

  recordAuditLog({
    actorUserId: adminUserId,
    actorEmail: adminEmail,
    actorRole: 'admin',
    action: 'admin.workspaces.settings_update',
    resourceType: 'system_settings',
    details: patch as Record<string, unknown>,
  });
  if (patch.killSwitchActive !== undefined) {
    recordSecurityEvent({
      severity: patch.killSwitchActive ? 'high' : 'info',
      eventType: 'workspaces_kill_switch_changed',
      userId: adminUserId,
      resourceType: 'system_settings',
      details: { killSwitchActive: patch.killSwitchActive },
    });
  }

  return getAdminWorkspacesGovernanceOverview();
}

export function adminSetWorkspaceSuspension(params: {
  workspaceId: string;
  suspend: boolean;
  reason?: string;
  adminUserId: string;
  adminEmail?: string;
}): { id: string; status: string; suspendedReason: string | null } {
  const existing = db
    .prepare(`SELECT id, user_id, status FROM master_workspaces WHERE id = ?`)
    .get(params.workspaceId) as { id: string; user_id: string; status: string } | undefined;
  if (!existing) {
    throw new Error('Workspace not found.');
  }

  const nextStatus = params.suspend ? 'suspended' : 'active';
  const cleanReason = params.suspend
    ? redactSecretsInText(String(params.reason || 'Suspended by platform administrator.')).slice(0, 300)
    : null;
  const now = new Date().toISOString();

  db.prepare(`
    UPDATE master_workspaces
    SET status = ?, suspended_reason = ?, updated_at = ?
    WHERE id = ?
  `).run(nextStatus, cleanReason, now, params.workspaceId);

  recordWorkspaceActivity({
    workspaceId: params.workspaceId,
    userId: existing.user_id,
    actorType: 'admin',
    actorId: params.adminUserId,
    eventType: params.suspend ? 'workspace_suspended' : 'workspace_unsuspended',
    title: params.suspend ? 'Workspace suspended by administrator' : 'Workspace suspension lifted',
    summary: cleanReason || 'Operational status restored to active.',
  });

  recordAuditLog({
    actorUserId: params.adminUserId,
    actorEmail: params.adminEmail,
    actorRole: 'admin',
    action: params.suspend ? 'admin.workspaces.suspend' : 'admin.workspaces.unsuspend',
    resourceType: 'master_workspace',
    resourceId: params.workspaceId,
    details: { reason: cleanReason },
  });

  recordSecurityEvent({
    severity: params.suspend ? 'warning' : 'info',
    eventType: params.suspend ? 'workspace_suspended' : 'workspace_unsuspended',
    userId: existing.user_id,
    resourceType: 'master_workspace',
    resourceId: params.workspaceId,
    details: { adminUserId: params.adminUserId, reason: cleanReason },
  });

  return { id: params.workspaceId, status: nextStatus, suspendedReason: cleanReason };
}
