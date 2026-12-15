import crypto from 'crypto';
import { db } from '../db.ts';
import { executeRegisteredTool } from '../tools/executor.ts';

export interface WorkflowStepDef {
  id: string;
  toolId: string;
  label?: string;
  args: Record<string, unknown>;
}

export interface WorkflowRecord {
  id: string;
  userId: string;
  name: string;
  description: string;
  triggerType: 'manual' | 'webhook' | 'schedule';
  triggerConfig: Record<string, unknown>;
  steps: WorkflowStepDef[];
  isEnabled: boolean;
  lastRunAt: string | null;
  lastStatus: string | null;
  createdAt: string;
  updatedAt: string;
}

interface RawWorkflowRow {
  id: string;
  user_id: string;
  name: string;
  description: string;
  trigger_type: 'manual' | 'webhook' | 'schedule';
  trigger_config_json: string;
  steps_json: string;
  is_enabled: number;
  last_run_at: string | null;
  last_status: string | null;
  created_at: string;
  updated_at: string;
}

function mapWorkflow(row: RawWorkflowRow): WorkflowRecord {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    description: row.description,
    triggerType: row.trigger_type,
    triggerConfig: JSON.parse(row.trigger_config_json || '{}'),
    steps: JSON.parse(row.steps_json || '[]'),
    isEnabled: Boolean(row.is_enabled),
    lastRunAt: row.last_run_at,
    lastStatus: row.last_status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listWorkflowsForUser(userId: string): WorkflowRecord[] {
  const rows = db
    .prepare(`SELECT * FROM automation_workflows WHERE user_id = ? ORDER BY updated_at DESC`)
    .all(userId) as RawWorkflowRow[];
  return rows.map(mapWorkflow);
}

export function listWorkflowRunsForUser(userId: string, workflowId?: string) {
  const rows = workflowId
    ? db
        .prepare(`SELECT * FROM automation_workflow_runs WHERE user_id = ? AND workflow_id = ? ORDER BY started_at DESC LIMIT 20`)
        .all(userId, workflowId)
    : db
        .prepare(`SELECT * FROM automation_workflow_runs WHERE user_id = ? ORDER BY started_at DESC LIMIT 25`)
        .all(userId);
  return (rows as Array<Record<string, unknown>>).map((r) => ({
    ...r,
    stepResults: JSON.parse(String(r.step_results_json || '[]')),
  }));
}

export function createWorkflowForUser(
  userId: string,
  input: {
    name: string;
    description?: string;
    triggerType?: 'manual' | 'webhook' | 'schedule';
    triggerConfig?: Record<string, unknown>;
    steps: WorkflowStepDef[];
    isEnabled?: boolean;
  }
): WorkflowRecord {
  const name = String(input.name || '').trim().slice(0, 80);
  if (name.length < 2) throw new Error('Workflow name must be at least 2 characters.');
  if (!Array.isArray(input.steps) || input.steps.length === 0 || input.steps.length > 10) {
    throw new Error('Workflow must contain 1 to 10 steps.');
  }

  const sanitizedSteps: WorkflowStepDef[] = input.steps.map((s, idx) => {
    const toolId = String(s.toolId || '').trim();
    if (!toolId) throw new Error(`Step ${idx + 1} missing toolId.`);
    return {
      id: String(s.id || `step-${idx + 1}`).slice(0, 32),
      toolId,
      label: s.label ? String(s.label).slice(0, 80) : toolId,
      args: s.args && typeof s.args === 'object' ? s.args : {},
    };
  });

  const id = `wf-${crypto.randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();
  const triggerType =
    input.triggerType && ['manual', 'webhook', 'schedule'].includes(input.triggerType)
      ? input.triggerType
      : 'manual';

  db.prepare(`
    INSERT INTO automation_workflows (
      id, user_id, name, description, trigger_type, trigger_config_json,
      steps_json, is_enabled, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    userId,
    name,
    String(input.description || '').trim().slice(0, 300),
    triggerType,
    JSON.stringify(input.triggerConfig || {}),
    JSON.stringify(sanitizedSteps),
    input.isEnabled === false ? 0 : 1,
    now,
    now
  );

  return mapWorkflow(
    db.prepare(`SELECT * FROM automation_workflows WHERE id = ? AND user_id = ?`).get(id, userId) as RawWorkflowRow
  );
}

export function deleteWorkflowForUser(userId: string, workflowId: string): boolean {
  const r = db
    .prepare(`DELETE FROM automation_workflows WHERE id = ? AND user_id = ?`)
    .run(workflowId, userId);
  return r.changes > 0;
}

function resolveTemplateValue(val: unknown, prevOutputs: Record<string, unknown>): unknown {
  if (typeof val === 'string') {
    return val.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, expr: string) => {
      const parts = expr.split('.');
      let cur: unknown = prevOutputs;
      for (const p of parts) {
        if (cur && typeof cur === 'object' && p in (cur as Record<string, unknown>)) {
          cur = (cur as Record<string, unknown>)[p];
        } else {
          return '';
        }
      }
      return typeof cur === 'string' || typeof cur === 'number' ? String(cur) : JSON.stringify(cur);
    });
  }
  if (Array.isArray(val)) return val.map((v) => resolveTemplateValue(v, prevOutputs));
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      out[k] = resolveTemplateValue(v, prevOutputs);
    }
    return out;
  }
  return val;
}

