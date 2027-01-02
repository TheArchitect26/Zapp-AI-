import crypto from 'crypto';
import type { Response } from 'express';
import { db, getSetting } from '../db.ts';
import {
  classifyRequest,
  estimateTokens,
  ProviderNotConfiguredError,
  sanitizeUserFacingError,
} from '../ai-engine.ts';
import { assembleConversationContext } from '../ai/context.ts';
import { OrderedVoiceStreamCoordinator } from '../ai/streaming.ts';
import {
  calculateActualCredits,
  estimateRequestCredits,
  getAllPlans,
} from '../billing/config.ts';
import {
  getUserCreditSummary,
  InsufficientCreditsError,
  refundReservationAtomic,
  reserveCreditsAtomic,
  settleReservationAtomic,
} from '../billing/wallet.ts';
import { buildTrackerPromptBlock, listTasks, tryProcessTrackerCommand } from '../tracker.ts';
import { scheduleProfileAnalysis } from '../workers/profile-analyzer.ts';
import type { Citation, ComplianceReminder, KnowledgeMode, PresetId, ProviderId, SafeUser } from '../types.ts';
import { ZAPP_TOOLS } from '../../shared/tools.ts';
import type { OrchestrationMode, OrchestrationRunSnapshot } from '../../shared/orchestration.ts';
import { getWorkspaceByIdForUser } from '../agents/registry.ts';
import { attachMessageToOrchestrationRun, runMultiAgentOrchestration } from '../agents/orchestrator.ts';
import { checkAndConsumeDailyQuota } from './beta-control.ts';
import {
  analyzeResponseUIPlan,
  buildCentralResponseUIEnvelope,
  type ResponseUIEnvelope,
} from '../intelligence/response-ui-engine.ts';

export interface ExecuteChatInput {
  user: SafeUser;
  conversationId?: string;
  message?: string;
  preset?: PresetId;
  preferredProvider?: ProviderId;
  projectId?: string | null;
  toolId?: string | null;
  attachmentIds?: string[];
  webResearch?: boolean;
  regenerate?: boolean;
  editMessageId?: string;
  voiceMode?: boolean;
  voiceId?: string;
  modelId?: string;
  workspaceId?: string | null;
  orchestrationMode?: OrchestrationMode | null;
  googleWorkspaceToken?: string;
}

export class ChatRequestError extends Error {
  statusCode: number;
  code?: string;
  extra?: Record<string, unknown>;
  constructor(message: string, statusCode = 400, code?: string, extra?: Record<string, unknown>) {
    super(message);
    this.name = 'ChatRequestError';
    this.statusCode = statusCode;
    this.code = code;
    this.extra = extra;
  }
}

