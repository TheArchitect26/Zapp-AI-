import { Router, type Response } from 'express';
import multer from 'multer';
import { db } from '../db.ts';
import { getMaxUploadBytes } from '../documents.ts';
import { requireAdmin, requireAuth, type AuthenticatedRequest } from '../auth.ts';
import { testUserConnection } from '../services/connections.ts';
import {
  WORKSPACE_TYPE_DEFAULTS,
  addWorkspaceKnowledge,
  adminSetWorkspaceSuspension,
  assertMasterWorkspaceOwnership,
  createMasterWorkspace,
  createWorkspaceArtifact,
  deleteMasterWorkspace,
  deleteWorkspaceArtifact,
  deleteWorkspaceFile,
  deleteWorkspaceKnowledge,
  deleteWorkspaceTeamConfig,
  getAdminWorkspacesGovernanceOverview,
  getWorkspaceAgentsAndIntegrations,
  getWorkspaceUsageSummary,
  getWorkspacesStatusForUser,
  listMasterWorkspaces,
  listWorkspaceActivity,
  listWorkspaceArtifacts,
  listWorkspaceFiles,
  listWorkspaceKnowledge,
  listWorkspaceTeamConfigs,
  previewWorkspaceFile,
  readWorkspaceArtifactDownload,
  readWorkspaceFileDownload,
  saveWorkspaceTeamConfig,
  setMasterWorkspaceStatus,
  touchWorkspaceResume,
  updateAdminWorkspaceGovernanceSettings,
  updateMasterWorkspace,
  updateWorkspaceKnowledge,
  uploadWorkspaceFile,
  type KnowledgeKind,
  type WorkspacesRolloutStage,
} from '../services/workspaces.ts';
import {
  cancelWorkspaceTask,
  createWorkspaceTask,
  getWorkspaceTaskDetail,
  launchProjectTeamGoal,
  listWorkspaceTasks,
  resumeWorkspaceTaskAfterApproval,
  retryWorkspaceTask,
  runWorkspaceTask,
  subscribeWorkspaceEvents,
  updateWorkspaceTask,
  type WorkspaceTaskPriority,
  type WorkspaceTaskStatus,
} from '../services/workspace-executor.ts';

function mapWorkspaceErrorStatus(err: unknown): { status: number; message: string } {
  const msg = err instanceof Error ? err.message : 'Workspace operation failed.';
  if (/not found or access denied|task not found|file not found|artifact not found|knowledge entry not found/i.test(msg)) {
    return { status: 404, message: msg };
  }
  if (/suspended|rollout|kill switch|feature flag|limit reached|budget|quota/i.test(msg)) {
    return { status: 403, message: msg };
  }
  return { status: 400, message: msg };
}

function sendRouteError(res: Response, err: unknown): void {
  const mapped = mapWorkspaceErrorStatus(err);
  res.status(mapped.status).json({ error: mapped.message });
}

