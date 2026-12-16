import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { db, getSetting, withSqliteBusyRetry } from '../db.ts';
import { classifyRequest } from '../ai/classifier.ts';
import { sanitizeUserFacingError } from '../ai-engine.ts';
import { calculateActualCredits, estimateRequestCredits, getPlanById } from '../billing/config.ts';
import {
  getUserCreditSummary,
  InsufficientCreditsError,
  refundReservationAtomic,
  reserveCreditsAtomic,
  settleReservationAtomic,
} from '../billing/wallet.ts';
import { runRoutedAIGenerate } from '../ai/router.ts';
import type { AIProviderAdapter } from '../ai/types.ts';
import type { PlanTier, PresetId, ProviderId } from '../types.ts';
import type { AgentDefinition, AgentWorkspace, ExecutionPlan } from '../../shared/orchestration.ts';
import {
  getWorkspaceByIdForUser,
  listAgentsForUser,
  resolveActiveWorkspaceAgents,
} from '../agents/registry.ts';
import { planOrchestrationTask } from '../agents/planner.ts';
import { SharedContextManager } from '../agents/context-manager.ts';
import { evaluateWithJudge } from '../agents/judge.ts';
import { executeRegisteredTool, decideToolApproval } from '../tools/executor.ts';
import { getToolSpec } from '../tools/registry.ts';
import { redactSecretsInText } from '../tools/security.ts';
import { checkAndConsumeDailyQuota } from './beta-control.ts';
import {
  addWorkspaceKnowledge,
  assertMasterWorkspaceOwnership,
  assertWorkspacesEnabledForUser,
  createWorkspaceArtifact,
  getWorkspaceDailySpentUsd,
  recordWorkspaceActivity,
  recordWorkspaceUsageEntry,
  searchWorkspaceContextForExecution,
  type MasterWorkspaceRecord,
} from './workspaces.ts';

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

export type WorkspaceExecutionEventType =
  | 'task_queued'
  | 'planning_started'
  | 'plan_completed'
  | 'agent_assigned'
  | 'task_running'
  | 'tool_invoked'
  | 'awaiting_approval'
  | 'review_completed'
  | 'artifact_created'
  | 'task_completed'
  | 'task_failed'
  | 'task_cancelled';

export interface WorkspaceExecutionEvent {
  id: string;
  type: WorkspaceExecutionEventType;
  workspaceId: string;
  taskId: string;
  title: string;
  detail?: string;
  agentId?: string | null;
  agentName?: string | null;
  toolId?: string | null;
  approvalId?: string | null;
  timestamp: string;
}