function prepareChatExecution(input: ExecuteChatInput) {
  const user = input.user;
  const userMessageText = String(input.message || '').trim();
  if (!userMessageText && !input.regenerate) {
    throw new ChatRequestError('Message cannot be empty.', 400, 'EMPTY_MESSAGE');
  }

  const quota = checkAndConsumeDailyQuota({
    userId: user.id,
    userRole: user.role,
    kind: 'chat',
    estimatedCostUsd: 0.002,
  });
  if (!quota.allowed) {
    throw new ChatRequestError(
      quota.reason || 'Daily beta safety quota or kill switch triggered.',
      quota.code === 'GLOBAL_AI_KILL_SWITCH' ? 503 : 429,
      quota.code || 'QUOTA_EXCEEDED'
    );
  }

  const presetId: PresetId = ['zapp-fast', 'zapp-reason', 'zapp-research', 'zapp-vision'].includes(String(input.preset))
    ? (input.preset as PresetId)
    : 'zapp-fast';

  const preCreditSummary = getUserCreditSummary(user.id);
  const plans = getAllPlans(true);
  const effectivePlan = plans.find((p) => p.id === preCreditSummary.planId) || plans[0];

  const tierLimitSettingKey = `${effectivePlan.id}_daily_messages`;
  const planDailyLimit = Math.max(
    1,
    Number(getSetting(tierLimitSettingKey, String(effectivePlan.daily_request_limit))) || effectivePlan.daily_request_limit
  );
  const dailyLimit = user.role === 'admin' ? Math.max(500, planDailyLimit) : planDailyLimit;
  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);
  const todayCountRow = db
    .prepare(`SELECT COUNT(*) as count FROM messages WHERE user_id = ? AND role = 'user' AND created_at >= ?`)
    .get(user.id, startOfDay.toISOString()) as { count: number };

  if (todayCountRow.count >= dailyLimit) {
    throw new ChatRequestError(
      `Daily request limit of ${dailyLimit} messages reached for the ${effectivePlan.name} plan.`,
      429,
      'DAILY_LIMIT_REACHED'
    );
  }

  let conversationId = input.conversationId || '';
  let existingConv:
    | {
        id: string;
        project_id: string | null;
        tool_id: string | null;
        research_enabled?: number;
        workspace_id?: string | null;
        orchestration_mode?: string | null;
      }
    | undefined;
  let validProjectId: string | null = null;
  let validToolId: string | null = null;

  if (conversationId) {
    existingConv = db
      .prepare(`SELECT id, project_id, tool_id, research_enabled, workspace_id, orchestration_mode FROM conversations WHERE id = ? AND user_id = ?`)
      .get(conversationId, user.id) as
      | {
          id: string;
          project_id: string | null;
          tool_id: string | null;
          research_enabled?: number;
          workspace_id?: string | null;
          orchestration_mode?: string | null;
        }
      | undefined;
    if (!existingConv) {
      throw new ChatRequestError('Conversation not found.', 404, 'CONVERSATION_NOT_FOUND');
    }
    validProjectId = existingConv.project_id;
    validToolId = existingConv.tool_id;
  } else {
    if (input.projectId) {
      const p = db.prepare(`SELECT id FROM projects WHERE id = ? AND user_id = ?`).get(input.projectId, user.id);
      if (!p) {
        throw new ChatRequestError('Invalid project reference.', 403, 'INVALID_PROJECT');
      }
      validProjectId = input.projectId;
    }
    if (input.toolId) {
      if (!ZAPP_TOOLS.some((t) => t.id === input.toolId)) {
        throw new ChatRequestError('Invalid tool reference.', 400, 'INVALID_TOOL');
      }
      validToolId = input.toolId;
    }
  }

  const activeWorkspace = getWorkspaceByIdForUser(
    user.id,
    input.workspaceId !== undefined ? input.workspaceId : existingConv?.workspace_id
  );
  const validModes = new Set<OrchestrationMode>(['auto', 'single', 'parallel', 'sequential', 'consensus']);
  const requestedModeRaw =
    input.orchestrationMode !== undefined && input.orchestrationMode !== null
      ? input.orchestrationMode
      : (existingConv?.orchestration_mode as OrchestrationMode | null) || activeWorkspace.defaultMode;
  const activeOrchestrationMode: OrchestrationMode = validModes.has(requestedModeRaw)
    ? requestedModeRaw
    : activeWorkspace.defaultMode;

  let promptForModel = userMessageText;
  let attachmentIds = Array.isArray(input.attachmentIds)
    ? input.attachmentIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0).slice(0, 6)
    : [];
  let regenTargetAssistantId: string | null = null;
  let editTargetRow: { rowid: number; id: string; attachments_json: string | null } | null = null;
  let editTrailingCount = 0;

  if (input.editMessageId) {
    if (!conversationId) {
      throw new ChatRequestError('Conversation ID is required when editing a message.', 400, 'CONVERSATION_REQUIRED');
    }
    if (!userMessageText) {
      throw new ChatRequestError('Edited message cannot be empty.', 400, 'EMPTY_MESSAGE');
    }
    const target = db
      .prepare(
        `SELECT rowid, id, attachments_json FROM messages WHERE id = ? AND conversation_id = ? AND user_id = ? AND role = 'user'`
      )
      .get(input.editMessageId, conversationId, user.id) as
      | { rowid: number; id: string; attachments_json: string | null }
      | undefined;

    if (!target) {
      throw new ChatRequestError('Message not found for editing.', 404, 'EDIT_MESSAGE_NOT_FOUND');
    }
    editTargetRow = target;
    if (attachmentIds.length === 0 && target.attachments_json) {
      try {
        const parsedAtt = JSON.parse(target.attachments_json) as Array<{ id: string }>;
        attachmentIds = parsedAtt.map((a) => a.id).filter(Boolean);
      } catch {
        // ignore malformed attachment metadata
      }
    }
    const trailingRow = db
      .prepare(`SELECT COUNT(*) as cnt FROM messages WHERE conversation_id = ? AND user_id = ? AND rowid >= ?`)
      .get(conversationId, user.id, target.rowid) as { cnt: number };
    editTrailingCount = Number(trailingRow?.cnt || 0);
  } else if (input.regenerate && conversationId) {
    const lastMessages = db
      .prepare(`SELECT id, role, content, attachments_json FROM messages WHERE conversation_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 2`)
      .all(conversationId, user.id) as Array<{ id: string; role: string; content: string; attachments_json: string | null }>;

    if (lastMessages[0]?.role === 'assistant') {
      regenTargetAssistantId = lastMessages[0].id;
      const prevUser = lastMessages[1];
      if (!prevUser || prevUser.role !== 'user') {
        throw new ChatRequestError('No preceding user prompt to regenerate.', 400, 'NO_PRECEDING_PROMPT');
      }
      promptForModel = prevUser.content;
      if (prevUser.attachments_json) {
        const parsedAtt = JSON.parse(prevUser.attachments_json) as Array<{ id: string }>;
        attachmentIds = parsedAtt.map((a) => a.id);
      }
    } else if (lastMessages[0]?.role === 'user') {
      promptForModel = lastMessages[0].content;
    }
  }

  let projectInstructions = '';
  const projectDocIds: string[] = [];
  if (validProjectId) {
    const project = db
      .prepare(`SELECT instructions FROM projects WHERE id = ? AND user_id = ?`)
      .get(validProjectId, user.id) as { instructions: string } | undefined;
    if (project) projectInstructions = project.instructions;

    const pDocs = db
      .prepare(`SELECT id FROM documents WHERE project_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 4`)
      .all(validProjectId, user.id) as Array<{ id: string }>;
    for (const d of pDocs) projectDocIds.push(d.id);
  }

  const activeTool = validToolId ? ZAPP_TOOLS.find((t) => t.id === validToolId) : undefined;
  const explicitWebResearch = typeof input.webResearch === 'boolean' ? input.webResearch : undefined;
  const webResearchRequested =
    getSetting('feature_web_research', 'true') === 'true' &&
    (explicitWebResearch !== undefined
      ? explicitWebResearch
      : Boolean(existingConv?.research_enabled) || presetId === 'zapp-research');

  const trimLastHistoryCount = editTargetRow
    ? editTrailingCount
    : input.regenerate && regenTargetAssistantId
    ? 2
    : input.regenerate
    ? 1
    : 0;

  const assembled = assembleConversationContext({
    userId: user.id,
    preferredLanguage: user.preferred_language,
    userRole: user.role,
    memoryEnabled: Boolean(user.memory_enabled),
    conversationId: conversationId || null,
    projectInstructions,
    toolPrompt: activeTool?.systemPrompt,
    userQuery: promptForModel,
    attachmentIds,
    projectDocIds,
    trimLastHistoryCount,
    hasWebSearch: webResearchRequested,
    voiceMode: Boolean(input.voiceMode),
  });

  const classification = classifyRequest({
    presetId,
    userMessage: promptForModel,
    history: assembled.history,
    systemInstruction: assembled.systemInstruction,
    attachments: assembled.attachments,
    webResearchRequested,
    toolId: activeTool?.id || null,
  });

  const hasVisionAttachment = assembled.attachments.some((d) => d.mime_type.startsWith('image/'));
  const hasBinaryDocument = assembled.attachments.some((d) => d.mime_type === 'application/pdf');
  const totalDocChars = assembled.attachments.reduce((acc, d) => acc + (d.extracted_text?.length || 0), 0);

  const estimate = estimateRequestCredits({
    plan: effectivePlan,
    presetId,
    classification,
    promptText: promptForModel,
    toolId: activeTool?.id || null,
    attachmentCount: assembled.attachments.length,
    totalDocChars,
    hasVisionAttachment,
    hasBinaryDocument,
    isAdmin: user.role === 'admin',
    orchestration: {
      mode: activeOrchestrationMode,
      reviewMode: activeWorkspace.reviewMode,
      maxAgents: activeWorkspace.limits.maxAgents,
      complexity: classification.complexity,
    },
  });

  if (estimate.blockedByProtectionReason) {
    throw new ChatRequestError(estimate.blockedByProtectionReason, 403, 'COST_PROTECTION', {
      canUseBasicAlternative: presetId !== 'zapp-fast',
      credits: preCreditSummary,
    });
  }

  if (estimate.blockedByPlanReason) {
    throw new ChatRequestError(estimate.blockedByPlanReason, 403, 'PLAN_RESTRICTED', {
      canUseBasicAlternative: presetId !== 'zapp-fast',
      credits: preCreditSummary,
    });
  }

  const billingRequestId = crypto.randomUUID();
  try {
    reserveCreditsAtomic({
      userId: user.id,
      requestId: billingRequestId,
      estimatedCredits: estimate.estimatedCredits,
      taskCategory: estimate.taskCategory,
      userVisibleLabel: estimate.userVisibleLabel,
    });
  } catch (err) {
    if (err instanceof InsufficientCreditsError) {
      throw new ChatRequestError(err.message, 402, 'INSUFFICIENT_CREDITS', {
        requiredCredits: err.requiredCredits,
        availableCredits: err.availableCredits,
        canUseBasicAlternative: err.canUseBasicAlternative,
        credits: getUserCreditSummary(user.id),
      });
    }
    throw new ChatRequestError(
      err instanceof Error ? err.message : 'Unable to reserve credits for this request.',
      409
    );
  }

  const now = new Date().toISOString();
  const persistedResearchEnabled = webResearchRequested ? 1 : 0;

  try {
    if (!conversationId) {
      conversationId = crypto.randomUUID();
      const autoTitle = userMessageText.replace(/\s+/g, ' ').slice(0, 64) || 'New conversation';
      db.prepare(`
        INSERT INTO conversations (id, user_id, project_id, workspace_id, orchestration_mode, title, preset, tool_id, research_enabled, is_pinned, is_archived, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)
      `).run(
        conversationId,
        user.id,
        validProjectId,
        activeWorkspace.id,
        activeOrchestrationMode,
        autoTitle,
        presetId,
        validToolId,
        persistedResearchEnabled,
        now,
        now
      );
    } else {
      const nextConvResearch =
        explicitWebResearch !== undefined
          ? explicitWebResearch
            ? 1
            : 0
          : Number(existingConv?.research_enabled || (presetId === 'zapp-research' ? 1 : 0));
      db.prepare(`UPDATE conversations SET preset = ?, workspace_id = ?, orchestration_mode = ?, research_enabled = ?, updated_at = ? WHERE id = ?`).run(
        presetId,
        activeWorkspace.id,
        activeOrchestrationMode,
        nextConvResearch,
        now,
        conversationId
      );
    }

    if (editTargetRow) {
      db.prepare(`DELETE FROM messages WHERE conversation_id = ? AND user_id = ? AND rowid > ?`).run(
        conversationId,
        user.id,
        editTargetRow.rowid
      );
      db.prepare(`UPDATE messages SET content = ?, created_at = ? WHERE id = ? AND user_id = ?`).run(
        promptForModel,
        now,
        editTargetRow.id,
        user.id
      );
    } else if (input.regenerate) {
      if (regenTargetAssistantId) {
        db.prepare(`DELETE FROM messages WHERE id = ? AND user_id = ?`).run(regenTargetAssistantId, user.id);
      }
    } else {
      const attachmentMeta: Array<{ id: string; filename: string; mime_type: string; size_bytes: number }> = [];
      if (attachmentIds.length > 0) {
        const placeholders = attachmentIds.map(() => '?').join(',');
        const docRows = db
          .prepare(`SELECT id, filename, mime_type, size_bytes FROM documents WHERE user_id = ? AND id IN (${placeholders})`)
          .all(user.id, ...attachmentIds) as Array<{ id: string; filename: string; mime_type: string; size_bytes: number }>;
        attachmentMeta.push(...docRows);
      }

      db.prepare(`
        INSERT INTO messages (id, conversation_id, user_id, role, content, attachments_json, created_at)
        VALUES (?, ?, ?, 'user', ?, ?, ?)
      `).run(
        crypto.randomUUID(),
        conversationId,
        user.id,
        promptForModel,
        attachmentMeta.length > 0 ? JSON.stringify(attachmentMeta) : null,
        now
      );
    }
  } catch {
    refundReservationAtomic({
      requestId: billingRequestId,
      userId: user.id,
      reason: 'Conversation initialization failed before AI request',
    });
    throw new ChatRequestError('Unable to save message. Reserved credits have been refunded.', 500);
  }

  const promptCompliance: ComplianceReminder[] = [];
  const trackerCommand = !input.regenerate
    ? tryProcessTrackerCommand({
        userId: user.id,
        projectId: validProjectId,
        conversationId,
        message: promptForModel,
        scopeTitle: projectInstructions ? 'Project Session Handoff' : undefined,
      })
    : { executed: false, action: null, summary: '', affectedTasks: [], tasksSnapshot: [] };

  const activeTasks = trackerCommand.executed
    ? trackerCommand.tasksSnapshot
    : listTasks({
        userId: user.id,
        projectId: validProjectId,
        conversationId,
      });

  const trackerPromptBlock = activeWorkspace.toolPermissions.includes('project_tracker')
    ? buildTrackerPromptBlock({
        tasks: activeTasks,
        commandResult: trackerCommand,
      })
    : '';
  const fullSystemInstruction = trackerPromptBlock
    ? `${assembled.systemInstruction}\n${trackerPromptBlock}`
    : assembled.systemInstruction;

  const isCodingTool = Boolean(
    activeTool && /\b(code|debug|refactor|typescript|javascript|python|sql|developer|software)\b/i.test(`${activeTool.name} ${activeTool.category} ${activeTool.systemPrompt}`)
  );
  const responseUiPlan = analyzeResponseUIPlan(promptForModel, {
    hasWebSearch: webResearchRequested,
    isCodingTool,
  });

  return {
    conversationId,
    activeWorkspace,
    activeOrchestrationMode,
    effectivePlan,
    presetId,
    promptForModel,
    assembled,
    fullSystemInstruction,
    classification,
    estimate,
    billingRequestId,
    hasVisionAttachment,
    hasBinaryDocument,
    webResearchRequested,
    activeTool,
    isCodingTool,
    responseUiPlan,
    promptCompliance,
    trackerCommand,
    activeTasks,
  };
}

