import { Router } from 'express';
import { requireAdmin, requireAuth, type AuthenticatedRequest } from '../auth.ts';
import { simulateRoutingDecision, testProviderConnection } from '../ai/router.ts';
import { updateCustomAgent } from '../agents/registry.ts';
import type { ExecutionStrategy } from '../../shared/orchestration.ts';
import type { PresetId, ProviderId } from '../types.ts';
import { recordAuditLog } from '../services/audit-service.ts';
import {
  createWorkflowForUser,
  deleteWorkflowForUser,
  listWorkflowRunsForUser,
  listWorkflowsForUser,
  runAutomationWorkflow,
} from '../services/workflows.ts';
import {
  decideToolApproval,
  executeRegisteredTool,
  listToolExecutionLogs,
  listUserToolApprovals,
} from '../tools/executor.ts';
import {
  createMcpServer,
  deleteMcpServer,
  discoverMcpServerCapabilities,
  listMcpServersWithTools,
  updateMcpDiscoveredTool,
  updateMcpServer,
} from '../tools/mcp.ts';
import {
  getConnectorMarketplaceCatalog,
  listToolPoliciesAndSpecs,
  updateToolPolicy,
} from '../tools/registry.ts';
import { RISK_CLASSIFICATION_MATRIX } from '../tools/risk-policy.ts';