export interface WorkspaceTaskRecord {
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
  idempotencyKey: string | null;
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

export interface WorkspaceTaskExecutionRecord {
  id: string;
  taskId: string;
  workspaceId: string;
  attemptNumber: number;
  runId: string | null;
  agentId: string | null;
  providerId: string | null;
  modelId: string | null;
  status: string;
  stepSummary: string;
  checkpointStage: string;
  usage: Record<string, unknown>;
  estimatedCostUsd: number;
  actualCostUsd: number;
  durationMs: number;
  errorMessage: string | null;
  startedAt: string;
  completedAt: string | null;
}

interface RawWorkspaceTaskRow {
  id: string;
  workspace_id: string;
  user_id: string;
  parent_task_id: string | null;
  title: string;
  description: string;
  objective: string;
  status: WorkspaceTaskStatus;
  priority: WorkspaceTaskPriority;
  due_date: string | null;
  assigned_agent_id: string | null;
  assigned_agent_name: string | null;
  selected_tool_ids_json: string;
  retry_count: number;
  max_retries: number;
  timeout_ms: number;
  checkpoint_json: string;
  idempotency_key: string | null;
  budget_cap_usd: number;
  estimated_cost_usd: number;
  actual_cost_usd: number;
  prompt_tokens: number;
  completion_tokens: number;
  output_summary: string;
  error_message: string | null;
  cancel_requested: number;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

const VALID_PRIORITIES = new Set<WorkspaceTaskPriority>(['low', 'medium', 'high', 'urgent']);
const VALID_STATUSES = new Set<WorkspaceTaskStatus>([
  'draft',
  'queued',
  'planning',
  'running',
  'awaiting_approval',
  'completed',
  'failed',
  'cancelled',
]);

// Active in-memory execution abort handles for immediate cooperative cancellation
const activeTaskControllers = new Map<string, AbortController>();
const workspaceBus = new EventEmitter();
workspaceBus.setMaxListeners(100);

function emitWorkspaceEvent(evt: Omit<WorkspaceExecutionEvent, 'id' | 'timestamp'>): void {
  const fullEvent: WorkspaceExecutionEvent = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    ...evt,
    detail: evt.detail ? redactSecretsInText(evt.detail).slice(0, 320) : undefined,
  };
  workspaceBus.emit(`ws:${evt.workspaceId}`, fullEvent);
}

export function subscribeWorkspaceEvents(
  userId: string,
  workspaceId: string,
  listener: (event: WorkspaceExecutionEvent) => void
): () => void {
  assertMasterWorkspaceOwnership(userId, workspaceId, { allowArchived: true, allowSuspended: true });
  const channel = `ws:${workspaceId}`;
  workspaceBus.on(channel, listener);
  return () => {
    workspaceBus.off(channel, listener);
  };
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function getDependenciesForTask(taskId: string, workspaceId: string): string[] {
  const rows = db
    .prepare(
      `SELECT depends_on_task_id FROM workspace_task_dependencies WHERE task_id = ? AND workspace_id = ?`
    )
    .all(taskId, workspaceId) as Array<{ depends_on_task_id: string }>;
  return rows.map((r) => r.depends_on_task_id);
}

function mapTaskRow(row: RawWorkspaceTaskRow): WorkspaceTaskRecord {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    userId: row.user_id,
    parentTaskId: row.parent_task_id,
    title: row.title,
    description: row.description,
    objective: row.objective,
    status: row.status,
    priority: row.priority,
    dueDate: row.due_date,
    assignedAgentId: row.assigned_agent_id,
    assignedAgentName: row.assigned_agent_name,
    selectedToolIds: safeJsonParse<string[]>(row.selected_tool_ids_json, []),
    dependsOnTaskIds: getDependenciesForTask(row.id, row.workspace_id),
    retryCount: Number(row.retry_count || 0),
    maxRetries: Number(row.max_retries ?? 1),
    timeoutMs: Number(row.timeout_ms || 60000),
    checkpoint: safeJsonParse<Record<string, unknown>>(row.checkpoint_json, {}),
    idempotencyKey: row.idempotency_key || null,
    budgetCapUsd: Number(row.budget_cap_usd || 0.35),
    estimatedCostUsd: Number(row.estimated_cost_usd || 0),
    actualCostUsd: Number(row.actual_cost_usd || 0),
    promptTokens: Number(row.prompt_tokens || 0),
    completionTokens: Number(row.completion_tokens || 0),
    outputSummary: row.output_summary || '',
    errorMessage: row.error_message || null,
    cancelRequested: Boolean(row.cancel_requested),
    startedAt: row.started_at,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function wouldCreateCycle(workspaceId: string, taskId: string, newDependsOnId: string): boolean {
  if (taskId === newDependsOnId) return true;
  const edges = db
    .prepare(`SELECT task_id, depends_on_task_id FROM workspace_task_dependencies WHERE workspace_id = ?`)
    .all(workspaceId) as Array<{ task_id: string; depends_on_task_id: string }>;

  const adj = new Map<string, string[]>();
  for (const e of edges) {
    const arr = adj.get(e.task_id) || [];
    arr.push(e.depends_on_task_id);
    adj.set(e.task_id, arr);
  }
  const visited = new Set<string>();
  const stack = [newDependsOnId];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === taskId) return true;
    if (visited.has(cur)) continue;
    visited.add(cur);
    for (const next of adj.get(cur) || []) {
      stack.push(next);
    }
  }
  return false;
}

export function setTaskDependencies(
  userId: string,
  workspaceId: string,
  taskId: string,
  dependsOnTaskIds: string[]
): void {
  assertMasterWorkspaceOwnership(userId, workspaceId);
  const existingTask = db
    .prepare(`SELECT id FROM workspace_tasks WHERE id = ? AND workspace_id = ? AND user_id = ?`)
    .get(taskId, workspaceId, userId);
  if (!existingTask) throw new Error('Task not found in workspace.');

  const cleanIds = Array.from(new Set((dependsOnTaskIds || []).map(String).filter(Boolean)));
  for (const depId of cleanIds) {
    const depRow = db
      .prepare(`SELECT id FROM workspace_tasks WHERE id = ? AND workspace_id = ? AND user_id = ?`)
      .get(depId, workspaceId, userId);
    if (!depRow) {
      throw new Error(`Dependency task "${depId}" does not exist in this workspace.`);
    }
    if (wouldCreateCycle(workspaceId, taskId, depId)) {
      throw new Error('Circular task dependency detected.');
    }
  }

  withSqliteBusyRetry(() =>
    db.transaction(() => {
      db.prepare(`DELETE FROM workspace_task_dependencies WHERE task_id = ? AND workspace_id = ?`).run(
        taskId,
        workspaceId
      );
      const ins = db.prepare(
        `INSERT OR IGNORE INTO workspace_task_dependencies (task_id, depends_on_task_id, workspace_id) VALUES (?, ?, ?)`
      );
      for (const depId of cleanIds) {
        ins.run(taskId, depId, workspaceId);
      }
    }).immediate()
  );
}

export function createWorkspaceTask(
  userId: string,
  workspaceId: string,
  input: {
    title: string;
    description?: string;
    objective?: string;
    parentTaskId?: string | null;
    priority?: WorkspaceTaskPriority;
    dueDate?: string | null;
    assignedAgentId?: string | null;
    selectedToolIds?: string[];
    dependsOnTaskIds?: string[];
    maxRetries?: number;
    timeoutMs?: number;
    budgetCapUsd?: number;
    idempotencyKey?: string | null;
    initialStatus?: 'draft' | 'queued';
  }
): WorkspaceTaskRecord {
  const ws = assertMasterWorkspaceOwnership(userId, workspaceId);

  // Idempotency return if key already created a task in this workspace
  if (input.idempotencyKey && input.idempotencyKey.trim()) {
    const existing = db
      .prepare(
        `SELECT * FROM workspace_tasks WHERE workspace_id = ? AND user_id = ? AND idempotency_key = ?`
      )
      .get(workspaceId, userId, input.idempotencyKey.trim()) as RawWorkspaceTaskRow | undefined;
    if (existing) {
      return mapTaskRow(existing);
    }
  }

  const title = String(input.title || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (title.length < 2) {
    throw new Error('Task title must be at least 2 characters.');
  }

  let parentTaskId: string | null = null;
  if (input.parentTaskId) {
    const parentRow = db
      .prepare(`SELECT id FROM workspace_tasks WHERE id = ? AND workspace_id = ? AND user_id = ?`)
      .get(input.parentTaskId, workspaceId, userId);
    if (!parentRow) throw new Error('Invalid parent task reference.');
    parentTaskId = input.parentTaskId;
  }

  const agents = listAgentsForUser(userId);
  const assignedAgent = input.assignedAgentId
    ? agents.find((a) => a.id === input.assignedAgentId)
    : undefined;

  const allowedToolSet = new Set(ws.allowedToolIds);
  const selectedToolIds = Array.isArray(input.selectedToolIds)
    ? Array.from(
        new Set(
          input.selectedToolIds
            .map(String)
            .filter((tid) => (allowedToolSet.size === 0 || allowedToolSet.has(tid)) && Boolean(getToolSpec(tid)))
        )
      )
    : [];

  const priority: WorkspaceTaskPriority = VALID_PRIORITIES.has(input.priority as WorkspaceTaskPriority)
    ? (input.priority as WorkspaceTaskPriority)
    : 'medium';
  const status: WorkspaceTaskStatus = input.initialStatus === 'queued' ? 'queued' : 'draft';
  const maxRetries = Math.max(0, Math.min(3, Math.round(Number(input.maxRetries ?? 1))));
  const timeoutMs = Math.max(5000, Math.min(180000, Math.round(Number(input.timeoutMs ?? 60000))));
  const budgetCapUsd = Math.max(
    0.01,
    Math.min(ws.budgetLimitUsd, Number(input.budgetCapUsd) || Math.min(ws.budgetLimitUsd, 0.5))
  );

  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO workspace_tasks (
      id, workspace_id, user_id, parent_task_id, title, description, objective, status, priority, due_date,
      assigned_agent_id, assigned_agent_name, selected_tool_ids_json, retry_count, max_retries, timeout_ms,
      checkpoint_json, idempotency_key, budget_cap_usd, estimated_cost_usd, actual_cost_usd,
      prompt_tokens, completion_tokens, output_summary, cancel_requested, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, 0, 0, 0, 0, '', 0, ?, ?)
  `).run(
    id,
    workspaceId,
    userId,
    parentTaskId,
    title,
    String(input.description || '').trim().slice(0, 3000),
    String(input.objective || ws.objective || title).trim().slice(0, 1500),
    status,
    priority,
    input.dueDate ? String(input.dueDate).slice(0, 20) : null,
    assignedAgent?.id || null,
    assignedAgent?.name || null,
    JSON.stringify(selectedToolIds),
    maxRetries,
    timeoutMs,
    JSON.stringify({ stage: status, createdAt: now }),
    input.idempotencyKey?.trim() || null,
    Number(budgetCapUsd.toFixed(4)),
    now,
    now
  );

  if (Array.isArray(input.dependsOnTaskIds) && input.dependsOnTaskIds.length > 0) {
    setTaskDependencies(userId, workspaceId, id, input.dependsOnTaskIds);
  }

  recordWorkspaceActivity({
    workspaceId,
    userId,
    actorType: 'user',
    actorId: userId,
    eventType: 'task_created',
    title: `Created task "${title}"`,
    summary: `Priority: ${priority}${assignedAgent ? ` · Assignee: ${assignedAgent.name}` : ''}`,
    metadata: { taskId: id, priority, status },
  });

  if (status === 'queued') {
    emitWorkspaceEvent({
      type: 'task_queued',
      workspaceId,
      taskId: id,
      title: `Task queued: ${title}`,
      agentId: assignedAgent?.id || null,
      agentName: assignedAgent?.name || null,
    });
  }

  return getWorkspaceTaskDetail(userId, workspaceId, id).task;
}

export function listWorkspaceTasks(
  userId: string,
  workspaceId: string,
  filters: { status?: string; search?: string } = {}
): WorkspaceTaskRecord[] {
  assertMasterWorkspaceOwnership(userId, workspaceId, { allowArchived: true, allowSuspended: true });
  const where = ['workspace_id = ?', 'user_id = ?'];
  const params: Array<string> = [workspaceId, userId];

  if (filters.status && VALID_STATUSES.has(filters.status as WorkspaceTaskStatus)) {
    where.push('status = ?');
    params.push(filters.status);
  }
  if (filters.search && filters.search.trim()) {
    where.push('(title LIKE ? OR description LIKE ?)');
    const q = `%${filters.search.trim()}%`;
    params.push(q, q);
  }

  const rows = db
    .prepare(
      `SELECT * FROM workspace_tasks WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT 200`
    )
    .all(...params) as RawWorkspaceTaskRow[];
  return rows.map(mapTaskRow);
}

export function getWorkspaceTaskDetail(userId: string, workspaceId: string, taskId: string): {
  task: WorkspaceTaskRecord;
  executions: WorkspaceTaskExecutionRecord[];
  pendingApprovals: Array<Record<string, unknown>>;
  artifacts: Array<Record<string, unknown>>;
  subtasks: WorkspaceTaskRecord[];
} {
  assertMasterWorkspaceOwnership(userId, workspaceId, { allowArchived: true, allowSuspended: true });
  const row = db
    .prepare(`SELECT * FROM workspace_tasks WHERE id = ? AND workspace_id = ? AND user_id = ?`)
    .get(taskId, workspaceId, userId) as RawWorkspaceTaskRow | undefined;
  if (!row) {
    throw new Error('Workspace task not found or access denied.');
  }

  const execRows = db
    .prepare(
      `SELECT * FROM workspace_task_executions WHERE task_id = ? AND workspace_id = ? AND user_id = ? ORDER BY attempt_number DESC`
    )
    .all(taskId, workspaceId, userId) as Array<{
    id: string;
    task_id: string;
    workspace_id: string;
    attempt_number: number;
    run_id: string | null;
    agent_id: string | null;
    provider_id: string | null;
    model_id: string | null;
    status: string;
    step_summary: string;
    checkpoint_stage: string;
    usage_json: string;
    estimated_cost_usd: number;
    actual_cost_usd: number;
    duration_ms: number;
    error_message: string | null;
    started_at: string;
    completed_at: string | null;
  }>;

  const approvals = db
    .prepare(
      `SELECT * FROM tool_approvals WHERE user_id = ? AND workspace_id = ? AND workspace_task_id = ? ORDER BY created_at DESC LIMIT 20`
    )
    .all(userId, workspaceId, taskId) as Array<Record<string, unknown>>;

  const artifacts = db
    .prepare(
      `SELECT id, name, artifact_type, mime_type, file_ext, size_bytes, version_number, summary, created_at
       FROM workspace_artifacts
       WHERE workspace_id = ? AND user_id = ? AND source_task_id = ?
       ORDER BY created_at DESC`
    )
    .all(workspaceId, userId, taskId) as Array<Record<string, unknown>>;

  const subtaskRows = db
    .prepare(`SELECT * FROM workspace_tasks WHERE parent_task_id = ? AND workspace_id = ? AND user_id = ?`)
    .all(taskId, workspaceId, userId) as RawWorkspaceTaskRow[];

  return {
    task: mapTaskRow(row),
    executions: execRows.map((e) => ({
      id: e.id,
      taskId: e.task_id,
      workspaceId: e.workspace_id,
      attemptNumber: Number(e.attempt_number || 1),
      runId: e.run_id,
      agentId: e.agent_id,
      providerId: e.provider_id,
      modelId: e.model_id,
      status: e.status,
      stepSummary: e.step_summary,
      checkpointStage: e.checkpoint_stage,
      usage: safeJsonParse<Record<string, unknown>>(e.usage_json, {}),
      estimatedCostUsd: Number(e.estimated_cost_usd || 0),
      actualCostUsd: Number(e.actual_cost_usd || 0),
      durationMs: Number(e.duration_ms || 0),
      errorMessage: e.error_message,
      startedAt: e.started_at,
      completedAt: e.completed_at,
    })),
    pendingApprovals: approvals,
    artifacts,
    subtasks: subtaskRows.map(mapTaskRow),
  };
}

export function updateWorkspaceTask(
  userId: string,
  workspaceId: string,
  taskId: string,
  patch: {
    title?: string;
    description?: string;
    priority?: WorkspaceTaskPriority;
    dueDate?: string | null;
    assignedAgentId?: string | null;
    selectedToolIds?: string[];
    dependsOnTaskIds?: string[];
    status?: WorkspaceTaskStatus;
    budgetCapUsd?: number;
  }
): WorkspaceTaskRecord {
  const ws = assertMasterWorkspaceOwnership(userId, workspaceId);
  const current = getWorkspaceTaskDetail(userId, workspaceId, taskId).task;

  const title =
    patch.title !== undefined ? String(patch.title).replace(/\s+/g, ' ').trim().slice(0, 200) : current.title;
  if (title.length < 2) throw new Error('Task title must be at least 2 characters.');

  const priority =
    patch.priority && VALID_PRIORITIES.has(patch.priority) ? patch.priority : current.priority;

  const agents = listAgentsForUser(userId);
  let assignedAgentId = current.assignedAgentId;
  let assignedAgentName = current.assignedAgentName;
  if (patch.assignedAgentId !== undefined) {
    if (!patch.assignedAgentId) {
      assignedAgentId = null;
      assignedAgentName = null;
    } else {
      const found = agents.find((a) => a.id === patch.assignedAgentId);
      if (!found) throw new Error('Assigned agent not found.');
      assignedAgentId = found.id;
      assignedAgentName = found.name;
    }
  }

  let nextStatus = current.status;
  if (patch.status && VALID_STATUSES.has(patch.status)) {
    // Prevent moving directly into running/completed without execution engine unless toggling draft <-> queued/cancelled
    if (['draft', 'queued', 'cancelled'].includes(patch.status)) {
      nextStatus = patch.status;
    }
  }

  const allowedToolSet = new Set(ws.allowedToolIds);
  const selectedToolIds = Array.isArray(patch.selectedToolIds)
    ? patch.selectedToolIds.filter((tid) => (allowedToolSet.size === 0 || allowedToolSet.has(tid)) && Boolean(getToolSpec(tid)))
    : current.selectedToolIds;

  const budgetCapUsd =
    patch.budgetCapUsd !== undefined && Number.isFinite(Number(patch.budgetCapUsd))
      ? Math.max(0.01, Math.min(ws.budgetLimitUsd, Number(patch.budgetCapUsd)))
      : current.budgetCapUsd;

  db.prepare(`
    UPDATE workspace_tasks
    SET title = ?, description = ?, priority = ?, due_date = ?, assigned_agent_id = ?, assigned_agent_name = ?,
        selected_tool_ids_json = ?, status = ?, budget_cap_usd = ?, updated_at = ?
    WHERE id = ? AND workspace_id = ? AND user_id = ?
  `).run(
    title,
    patch.description !== undefined ? String(patch.description).trim().slice(0, 3000) : current.description,
    priority,
    patch.dueDate !== undefined ? patch.dueDate : current.dueDate,
    assignedAgentId,
    assignedAgentName,
    JSON.stringify(selectedToolIds),
    nextStatus,
    Number(budgetCapUsd.toFixed(4)),
    new Date().toISOString(),
    taskId,
    workspaceId,
    userId
  );

  if (Array.isArray(patch.dependsOnTaskIds)) {
    setTaskDependencies(userId, workspaceId, taskId, patch.dependsOnTaskIds);
  }

  return getWorkspaceTaskDetail(userId, workspaceId, taskId).task;
}

export function cancelWorkspaceTask(
  userId: string,
  workspaceId: string,
  taskId: string
): WorkspaceTaskRecord {
  assertMasterWorkspaceOwnership(userId, workspaceId);
  const task = getWorkspaceTaskDetail(userId, workspaceId, taskId).task;
  if (task.status === 'completed' || task.status === 'cancelled') {
    return task;
  }

  const ctrl = activeTaskControllers.get(taskId);
  if (ctrl) {
    ctrl.abort();
  }

  const now = new Date().toISOString();
  db.prepare(`
    UPDATE workspace_tasks
    SET cancel_requested = 1,
        status = 'cancelled',
        checkpoint_json = ?,
        completed_at = COALESCE(completed_at, ?),
        updated_at = ?
    WHERE id = ? AND workspace_id = ? AND user_id = ?
  `).run(
    JSON.stringify({ ...task.checkpoint, stage: 'cancelled', cancelledAt: now }),
    now,
    now,
    taskId,
    workspaceId,
    userId
  );

  db.prepare(`
    UPDATE workspace_task_executions
    SET status = 'cancelled', completed_at = COALESCE(completed_at, ?), checkpoint_stage = 'cancelled'
    WHERE task_id = ? AND workspace_id = ? AND status IN ('running', 'queued')
  `).run(now, taskId, workspaceId);

  emitWorkspaceEvent({
    type: 'task_cancelled',
    workspaceId,
    taskId,
    title: `Cancelled task "${task.title}"`,
  });

  recordWorkspaceActivity({
    workspaceId,
    userId,
    actorType: 'user',
    actorId: userId,
    eventType: 'task_cancelled',
    title: `Cancelled task "${task.title}"`,
  });

  return getWorkspaceTaskDetail(userId, workspaceId, taskId).task;
}

/**
 * Crash-recovery hook invoked on server startup.
 * Moves any workspace tasks interrupted mid-flight (planning / running) cleanly back to 'queued'
 * or 'failed' with a recoverable checkpoint rather than leaving dangling zombie executions.
 */
export function recoverInterruptedWorkspaceTasks(): {
  requeued: number;
  failed: number;
} {
  const interrupted = db
    .prepare(
      `SELECT id, workspace_id, user_id, title, retry_count, max_retries, checkpoint_json
       FROM workspace_tasks
       WHERE status IN ('planning', 'running')`
    )
    .all() as Array<{
    id: string;
    workspace_id: string;
    user_id: string;
    title: string;
    retry_count: number;
    max_retries: number;
    checkpoint_json: string;
  }>;

  if (interrupted.length === 0) {
    return { requeued: 0, failed: 0 };
  }

  let requeued = 0;
  let failed = 0;
  const now = new Date().toISOString();

  for (const row of interrupted) {
    const prevCheckpoint = safeJsonParse<Record<string, unknown>>(row.checkpoint_json, {});
    const canRetry = Number(row.retry_count || 0) < Number(row.max_retries ?? 1);
    const nextStatus: WorkspaceTaskStatus = canRetry ? 'queued' : 'failed';

    db.prepare(`
      UPDATE workspace_tasks
      SET status = ?,
          error_message = ?,
          checkpoint_json = ?,
          updated_at = ?
      WHERE id = ?
    `).run(
      nextStatus,
      canRetry
        ? 'Interrupted by server restart; queued cleanly for retry.'
        : 'Interrupted by server restart after reaching retry limit.',
      JSON.stringify({
        ...prevCheckpoint,
        stage: nextStatus,
        recoveredAt: now,
        interruptedDuringRestart: true,
      }),
      now,
      row.id
    );

    db.prepare(`
      UPDATE workspace_task_executions
      SET status = 'interrupted', completed_at = COALESCE(completed_at, ?), error_message = 'Server restarted during execution.'
      WHERE task_id = ? AND status = 'running'
    `).run(now, row.id);

    recordWorkspaceActivity({
      workspaceId: row.workspace_id,
      userId: row.user_id,
      actorType: 'system',
      eventType: 'task_recovered',
      title: `Recovered interrupted task "${row.title}"`,
      summary: `Transitioned cleanly to ${nextStatus} after server startup recovery.`,
      metadata: { taskId: row.id, nextStatus },
    });

    if (canRetry) requeued += 1;
    else failed += 1;
  }

  return { requeued, failed };
}

function updateTaskCheckpoint(
  taskId: string,
  userId: string,
  status: WorkspaceTaskStatus,
  checkpoint: Record<string, unknown>,
  extra: {
    errorMessage?: string | null;
    outputSummary?: string;
    startedAt?: string | null;
    completedAt?: string | null;
    promptTokens?: number;
    completionTokens?: number;
    actualCostUsd?: number;
    estimatedCostUsd?: number;
    assignedAgentId?: string | null;
    assignedAgentName?: string | null;
    retryCount?: number;
  } = {}
): void {
  const now = new Date().toISOString();
  db.prepare(`
    UPDATE workspace_tasks
    SET status = ?,
        checkpoint_json = ?,
        error_message = COALESCE(?, error_message),
        output_summary = COALESCE(?, output_summary),
        started_at = COALESCE(?, started_at),
        completed_at = COALESCE(?, completed_at),
        prompt_tokens = COALESCE(?, prompt_tokens),
        completion_tokens = COALESCE(?, completion_tokens),
        actual_cost_usd = COALESCE(?, actual_cost_usd),
        estimated_cost_usd = COALESCE(?, estimated_cost_usd),
        assigned_agent_id = COALESCE(?, assigned_agent_id),
        assigned_agent_name = COALESCE(?, assigned_agent_name),
        retry_count = COALESCE(?, retry_count),
        updated_at = ?
    WHERE id = ? AND user_id = ?
  `).run(
    status,
    JSON.stringify(checkpoint),
    extra.errorMessage !== undefined ? extra.errorMessage : null,
    extra.outputSummary !== undefined ? extra.outputSummary : null,
    extra.startedAt !== undefined ? extra.startedAt : null,
    extra.completedAt !== undefined ? extra.completedAt : null,
    extra.promptTokens !== undefined ? extra.promptTokens : null,
    extra.completionTokens !== undefined ? extra.completionTokens : null,
    extra.actualCostUsd !== undefined ? extra.actualCostUsd : null,
    extra.estimatedCostUsd !== undefined ? extra.estimatedCostUsd : null,
    extra.assignedAgentId !== undefined ? extra.assignedAgentId : null,
    extra.assignedAgentName !== undefined ? extra.assignedAgentName : null,
    extra.retryCount !== undefined ? extra.retryCount : null,
    now,
    taskId,
    userId
  );
}

export interface RunWorkspaceTaskOptions {
  userRole?: 'admin' | 'user';
  planTier?: PlanTier;
  presetId?: PresetId;
  preferredProvider?: ProviderId;
  googleWorkspaceToken?: string;
  approvalId?: string;
  forceRetry?: boolean;
  /** Optional adapter overrides for testing or custom providers */
  adapterOverrides?: Partial<Record<ProviderId, AIProviderAdapter>>;
  /** Optional explicit tool invocation args keyed by toolId for deterministic tool execution */
  toolInvocations?: Array<{ toolId: string; args: Record<string, unknown> }>;
  /** Optional timeout override in ms */
  timeoutMsOverride?: number;
}

export interface RunWorkspaceTaskResult {
  task: WorkspaceTaskRecord;
  executionStatus: 'completed' | 'awaiting_approval' | 'failed' | 'cancelled';
  approvalId?: string;
  artifactId?: string;
  outputText?: string;
}

function resolveWorkspaceSpecialistAndPreset(
  userId: string,
  ws: MasterWorkspaceRecord,
  preferredAgentId?: string | null
): {
  agentPreset: AgentWorkspace;
  agents: AgentDefinition[];
  leadAgent: AgentDefinition;
} {
  const agentPreset = getWorkspaceByIdForUser(ws.agentPresetId, userId);
  const allAgents = listAgentsForUser(userId);
  const allowedSet = new Set(ws.allowedAgentIds);
  const scopedAgents =
    allowedSet.size > 0
      ? allAgents.filter((a) => allowedSet.has(a.id) && a.isEnabled)
      : resolveActiveWorkspaceAgents(userId, agentPreset);
  const pool = scopedAgents.length > 0 ? scopedAgents : resolveActiveWorkspaceAgents(userId, agentPreset);
  const leadAgent =
    (preferredAgentId ? pool.find((a) => a.id === preferredAgentId) : undefined) ||
    pool.find((a) => a.id !== 'agent-auditor') ||
    pool[0];
  return { agentPreset, agents: pool, leadAgent };
}

function checkPreExecutionGuards(
  userId: string,
  userRole: 'admin' | 'user',
  ws: MasterWorkspaceRecord,
  task: WorkspaceTaskRecord
): void {
  assertWorkspacesEnabledForUser(userId, userRole);

  if (getSetting('global_ai_kill_switch', 'false') === 'true') {
    throw new Error('Global AI execution kill switch is active.');
  }

  // Enforce incomplete dependencies
  if (task.dependsOnTaskIds.length > 0) {
    const rows = db
      .prepare(
        `SELECT id, title, status FROM workspace_tasks
         WHERE workspace_id = ? AND user_id = ? AND id IN (${task.dependsOnTaskIds.map(() => '?').join(',')})`
      )
      .all(ws.id, userId, ...task.dependsOnTaskIds) as Array<{ id: string; title: string; status: string }>;
    const unfinished = rows.filter((r) => r.status !== 'completed');
    if (unfinished.length > 0) {
      throw new Error(
        `Blocked by incomplete dependency task(s): ${unfinished.map((u) => `"${u.title}" (${u.status})`).join(', ')}`
      );
    }
  }

  // Enforce workspace total budget cap
  if (ws.spentUsd >= ws.budgetLimitUsd) {
    throw new Error(
      `Workspace budget limit reached ($${ws.spentUsd.toFixed(4)} / $${ws.budgetLimitUsd.toFixed(2)}). Increase budget limit in Settings to continue.`
    );
  }

  // Enforce workspace daily spend limit
  const dailySpent = getWorkspaceDailySpentUsd(userId, ws.id);
  if (dailySpent >= ws.dailyLimitUsd) {
    throw new Error(
      `Workspace daily spend limit reached ($${dailySpent.toFixed(4)} / $${ws.dailyLimitUsd.toFixed(2)}).`
    );
  }

  // Enforce platform daily safety quota
  const quota = checkAndConsumeDailyQuota({
    userId,
    userRole,
    kind: 'chat',
    estimatedCostUsd: 0.002,
  });
  if (!quota.allowed) {
    throw new Error(quota.reason || 'Daily safety quota exceeded.');
  }
}

export async function runWorkspaceTask(
  userId: string,
  workspaceId: string,
  taskId: string,
  options: RunWorkspaceTaskOptions = {}
): Promise<RunWorkspaceTaskResult> {
  const userRole = options.userRole || 'user';
  const ws = assertMasterWorkspaceOwnership(userId, workspaceId);
  const initialDetail = getWorkspaceTaskDetail(userId, workspaceId, taskId);
  let task = initialDetail.task;

  // Idempotency guard: do not re-bill an already completed task unless forceRetry is true
  if (task.status === 'completed' && !options.forceRetry) {
    return {
      task,
      executionStatus: 'completed',
      outputText: task.outputSummary,
    };
  }
  if (task.status === 'running' || task.status === 'planning') {
    throw new Error('Task is already executing.');
  }

  checkPreExecutionGuards(userId, userRole, ws, task);

  const creditSummary = getUserCreditSummary(userId);
  const effectivePlan: PlanTier = options.planTier || creditSummary.planId || 'free';
  const presetId: PresetId = options.presetId || 'zapp-reason';

  const requestId = `ws_task:${taskId}:${Date.now()}`;
  const planRecord = getPlanById(effectivePlan);
  const estimate = estimateRequestCredits({
    plan: planRecord,
    presetId,
    promptText: `${task.title}\n${task.description || ''}\n${task.objective || ''}`,
    attachmentCount: 0,
    totalDocChars: 0,
    hasVisionAttachment: false,
    hasBinaryDocument: false,
    isAdmin: userRole === 'admin',
  });
  const estimatedCredits = estimate.estimatedCredits;

  if (userRole !== 'admin') {
    reserveCreditsAtomic({
      userId,
      requestId,
      estimatedCredits: Math.min(creditSummary.totalRemaining > 0 ? estimatedCredits : 0, Math.max(0, creditSummary.totalRemaining)),
      taskCategory: 'research',
      userVisibleLabel: `Workspace task: ${task.title.slice(0, 60)}`,
    });
  }

  const execAttemptNumber = initialDetail.executions.length + 1;
  const execId = crypto.randomUUID();
  const startedAt = new Date().toISOString();
  const startMs = Date.now();
  const effectiveTimeoutMs = Math.max(50, Math.min(180000, Number(options.timeoutMsOverride || task.timeoutMs || 60000)));
  const controller = new AbortController();
  activeTaskControllers.set(taskId, controller);
  let timedOut = false;
  const timeoutHandle = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, effectiveTimeoutMs);

  const { agentPreset, agents, leadAgent } = resolveWorkspaceSpecialistAndPreset(
    userId,
    ws,
    task.assignedAgentId
  );

  db.prepare(`
    INSERT INTO workspace_task_executions (
      id, task_id, workspace_id, user_id, attempt_number, agent_id, status, step_summary, checkpoint_stage, started_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'running', 'Initializing task execution...', 'planning', ?)
  `).run(execId, taskId, workspaceId, userId, execAttemptNumber, leadAgent?.id || null, startedAt);

  updateTaskCheckpoint(
    taskId,
    userId,
    'planning',
    {
      stage: 'planning',
      attemptNumber: execAttemptNumber,
      startedAt,
    },
    {
      startedAt,
      errorMessage: null,
      assignedAgentId: leadAgent?.id || null,
      assignedAgentName: leadAgent?.name || null,
    }
  );

  emitWorkspaceEvent({
    type: 'planning_started',
    workspaceId,
    taskId,
    title: `Planning task "${task.title}"`,
    agentId: leadAgent?.id || null,
    agentName: leadAgent?.name || null,
  });

  try {
    if (controller.signal.aborted) {
      throw new Error(timedOut ? `Task timed out after ${effectiveTimeoutMs}ms.` : 'Task execution cancelled.');
    }

    // Gather verified workspace knowledge & files
    const wsContext = searchWorkspaceContextForExecution(userId, workspaceId, `${task.title} ${task.description}`);
    const knowledgePrompt =
      wsContext.confirmedKnowledge.length > 0
        ? `Confirmed Workspace Knowledge:\n${wsContext.confirmedKnowledge
            .map((k) => `- [${k.kind.toUpperCase()}] ${k.title}: ${k.content.slice(0, 600)}`)
            .join('\n')}`
        : '';
    const filePrompt =
      wsContext.documentExcerpts.length > 0
        ? `Relevant Workspace Files:\n${wsContext.documentExcerpts
            .map((d) => `- ${d.filename}: ${d.text}`)
            .join('\n')}`
        : '';

    const fullObjectivePrompt = [
      `Workspace: ${ws.name} (${ws.workspaceType})`,
      `Workspace Objective: ${ws.objective}`,
      ws.customInstructions ? `Workspace Charter: ${ws.customInstructions}` : '',
      `Task Title: ${task.title}`,
      task.description ? `Task Instructions: ${task.description}` : '',
      knowledgePrompt,
      filePrompt,
    ]
      .filter(Boolean)
      .join('\n\n');

    const classification = classifyRequest({
      presetId,
      userMessage: fullObjectivePrompt,
      history: [],
      systemInstruction: ws.customInstructions || '',
      attachments: [],
      webResearchRequested: task.selectedToolIds.includes('web_search'),
    });

    // Step 1: Plan execution cleanly (uses LLM planner when available, deterministic fallback otherwise)
    let planSummary = `Assigned ${leadAgent?.name || 'Specialist Agent'} to execute "${task.title}".`;
    try {
      const planned = await planOrchestrationTask({
        userId,
        planTier: effectivePlan,
        presetId,
        workspace: agentPreset,
        availableAgents: agents,
        requestedMode: 'single',
        userMessage: task.title + (task.description ? `\n${task.description}` : ''),
        history: [],
        attachments: [],
        classification,
        webResearchRequested: task.selectedToolIds.includes('web_search'),
        signal: controller.signal,
        adapterOverrides: options.adapterOverrides,
      });
      if (planned?.plan?.rationale) {
        planSummary = planned.plan.rationale;
      }
      if (planned.plannerCostUsd > 0 || planned.plannerPromptTokens > 0) {
        recordWorkspaceUsageEntry({
          workspaceId,
          userId,
          taskId,
          agentId: 'agent-architect',
          providerId: planned.plannerProviderId,
          modelId: planned.plannerModelId,
          promptTokens: planned.plannerPromptTokens,
          completionTokens: planned.plannerCompletionTokens,
          costUsd: planned.plannerCostUsd,
          isEstimated: true,
          durationMs: planned.plannerDurationMs,
        });
      }
    } catch {
      // Deterministic plan fallback stays valid when planner model is unavailable
    }

    if (controller.signal.aborted) {
      throw new Error(timedOut ? `Task timed out after ${effectiveTimeoutMs}ms.` : 'Task execution cancelled.');
    }

    emitWorkspaceEvent({
      type: 'plan_completed',
      workspaceId,
      taskId,
      title: `Plan ready for "${task.title}"`,
      detail: planSummary,
      agentId: leadAgent?.id || null,
      agentName: leadAgent?.name || null,
    });

    updateTaskCheckpoint(taskId, userId, 'running', {
      stage: 'running',
      attemptNumber: execAttemptNumber,
      planSummary,
    });

    emitWorkspaceEvent({
      type: 'task_running',
      workspaceId,
      taskId,
      title: `${leadAgent?.name || 'Agent'} executing "${task.title}"`,
      agentId: leadAgent?.id || null,
      agentName: leadAgent?.name || null,
    });

    // Step 2: Execute explicit workspace-bound tools (if configured on task or options)
    const toolEvidenceParts: string[] = [];
    const allowedWorkspaceTools = new Set(ws.allowedToolIds);
    const invocations =
      options.toolInvocations && options.toolInvocations.length > 0
        ? options.toolInvocations
        : [];

    for (const inv of invocations) {
      if (controller.signal.aborted) {
        throw new Error(timedOut ? `Task timed out after ${effectiveTimeoutMs}ms.` : 'Task execution cancelled.');
      }
      if (allowedWorkspaceTools.size > 0 && !allowedWorkspaceTools.has(inv.toolId)) {
        throw new Error(`Tool "${inv.toolId}" is not enabled in workspace "${ws.name}".`);
      }

      emitWorkspaceEvent({
        type: 'tool_invoked',
        workspaceId,
        taskId,
        title: `Invoking tool: ${inv.toolId}`,
        toolId: inv.toolId,
        agentId: leadAgent?.id || null,
        agentName: leadAgent?.name || null,
      });

      const outcome = await executeRegisteredTool(
        {
          userId,
          userRole,
          agentId: leadAgent?.id || null,
          workspaceId,
          workspaceTaskId: taskId,
          approvalId: options.approvalId || undefined,
          workspaceToolPermissions: agentPreset.toolPermissions,
          googleWorkspaceToken: options.googleWorkspaceToken,
          signal: controller.signal,
        },
        inv.toolId,
        inv.args || {}
      );

      recordWorkspaceUsageEntry({
        workspaceId,
        userId,
        taskId,
        agentId: leadAgent?.id || null,
        toolId: inv.toolId,
        promptTokens: 0,
        completionTokens: 0,
        costUsd: 0,
        isEstimated: true,
        durationMs: outcome.durationMs,
      });

      if (outcome.status === 'pending_approval' && outcome.approvalId) {
        const nowIso = new Date().toISOString();
        updateTaskCheckpoint(taskId, userId, 'awaiting_approval', {
          stage: 'awaiting_approval',
          attemptNumber: execAttemptNumber,
          pendingApprovalId: outcome.approvalId,
          pendingToolId: inv.toolId,
          pendingArgs: inv.args || {},
          remainingInvocations: invocations.slice(invocations.indexOf(inv) + 1),
        });
        db.prepare(`
          UPDATE workspace_task_executions
          SET status = 'awaiting_approval', step_summary = ?, checkpoint_stage = 'awaiting_approval', completed_at = ?
          WHERE id = ?
        `).run(`Waiting for human approval on ${inv.toolId}`, nowIso, execId);

        emitWorkspaceEvent({
          type: 'awaiting_approval',
          workspaceId,
          taskId,
          title: `Approval required for "${inv.toolId}"`,
          detail: outcome.summary,
          toolId: inv.toolId,
          approvalId: outcome.approvalId,
        });

        recordWorkspaceActivity({
          workspaceId,
          userId,
          actorType: 'system',
          eventType: 'approval_requested',
          title: `Task "${task.title}" paused for human approval`,
          summary: outcome.summary,
          metadata: { taskId, toolId: inv.toolId, approvalId: outcome.approvalId },
        });

        if (userRole !== 'admin') {
          refundReservationAtomic({ userId, requestId, reason: 'Paused pending human tool approval' });
        }

        return {
          task: getWorkspaceTaskDetail(userId, workspaceId, taskId).task,
          executionStatus: 'awaiting_approval',
          approvalId: outcome.approvalId,
        };
      }

      if (outcome.status === 'denied' || outcome.status === 'blocked' || outcome.status === 'failed') {
        throw new Error(outcome.error || outcome.summary || `Tool ${inv.toolId} failed.`);
      }

      toolEvidenceParts.push(
        `Tool "${inv.toolId}" output: ${outcome.summary}${
          outcome.data ? `\nData: ${JSON.stringify(outcome.data).slice(0, 1500)}` : ''
        }`
      );
    }

    // Enforce remaining workspace budget before main model inference
    const refreshedWs = assertMasterWorkspaceOwnership(userId, workspaceId);
    if (refreshedWs.spentUsd >= refreshedWs.budgetLimitUsd) {
      throw new Error('Workspace budget cap reached before specialist generation.');
    }

    const modelPref =
      ws.preferredModels[leadAgent?.id || ''] ||
      (leadAgent?.preferredProviderId
        ? { providerId: leadAgent.preferredProviderId, modelId: leadAgent.preferredModelId || undefined }
        : {});

    const aiResponse = await runRoutedAIGenerate({
      userId,
      planTier: effectivePlan,
      presetId,
      preferredProvider: (options.preferredProvider || modelPref.providerId) as ProviderId | undefined,
      preferredModel: modelPref.modelId,
      bypassInFlightLock: true,
      systemInstruction: [
        leadAgent?.systemInstructions || 'You are a rigorous specialist AI agent completing a project task.',
        `Output clean structured Markdown with concrete findings, decisions, and next actions.`,
      ].join('\n'),
      saDomains: ['business', 'compliance'],
      history: [],
      userMessage: [
        fullObjectivePrompt,
        toolEvidenceParts.length > 0 ? `Verified Tool Results:\n${toolEvidenceParts.join('\n\n')}` : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
      attachments: [],
      webResearchRequested:
        task.selectedToolIds.includes('web_search') && !options.adapterOverrides,
      signal: controller.signal,
      adapterOverrides: options.adapterOverrides,
    });

    if (controller.signal.aborted) {
      throw new Error(timedOut ? `Task timed out after ${effectiveTimeoutMs}ms.` : 'Task execution cancelled.');
    }

    const genCost = Number(aiResponse.costUsd || 0);
    const isEstimated = aiResponse.costSource !== 'reported';
    const promptTokens = Number(aiResponse.promptTokens || 0);
    const completionTokens = Number(aiResponse.completionTokens || 0);

    recordWorkspaceUsageEntry({
      workspaceId,
      userId,
      taskId,
      agentId: leadAgent?.id || null,
      providerId: aiResponse.provider,
      modelId: aiResponse.model,
      promptTokens,
      completionTokens,
      costUsd: genCost,
      isEstimated,
      durationMs: aiResponse.latencyMs,
    });

    const generatedText = String(aiResponse.fullText || '');

    // Optional Judge QA review when multiple agents exist in workspace
    let reviewNote = '';
    const auditor = agents.find((a) => a.id === 'agent-auditor');
    if (auditor && refreshedWs.spentUsd + genCost < refreshedWs.budgetLimitUsd * 0.9) {
      try {
        const sharedCtx = new SharedContextManager({
          runId: execId,
          userId,
          conversationId: workspaceId,
        });
        const judgeResult = await evaluateWithJudge({
          runId: execId,
          userId,
          planTier: effectivePlan,
          presetId,
          workspace: agentPreset,
          reviewMode: 'single',
          round: 1,
          auditorAgent: auditor,
          activeAgents: agents,
          userMessage: task.title,
          history: [],
          specialistOutputs: [
            {
              execution: {
                id: execId,
                runId: execId,
                subtaskId: taskId,
                agentId: leadAgent.id,
                agentName: leadAgent.name,
                agentRole: leadAgent.role,
                taskTitle: task.title,
                dependsOn: [],
                providerId: aiResponse.provider,
                modelId: aiResponse.model,
                status: 'completed',
                attemptCount: execAttemptNumber,
                promptTokens,
                completionTokens,
                reportedCostUsd: isEstimated ? null : genCost,
                estimatedCostUsd: genCost,
                durationMs: aiResponse.latencyMs,
                summary: generatedText.slice(0, 200),
                errorMessage: null,
                startedAt,
                completedAt: new Date().toISOString(),
              },
              rawText: generatedText,
              citations: aiResponse.citations || [],
              searchExecuted: aiResponse.searchExecuted,
            },
          ],
          sharedContext: sharedCtx,
          budgetRemainingUsd: Math.max(0.01, refreshedWs.budgetLimitUsd - refreshedWs.spentUsd - genCost),
          signal: controller.signal,
          adapterOverrides: options.adapterOverrides,
        });
        if (judgeResult.reports[0]) {
          reviewNote = `\n\n---\n### Quality Review (${judgeResult.reports[0].verdict.toUpperCase()} · ${judgeResult.reports[0].overallScore}/100)\n${judgeResult.reports[0].summary}`;
        }
        if (judgeResult.costUsd > 0 || judgeResult.promptTokens > 0) {
          recordWorkspaceUsageEntry({
            workspaceId,
            userId,
            taskId,
            agentId: auditor.id,
            providerId: judgeResult.traces[0]?.providerId || null,
            modelId: judgeResult.traces[0]?.modelId || null,
            promptTokens: judgeResult.promptTokens,
            completionTokens: judgeResult.completionTokens,
            costUsd: judgeResult.costUsd,
            isEstimated: true,
            durationMs: judgeResult.traces[0]?.latencyMs || 0,
          });
        }
        emitWorkspaceEvent({
          type: 'review_completed',
          workspaceId,
          taskId,
          title: `Quality review complete for "${task.title}"`,
          detail: judgeResult.reports[0]?.summary,
        });
      } catch {
        // Non-fatal if QA pass skipped
      }
    }

    const finalMarkdown = `${generatedText}${reviewNote}`;
    const safeSummary = redactSecretsInText(generatedText.replace(/\s+/g, ' ').trim()).slice(0, 320);

    // Create real deliverable artifact on disk
    const artifact = await createWorkspaceArtifact({
      userId,
      workspaceId,
      sourceTaskId: taskId,
      name: task.title,
      artifactType: 'report',
      content: `# ${task.title}\n\n${finalMarkdown}`,
      summary: safeSummary,
      metadata: {
        providerId: aiResponse.provider,
        modelId: aiResponse.model,
        agentId: leadAgent?.id || null,
      },
    });

    emitWorkspaceEvent({
      type: 'artifact_created',
      workspaceId,
      taskId,
      title: `Deliverable created: ${artifact.name}${artifact.fileExt}`,
      detail: artifact.summary,
    });

    // Save task output to knowledge as pending confirmation (unconfirmed task_output so user can promote or dismiss)
    addWorkspaceKnowledge(userId, workspaceId, {
      kind: 'task_result',
      title: `Result: ${task.title}`,
      content: generatedText.slice(0, 6000),
      sourceType: 'task_output',
      isConfirmed: false,
      sourceTaskId: taskId,
      tags: ['deliverable', leadAgent?.slug || 'agent'],
    });

    const completedAt = new Date().toISOString();
    const durationMs = Date.now() - startMs;

    updateTaskCheckpoint(
      taskId,
      userId,
      'completed',
      {
        stage: 'completed',
        attemptNumber: execAttemptNumber,
        artifactId: artifact.id,
        completedAt,
      },
      {
        outputSummary: safeSummary,
        completedAt,
        promptTokens: task.promptTokens + promptTokens,
        completionTokens: task.completionTokens + completionTokens,
        actualCostUsd: Number((task.actualCostUsd + genCost).toFixed(6)),
        errorMessage: null,
      }
    );

    db.prepare(`
      UPDATE workspace_task_executions
      SET status = 'completed',
          provider_id = ?,
          model_id = ?,
          step_summary = ?,
          checkpoint_stage = 'completed',
          usage_json = ?,
          estimated_cost_usd = ?,
          actual_cost_usd = ?,
          duration_ms = ?,
          completed_at = ?
      WHERE id = ?
    `).run(
      aiResponse.provider,
      aiResponse.model,
      safeSummary,
      JSON.stringify({ promptTokens, completionTokens, isEstimated }),
      genCost,
      genCost,
      durationMs,
      completedAt,
      execId
    );

    if (userRole !== 'admin') {
      const creditResult = calculateActualCredits({
        providerId: aiResponse.provider,
        modelId: aiResponse.model,
        promptTokens,
        completionTokens,
        fallbackTextLength: generatedText.length,
        taskCategory: estimate.taskCategory,
        hasVisionAttachment: false,
        hasBinaryDocument: false,
        reservedCap: estimatedCredits,
        actualCostUsdOverride: genCost > 0 ? genCost : undefined,
      });
      settleReservationAtomic({
        requestId,
        userId,
        actualCredits: creditResult.actualCredits,
        actualCostUsd: genCost,
        userVisibleLabel: `Workspace task: ${task.title.slice(0, 60)}`,
      });
    }

    emitWorkspaceEvent({
      type: 'task_completed',
      workspaceId,
      taskId,
      title: `Completed "${task.title}"`,
      detail: safeSummary,
      agentId: leadAgent?.id || null,
      agentName: leadAgent?.name || null,
    });

    recordWorkspaceActivity({
      workspaceId,
      userId,
      actorType: 'agent',
      actorId: leadAgent?.id || 'agent',
      eventType: 'task_completed',
      title: `Completed task "${task.title}"`,
      summary: safeSummary,
      metadata: {
        taskId,
        artifactId: artifact.id,
        providerId: aiResponse.provider,
        modelId: aiResponse.model,
        costUsd: genCost,
        isEstimated,
      },
    });

    return {
      task: getWorkspaceTaskDetail(userId, workspaceId, taskId).task,
      executionStatus: 'completed',
      artifactId: artifact.id,
      outputText: finalMarkdown,
    };
  } catch (err) {
    const completedAt = new Date().toISOString();
    const durationMs = Date.now() - startMs;
    const rawMsg = timedOut
      ? `Task timed out after ${effectiveTimeoutMs}ms.`
      : err instanceof Error
      ? err.message
      : 'Workspace task execution failed.';
    const safeErr = timedOut
      ? rawMsg
      : redactSecretsInText(sanitizeUserFacingError(rawMsg)).slice(0, 400);
    const wasCancelled = /cancel/i.test(rawMsg) && !timedOut;
    const finalStatus: WorkspaceTaskStatus = wasCancelled ? 'cancelled' : 'failed';

    updateTaskCheckpoint(
      taskId,
      userId,
      finalStatus,
      {
        stage: finalStatus,
        attemptNumber: execAttemptNumber,
        timedOut,
        errorMessage: safeErr,
      },
      {
        errorMessage: safeErr,
        completedAt,
      }
    );

    db.prepare(`
      UPDATE workspace_task_executions
      SET status = ?, step_summary = ?, checkpoint_stage = ?, error_message = ?, duration_ms = ?, completed_at = ?
      WHERE id = ?
    `).run(finalStatus, safeErr, finalStatus, safeErr, durationMs, completedAt, execId);

    if (userRole !== 'admin' && !(err instanceof InsufficientCreditsError)) {
      refundReservationAtomic({ userId, requestId, reason: safeErr });
    }

    emitWorkspaceEvent({
      type: wasCancelled ? 'task_cancelled' : 'task_failed',
      workspaceId,
      taskId,
      title: `${wasCancelled ? 'Cancelled' : 'Failed'}: ${task.title}`,
      detail: safeErr,
    });

    recordWorkspaceActivity({
      workspaceId,
      userId,
      actorType: 'system',
      eventType: wasCancelled ? 'task_cancelled' : 'task_failed',
      title: `${wasCancelled ? 'Cancelled' : 'Failed'} task "${task.title}"`,
      summary: safeErr,
      metadata: { taskId, timedOut },
    });

    return {
      task: getWorkspaceTaskDetail(userId, workspaceId, taskId).task,
      executionStatus: wasCancelled ? 'cancelled' : 'failed',
    };
  } finally {
    clearTimeout(timeoutHandle);
    activeTaskControllers.delete(taskId);
  }
}

