import { Router } from 'express';
import { requireAuth, type AuthenticatedRequest } from '../auth.ts';
import { db } from '../db.ts';
import { getModelCapabilities } from '../ai-engine.ts';
import { getPlanById } from '../billing/config.ts';
import { getUserCreditSummary } from '../billing/wallet.ts';
import { redactSecretsInText } from '../tools/security.ts';
import {
  CENTRAL_ALGORITHM_ID,
  executeCentralZappAlgorithm,
  type CentralConversationTurn,
} from '../intelligence/central-algorithm.ts';
import {
  PUBLIC_ZAPP_PROFILES,
  getPublicProfileInfo,
  resolvePublicProfileId,
} from '../../shared/zapp-profiles.ts';

export function createZappPublicRouter(
  checkRateLimit: (key: string, maxRequests: number, windowMs: number) => boolean
): Router {
  const router = Router();

  /**
   * Returns ONLY the 4 clean public-facing Zapp operating profiles (Instant, Advanced, Research, Developer).
   * Never leaks internal provider names, API keys, routing weights, or system prompts to ordinary users.
   */
  router.get('/zapp/profiles', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const isAdmin = user.role === 'admin';
    const capabilities = getModelCapabilities();
    const anyAvailable = capabilities.some((c) => c.available);
    const summary = getUserCreditSummary(user.id);
    const effectivePlan = getPlanById(isAdmin ? 'pro' : summary.planId);

    const profiles = PUBLIC_ZAPP_PROFILES.map((p) => {
      const publicInfo = getPublicProfileInfo(p.id as Parameters<typeof getPublicProfileInfo>[0]);
      const planAllowed = isAdmin || effectivePlan.allowed_presets.includes(p.backingPresetId);
      return {
        ...publicInfo,
        available: anyAvailable,
        planAllowed,
      };
    });

    res.json({
      algorithmId: CENTRAL_ALGORITHM_ID,
      profiles,
      ...(isAdmin ? { ownerProfileAvailable: true } : {}),
    });
  });

  /**
   * Unified public execution endpoint routed strictly through the single Central Zapp Algorithm.
   * Admins may optionally pass profile="owner" for MCY grounded execution; non-admins are strictly
   * clamped to the 4 public profiles and receive zero internal routing/provider/prompt telemetry.
   */
  router.post('/zapp/execute', requireAuth, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (!checkRateLimit(`zapp-exec:${user.id}`, 30, 60_000)) {
      res.status(429).json({ error: 'Rate limit reached. Please wait a moment and try again.' });
      return;
    }

    const body = (req.body || {}) as {
      message?: string;
      profile?: string;
      conversationId?: string | null;
      history?: Array<{ role?: string; content?: string }>;
      hasAttachments?: boolean;
    };

    const message = String(body.message || '').trim();
    if (!message || message.length > 8000) {
      res.status(400).json({ error: 'Message must be between 1 and 8,000 characters.' });
      return;
    }

    const isAdmin = user.role === 'admin';
    const rawProfile = String(body.profile || 'instant').trim().toLowerCase();
    const wantsOwner = rawProfile === 'owner' || rawProfile === 'mcy';

    if (wantsOwner && !isAdmin) {
      // Never leak owner capabilities; silently reject privileged profile escalation
      res.status(403).json({ error: 'That operating profile requires administrator privileges.' });
      return;
    }

    const targetProfile = wantsOwner && isAdmin ? 'owner' : resolvePublicProfileId(rawProfile);

    // Server-side plan check for paid profiles (never rely on client gating)
    if (targetProfile !== 'owner') {
      const summary = getUserCreditSummary(user.id);
      const effectivePlan = getPlanById(isAdmin ? 'pro' : summary.planId);
      const requiredPreset =
        targetProfile === 'instant'
          ? 'zapp-fast'
          : targetProfile === 'research'
          ? 'zapp-research'
          : 'zapp-reason';
      if (!isAdmin && !effectivePlan.allowed_presets.includes(requiredPreset)) {
        res.status(403).json({
          error: 'This Zapp profile requires an upgraded plan.',
          code: 'PLAN_UPGRADE_REQUIRED',
        });
        return;
      }
    }

    // Load conversation history safely if conversationId belongs to this user
    let history: CentralConversationTurn[] = [];
    if (body.conversationId) {
      const conv = db
        .prepare(`SELECT id FROM conversations WHERE id = ? AND user_id = ?`)
        .get(String(body.conversationId), user.id) as { id: string } | undefined;
      if (conv) {
        const rows = db
          .prepare(
            `SELECT role, content FROM messages WHERE conversation_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 12`
          )
          .all(conv.id, user.id) as Array<{ role: string; content: string }>;
        history = rows
          .reverse()
          .map((r) => ({
            role: r.role === 'assistant' ? 'assistant' : 'user',
            content: String(r.content || ''),
          }));
      }
    } else if (Array.isArray(body.history)) {
      history = body.history
        .slice(-12)
        .filter((h) => h && typeof h.content === 'string')
        .map((h) => ({
          role: h.role === 'assistant' ? 'assistant' : 'user',
          content: String(h.content || ''),
        }));
    }

    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.on('close', onClose);

    try {
      const result = await executeCentralZappAlgorithm({
        userId: user.id,
        userRole: user.role,
        message,
        profile: targetProfile,
        conversationId: body.conversationId || null,
        history,
        hasAttachments: Boolean(body.hasAttachments),
        signal: controller.signal,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: redactSecretsInText(err instanceof Error ? err.message : 'Unable to process request.'),
      });
    } finally {
      res.off('close', onClose);
    }
  });

  return router;
}