export async function runAutomationWorkflow(params: {
  userId: string;
  userRole: 'admin' | 'user';
  workflowId: string;
  googleWorkspaceToken?: string;
  triggerPayload?: Record<string, unknown>;
}) {
  const row = db
    .prepare(`SELECT * FROM automation_workflows WHERE id = ? AND user_id = ?`)
    .get(params.workflowId, params.userId) as RawWorkflowRow | undefined;
  if (!row) throw new Error('Workflow not found.');
  const wf = mapWorkflow(row);
  if (!wf.isEnabled) throw new Error('Workflow is disabled.');

  const runId = `wfrun-${crypto.randomUUID().slice(0, 12)}`;
  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();

  db.prepare(`
    INSERT INTO automation_workflow_runs (
      id, workflow_id, user_id, status, trigger_payload_json, step_results_json, duration_ms, started_at
    ) VALUES (?, ?, ?, 'running', ?, '[]', 0, ?)
  `).run(runId, wf.id, params.userId, JSON.stringify(params.triggerPayload || {}), startedAt);

  const stepResults: Array<{
    stepId: string;
    toolId: string;
    status: string;
    summary: string;
    approvalId?: string;
    durationMs: number;
  }> = [];
  const contextBag: Record<string, unknown> = { trigger: params.triggerPayload || {} };
  let finalStatus: 'completed' | 'pending_approval' | 'failed' = 'completed';
  let errorMessage: string | null = null;

  for (const step of wf.steps) {
    const resolvedArgs = resolveTemplateValue(step.args, contextBag) as Record<string, unknown>;
    const outcome = await executeRegisteredTool(
      {
        userId: params.userId,
        userRole: params.userRole,
        googleWorkspaceToken: params.googleWorkspaceToken,
      },
      step.toolId,
      resolvedArgs
    );
    stepResults.push({
      stepId: step.id,
      toolId: step.toolId,
      status: outcome.status,
      summary: outcome.summary,
      approvalId: outcome.approvalId,
      durationMs: outcome.durationMs,
    });
    contextBag[step.id] = outcome.data || { summary: outcome.summary };

    if (outcome.status === 'pending_approval') {
      finalStatus = 'pending_approval';
      break;
    }
    if (outcome.status !== 'executed') {
      finalStatus = 'failed';
      errorMessage = outcome.error || outcome.summary;
      break;
    }
  }

  const durationMs = Date.now() - startedAtMs;
  const completedAt = new Date().toISOString();
  db.prepare(`
    UPDATE automation_workflow_runs
    SET status = ?, step_results_json = ?, error_message = ?, duration_ms = ?, completed_at = ?
    WHERE id = ? AND user_id = ?
  `).run(finalStatus, JSON.stringify(stepResults), errorMessage, durationMs, completedAt, runId, params.userId);

  db.prepare(`
    UPDATE automation_workflows
    SET last_run_at = ?, last_status = ?, updated_at = ?
    WHERE id = ? AND user_id = ?
  `).run(completedAt, finalStatus, completedAt, wf.id, params.userId);

  return {
    runId,
    workflowId: wf.id,
    status: finalStatus,
    stepResults,
    errorMessage,
    durationMs,
  };
}