export async function executeStreamingChatTurn(
  input: ExecuteChatInput,
  res: Response,
  options?: { enableVoiceAudio?: boolean }
): Promise<void> {
  const prep = prepareChatExecution(input);
  const memoryFeatureEnabled = getSetting('feature_memory', 'true') === 'true';

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const abortController = new AbortController();
  let clientClosed = false;
  res.on('close', () => {
    if (!res.writableEnded) {
      clientClosed = true;
      abortController.abort();
    }
  });

  const sendEvent = (event: string, payload: unknown) => {
    if (clientClosed || res.writableEnded) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
  };

  sendEvent('conversation', { conversationId: prep.conversationId });

  const voiceCoordinator = options?.enableVoiceAudio
    ? new OrderedVoiceStreamCoordinator({
        voiceId: input.voiceId,
        modelId: input.modelId,
        signal: abortController.signal,
        onAudioChunk: (chunk) => sendEvent('audio_chunk', chunk),
        onAudioError: (errEvt) => sendEvent('audio_error', errEvt),
      })
    : null;

  let accumulatedOutput = '';
  let settlementDone = false;

  try {
    const orchResult = await runMultiAgentOrchestration({
      userId: input.user.id,
      userRole: input.user.role,
      conversationId: prep.conversationId,
      planTier: input.user.role === 'admin' ? 'pro' : prep.effectivePlan.id,
      presetId: prep.presetId,
      workspaceId: prep.activeWorkspace.id,
      orchestrationMode: prep.activeOrchestrationMode,
      preferredProvider: input.preferredProvider,
      baseSystemInstruction: prep.fullSystemInstruction,
      saDomains: prep.assembled.saDomainsUsed,
      history: prep.assembled.history,
      userMessage: prep.promptForModel,
      attachments: prep.assembled.attachments,
      classification: prep.classification,
      webResearchRequested: prep.webResearchRequested,
      toolId: prep.activeTool?.id || null,
      googleWorkspaceToken: input.googleWorkspaceToken,
      signal: abortController.signal,
      onOrchestrationEvent: (event, payload) => sendEvent(event, payload),
      onMeta: (meta) =>
        sendEvent('meta', {
          ...meta,
          complianceTriggers: prep.promptCompliance,
          responseUiPlan: {
            category: prep.responseUiPlan.category,
            layoutMode: prep.responseUiPlan.layoutMode,
            suppressVisuals: prep.responseUiPlan.suppressVisuals,
          },
        }),
      onChunk: (text) => {
        accumulatedOutput += text;
        sendEvent('delta', { text });
        voiceCoordinator?.pushTextDelta(text);
      },
    });

    if (voiceCoordinator) {
      await voiceCoordinator.finish();
    }

    const assistantMsgId = crypto.randomUUID();
    const savedAt = new Date().toISOString();
    const finalCompliance: ComplianceReminder[] = [];
    const responseUi = buildCentralResponseUIEnvelope({
      userMessage: prep.promptForModel,
      rawText: orchResult.fullText,
      hasWebSearch: orchResult.searchExecuted,
      isCodingTool: prep.isCodingTool,
      isStreaming: false,
    });

    if (orchResult.fullText.trim().length > 0) {
      db.prepare(`
        INSERT INTO messages (id, conversation_id, user_id, role, content, knowledge_mode, compliance_triggers_json, model_used, provider_used, citations_json, prompt_tokens, completion_tokens, latency_ms, orchestration_run_id, response_ui_json, created_at)
        VALUES (?, ?, ?, 'assistant', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        assistantMsgId,
        prep.conversationId,
        input.user.id,
        orchResult.fullText,
        orchResult.knowledgeMode,
        finalCompliance.length > 0 ? JSON.stringify(finalCompliance) : null,
        orchResult.model,
        orchResult.provider,
        orchResult.citations.length > 0 ? JSON.stringify(orchResult.citations) : null,
        orchResult.promptTokens,
        orchResult.completionTokens,
        orchResult.latencyMs,
        orchResult.runId,
        JSON.stringify(responseUi),
        savedAt
      );
      attachMessageToOrchestrationRun(orchResult.runId, input.user.id, assistantMsgId);
      db.prepare(`UPDATE conversations SET updated_at = ? WHERE id = ?`).run(savedAt, prep.conversationId);
    }

    const actualCalc = calculateActualCredits({
      providerId: orchResult.provider,
      modelId: orchResult.model,
      promptTokens: orchResult.promptTokens,
      completionTokens: orchResult.completionTokens,
      fallbackTextLength: orchResult.fullText.length,
      taskCategory: prep.estimate.taskCategory,
      hasVisionAttachment: prep.hasVisionAttachment,
      hasBinaryDocument: prep.hasBinaryDocument,
      reservedCap: prep.estimate.estimatedCredits,
      actualCostUsdOverride: orchResult.totalCostUsd,
    });

    const settled = settleReservationAtomic({
      requestId: prep.billingRequestId,
      userId: input.user.id,
      actualCredits: orchResult.fullText.trim().length > 0 ? actualCalc.actualCredits : 0,
      actualCostUsd: Math.max(actualCalc.actualCostUsd, orchResult.totalCostUsd),
      userVisibleLabel: prep.estimate.userVisibleLabel,
    });
    settlementDone = true;

    if (input.user.memory_enabled && memoryFeatureEnabled && orchResult.fullText.trim().length > 0 && !input.regenerate) {
      scheduleProfileAnalysis({
        userId: input.user.id,
        conversationId: prep.conversationId,
        userMessage: prep.promptForModel,
        assistantMessage: orchResult.fullText,
        presetId: prep.presetId,
        voiceUsed: Boolean(options?.enableVoiceAudio),
      });
    }

    sendEvent('done', {
      messageId: assistantMsgId,
      conversationId: prep.conversationId,
      citations: orchResult.citations,
      knowledgeMode: orchResult.knowledgeMode,
      searchExecuted: orchResult.searchExecuted,
      complianceTriggers: finalCompliance,
      trackerUpdated: prep.trackerCommand.executed,
      trackerAction: prep.trackerCommand.action,
      tasks: prep.activeTasks,
      handoff: prep.trackerCommand.handoff,
      latencyMs: orchResult.latencyMs,
      orchestrationRunId: orchResult.runId,
      orchestrationRun: orchResult.snapshot,
      response_ui: responseUi,
      creditsCharged: settled.chargedCredits,
      credits: settled.summary,
    });
  } catch (err) {
    if (!settlementDone) {
      if (abortController.signal.aborted) {
        if (accumulatedOutput.trim().length > 0) {
          const estPartialTokens = Math.max(10, estimateTokens(accumulatedOutput));
          const partialCredits = Math.max(
            1,
            Math.min(
              prep.estimate.estimatedCredits,
              Math.ceil((estPartialTokens / Math.max(100, prep.classification.expectedOutputTokens)) * prep.estimate.estimatedCredits)
            )
          );
          const partialCostUsd = Number(((estPartialTokens / 1_000_000) * 0.5).toFixed(6));
          settleReservationAtomic({
            requestId: prep.billingRequestId,
            userId: input.user.id,
            actualCredits: partialCredits,
            actualCostUsd: partialCostUsd,
            userVisibleLabel: prep.estimate.userVisibleLabel,
            partial: true,
          });
        } else {
          refundReservationAtomic({
            requestId: prep.billingRequestId,
            userId: input.user.id,
            reason: 'Streaming cancelled before response generation',
          });
        }
        settlementDone = true;
      } else {
        refundReservationAtomic({
          requestId: prep.billingRequestId,
          userId: input.user.id,
          reason: 'AI request failed; reserved credits refunded',
        });
        settlementDone = true;
      }
    }

    if (!abortController.signal.aborted) {
      const userMessage = sanitizeUserFacingError(err, {
        allMissingKeys: err instanceof ProviderNotConfiguredError,
      });
      const code = err instanceof ProviderNotConfiguredError ? 'SERVICE_UNCONFIGURED' : 'GENERATION_ERROR';
      sendEvent('error', { code, error: userMessage });
    }
  } finally {
    if (!settlementDone) {
      refundReservationAtomic({
        requestId: prep.billingRequestId,
        userId: input.user.id,
        reason: 'Incomplete AI stream finalized with refund',
      });
    }
    if (!res.writableEnded) {
      res.end();
    }
  }
}

export async function executeGenerateChatTurn(input: ExecuteChatInput): Promise<{
  conversationId: string;
  messageId: string;
  content: string;
  citations: Citation[];
  knowledgeMode: KnowledgeMode;
  searchExecuted: boolean;
  complianceTriggers: ComplianceReminder[];
  latencyMs: number;
  orchestrationRunId?: string;
  orchestrationRun?: OrchestrationRunSnapshot;
  response_ui?: ResponseUIEnvelope;
  creditsCharged: number;
  credits: ReturnType<typeof getUserCreditSummary>;
}> {
  const prep = prepareChatExecution(input);
  const memoryFeatureEnabled = getSetting('feature_memory', 'true') === 'true';
  let settlementDone = false;

  try {
    const result = await runMultiAgentOrchestration({
      userId: input.user.id,
      userRole: input.user.role,
      conversationId: prep.conversationId,
      planTier: input.user.role === 'admin' ? 'pro' : prep.effectivePlan.id,
      presetId: prep.presetId,
      workspaceId: prep.activeWorkspace.id,
      orchestrationMode: prep.activeOrchestrationMode,
      preferredProvider: input.preferredProvider,
      baseSystemInstruction: prep.fullSystemInstruction,
      saDomains: prep.assembled.saDomainsUsed,
      history: prep.assembled.history,
      userMessage: prep.promptForModel,
      attachments: prep.assembled.attachments,
      classification: prep.classification,
      webResearchRequested: prep.webResearchRequested,
      toolId: prep.activeTool?.id || null,
      googleWorkspaceToken: input.googleWorkspaceToken,
      onMeta: () => {},
      onChunk: () => {},
    });

    const assistantMsgId = crypto.randomUUID();
    const savedAt = new Date().toISOString();
    const finalCompliance: ComplianceReminder[] = [];
    const responseUi = buildCentralResponseUIEnvelope({
      userMessage: prep.promptForModel,
      rawText: result.fullText,
      hasWebSearch: result.searchExecuted,
      isCodingTool: prep.isCodingTool,
      isStreaming: false,
    });

    if (result.fullText.trim().length > 0) {
      db.prepare(`
        INSERT INTO messages (id, conversation_id, user_id, role, content, knowledge_mode, compliance_triggers_json, model_used, provider_used, citations_json, prompt_tokens, completion_tokens, latency_ms, orchestration_run_id, response_ui_json, created_at)
        VALUES (?, ?, ?, 'assistant', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        assistantMsgId,
        prep.conversationId,
        input.user.id,
        result.fullText,
        result.knowledgeMode,
        finalCompliance.length > 0 ? JSON.stringify(finalCompliance) : null,
        result.model,
        result.provider,
        result.citations.length > 0 ? JSON.stringify(result.citations) : null,
        result.promptTokens,
        result.completionTokens,
        result.latencyMs,
        result.runId,
        JSON.stringify(responseUi),
        savedAt
      );
      attachMessageToOrchestrationRun(result.runId, input.user.id, assistantMsgId);
      db.prepare(`UPDATE conversations SET updated_at = ? WHERE id = ?`).run(savedAt, prep.conversationId);
    }

    const actualCalc = calculateActualCredits({
      providerId: result.provider,
      modelId: result.model,
      promptTokens: result.promptTokens,
      completionTokens: result.completionTokens,
      fallbackTextLength: result.fullText.length,
      taskCategory: prep.estimate.taskCategory,
      hasVisionAttachment: prep.hasVisionAttachment,
      hasBinaryDocument: prep.hasBinaryDocument,
      reservedCap: prep.estimate.estimatedCredits,
      actualCostUsdOverride: result.totalCostUsd,
    });

    const settled = settleReservationAtomic({
      requestId: prep.billingRequestId,
      userId: input.user.id,
      actualCredits: result.fullText.trim().length > 0 ? actualCalc.actualCredits : 0,
      actualCostUsd: Math.max(actualCalc.actualCostUsd, result.totalCostUsd),
      userVisibleLabel: prep.estimate.userVisibleLabel,
    });
    settlementDone = true;

    if (input.user.memory_enabled && memoryFeatureEnabled && result.fullText.trim().length > 0 && !input.regenerate) {
      scheduleProfileAnalysis({
        userId: input.user.id,
        conversationId: prep.conversationId,
        userMessage: prep.promptForModel,
        assistantMessage: result.fullText,
        presetId: prep.presetId,
      });
    }

    return {
      conversationId: prep.conversationId,
      messageId: assistantMsgId,
      content: result.fullText,
      citations: result.citations,
      knowledgeMode: result.knowledgeMode,
      searchExecuted: result.searchExecuted,
      complianceTriggers: finalCompliance,
      latencyMs: result.latencyMs,
      orchestrationRunId: result.runId,
      orchestrationRun: result.snapshot,
      response_ui: responseUi,
      creditsCharged: settled.chargedCredits,
      credits: settled.summary,
    };
  } catch (err) {
    if (!settlementDone) {
      refundReservationAtomic({
        requestId: prep.billingRequestId,
        userId: input.user.id,
        reason: 'AI generation failed; reserved credits refunded',
      });
    }
    if (err instanceof ChatRequestError) throw err;
    const userMessage = sanitizeUserFacingError(err, {
      allMissingKeys: err instanceof ProviderNotConfiguredError,
    });
    throw new ChatRequestError(
      userMessage,
      err instanceof ProviderNotConfiguredError ? 503 : 502,
      err instanceof ProviderNotConfiguredError ? 'SERVICE_UNCONFIGURED' : 'GENERATION_ERROR'
    );
  }
}
