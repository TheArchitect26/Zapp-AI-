import { Router } from 'express';
import { requireAdmin, requireAuth, type AuthenticatedRequest } from '../auth.ts';
import { redactSecretsInText } from '../tools/security.ts';
import {
  getZciProviderPoolStatus,
  getZciSessionById,
  listZciSessions,
  runCollectiveIntelligence,
} from '../collective/engine.ts';
import {
  createZciExperiment,
  decideZciExperiment,
  detectZciTaskType,
  listZciExperiments,
  listZciProviderMetrics,
  recordZciFeedback,
  ZCI_TASK_TYPES,
} from '../collective/evolution.ts';
import type { ZciMode, ZciTaskType } from '../../shared/collective.ts';

const VALID_MODES = new Set<ZciMode>(['full_collective', 'balanced', 'fast', 'deep_research']);
const VALID_TASKS = new Set<ZciTaskType>(ZCI_TASK_TYPES);

function parseMode(raw: unknown): ZciMode {
  const v = String(raw || 'full_collective').trim() as ZciMode;
  return VALID_MODES.has(v) ? v : 'full_collective';
}

function parseTaskType(raw: unknown): ZciTaskType | undefined {
  if (!raw) return undefined;
  const v = String(raw).trim() as ZciTaskType;
  return VALID_TASKS.has(v) ? v : undefined;
}

function getHttpStatus(err: unknown, fallback = 400): number {
  const status = (err as { statusCode?: number } | null)?.statusCode;
  return typeof status === 'number' && status >= 400 && status < 600 ? status : fallback;
}