export async function retryWorkspaceTask(
  userId: string,
  workspaceId: string,
  taskId: string,
  options: RunWorkspaceTaskOptions = {}
): Promise<RunWorkspaceTaskResult> {
  assertMasterWorkspaceOwnership(userId, workspaceId);
  const task = getWorkspaceTaskDetail(userId, workspaceId, taskId).task;
  if (task.retryCount >= task.maxRetries && !options.forceRetry) {
    throw new Error(`Maximum retry limit (${task.maxRetries}) reached for this task.`);
  }
  const nextRetry = task.retryCount + 1;
  db.prepare(`
    UPDATE workspace_tasks
    SET retry_count = ?, status = 'queued', cancel_requested = 0, error_message = NULL, updated_at = ?
    WHERE id = ? AND workspace_id = ? AND user_id = ?
  `).run(nextRetry, new Date().toISOString(), taskId, workspaceId, userId);

  return runWorkspaceTask(userId, workspaceId, taskId, { ...options, forceRetry: true });
}

export async function resumeWorkspaceTaskAfterApproval(params: {
  userId: string;
  userRole: 'admin' | 'user';
  workspaceId: string;
  approvalId: string;
  decision: 'approved' | 'denied';
  note?: string;
  googleWorkspaceToken?: string;
  adapterOverrides?: Partial<Record<ProviderId, AIProviderAdapter>>;
}): Promise<{
  approvalStatus: string;
  task?: WorkspaceTaskRecord;
  executionResult?: RunWorkspaceTaskResult;
}> {
  assertMasterWorkspaceOwnership(params.userId, params.workspaceId);

  const row = db
    .prepare(`SELECT * FROM tool_approvals WHERE id = ? AND user_id = ? AND workspace_id = ?`)
    .get(params.approvalId, params.userId, params.workspaceId) as
    | { id: string; workspace_task_id: string | null; tool_id: string; args_json: string }
    | undefined;

  if (!row) {
    throw new Error('Approval request not found in this workspace.');
  }

  // Decide & consume approval bound strictly to (userId, workspaceId, workspaceTaskId)
  const decided = await decideToolApproval({
    userId: params.userId,
    actorRole: params.userRole,
    approvalId: params.approvalId,
    decision: params.decision,
    note: params.note,
    executeOnApprove: true,
    googleWorkspaceToken: params.googleWorkspaceToken,
  });

  const taskId = row.workspace_task_id;
  if (!taskId) {
    return { approvalStatus: decided.approval.status };
  }

  const taskDetail = getWorkspaceTaskDetail(params.userId, params.workspaceId, taskId);
  const task = taskDetail.task;

  if (params.decision === 'denied') {
    const now = new Date().toISOString();
    updateTaskCheckpoint(
      taskId,
      params.userId,
      'cancelled',
      { ...task.checkpoint, stage: 'cancelled', deniedApprovalId: params.approvalId },
      {
        errorMessage: `Cancelled because user denied approval for tool "${row.tool_id}".`,
        completedAt: now,
      }
    );
    emitWorkspaceEvent({
      type: 'task_cancelled',
      workspaceId: params.workspaceId,
      taskId,
      title: `Task "${task.title}" cancelled (approval denied)`,
      approvalId: params.approvalId,
    });
    return {
      approvalStatus: decided.approval.status,
      task: getWorkspaceTaskDetail(params.userId, params.workspaceId, taskId).task,
    };
  }

  // Run remaining invocations + final synthesis after approved tool succeeded
  const remaining = Array.isArray(task.checkpoint.remainingInvocations)
    ? (task.checkpoint.remainingInvocations as Array<{ toolId: string; args: Record<string, unknown> }>)
    : [];
  const executionResult = await runWorkspaceTask(params.userId, params.workspaceId, taskId, {
    userRole: params.userRole,
    googleWorkspaceToken: params.googleWorkspaceToken,
    toolInvocations: remaining,
    adapterOverrides: params.adapterOverrides,
    forceRetry: true,
  });

  return {
    approvalStatus: decided.approval.status,
    task: executionResult.task,
    executionResult,
  };
}