export function createToolsRouter(
  checkRateLimit: (key: string, maxRequests: number, windowMs: number) => boolean
): Router {
  const router = Router();

  // ==================== USER TOOL CATALOG, SANDBOX & APPROVALS ====================

  router.get('/tools/catalog', requireAuth, (req: AuthenticatedRequest, res) => {
    const tools = listToolPoliciesAndSpecs().filter(
      (t) => t.isEnabled && t.allowedRoles.includes(req.user!.role)
    );
    const connectors = getConnectorMarketplaceCatalog(req.user!.id);
    res.json({ tools, connectors });
  });

  router.get('/tools/risk-policy', requireAuth, (_req: AuthenticatedRequest, res) => {
    res.json({ riskMatrix: RISK_CLASSIFICATION_MATRIX });
  });

  router.post('/tools/execute', requireAuth, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (!checkRateLimit(`tool-exec:${user.id}`, 45, 60 * 1000)) {
      res.status(429).json({ error: 'Tool execution rate limit reached. Please wait briefly.' });
      return;
    }

    const body = (req.body || {}) as {
      toolId?: string;
      args?: Record<string, unknown>;
      conversationId?: string | null;
      approvalId?: string;
    };

    const toolId = String(body.toolId || '').trim();
    if (!toolId) {
      res.status(400).json({ error: 'toolId is required.' });
      return;
    }

    const googleWorkspaceToken = req.header('x-google-workspace-token')?.trim() || undefined;

    const outcome = await executeRegisteredTool(
      {
        userId: user.id,
        userRole: user.role,
        conversationId: body.conversationId || null,
        approvalId: body.approvalId,
        googleWorkspaceToken,
      },
      toolId,
      body.args && typeof body.args === 'object' ? body.args : {}
    );

    const statusCode =
      outcome.status === 'denied'
        ? 403
        : outcome.status === 'blocked'
        ? 400
        : outcome.status === 'pending_approval'
        ? 202
        : 200;

    res.status(statusCode).json({ outcome });
  });

  router.get('/tools/approvals', requireAuth, (req: AuthenticatedRequest, res) => {
    const approvals = listUserToolApprovals(req.user!.id);
    res.json({ approvals });
  });

  router.post('/tools/approvals/:id/decide', requireAuth, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const body = (req.body || {}) as {
      decision?: 'approved' | 'denied';
      note?: string;
      executeOnApprove?: boolean;
    };

    if (body.decision !== 'approved' && body.decision !== 'denied') {
      res.status(400).json({ error: 'decision must be "approved" or "denied".' });
      return;
    }

    try {
      const googleWorkspaceToken = req.header('x-google-workspace-token')?.trim() || undefined;
      const result = await decideToolApproval({
        userId: user.id,
        actorRole: user.role,
        approvalId: String(req.params.id),
        decision: body.decision,
        note: body.note,
        executeOnApprove: body.executeOnApprove !== false,
        googleWorkspaceToken,
      });

      recordAuditLog({
        actorUserId: user.id,
        actorEmail: user.email,
        actorRole: user.role,
        action: `tool.approval.${body.decision}`,
        resourceType: 'tool_approval',
        resourceId: String(req.params.id),
        ipAddress: req.ip,
        details: { toolId: result.approval.tool_id, executionStatus: result.execution?.status },
      });

      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to decide tool approval.';
      res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  router.get('/tools/logs', requireAuth, (req: AuthenticatedRequest, res) => {
    const logs = listToolExecutionLogs({
      userId: req.user!.id,
      limit: req.query.limit ? Number(req.query.limit) : 30,
    });
    res.json({ logs });
  });

  // ==================== USER AUTOMATION WORKFLOWS ====================

  router.get('/workflows', requireAuth, (req: AuthenticatedRequest, res) => {
    const workflows = listWorkflowsForUser(req.user!.id);
    const runs = listWorkflowRunsForUser(req.user!.id);
    res.json({ workflows, runs });
  });

  router.post('/workflows', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (!checkRateLimit(`wf-write:${user.id}`, 20, 60 * 1000)) {
      res.status(429).json({ error: 'Workflow rate limit exceeded.' });
      return;
    }
    try {
      const body = (req.body || {}) as Parameters<typeof createWorkflowForUser>[1];
      const workflow = createWorkflowForUser(user.id, body);
      res.status(201).json({ workflow });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create workflow.' });
    }
  });

  router.post('/workflows/:id/run', requireAuth, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (!checkRateLimit(`wf-run:${user.id}`, 20, 60 * 1000)) {
      res.status(429).json({ error: 'Workflow execution rate limit exceeded.' });
      return;
    }
    try {
      const googleWorkspaceToken = req.header('x-google-workspace-token')?.trim() || undefined;
      const payload = (req.body as { payload?: Record<string, unknown> })?.payload;
      const run = await runAutomationWorkflow({
        userId: user.id,
        userRole: user.role,
        workflowId: String(req.params.id),
        googleWorkspaceToken,
        triggerPayload: payload,
      });
      res.status(run.status === 'pending_approval' ? 202 : 200).json({ run });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Workflow execution failed.';
      res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  router.delete('/workflows/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const deleted = deleteWorkflowForUser(req.user!.id, String(req.params.id));
    if (!deleted) {
      res.status(404).json({ error: 'Workflow not found.' });
      return;
    }
    res.json({ ok: true });
  });

  // ==================== ADMIN TOOL POLICIES & ROUTING CONTROLS ====================

  router.get('/admin/tools', requireAdmin, (req: AuthenticatedRequest, res) => {
    res.json({
      tools: listToolPoliciesAndSpecs(),
      connectors: getConnectorMarketplaceCatalog(req.user!.id),
    });
  });

  router.patch('/admin/tools/:toolId', requireAdmin, (req: AuthenticatedRequest, res) => {
    const body = (req.body || {}) as {
      isEnabled?: boolean;
      requiresApproval?: boolean;
      allowedRoles?: Array<'admin' | 'user'>;
      rateLimitPerMin?: number;
      timeoutMs?: number;
    };

    try {
      const policy = updateToolPolicy(String(req.params.toolId), {
        ...body,
        updatedBy: req.user!.id,
      });
      recordAuditLog({
        actorUserId: req.user!.id,
        actorEmail: req.user!.email,
        actorRole: req.user!.role,
        action: 'admin.tool_policy.update',
        resourceType: 'tool_policy',
        resourceId: String(req.params.toolId),
        ipAddress: req.ip,
        details: {
          isEnabled: policy.isEnabled,
          requiresApproval: policy.requiresApproval,
          rateLimitPerMin: policy.rateLimitPerMin,
          timeoutMs: policy.timeoutMs,
        },
      });
      res.json({ tool: policy });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Tool not found.';
      const status = msg.includes('not found') ? 404 : msg.includes('prohibited') ? 403 : 400;
      res.status(status).json({ error: msg });
    }
  });

  router.get('/admin/tool-logs', requireAdmin, (req, res) => {
    const logs = listToolExecutionLogs({ limit: req.query.limit ? Number(req.query.limit) : 50 });
    res.json({ logs });
  });

  // ==================== ADMIN MCP SERVER GOVERNANCE ====================

  router.get('/admin/mcp/servers', requireAdmin, (_req, res) => {
    res.json({ servers: listMcpServersWithTools() });
  });

  router.post('/admin/mcp/servers', requireAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const body = (req.body || {}) as Parameters<typeof createMcpServer>[0];
      const server = createMcpServer({
        ...body,
        createdBy: req.user!.id,
      });
      recordAuditLog({
        actorUserId: req.user!.id,
        actorEmail: req.user!.email,
        actorRole: req.user!.role,
        action: 'admin.mcp_server.create',
        resourceType: 'mcp_server',
        resourceId: server.id,
        ipAddress: req.ip,
        details: { name: server.name, endpointUrl: server.endpointUrl },
      });
      res.status(201).json({ server });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to register MCP server.' });
    }
  });

  router.patch('/admin/mcp/servers/:id', requireAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const body = (req.body || {}) as Parameters<typeof updateMcpServer>[1];
      const server = updateMcpServer(String(req.params.id), body);
      recordAuditLog({
        actorUserId: req.user!.id,
        actorEmail: req.user!.email,
        actorRole: req.user!.role,
        action: 'admin.mcp_server.update',
        resourceType: 'mcp_server',
        resourceId: server.id,
        ipAddress: req.ip,
        details: { approvalStatus: server.approvalStatus, isEnabled: server.isEnabled },
      });
      res.json({ server });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to update MCP server.';
      res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  router.post('/admin/mcp/servers/:id/discover', requireAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      const result = await discoverMcpServerCapabilities(String(req.params.id));
      recordAuditLog({
        actorUserId: req.user!.id,
        actorEmail: req.user!.email,
        actorRole: req.user!.role,
        action: 'admin.mcp_server.discover',
        resourceType: 'mcp_server',
        resourceId: String(req.params.id),
        ipAddress: req.ip,
        status: result.ok ? 'success' : 'failed',
        details: { toolsDiscovered: result.toolsDiscovered, error: result.error },
      });
      res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'MCP server not found.' });
    }
  });

  router.patch('/admin/mcp/tools/:toolRowId', requireAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const body = (req.body || {}) as Parameters<typeof updateMcpDiscoveredTool>[1];
      const tool = updateMcpDiscoveredTool(String(req.params.toolRowId), body);
      recordAuditLog({
        actorUserId: req.user!.id,
        actorEmail: req.user!.email,
        actorRole: req.user!.role,
        action: 'admin.mcp_tool.update',
        resourceType: 'mcp_server_tool',
        resourceId: String(req.params.toolRowId),
        ipAddress: req.ip,
        details: body as Record<string, unknown>,
      });
      res.json({ tool });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'MCP tool not found.' });
    }
  });

  router.delete('/admin/mcp/servers/:id', requireAdmin, (req: AuthenticatedRequest, res) => {
    const deleted = deleteMcpServer(String(req.params.id));
    if (!deleted) {
      res.status(404).json({ error: 'MCP server not found.' });
      return;
    }
    recordAuditLog({
      actorUserId: req.user!.id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'admin.mcp_server.delete',
      resourceType: 'mcp_server',
      resourceId: String(req.params.id),
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  });

  router.post('/admin/providers/:id/test', requireAdmin, async (req: AuthenticatedRequest, res) => {
    const providerId = String(req.params.id) as ProviderId;
    const result = await testProviderConnection(providerId);
    recordAuditLog({
      actorUserId: req.user!.id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'admin.provider.test',
      resourceType: 'ai_provider',
      resourceId: providerId,
      ipAddress: req.ip,
      status: result.success ? 'success' : 'failed',
      details: { latencyMs: result.latencyMs, message: result.message },
    });
    res.status(result.success ? 200 : 400).json({
      ...result,
      ok: result.success,
      error: result.success ? undefined : result.message,
    });
  });

  router.post('/admin/routing/simulate', requireAdmin, (req, res) => {
    const body = (req.body || {}) as {
      prompt?: string;
      preset?: PresetId;
      preferredProvider?: ProviderId;
      preferredModel?: string;
    };

    const simulation = simulateRoutingDecision({
      presetId: body.preset || 'zapp-fast',
      taskPrompt: String(body.prompt || 'Analyze Q3 South African SaaS unit economics.'),
      preferredProvider: body.preferredProvider,
      preferredModel: body.preferredModel,
    });

    res.json(simulation);
  });

  router.patch('/admin/agents/:id', requireAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const patch = (req.body || {}) as Parameters<typeof updateCustomAgent>[2];
      const agent = updateCustomAgent(req.user!.id, String(req.params.id), patch, true);
      recordAuditLog({
        actorUserId: req.user!.id,
        actorEmail: req.user!.email,
        actorRole: req.user!.role,
        action: 'admin.agent.update',
        resourceType: 'agent_definition',
        resourceId: agent.id,
        ipAddress: req.ip,
        details: {
          preferredProviderId: agent.preferredProviderId,
          preferredModelId: agent.preferredModelId,
          allowedToolIds: agent.allowedToolIds,
          isEnabled: agent.isEnabled,
        },
      });
      res.json({ agent });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to update agent.';
      res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  return router;
}
