import { Router } from 'express';
import { requireAdmin, requireAuth, type AuthenticatedRequest } from '../auth.ts';
import { db } from '../db.ts';
import {
  createCustomAgent,
  createWorkspaceForUser,
  deleteWorkspaceForUser,
  duplicateWorkspaceForUser,
  getWorkspaceByIdForUser,
  listAgentsForUser,
  listWorkspacesForUser,
  updateCustomAgent,
  updateWorkspaceForUser,
} from '../agents/registry.ts';
import {
  getOrchestrationRunSnapshot,
  listRunsForConversation,
} from '../agents/orchestrator.ts';
import { recordAuditLog } from '../services/audit-service.ts';
import { ALL_WORKSPACE_TOOLS } from '../../shared/orchestration.ts';

export function createOrchestrationRouter(
  checkRateLimit: (key: string, maxRequests: number, windowMs: number) => boolean
): Router {
  const router = Router();

  // List preset + user custom workspaces alongside enabled specialist agents
  router.get('/workspaces', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;
    const workspaces = listWorkspacesForUser(userId);
    const agents = listAgentsForUser(userId, req.query.includeDisabled === '1');
    res.json({
      workspaces,
      agents,
      tools: ALL_WORKSPACE_TOOLS,
    });
  });

  // Create custom workspace
  router.post('/workspaces', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (!checkRateLimit(`workspace-write:${user.id}`, 30, 60 * 1000)) {
      res.status(429).json({ error: 'Rate limit exceeded for workspace updates.' });
      return;
    }
    try {
      const body = (req.body || {}) as Parameters<typeof createWorkspaceForUser>[1];
      const workspace = createWorkspaceForUser(user.id, body);
      recordAuditLog({
        actorUserId: user.id,
        actorEmail: user.email,
        actorRole: user.role,
        action: 'workspace.create',
        resourceType: 'agent_workspace',
        resourceId: workspace.id,
        ipAddress: req.ip,
        details: { name: workspace.name, agents: workspace.activeAgentIds },
      });
      res.status(201).json({ workspace });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create workspace.' });
    }
  });

  // Duplicate any accessible preset or custom workspace
  router.post('/workspaces/:id/duplicate', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (!checkRateLimit(`workspace-write:${user.id}`, 30, 60 * 1000)) {
      res.status(429).json({ error: 'Rate limit exceeded for workspace updates.' });
      return;
    }
    try {
      const newName = (req.body as { name?: string })?.name;
      const workspace = duplicateWorkspaceForUser(user.id, req.params.id, newName);
      res.status(201).json({ workspace });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to duplicate workspace.';
      res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  // Edit user custom workspace (system presets require admin role)
  router.patch('/workspaces/:id', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (!checkRateLimit(`workspace-write:${user.id}`, 40, 60 * 1000)) {
      res.status(429).json({ error: 'Rate limit exceeded for workspace updates.' });
      return;
    }
    try {
      const patch = (req.body || {}) as Parameters<typeof updateWorkspaceForUser>[2];
      const workspace = updateWorkspaceForUser(user.id, req.params.id, patch, user.role === 'admin');
      recordAuditLog({
        actorUserId: user.id,
        actorEmail: user.email,
        actorRole: user.role,
        action: 'workspace.update',
        resourceType: 'agent_workspace',
        resourceId: workspace.id,
        ipAddress: req.ip,
      });
      res.json({ workspace });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to update workspace.';
      const status = msg.includes('not found') ? 404 : msg.includes('cannot be overwritten') || msg.includes('denied') ? 403 : 400;
      res.status(status).json({ error: msg });
    }
  });

  // Delete user custom workspace
  router.delete('/workspaces/:id', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    try {
      const deleted = deleteWorkspaceForUser(user.id, req.params.id);
      if (!deleted) {
        res.status(404).json({ error: 'Workspace not found.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to delete workspace.';
      const status = msg.includes('cannot be deleted') || msg.includes('denied') ? 403 : 400;
      res.status(status).json({ error: msg });
    }
  });

  // List agents visible to current user
  router.get('/agents', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const agents = listAgentsForUser(req.user!.id, req.query.includeDisabled === '1');
    res.json({ agents, tools: ALL_WORKSPACE_TOOLS });
  });

  // Create custom specialist agent
  router.post('/agents', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (!checkRateLimit(`agent-write:${user.id}`, 20, 60 * 1000)) {
      res.status(429).json({ error: 'Rate limit exceeded for agent creation.' });
      return;
    }
    try {
      const body = (req.body || {}) as Parameters<typeof createCustomAgent>[1];
      const agent = createCustomAgent(user.id, body);
      res.status(201).json({ agent });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create agent.' });
    }
  });

  // Update custom specialist agent (or system agent if admin)
  router.patch('/agents/:id', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    try {
      const patch = (req.body || {}) as Parameters<typeof updateCustomAgent>[2];
      const agent = updateCustomAgent(user.id, req.params.id, patch, user.role === 'admin');
      res.json({ agent });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to update agent.';
      const status = msg.includes('not found') ? 404 : msg.includes('only be modified') || msg.includes('denied') ? 403 : 400;
      res.status(status).json({ error: msg });
    }
  });

  // Inspect single orchestration run strictly owned by authenticated user
  router.get('/orchestration/runs/:id', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const snapshot = getOrchestrationRunSnapshot(req.user!.id, req.params.id);
    if (!snapshot) {
      res.status(404).json({ error: 'Orchestration run not found.' });
      return;
    }
    res.json({ run: snapshot });
  });

  // List orchestration runs inside a user-owned conversation
  router.get('/conversations/:id/runs', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const conv = db
      .prepare(`SELECT id, workspace_id, orchestration_mode FROM conversations WHERE id = ? AND user_id = ?`)
      .get(req.params.id, req.user!.id) as
      | { id: string; workspace_id: string | null; orchestration_mode: string | null }
      | undefined;
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }
    const workspace = getWorkspaceByIdForUser(req.user!.id, conv.workspace_id);
    const runs = listRunsForConversation(req.user!.id, conv.id);
    res.json({
      workspace,
      orchestrationMode: conv.orchestration_mode || workspace.defaultMode,
      runs,
    });
  });

  // Per-user orchestration usage summary
  router.get('/orchestration/usage', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;
    const summaryRow = db
      .prepare(`
        SELECT
          COUNT(*) AS total_runs,
          SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed_runs,
          SUM(CASE WHEN status = 'partial' THEN 1 ELSE 0 END) AS partial_runs,
          SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled_runs,
          SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed_runs,
          COALESCE(AVG(duration_ms), 0) AS avg_duration_ms
        FROM orchestration_runs
        WHERE user_id = ?
      `)
      .get(userId) as Record<string, number>;

    const execTotals = db
      .prepare(`
        SELECT
          COALESCE(SUM(prompt_tokens), 0) AS total_prompt_tokens,
          COALESCE(SUM(completion_tokens), 0) AS total_completion_tokens,
          COALESCE(SUM(estimated_cost_usd), 0) AS total_estimated_cost_usd
        FROM agent_executions
        WHERE user_id = ?
      `)
      .get(userId) as Record<string, number>;

    res.json({
      summary: {
        totalRuns: Number(summaryRow.total_runs || 0),
        completedRuns: Number(summaryRow.completed_runs || 0),
        partialRuns: Number(summaryRow.partial_runs || 0),
        cancelledRuns: Number(summaryRow.cancelled_runs || 0),
        failedRuns: Number(summaryRow.failed_runs || 0),
        avgDurationMs: Math.round(Number(summaryRow.avg_duration_ms || 0)),
        totalPromptTokens: Number(execTotals.total_prompt_tokens || 0),
        totalCompletionTokens: Number(execTotals.total_completion_tokens || 0),
        totalEstimatedCostUsd: Number(Number(execTotals.total_estimated_cost_usd || 0).toFixed(6)),
      },
    });
  });

  return router;
}