export function createCollectiveRouter(
  checkRateLimit: (key: string, maxRequests: number, windowMs: number) => boolean
): Router {
  const router = Router();

  router.get('/zci/providers', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const taskType = parseTaskType(req.query.taskType) || 'general';
    const providers = getZciProviderPoolStatus(taskType);
    const eligibleCount = providers.filter((p) => p.eligible).length;
    res.json({
      taskType,
      eligibleCount,
      totalCount: providers.length,
      providers,
    });
  });

  router.post('/zci/ask', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (!checkRateLimit(`zci:${user.id}`, 12, 60_000)) {
      res.status(429).json({ error: 'Too many Collective AI requests. Please wait a moment.' });
      return;
    }

    const body = (req.body || {}) as {
      question?: string;
      mode?: string;
      conversationId?: string | null;
      budgetUsd?: number;
      maxLatencyMs?: number;
      enableWebSearch?: boolean;
    };
    const question = String(body.question || '').trim();
    if (!question || question.length > 8000) {
      res.status(400).json({ error: 'Question must be between 1 and 8,000 characters.' });
      return;
    }

    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.on('close', onClose);

    try {
      const session = await runCollectiveIntelligence(
        {
          userId: user.id,
          question,
          mode: parseMode(body.mode),
          conversationId: body.conversationId || null,
          budgetUsd: typeof body.budgetUsd === 'number' ? body.budgetUsd : undefined,
          maxLatencyMs: typeof body.maxLatencyMs === 'number' ? body.maxLatencyMs : undefined,
          enableWebSearch: typeof body.enableWebSearch === 'boolean' ? body.enableWebSearch : undefined,
        },
        { signal: controller.signal }
      );
      res.json({ session });
    } catch (err) {
      res.status(getHttpStatus(err, 500)).json({
        error: redactSecretsInText(err instanceof Error ? err.message : 'Collective AI execution failed.'),
      });
    } finally {
      res.off('close', onClose);
    }
  });

  router.post('/zci/stream', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (!checkRateLimit(`zci:${user.id}`, 12, 60_000)) {
      res.status(429).json({ error: 'Too many Collective AI requests. Please wait a moment.' });
      return;
    }

    const body = (req.body || {}) as {
      question?: string;
      mode?: string;
      conversationId?: string | null;
      budgetUsd?: number;
      maxLatencyMs?: number;
      enableWebSearch?: boolean;
    };
    const question = String(body.question || '').trim();
    if (!question || question.length > 8000) {
      res.status(400).json({ error: 'Question must be between 1 and 8,000 characters.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.on('close', onClose);

    const writeEvent = (payload: unknown) => {
      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      }
    };

    try {
      await runCollectiveIntelligence(
        {
          userId: user.id,
          question,
          mode: parseMode(body.mode),
          conversationId: body.conversationId || null,
          budgetUsd: typeof body.budgetUsd === 'number' ? body.budgetUsd : undefined,
          maxLatencyMs: typeof body.maxLatencyMs === 'number' ? body.maxLatencyMs : undefined,
          enableWebSearch: typeof body.enableWebSearch === 'boolean' ? body.enableWebSearch : undefined,
        },
        {
          signal: controller.signal,
          onEvent: (event) => writeEvent(event),
        }
      );
    } catch (err) {
      writeEvent({
        stage: 'error',
        message: 'Collective AI session encountered an error.',
        error: redactSecretsInText(err instanceof Error ? err.message : 'Unexpected failure.'),
      });
    } finally {
      res.off('close', onClose);
      if (!res.writableEnded) res.end();
    }
  });

  router.get('/zci/sessions', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const limit = Number(req.query.limit || 25);
    const sessions = listZciSessions(user.id, user.role === 'admin', limit);
    res.json({ sessions });
  });

  router.get('/zci/sessions/:id', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    try {
      const session = getZciSessionById(String(req.params.id), user.id, user.role === 'admin');
      if (!session) {
        res.status(404).json({ error: 'Collective session not found.' });
        return;
      }
      res.json({ session });
    } catch (err) {
      res.status(getHttpStatus(err, 500)).json({
        error: redactSecretsInText(err instanceof Error ? err.message : 'Failed to load session.'),
      });
    }
  });

  router.post('/zci/sessions/:id/feedback', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const body = (req.body || {}) as { rating?: number; comment?: string };
    const rating = body.rating === 1 ? 1 : body.rating === -1 ? -1 : null;
    if (!rating) {
      res.status(400).json({ error: 'Rating must be 1 (helpful) or -1 (needs work).' });
      return;
    }
    try {
      const result = recordZciFeedback({
        sessionId: String(req.params.id),
        userId: user.id,
        isAdmin: user.role === 'admin',
        rating,
        comment: body.comment,
      });
      res.json(result);
    } catch (err) {
      res.status(getHttpStatus(err, 400)).json({
        error: redactSecretsInText(err instanceof Error ? err.message : 'Failed to save feedback.'),
      });
    }
  });

  router.get('/zci/evolution/metrics', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const taskType = parseTaskType(req.query.taskType);
    const metrics = listZciProviderMetrics(taskType);
    res.json({
      taskType: taskType || 'all',
      metrics,
    });
  });

  router.get('/zci/evolution/classify', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const q = String(req.query.question || '');
    res.json({ taskType: detectZciTaskType(q) });
  });

  router.get('/zci/evolution/experiments', requireAuth, requireAdmin, (_req: AuthenticatedRequest, res) => {
    res.json({ experiments: listZciExperiments() });
  });

  router.post('/zci/evolution/experiments', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    try {
      const body = (req.body || {}) as {
        name?: string;
        hypothesis?: string;
        configBefore?: Record<string, unknown>;
        configAfter?: Record<string, unknown>;
        benchmarkBefore?: Record<string, unknown>;
        benchmarkAfter?: Record<string, unknown>;
      };
      const experiment = createZciExperiment(user.id, {
        name: String(body.name || ''),
        hypothesis: String(body.hypothesis || ''),
        configBefore: body.configBefore,
        configAfter: body.configAfter,
        benchmarkBefore: body.benchmarkBefore,
        benchmarkAfter: body.benchmarkAfter,
      });
      res.status(201).json({ experiment });
    } catch (err) {
      res.status(getHttpStatus(err, 400)).json({
        error: redactSecretsInText(err instanceof Error ? err.message : 'Failed to create experiment.'),
      });
    }
  });

  router.post(
    '/zci/evolution/experiments/:id/decision',
    requireAuth,
    requireAdmin,
    (req: AuthenticatedRequest, res) => {
      const user = req.user!;
      const body = (req.body || {}) as { decision?: string; actorAgentId?: string };
      const decision = body.decision === 'approved' ? 'approved' : body.decision === 'rejected' ? 'rejected' : null;
      if (!decision) {
        res.status(400).json({ error: 'Decision must be "approved" or "rejected".' });
        return;
      }
      try {
        const experiment = decideZciExperiment({
          id: String(req.params.id),
          decision,
          actorUserId: user.id,
          actorEmail: user.email,
          actorRole: user.role,
          actorAgentId: body.actorAgentId || (req.headers['x-zapp-agent-id'] ? String(req.headers['x-zapp-agent-id']) : null),
        });
        res.json({ experiment });
      } catch (err) {
        res.status(getHttpStatus(err, 400)).json({
          error: redactSecretsInText(err instanceof Error ? err.message : 'Failed to update experiment decision.'),
        });
      }
    }
  );

  return router;
}