export function createMasterWorkspacesRouter(
  checkRateLimit: (key: string, maxRequests: number, windowMs: number) => boolean
): Router {
  const router = Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: getMaxUploadBytes(), files: 1 },
  });

  // ==================== FEATURE STATUS & DEFAULTS ====================

  router.get('/master-workspaces/status', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    res.json({
      status: getWorkspacesStatusForUser(user.id, user.role),
      typeDefaults: WORKSPACE_TYPE_DEFAULTS,
    });
  });

  // ==================== WORKSPACE CRUD ====================

  router.get('/master-workspaces', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const user = req.user!;
      const status = String(req.query.status || 'active') as 'active' | 'archived' | 'suspended' | 'all';
      const workspaceType = req.query.workspaceType ? String(req.query.workspaceType) : undefined;
      const search = req.query.search ? String(req.query.search) : undefined;
      const workspaces = listMasterWorkspaces(user.id, { status, workspaceType, search });
      res.json({
        workspaces,
        featureStatus: getWorkspacesStatusForUser(user.id, user.role),
      });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/master-workspaces', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const user = req.user!;
      if (!checkRateLimit(`ws-create:${user.id}`, 20, 60 * 1000)) {
        res.status(429).json({ error: 'Too many workspace creation requests.' });
        return;
      }
      const created = createMasterWorkspace(user.id, user.role, (req.body || {}) as Parameters<typeof createMasterWorkspace>[2]);
      res.status(201).json({ workspace: created });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.get('/master-workspaces/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const user = req.user!;
      const workspaceId = String(req.params.id);
      const workspace = assertMasterWorkspaceOwnership(user.id, workspaceId, {
        allowArchived: true,
        allowSuspended: true,
      });
      const tasks = listWorkspaceTasks(user.id, workspaceId);
      const files = listWorkspaceFiles(user.id, workspaceId);
      const artifacts = listWorkspaceArtifacts(user.id, workspaceId);
      const knowledge = listWorkspaceKnowledge(user.id, workspaceId);
      const activity = listWorkspaceActivity(user.id, workspaceId, 60);
      const usage = getWorkspaceUsageSummary(user.id, workspaceId);
      const agentsAndIntegrations = getWorkspaceAgentsAndIntegrations(user.id, workspaceId);
      const pendingApprovals = db
        .prepare(
          `SELECT * FROM tool_approvals WHERE user_id = ? AND workspace_id = ? ORDER BY created_at DESC LIMIT 30`
        )
        .all(user.id, workspaceId);

      res.json({
        workspace,
        tasks,
        files,
        artifacts,
        knowledge,
        activity,
        usage,
        agentsAndIntegrations,
        pendingApprovals,
      });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.patch('/master-workspaces/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const workspace = updateMasterWorkspace(
        req.user!.id,
        String(req.params.id),
        (req.body || {}) as Parameters<typeof updateMasterWorkspace>[2]
      );
      res.json({ workspace });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/master-workspaces/:id/archive', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const workspace = setMasterWorkspaceStatus(req.user!.id, String(req.params.id), 'archived');
      res.json({ workspace });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/master-workspaces/:id/restore', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const workspace = setMasterWorkspaceStatus(req.user!.id, String(req.params.id), 'active');
      res.json({ workspace });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/master-workspaces/:id/resume', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const workspace = touchWorkspaceResume(req.user!.id, String(req.params.id));
      res.json({ workspace });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.delete('/master-workspaces/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const deleted = deleteMasterWorkspace(req.user!.id, String(req.params.id));
      if (!deleted) {
        res.status(404).json({ error: 'Workspace not found.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  // ==================== KNOWLEDGE BASE ====================

  router.get('/master-workspaces/:id/knowledge', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const items = listWorkspaceKnowledge(req.user!.id, String(req.params.id), {
        kind: req.query.kind ? String(req.query.kind) : undefined,
        search: req.query.search ? String(req.query.search) : undefined,
        confirmedOnly: req.query.confirmedOnly === 'true',
      });
      res.json({ knowledge: items });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/master-workspaces/:id/knowledge', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const body = (req.body || {}) as {
        kind?: KnowledgeKind;
        title?: string;
        content?: string;
        sourceType?: 'user_confirmed' | 'ai_suggested' | 'task_output';
        isConfirmed?: boolean;
        tags?: string[];
      };
      const item = addWorkspaceKnowledge(req.user!.id, String(req.params.id), {
        kind: body.kind,
        title: String(body.title || ''),
        content: String(body.content || ''),
        sourceType: body.sourceType,
        isConfirmed: body.isConfirmed,
        tags: body.tags,
      });
      res.status(201).json({ item });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.patch('/master-workspaces/:id/knowledge/:itemId', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const item = updateWorkspaceKnowledge(
        req.user!.id,
        String(req.params.id),
        String(req.params.itemId),
        (req.body || {}) as Parameters<typeof updateWorkspaceKnowledge>[3]
      );
      res.json({ item });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.delete('/master-workspaces/:id/knowledge/:itemId', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const ok = deleteWorkspaceKnowledge(req.user!.id, String(req.params.id), String(req.params.itemId));
      if (!ok) {
        res.status(404).json({ error: 'Knowledge entry not found.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  // ==================== TASKS & PROJECT TEAM EXECUTION ====================

  router.get('/master-workspaces/:id/tasks', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const tasks = listWorkspaceTasks(req.user!.id, String(req.params.id), {
        status: req.query.status ? String(req.query.status) : undefined,
        search: req.query.search ? String(req.query.search) : undefined,
      });
      res.json({ tasks });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/master-workspaces/:id/tasks', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const body = (req.body || {}) as Parameters<typeof createWorkspaceTask>[2];
      const task = createWorkspaceTask(req.user!.id, String(req.params.id), body);
      res.status(201).json({ task });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.get('/master-workspaces/:id/tasks/:taskId', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const detail = getWorkspaceTaskDetail(
        req.user!.id,
        String(req.params.id),
        String(req.params.taskId)
      );
      res.json(detail);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.patch('/master-workspaces/:id/tasks/:taskId', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const body = (req.body || {}) as {
        title?: string;
        description?: string;
        priority?: WorkspaceTaskPriority;
        dueDate?: string | null;
        assignedAgentId?: string | null;
        selectedToolIds?: string[];
        dependsOnTaskIds?: string[];
        status?: WorkspaceTaskStatus;
        budgetCapUsd?: number;
      };
      const task = updateWorkspaceTask(
        req.user!.id,
        String(req.params.id),
        String(req.params.taskId),
        body
      );
      res.json({ task });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/master-workspaces/:id/tasks/:taskId/run', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const user = req.user!;
      if (!checkRateLimit(`ws-task-run:${user.id}`, 30, 60 * 1000)) {
        res.status(429).json({ error: 'Workspace execution rate limit reached. Please wait briefly.' });
        return;
      }
      const body = (req.body || {}) as {
        presetId?: 'zapp-fast' | 'zapp-reason' | 'zapp-research' | 'zapp-vision';
        preferredProvider?: string;
        approvalId?: string;
        forceRetry?: boolean;
        toolInvocations?: Array<{ toolId: string; args: Record<string, unknown> }>;
      };
      const googleWorkspaceToken = req.header('x-google-workspace-token')?.trim() || undefined;
      const result = await runWorkspaceTask(user.id, String(req.params.id), String(req.params.taskId), {
        userRole: user.role,
        presetId: body.presetId,
        approvalId: body.approvalId,
        forceRetry: body.forceRetry,
        toolInvocations: body.toolInvocations,
        googleWorkspaceToken,
      });
      res.json(result);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/master-workspaces/:id/tasks/:taskId/retry', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const user = req.user!;
      const googleWorkspaceToken = req.header('x-google-workspace-token')?.trim() || undefined;
      const result = await retryWorkspaceTask(user.id, String(req.params.id), String(req.params.taskId), {
        userRole: user.role,
        googleWorkspaceToken,
      });
      res.json(result);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/master-workspaces/:id/tasks/:taskId/cancel', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const task = cancelWorkspaceTask(req.user!.id, String(req.params.id), String(req.params.taskId));
      res.json({ task });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/master-workspaces/:id/team-run', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const user = req.user!;
      if (!checkRateLimit(`ws-team-run:${user.id}`, 15, 60 * 1000)) {
        res.status(429).json({ error: 'Project team execution rate limit reached. Please wait briefly.' });
        return;
      }
      const body = (req.body || {}) as {
        goalPrompt?: string;
        autoExecute?: boolean;
        presetId?: 'zapp-fast' | 'zapp-reason' | 'zapp-research' | 'zapp-vision';
      };
      const googleWorkspaceToken = req.header('x-google-workspace-token')?.trim() || undefined;
      const outcome = await launchProjectTeamGoal(
        user.id,
        String(req.params.id),
        String(body.goalPrompt || ''),
        {
          userRole: user.role,
          presetId: body.presetId,
          autoExecute: body.autoExecute !== false,
          googleWorkspaceToken,
        }
      );
      res.status(201).json(outcome);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.get('/master-workspaces/:id/events', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const user = req.user!;
      const workspaceId = String(req.params.id);
      assertMasterWorkspaceOwnership(user.id, workspaceId, { allowArchived: true, allowSuspended: true });

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      const send = (evtName: string, data: unknown) => {
        if (!res.writableEnded) {
          res.write(`event: ${evtName}\n`);
          res.write(`data: ${JSON.stringify(data)}\n\n`);
        }
      };

      send('connected', { workspaceId, timestamp: new Date().toISOString() });
      const unsubscribe = subscribeWorkspaceEvents(user.id, workspaceId, (evt) => {
        send('workspace_event', evt);
      });
      const heartbeat = setInterval(() => {
        if (!res.writableEnded) {
          res.write(`: ping\n\n`);
        }
      }, 20000);

      req.on('close', () => {
        clearInterval(heartbeat);
        unsubscribe();
      });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  // ==================== APPROVALS ====================

  router.get('/master-workspaces/:id/approvals', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      assertMasterWorkspaceOwnership(req.user!.id, String(req.params.id), {
        allowArchived: true,
        allowSuspended: true,
      });
      const approvals = db
        .prepare(
          `SELECT * FROM tool_approvals WHERE user_id = ? AND workspace_id = ? ORDER BY created_at DESC LIMIT 40`
        )
        .all(req.user!.id, String(req.params.id));
      res.json({ approvals });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/master-workspaces/:id/approvals/:approvalId/decide', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const user = req.user!;
      const body = (req.body || {}) as { decision?: 'approved' | 'denied'; note?: string };
      if (body.decision !== 'approved' && body.decision !== 'denied') {
        res.status(400).json({ error: 'decision must be "approved" or "denied".' });
        return;
      }
      const googleWorkspaceToken = req.header('x-google-workspace-token')?.trim() || undefined;
      const result = await resumeWorkspaceTaskAfterApproval({
        userId: user.id,
        userRole: user.role,
        workspaceId: String(req.params.id),
        approvalId: String(req.params.approvalId),
        decision: body.decision,
        note: body.note,
        googleWorkspaceToken,
      });
      res.json(result);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  // ==================== FILES & DELIVERABLE ARTIFACTS ====================

  router.get('/master-workspaces/:id/files', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const files = listWorkspaceFiles(
        req.user!.id,
        String(req.params.id),
        req.query.search ? String(req.query.search) : undefined
      );
      res.json({ files });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post(
    '/master-workspaces/:id/files',
    requireAuth,
    upload.single('file'),
    async (req: AuthenticatedRequest, res) => {
      try {
        if (!req.file) {
          res.status(400).json({ error: 'File upload payload is required.' });
          return;
        }
        const file = await uploadWorkspaceFile({
          userId: req.user!.id,
          workspaceId: String(req.params.id),
          originalName: req.file.originalname,
          mimeType: req.file.mimetype,
          buffer: req.file.buffer,
          category: req.body?.category ? String(req.body.category) : 'reference',
        });
        res.status(201).json({ file });
      } catch (err) {
        sendRouteError(res, err);
      }
    }
  );

  router.get('/master-workspaces/:id/files/:fileId/preview', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const preview = previewWorkspaceFile(
        req.user!.id,
        String(req.params.id),
        String(req.params.fileId)
      );
      res.json(preview);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

function buildAttachmentDisposition(rawName: string): string {
  const safeAscii =
    String(rawName || 'download')
      .replace(/[\r\n\x00-\x1f\x7f"\\;]/g, '_')
      .trim()
      .slice(0, 180) || 'download';
  const encoded = encodeURIComponent(safeAscii);
  return `attachment; filename="${safeAscii}"; filename*=UTF-8''${encoded}`;
}

  router.get('/master-workspaces/:id/files/:fileId/download', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const downloaded = readWorkspaceFileDownload(
        req.user!.id,
        String(req.params.id),
        String(req.params.fileId)
      );
      res.setHeader('Content-Type', downloaded.mimeType);
      res.setHeader('Content-Disposition', buildAttachmentDisposition(downloaded.filename));
      res.send(downloaded.buffer);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.delete('/master-workspaces/:id/files/:fileId', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const ok = deleteWorkspaceFile(req.user!.id, String(req.params.id), String(req.params.fileId));
      if (!ok) {
        res.status(404).json({ error: 'Workspace file not found.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.get('/master-workspaces/:id/artifacts', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const artifacts = listWorkspaceArtifacts(req.user!.id, String(req.params.id));
      res.json({ artifacts });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/master-workspaces/:id/artifacts', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const body = (req.body || {}) as {
        name?: string;
        artifactType?: 'report' | 'summary' | 'csv' | 'json' | 'pdf' | 'code' | 'chart_spec' | 'presentation' | 'plan';
        content?: string;
        summary?: string;
        sourceTaskId?: string | null;
      };
      const artifact = await createWorkspaceArtifact({
        userId: req.user!.id,
        workspaceId: String(req.params.id),
        sourceTaskId: body.sourceTaskId || null,
        name: String(body.name || 'Workspace Deliverable'),
        artifactType: body.artifactType || 'report',
        content: String(body.content || ''),
        summary: body.summary,
      });
      res.status(201).json({ artifact });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.get('/master-workspaces/:id/artifacts/:artifactId/download', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const dl = readWorkspaceArtifactDownload(
        req.user!.id,
        String(req.params.id),
        String(req.params.artifactId)
      );
      if (req.query.preview === '1') {
        res.json({ filename: dl.filename, mimeType: dl.mimeType, previewText: dl.previewText || '' });
        return;
      }
      res.setHeader('Content-Type', dl.mimeType);
      res.setHeader('Content-Disposition', buildAttachmentDisposition(dl.filename));
      res.send(dl.buffer);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.delete('/master-workspaces/:id/artifacts/:artifactId', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const ok = deleteWorkspaceArtifact(req.user!.id, String(req.params.id), String(req.params.artifactId));
      if (!ok) {
        res.status(404).json({ error: 'Artifact not found.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  // ==================== AGENTS, TEAM CONFIGS & INTEGRATIONS ====================

  router.get('/master-workspaces/:id/teams', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const teams = listWorkspaceTeamConfigs(req.user!.id, String(req.params.id));
      res.json({ teams });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/master-workspaces/:id/teams', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const team = saveWorkspaceTeamConfig(
        req.user!.id,
        String(req.params.id),
        (req.body || {}) as Parameters<typeof saveWorkspaceTeamConfig>[2]
      );
      res.status(201).json({ team });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.delete('/master-workspaces/:id/teams/:teamId', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const ok = deleteWorkspaceTeamConfig(req.user!.id, String(req.params.id), String(req.params.teamId));
      if (!ok) {
        res.status(404).json({ error: 'Team configuration not found.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.get('/master-workspaces/:id/integrations', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const payload = getWorkspaceAgentsAndIntegrations(req.user!.id, String(req.params.id));
      res.json(payload);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.patch('/master-workspaces/:id/integrations', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const body = (req.body || {}) as {
        allowedAgentIds?: string[];
        allowedToolIds?: string[];
        preferredModels?: Record<string, { providerId?: string; modelId?: string }>;
        approvalPolicy?: Partial<{
          autoApproveReadOnly: boolean;
          requireApprovalForToolIds: string[];
          requireApprovalBeforeTeamPlan: boolean;
        }>;
      };
      const workspace = updateMasterWorkspace(req.user!.id, String(req.params.id), body);
      res.json({
        workspace,
        agentsAndIntegrations: getWorkspaceAgentsAndIntegrations(req.user!.id, String(req.params.id)),
      });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post(
    '/master-workspaces/:id/integrations/:providerId/test',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        assertMasterWorkspaceOwnership(req.user!.id, String(req.params.id));
        const googleWorkspaceToken = req.header('x-google-workspace-token')?.trim() || undefined;
        const result = await testUserConnection(
          req.user!.id,
          String(req.params.providerId),
          googleWorkspaceToken
        );
        res.json(result);
      } catch (err) {
        sendRouteError(res, err);
      }
    }
  );

  // ==================== ACTIVITY & USAGE ====================

  router.get('/master-workspaces/:id/activity', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const limit = req.query.limit ? Number(req.query.limit) : 60;
      const activity = listWorkspaceActivity(req.user!.id, String(req.params.id), limit);
      res.json({ activity });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.get('/master-workspaces/:id/usage', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const usage = getWorkspaceUsageSummary(req.user!.id, String(req.params.id));
      res.json({ usage });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  // ==================== ADMIN GOVERNANCE (PRIVACY-PRESERVING) ====================

  router.get('/admin/master-workspaces/overview', requireAdmin, (_req: AuthenticatedRequest, res) => {
    res.json(getAdminWorkspacesGovernanceOverview());
  });

  router.patch('/admin/master-workspaces/settings', requireAdmin, (req: AuthenticatedRequest, res) => {
    const body = (req.body || {}) as Partial<{
      enabled: boolean;
      killSwitchActive: boolean;
      rolloutStage: WorkspacesRolloutStage;
      rolloutPct: number;
      maxWorkspacesPerUser: number;
      maxBudgetUsd: number;
    }>;
    const overview = updateAdminWorkspaceGovernanceSettings(body, req.user!.id, req.user!.email);
    res.json(overview);
  });

  router.post('/admin/master-workspaces/:id/suspend', requireAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const reason = req.body?.reason ? String(req.body.reason) : 'Suspended by platform administrator.';
      const result = adminSetWorkspaceSuspension({
        workspaceId: String(req.params.id),
        suspend: true,
        reason,
        adminUserId: req.user!.id,
        adminEmail: req.user!.email,
      });
      res.json(result);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  router.post('/admin/master-workspaces/:id/unsuspend', requireAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const result = adminSetWorkspaceSuspension({
        workspaceId: String(req.params.id),
        suspend: false,
        adminUserId: req.user!.id,
        adminEmail: req.user!.email,
      });
      res.json(result);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  return router;
}