/**
 * Orchestrates a full multi-step project team workflow from a high-level goal prompt:
 * decomposes the goal into structured parent/child tasks with dependency ordering and executes eligible steps.
 */
export async function launchProjectTeamGoal(
  userId: string,
  workspaceId: string,
  goalPrompt: string,
  options: RunWorkspaceTaskOptions & { autoExecute?: boolean } = {}
): Promise<{
  parentTask: WorkspaceTaskRecord;
  tasks: WorkspaceTaskRecord[];
  plan: ExecutionPlan | null;
}> {
  const userRole = options.userRole || 'user';
  const ws = assertMasterWorkspaceOwnership(userId, workspaceId);
  checkPreExecutionGuards(userId, userRole, ws, {
    id: 'goal',
    workspaceId,
    userId,
    parentTaskId: null,
    title: goalPrompt,
    description: '',
    objective: goalPrompt,
    status: 'draft',
    priority: 'high',
    dueDate: null,
    assignedAgentId: null,
    assignedAgentName: null,
    selectedToolIds: [],
    dependsOnTaskIds: [],
    retryCount: 0,
    maxRetries: 1,
    timeoutMs: 60000,
    checkpoint: {},
    idempotencyKey: null,
    budgetCapUsd: ws.budgetLimitUsd,
    estimatedCostUsd: 0,
    actualCostUsd: 0,
    promptTokens: 0,
    completionTokens: 0,
    outputSummary: '',
    errorMessage: null,
    cancelRequested: false,
    startedAt: null,
    completedAt: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  const cleanGoal = String(goalPrompt || '').trim().slice(0, 1500);
  if (cleanGoal.length < 4) {
    throw new Error('Goal prompt must be at least 4 characters.');
  }

  const { agentPreset, agents } = resolveWorkspaceSpecialistAndPreset(userId, ws);
  const effectivePlanTier = options.planTier || getUserCreditSummary(userId).planId || 'free';
  const presetId = options.presetId || 'zapp-reason';
  const classification = classifyRequest({
    presetId,
    userMessage: cleanGoal,
    history: [],
    systemInstruction: ws.customInstructions || '',
    attachments: [],
    webResearchRequested: true,
  });

  let planned: Awaited<ReturnType<typeof planOrchestrationTask>> | null = null;
  try {
    planned = await planOrchestrationTask({
      userId,
      planTier: effectivePlanTier,
      presetId,
      workspace: agentPreset,
      availableAgents: agents,
      requestedMode: 'sequential',
      userMessage: cleanGoal,
      history: [],
      attachments: [],
      classification,
      webResearchRequested: true,
      adapterOverrides: options.adapterOverrides,
    });
  } catch {
    planned = null;
  }

  const parentTask = createWorkspaceTask(userId, workspaceId, {
    title: cleanGoal.slice(0, 120),
    description: `Project Team Execution Goal: ${cleanGoal}`,
    objective: cleanGoal,
    priority: 'high',
    initialStatus: 'queued',
    budgetCapUsd: Math.min(ws.budgetLimitUsd, 1.0),
  });

  const maxSteps = Math.max(1, Math.min(6, ws.maxAutonomousSteps || 4));
  const rawSubtasks =
    planned?.plan?.subtasks && planned.plan.subtasks.length > 0
      ? planned.plan.subtasks.slice(0, maxSteps)
      : [
          {
            id: 'step-research',
            agentId: agents.find((a) => a.capabilities.includes('research'))?.id || agents[0].id,
            title: `Investigate & gather evidence: ${cleanGoal.slice(0, 70)}`,
            description: `Conduct thorough research and compile sourced findings for: ${cleanGoal}`,
            dependsOn: [],
          },
          {
            id: 'step-synthesize',
            agentId: agents.find((a) => a.capabilities.includes('writing') || a.capabilities.includes('business'))?.id || agents[0].id,
            title: `Draft structured analysis & deliverable`,
            description: `Synthesize research findings into an executive deliverable for: ${cleanGoal}`,
            dependsOn: ['step-research'],
          },
        ];

  const createdChildren: WorkspaceTaskRecord[] = [];
  const subtaskIdToTaskId = new Map<string, string>();

  for (const st of rawSubtasks) {
    const depTaskIds = (st.dependsOn || [])
      .map((sid) => subtaskIdToTaskId.get(sid))
      .filter((tid): tid is string => Boolean(tid));

    const child = createWorkspaceTask(userId, workspaceId, {
      parentTaskId: parentTask.id,
      title: st.title,
      description: st.description,
      objective: cleanGoal,
      priority: 'high',
      assignedAgentId: st.agentId,
      dependsOnTaskIds: depTaskIds,
      initialStatus: 'queued',
      budgetCapUsd: Math.min(ws.budgetLimitUsd / Math.max(1, rawSubtasks.length), 0.5),
    });
    subtaskIdToTaskId.set(st.id, child.id);
    createdChildren.push(child);
  }

  recordWorkspaceActivity({
    workspaceId,
    userId,
    actorType: 'agent',
    eventType: 'team_workflow_planned',
    title: `Planned ${createdChildren.length}-step Project Team workflow`,
    summary: cleanGoal.slice(0, 180),
    metadata: { parentTaskId: parentTask.id, stepCount: createdChildren.length },
  });

  if (options.autoExecute) {
    const executedIds = new Set<string>();
    for (const child of createdChildren) {
      // Reload task so dependencies reflect completion state
      const currentChild = getWorkspaceTaskDetail(userId, workspaceId, child.id).task;
      const depsMet = currentChild.dependsOnTaskIds.every((d) => executedIds.has(d));
      if (!depsMet) break;

      const res = await runWorkspaceTask(userId, workspaceId, child.id, options);
      if (res.executionStatus === 'completed') {
        executedIds.add(child.id);
      } else {
        // Stop sequential chain on approval pause, failure, or cancel
        break;
      }
    }

    const refreshedChildren = createdChildren.map((c) => getWorkspaceTaskDetail(userId, workspaceId, c.id).task);
    const allDone = refreshedChildren.every((c) => c.status === 'completed');
    const anyPaused = refreshedChildren.some((c) => c.status === 'awaiting_approval');
    if (allDone) {
      updateTaskCheckpoint(
        parentTask.id,
        userId,
        'completed',
        { stage: 'completed', childTaskIds: refreshedChildren.map((c) => c.id) },
        {
          outputSummary: `All ${refreshedChildren.length} workflow steps completed.`,
          completedAt: new Date().toISOString(),
        }
      );
    } else if (anyPaused) {
      updateTaskCheckpoint(parentTask.id, userId, 'awaiting_approval', {
        stage: 'awaiting_approval',
        childTaskIds: refreshedChildren.map((c) => c.id),
      });
    }
  }

  return {
    parentTask: getWorkspaceTaskDetail(userId, workspaceId, parentTask.id).task,
    tasks: createdChildren.map((c) => getWorkspaceTaskDetail(userId, workspaceId, c.id).task),
    plan: planned?.plan || null,
  };
}
