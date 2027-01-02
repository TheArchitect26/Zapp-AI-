import { Router } from 'express';
import { requireAdmin, requireAuth, type AuthenticatedRequest } from '../auth.ts';
import {
  discoverOpenRouterModels,
  getAllProviderHealth,
  getModelCapabilities,
  getOrchestrationConfig,
  getProviderAdapter,
  getProviderCatalog,
  ProviderNotConfiguredError,
} from '../ai-engine.ts';
import { getProviderDiagnostics } from '../ai/registry.ts';
import { recordAuditLog } from '../services/audit-service.ts';
import {
  ChatRequestError,
  executeGenerateChatTurn,
  executeStreamingChatTurn,
} from '../services/chat-service.ts';
import {
  deleteStructuredProfile,
  getStructuredProfile,
  patchStructuredProfile,
} from '../services/profile-service.ts';
import {
  getVoiceServiceStatus,
  synthesizeSpeechWithElevenLabs,
  VoiceNotConfiguredError,
  VoiceSynthesisError,
} from '../services/voice-service.ts';
import type { PresetId, ProviderId } from '../types.ts';
import type { OrchestrationMode } from '../../shared/orchestration.ts';

const VALID_PRESETS = new Set<string>(['zapp-fast', 'zapp-reason', 'zapp-research', 'zapp-vision']);
const VALID_MODES = new Set<string>(['auto', 'single', 'parallel', 'sequential', 'consensus']);
const VALID_PROVIDERS = new Set<string>([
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

function parsePreset(raw: unknown): PresetId {
  return VALID_PRESETS.has(String(raw)) ? (String(raw) as PresetId) : 'zapp-fast';
}

function parseOptionalMode(raw: unknown): OrchestrationMode | undefined {
  if (!raw) return undefined;
  const v = String(raw).trim().toLowerCase();
  return VALID_MODES.has(v) ? (v as OrchestrationMode) : undefined;
}

function parseOptionalProvider(raw: unknown): ProviderId | undefined {
  if (!raw) return undefined;
  const v = String(raw).trim().toLowerCase();
  return VALID_PROVIDERS.has(v) ? (v as ProviderId) : undefined;
}

export function createAiRouter(checkRateLimit: (key: string, maxRequests: number, windowMs: number) => boolean): Router {
  const router = Router();

  router.post('/chat', requireAuth, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (!checkRateLimit(`ai-chat:${user.id}`, 30, 60 * 1000)) {
      res.status(429).json({ error: 'Rate limit reached (30 messages per minute). Please wait briefly.' });
      return;
    }

    const body = (req.body || {}) as {
      conversationId?: string;
      message?: string;
      preset?: string;
      preferredProvider?: string;
      projectId?: string | null;
      toolId?: string | null;
      attachmentIds?: string[];
      webResearch?: boolean;
      regenerate?: boolean;
      editMessageId?: string;
      workspaceId?: string | null;
      orchestrationMode?: string;
    };

    try {
      const googleWorkspaceToken = req.header('x-google-workspace-token')?.trim() || undefined;
      const isAdmin = user.role === 'admin';
      const result = await executeGenerateChatTurn({
        user,
        conversationId: body.conversationId,
        message: body.message,
        preset: parsePreset(body.preset),
        preferredProvider: isAdmin ? parseOptionalProvider(body.preferredProvider) : undefined,
        projectId: body.projectId,
        toolId: body.toolId,
        attachmentIds: body.attachmentIds,
        webResearch: body.webResearch,
        regenerate: body.regenerate,
        editMessageId: typeof body.editMessageId === 'string' ? body.editMessageId : undefined,
        workspaceId: isAdmin ? body.workspaceId : undefined,
        orchestrationMode: isAdmin ? parseOptionalMode(body.orchestrationMode) : 'auto',
        googleWorkspaceToken,
      });
      res.json(result);
    } catch (err) {
      if (err instanceof ChatRequestError) {
        res.status(err.statusCode).json({
          error: err.message,
          ...(err.code ? { code: err.code } : {}),
          ...(err.extra || {}),
        });
        return;
      }
      if (err instanceof ProviderNotConfiguredError) {
        res.status(503).json({ error: 'No AI provider API key is configured on the server.', code: 'SERVICE_UNCONFIGURED' });
        return;
      }
      res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to generate AI response.' });
    }
  });

  router.post('/chat/stream', requireAuth, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (!checkRateLimit(`ai-chat:${user.id}`, 30, 60 * 1000)) {
      res.status(429).json({ error: 'Rate limit reached (30 messages per minute). Please wait briefly.' });
      return;
    }

    const body = (req.body || {}) as {
      conversationId?: string;
      message?: string;
      preset?: string;
      preferredProvider?: string;
      projectId?: string | null;
      toolId?: string | null;
      attachmentIds?: string[];
      webResearch?: boolean;
      regenerate?: boolean;
      editMessageId?: string;
      workspaceId?: string | null;
      orchestrationMode?: string;
    };

    try {
      const googleWorkspaceToken = req.header('x-google-workspace-token')?.trim() || undefined;
      const isAdmin = user.role === 'admin';
      await executeStreamingChatTurn(
        {
          user,
          conversationId: body.conversationId,
          message: body.message,
          preset: parsePreset(body.preset),
          preferredProvider: isAdmin ? parseOptionalProvider(body.preferredProvider) : undefined,
          projectId: body.projectId,
          toolId: body.toolId,
          attachmentIds: body.attachmentIds,
          webResearch: body.webResearch,
          regenerate: body.regenerate,
          editMessageId: typeof body.editMessageId === 'string' ? body.editMessageId : undefined,
          workspaceId: isAdmin ? body.workspaceId : undefined,
          orchestrationMode: isAdmin ? parseOptionalMode(body.orchestrationMode) : 'auto',
          googleWorkspaceToken,
        },
        res,
        { enableVoiceAudio: false }
      );
    } catch (err) {
      if (!res.headersSent) {
        if (err instanceof ChatRequestError) {
          res.status(err.statusCode).json({
            error: err.message,
            ...(err.code ? { code: err.code } : {}),
            ...(err.extra || {}),
          });
          return;
        }
        res.status(500).json({ error: 'Unable to start AI response stream.' });
      }
    }
  });

  router.post('/chat/voice-stream', requireAuth, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (!checkRateLimit(`ai-voice-chat:${user.id}`, 20, 60 * 1000)) {
      res.status(429).json({ error: 'Voice chat rate limit reached. Please wait briefly.' });
      return;
    }

    const body = (req.body || {}) as {
      conversationId?: string;
      message?: string;
      preset?: string;
      preferredProvider?: string;
      projectId?: string | null;
      toolId?: string | null;
      attachmentIds?: string[];
      webResearch?: boolean;
      regenerate?: boolean;
      workspaceId?: string | null;
      orchestrationMode?: string;
      voiceId?: string;
      modelId?: string;
    };

    try {
      const googleWorkspaceToken = req.header('x-google-workspace-token')?.trim() || undefined;
      const isAdmin = user.role === 'admin';
      await executeStreamingChatTurn(
        {
          user,
          conversationId: body.conversationId,
          message: body.message,
          preset: parsePreset(body.preset),
          preferredProvider: isAdmin ? parseOptionalProvider(body.preferredProvider) : undefined,
          projectId: body.projectId,
          toolId: body.toolId,
          attachmentIds: body.attachmentIds,
          webResearch: body.webResearch,
          regenerate: body.regenerate,
          workspaceId: isAdmin ? body.workspaceId : undefined,
          orchestrationMode: isAdmin ? parseOptionalMode(body.orchestrationMode) : 'auto',
          voiceMode: true,
          voiceId: body.voiceId,
          modelId: body.modelId,
          googleWorkspaceToken,
        },
        res,
        { enableVoiceAudio: true }
      );
    } catch (err) {
      if (!res.headersSent) {
        if (err instanceof ChatRequestError) {
          res.status(err.statusCode).json({
            error: err.message,
            ...(err.code ? { code: err.code } : {}),
            ...(err.extra || {}),
          });
          return;
        }
        res.status(500).json({ error: 'Unable to start voice-enabled AI stream.' });
      }
    }
  });

  router.post('/voice', requireAuth, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (!checkRateLimit(`ai-tts:${user.id}`, 25, 60 * 1000)) {
      res.status(429).json({ error: 'Voice synthesis rate limit reached. Please wait briefly.' });
      return;
    }

    const body = (req.body || {}) as {
      text?: string;
      voiceId?: string;
      modelId?: string;
      format?: 'binary' | 'base64';
      optimizeStreamingLatency?: number;
    };

    const rawText = String(body.text || '').trim();
    if (rawText.length < 1 || rawText.length > 5000) {
      res.status(400).json({ error: 'Voice synthesis text must be between 1 and 5,000 characters.' });
      return;
    }

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    try {
      const result = await synthesizeSpeechWithElevenLabs({
        text: rawText,
        voiceId: body.voiceId,
        modelId: body.modelId,
        optimizeStreamingLatency: body.optimizeStreamingLatency ?? 2,
        stream: true,
        signal: abortController.signal,
      });

      if (body.format === 'base64') {
        res.json({
          ok: true,
          mimeType: result.mimeType,
          modelId: result.modelId,
          latencyMs: result.latencyMs,
          audioBase64: result.audioBuffer.toString('base64'),
        });
        return;
      }

      res.setHeader('Content-Type', result.mimeType);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Zapp-Voice-Latency-Ms', String(result.latencyMs));
      res.send(result.audioBuffer);
    } catch (err) {
      if (err instanceof VoiceNotConfiguredError) {
        res.status(503).json({
          error: err.message,
          code: 'VOICE_NOT_CONFIGURED',
          missingEnvVars: err.missingEnvVars,
        });
        return;
      }
      if (err instanceof VoiceSynthesisError) {
        res.status(err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 502).json({
          error: err.message,
          code: 'VOICE_SYNTHESIS_FAILED',
        });
        return;
      }
      res.status(502).json({ error: 'Unable to synthesize speech right now.' });
    }
  });

  router.get('/providers', requireAuth, requireAdmin, async (_req: AuthenticatedRequest, res) => {
    const config = getOrchestrationConfig();
    const catalog = getProviderCatalog();
    const openRouterProvRaw = catalog.find((p) => p.id === 'openrouter');
    const openRouterReady = Boolean(openRouterProvRaw?.is_enabled && openRouterProvRaw?.configured);
    const providers = catalog.map((p) => {
      const adapter = getProviderAdapter(p.id);
      const diag = getProviderDiagnostics(p, openRouterReady);
      return {
        id: p.id,
        displayName: p.display_name,
        enabled: Boolean(p.is_enabled),
        configured: p.configured,
        priority: p.priority,
        status: diag.status,
        requiredEnvVars: diag.requiredEnvVars,
        missingEnvVars: diag.missingEnvVars,
        openRouterBridgeAvailable: diag.openRouterBridgeAvailable,
        supportsStreaming: adapter?.supportsStreaming ?? true,
        modalities: (['text', 'image', 'pdf', 'search', 'streaming'] as const).filter((m) =>
          adapter?.supportsModality(m)
        ),
      };
    });

    const openRouterProv = providers.find((p) => p.id === 'openrouter');
    const discovery = openRouterProv?.enabled && openRouterProv.configured
      ? await discoverOpenRouterModels()
      : { freeModels: [], fromCache: false };

    const capabilities = getModelCapabilities().map((c) => ({
      id: c.id,
      provider_id: c.provider_id,
      model_id: c.model_id,
      display_name: c.display_name,
      available: c.available,
      supports_vision: Boolean(c.supports_vision),
      supports_search: Boolean(c.supports_search),
      is_free_tier: c.input_cost_per_1m_usd === 0 && c.output_cost_per_1m_usd === 0,
      speed_tier: c.speed_tier,
    }));

    res.json({
      policy: {
        defaultProvider: config.defaultProvider,
        enableFreeModelRouting: config.enableFreeModelRouting,
        allowPaidFallback: config.allowPaidFallback,
      },
      diagnostics: {
        totalCount: providers.length,
        readyCount: providers.filter((p) => p.status === 'ready').length,
        unconfiguredCount: providers.filter((p) => p.status === 'unconfigured').length,
        disabledCount: providers.filter((p) => p.status === 'disabled').length,
      },
      providers,
      capabilities,
      openRouterFreeModels: discovery.freeModels.slice(0, 20).map((m) => ({
        id: m.id,
        name: m.name,
        contextLength: m.contextLength,
        supportsVision: m.supportsVision,
      })),
      voice: getVoiceServiceStatus(),
    });
  });

  router.get('/health', requireAuth, async (req: AuthenticatedRequest, res) => {
    const isAdmin = req.user?.role === 'admin';
    if (!isAdmin) {
      res.json({
        ok: true,
        checkedAt: new Date().toISOString(),
      });
      return;
    }

    const providers = getProviderCatalog();
    const snapshots = getAllProviderHealth(providers);
    const shouldProbe = req.query.probe === '1';

    let probes: Array<Awaited<ReturnType<ReturnType<typeof getProviderAdapter>['healthCheck']>>> = [];
    if (shouldProbe) {
      probes = await Promise.all(
        providers.map((p) => {
          const adapter = getProviderAdapter(p.id);
          return adapter.healthCheck(p);
        })
      );
    }

    res.json({
      ok: true,
      providers: snapshots,
      ...(shouldProbe ? { liveProbes: probes } : {}),
      voice: getVoiceServiceStatus(),
      checkedAt: new Date().toISOString(),
    });
  });

  router.get('/profile', requireAuth, (req: AuthenticatedRequest, res) => {
    const profile = getStructuredProfile(req.user!.id);
    res.json({ profile });
  });

  router.patch('/profile', requireAuth, (req: AuthenticatedRequest, res) => {
    const body = (req.body || {}) as Parameters<typeof patchStructuredProfile>[1];
    const profile = patchStructuredProfile(req.user!.id, body);
    recordAuditLog({
      actorUserId: req.user!.id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'ai.profile.update',
      resourceType: 'user_profile',
      resourceId: req.user!.id,
      ipAddress: req.ip,
      details: { updatedFields: Object.keys(body || {}) },
    });
    res.json({ ok: true, profile });
  });

  router.delete('/profile', requireAuth, (req: AuthenticatedRequest, res) => {
    const profile = deleteStructuredProfile(req.user!.id);
    recordAuditLog({
      actorUserId: req.user!.id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'ai.profile.delete',
      resourceType: 'user_profile',
      resourceId: req.user!.id,
      ipAddress: req.ip,
    });
    res.json({ ok: true, profile });
  });

  return router;
}
