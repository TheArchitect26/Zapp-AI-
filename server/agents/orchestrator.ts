import crypto from 'crypto';
import { db } from '../db.ts';
import { runRoutedAIChat } from '../ai/router.ts';
import type {
  AIProviderAdapter,
  AttachedDocumentRow,
  ChatTurnInput,
  RequestClassification,
} from '../ai/types.ts';
import type { Citation, KnowledgeMode, PlanTier, PresetId, ProviderId } from '../types.ts';
import type {
  AgentExecutionRecord,
  AgentWorkspace,
  ExecutionPlan,
  JudgeReport,
  OrchestrationMode,
  OrchestrationRunSnapshot,
  OrchestrationRunStatus,
  OrchestrationSseEventName,
  OrchestrationStepItem,
  RunUsageSummary,
} from '../../shared/orchestration.ts';
import { SharedContextManager } from './context-manager.ts';
import { evaluateWithJudge } from './judge.ts';
import { planOrchestrationTask } from './planner.ts';
import { getWorkspaceByIdForUser, resolveActiveWorkspaceAgents } from './registry.ts';
import { executePlannedToolsForSubtask, runScheduledSubtasks, type SpecialistRunOutput } from './scheduler.ts';
import { streamSynthesizedResponse } from './synthesis.ts';
import { getToolSpec } from '../tools/registry.ts';

export interface OrchestrateTurnInput {
  userId: string;
  userRole?: 'admin' | 'user';
  conversationId: string;
  planTier: PlanTier;
  presetId: PresetId;
  workspaceId?: string | null;
  orchestrationMode?: OrchestrationMode | null;
  preferredProvider?: ProviderId;
  baseSystemInstruction: string;
  saDomains: string[];
  history: ChatTurnInput[];
  userMessage: string;
  attachments: AttachedDocumentRow[];
  classification: RequestClassification;
  webResearchRequested: boolean;
  toolId?: string | null;
  googleWorkspaceToken?: string;
  signal?: AbortSignal;
  adapterOverrides?: Partial<Record<ProviderId, AIProviderAdapter>>;
  onOrchestrationEvent?: (event: OrchestrationSseEventName, payload: Record<string, unknown>) => void;
  onMeta: (meta: {
    preset: string;
    saDomains: string[];
    searchActive: boolean;
    knowledgeMode?: KnowledgeMode;
    provider?: string;
    model?: string;
    workspaceId?: string;
    workspaceName?: string;
    runId?: string;
  }) => void;
  onChunk: (text: string) => void;
}

export interface OrchestrateTurnOutput {
  runId: string;
  workspace: AgentWorkspace;
  snapshot: OrchestrationRunSnapshot;
  fullText: string;
  citations: Citation[];
  searchExecuted: boolean;
  knowledgeMode: KnowledgeMode;
  provider: ProviderId;
  model: string;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
  totalCostUsd: number;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function summarizeText(text: string): string {
  const clean = text.replace(/```[\s\S]*?```/g, '').replace(/\s+/g, ' ').trim();
  if (!clean) return 'Response generated.';
  return clean.length > 220 ? `${clean.slice(0, 217)}...` : clean;
}

function persistRunState(params: {
  runId: string;
  status: OrchestrationRunStatus;
  effectiveMode?: Exclude<OrchestrationMode, 'auto'>;
  plan?: ExecutionPlan | null;
  steps: OrchestrationStepItem[];
  reviews: JudgeReport[];
  usage: RunUsageSummary;
  errorMessage?: string | null;
  completedAt?: string | null;
  durationMs: number;
}): void {
  db.prepare(`
    UPDATE orchestration_runs
    SET status = ?,
        effective_mode = COALESCE(?, effective_mode),
        plan_json = COALESCE(?, plan_json),
        steps_json = ?,
        review_reports_json = ?,
        usage_summary_json = ?,
        error_message = ?,
        completed_at = ?,
        duration_ms = ?
    WHERE id = ?
  `).run(
    params.status,
    params.effectiveMode || null,
    params.plan ? JSON.stringify(params.plan) : null,
    JSON.stringify(params.steps),
    JSON.stringify(params.reviews),
    JSON.stringify(params.usage),
    params.errorMessage || null,
    params.completedAt || null,
    params.durationMs,
    params.runId
  );
}

export function attachMessageToOrchestrationRun(runId: string, userId: string, messageId: string): void {
  db.prepare(`UPDATE orchestration_runs SET message_id = ? WHERE id = ? AND user_id = ?`).run(
    messageId,
    runId,
    userId
  );
}

export function getOrchestrationRunSnapshot(userId: string, runId: string): OrchestrationRunSnapshot | null {
  const row = db
    .prepare(`SELECT * FROM orchestration_runs WHERE id = ? AND user_id = ?`)
    .get(runId, userId) as
    | {
        id: string;
        conversation_id: string;
        workspace_id: string;
        requested_mode: OrchestrationMode;
        effective_mode: Exclude<OrchestrationMode, 'auto'>;
        review_mode: OrchestrationRunSnapshot['reviewMode'];
        status: OrchestrationRunStatus;
        plan_json: string | null;
        steps_json: string | null;
        review_reports_json: string | null;
        usage_summary_json: string | null;
        error_message: string | null;
        started_at: string;
        completed_at: string | null;
      }
    | undefined;

  if (!row) return null;

  const execRows = db
    .prepare(`SELECT * FROM agent_executions WHERE run_id = ? AND user_id = ? ORDER BY rowid ASC`)
    .all(runId, userId) as Array<{
    id: string;
    run_id: string;
    subtask_id: string;
    agent_id: string;
    agent_name: string;
    agent_role: string;
    task_title: string;
    depends_on_json: string;
    provider_id: string | null;
    model_id: string | null;
    status: AgentExecutionRecord['status'];
    attempt_count: number;
    prompt_tokens: number;
    completion_tokens: number;
    reported_cost_usd: number | null;
    estimated_cost_usd: number;
    duration_ms: number;
    summary: string;
    error_message: string | null;
    started_at: string | null;
    completed_at: string | null;
  }>;

  const workspaceRow = db
    .prepare(`SELECT name FROM agent_workspaces WHERE id = ?`)
    .get(row.workspace_id) as { name: string } | undefined;

  const agents: AgentExecutionRecord[] = execRows.map((e) => ({
    id: e.id,
    runId: e.run_id,
    subtaskId: e.subtask_id,
    agentId: e.agent_id,
    agentName: e.agent_name,
    agentRole: e.agent_role,
    taskTitle: e.task_title,
    dependsOn: safeJsonParse<string[]>(e.depends_on_json, []),
    providerId: e.provider_id,
    modelId: e.model_id,
    status: e.status,
    attemptCount: e.attempt_count,
    promptTokens: e.prompt_tokens,
    completionTokens: e.completion_tokens,
    reportedCostUsd: e.reported_cost_usd,
    estimatedCostUsd: e.estimated_cost_usd,
    durationMs: e.duration_ms,
    summary: e.summary,
    errorMessage: e.error_message,
    startedAt: e.started_at,
    completedAt: e.completed_at,
  }));

  const toolLogRows = db
    .prepare(
      `SELECT tool_id, status, summary, created_at FROM tool_execution_logs WHERE user_id = ? AND run_id = ? ORDER BY created_at ASC LIMIT 30`
    )
    .all(userId, runId) as Array<{ tool_id: string; status: string; summary: string; created_at: string }>;

  const toolsUsed = toolLogRows.map((t) => ({
    toolId: t.tool_id,
    toolName: getToolSpec(t.tool_id)?.name || t.tool_id,
    status: t.status,
    summary: t.summary,
    timestamp: t.created_at,
  }));

  return {
    runId: row.id,
    conversationId: row.conversation_id,
    workspaceId: row.workspace_id,
    workspaceName: workspaceRow?.name || 'Zapp Workspace',
    requestedMode: row.requested_mode,
    effectiveMode: row.effective_mode,
    reviewMode: row.review_mode,
    status: row.status,
    plan: safeJsonParse<ExecutionPlan | null>(row.plan_json, null),
    steps: safeJsonParse<OrchestrationStepItem[]>(row.steps_json, []),
    agents,
    reviews: safeJsonParse<JudgeReport[]>(row.review_reports_json, []),
    usage: safeJsonParse<RunUsageSummary>(row.usage_summary_json, {
      totalPromptTokens: 0,
      totalCompletionTokens: 0,
      totalReportedCostUsd: 0,
      totalEstimatedCostUsd: 0,
      effectiveCostUsd: 0,
      totalDurationMs: 0,
      agentCallsCompleted: 0,
      agentCallsFailed: 0,
      reviewCount: 0,
      budgetCapUsd: 0.25,
      budgetReached: false,
    }),
    toolsUsed,
    errorMessage: row.error_message,
    startedAt: row.started_at,
    completedAt: row.completed_at,
  };
}

export function listRunsForConversation(userId: string, conversationId: string): OrchestrationRunSnapshot[] {
  const ids = db
    .prepare(`SELECT id FROM orchestration_runs WHERE user_id = ? AND conversation_id = ? ORDER BY started_at DESC LIMIT 30`)
    .all(userId, conversationId) as Array<{ id: string }>;
  return ids
    .map((r) => getOrchestrationRunSnapshot(userId, r.id))
    .filter((s): s is OrchestrationRunSnapshot => Boolean(s));
}

export async function runMultiAgentOrchestration(input: OrchestrateTurnInput): Promise<OrchestrateTurnOutput> {
  const startedAtMs = Date.now();
  const startedAtIso = new Date(startedAtMs).toISOString();
  const runId = crypto.randomUUID();
  const resolvedRole: 'admin' | 'user' =
    input.userRole ||
    ((db.prepare(`SELECT role FROM users WHERE id = ?`).get(input.userId) as { role?: string } | undefined)?.role === 'admin'
      ? 'admin'
      : 'user');

  const workspace = getWorkspaceByIdForUser(input.userId, input.workspaceId);
  const availableAgents = resolveActiveWorkspaceAgents(input.userId, workspace);
  const agentsById = new Map(availableAgents.map((a) => [a.id, a]));
  const requestedMode: OrchestrationMode = input.orchestrationMode || workspace.defaultMode || 'auto';
  const isConsensusRequest =
    requestedMode === 'consensus' || (requestedMode === 'auto' && workspace.defaultMode === 'consensus');
  const reviewMode = isConsensusRequest && workspace.reviewMode === 'none' ? 'single' : workspace.reviewMode;

  const steps: OrchestrationStepItem[] = [
    { id: 'planning', label: 'Planning task & selecting agents', status: 'in_progress' },
    { id: 'executing', label: 'Running specialist execution', status: 'pending' },
    ...(reviewMode !== 'none'
      ? [{ id: 'reviewing', label: 'Auditing & checking quality', status: 'pending' as const }]
      : []),
    { id: 'synthesizing', label: 'Synthesizing final response', status: 'pending' },
  ];

  const usage: RunUsageSummary = {
    totalPromptTokens: 0,
    totalCompletionTokens: 0,
    totalReportedCostUsd: 0,
    totalEstimatedCostUsd: 0,
    effectiveCostUsd: 0,
    totalDurationMs: 0,
    agentCallsCompleted: 0,
    agentCallsFailed: 0,
    reviewCount: 0,
    budgetCapUsd: workspace.limits.maxBudgetUsd,
    budgetReached: false,
  };

  db.prepare(`
    INSERT INTO orchestration_runs (
      id, user_id, conversation_id, workspace_id, requested_mode, effective_mode, review_mode,
      status, steps_json, usage_summary_json, started_at, duration_ms
    ) VALUES (?, ?, ?, ?, ?, 'single', ?, 'queued', ?, ?, ?, 0)
  `).run(
    runId,
    input.userId,
    input.conversationId,
    workspace.id,
    requestedMode,
    reviewMode,
    JSON.stringify(steps),
    JSON.stringify(usage),
    startedAtIso
  );

  const sharedContext = new SharedContextManager({
    runId,
    userId: input.userId,
    conversationId: input.conversationId,
  });

  const allExecutions: AgentExecutionRecord[] = [];
  const allReviews: JudgeReport[] = [];
  let plan: ExecutionPlan | null = null;
  let effectiveMode: Exclude<OrchestrationMode, 'auto'> = 'single';

  const emit = (event: OrchestrationSseEventName, extra: Record<string, unknown> = {}) => {
    input.onOrchestrationEvent?.(event, {
      runId,
      conversationId: input.conversationId,
      workspaceId: workspace.id,
      workspaceName: workspace.name,
      requestedMode,
      effectiveMode,
      reviewMode,
      steps: steps.map((s) => ({ ...s })),
      agents: allExecutions.map((a) => ({ ...a })),
      reviews: allReviews.map((r) => ({ ...r })),
      usage: { ...usage, totalDurationMs: Date.now() - startedAtMs },
      ...extra,
    });
  };

  const setStep = (id: string, status: OrchestrationStepItem['status'], detail?: string, durationMs?: number) => {
    const step = steps.find((s) => s.id === id);
    if (!step) return;
    step.status = status;
    if (detail !== undefined) step.detail = detail;
    if (durationMs !== undefined) step.durationMs = durationMs;
  };

  const upsertExecRecord = (rec: AgentExecutionRecord) => {
    const idx = allExecutions.findIndex((a) => a.id === rec.id);
    if (idx >= 0) allExecutions[idx] = { ...rec };
    else allExecutions.push({ ...rec });
  };

  emit('task_created', { status: 'queued' });
  emit('task_started', { status: 'planning' });
  emit('planning_started', { status: 'planning' });

  try {
    const planRes = await planOrchestrationTask({
      userId: input.userId,
      planTier: input.planTier,
      presetId: input.presetId,
      workspace,
      availableAgents,
      requestedMode,
      userMessage: input.userMessage,
      history: input.history,
      attachments: input.attachments,
      classification: input.classification,
      webResearchRequested: input.webResearchRequested,
      signal: input.signal,
      adapterOverrides: input.adapterOverrides,
    });

    plan = planRes.plan;
    effectiveMode = plan.strategy;
    usage.totalPromptTokens += planRes.plannerPromptTokens;
    usage.totalCompletionTokens += planRes.plannerCompletionTokens;
    usage.totalEstimatedCostUsd = Number((usage.totalEstimatedCostUsd + planRes.plannerCostUsd).toFixed(6));
    usage.effectiveCostUsd = usage.totalEstimatedCostUsd;

    sharedContext.addEntry({
      authorAgentId: 'agent-architect',
      entryType: 'plan',
      title: `Execution Plan (${plan.strategy})`,
      content: `${plan.rationale}\nSubtasks:\n${plan.subtasks
        .map((s) => `- [${s.id}] ${s.agentName}: ${s.title}`)
        .join('\n')}`,
    });

    setStep('planning', 'done', plan.rationale, planRes.plannerDurationMs);
    setStep('executing', 'in_progress', `Running ${plan.subtasks.length} ${plan.strategy} specialist task(s)`);
    persistRunState({
      runId,
      status: 'running',
      effectiveMode,
      plan,
      steps,
      reviews: allReviews,
      usage,
      durationMs: Date.now() - startedAtMs,
    });
    emit('plan_completed', { status: 'running', plan });

    // FAST SINGLE-AGENT PATH (no extra planner or synthesis LLM round-trip)
    if (plan.strategy === 'single' && plan.subtasks.length === 1 && !plan.requiresReview) {
      const sub = plan.subtasks[0];
      const specialist = agentsById.get(sub.agentId) || availableAgents[0];
      const wsPref = workspace.preferredModels[specialist.id];
      const preferredProvider = (input.preferredProvider ||
        wsPref?.providerId ||
        specialist.preferredProviderId ||
        workspace.preferredProviderId ||
        undefined) as ProviderId | undefined;
      const preferredModel = wsPref?.modelId || specialist.preferredModelId || undefined;

      const execRecord: AgentExecutionRecord = {
        id: crypto.randomUUID(),
        runId,
        subtaskId: sub.id,
        agentId: specialist.id,
        agentName: specialist.name,
        agentRole: specialist.role,
        taskTitle: sub.title,
        dependsOn: [],
        providerId: preferredProvider || null,
        modelId: preferredModel || null,
        status: 'running',
        attemptCount: 1,
        promptTokens: 0,
        completionTokens: 0,
        reportedCostUsd: null,
        estimatedCostUsd: 0,
        durationMs: 0,
        summary: 'Generating response',
        errorMessage: null,
        startedAt: new Date().toISOString(),
        completedAt: null,
      };
      upsertExecRecord(execRecord);
      emit('agent_assigned', { agent: execRecord });
      emit('agent_started', { agent: execRecord });

      const singleToolRun = await executePlannedToolsForSubtask({
        plannedToolCalls: sub.plannedToolCalls,
        userId: input.userId,
        userRole: resolvedRole,
        conversationId: input.conversationId,
        runId,
        agentId: specialist.id,
        workspace,
        googleWorkspaceToken: input.googleWorkspaceToken,
        sharedContext,
        signal: input.signal,
        onToolStart: (toolId) =>
          emit('agent_progress', { agent: execRecord, detail: `Executing tool: ${toolId}` }),
      });

      const singleSystemInstruction = `${input.baseSystemInstruction}
${workspace.customInstructions ? `\nWorkspace context ("${workspace.name}"): ${workspace.customInstructions}` : ''}
${specialist.systemInstructions ? `\nPrimary specialization focus (${specialist.role}): ${specialist.systemInstructions}` : ''}`;

      const singleUserMessage = singleToolRun.evidenceBlock
        ? `${input.userMessage}\n\n${singleToolRun.evidenceBlock}`
        : input.userMessage;

      setStep('synthesizing', 'in_progress', 'Streaming direct response');

      type StreamedTurnPayload = {
        fullText: string;
        citations: Citation[];
        searchExecuted: boolean;
        knowledgeMode: KnowledgeMode;
        provider: ProviderId;
        model: string;
        promptTokens: number;
        completionTokens: number;
        latencyMs: number;
        costUsd?: number;
      };
      const capture: { value: StreamedTurnPayload | null } = { value: null };

      await runRoutedAIChat({
        userId: input.userId,
        planTier: input.planTier,
        presetId: input.presetId,
        preferredProvider,
        preferredModel,
        systemInstruction: singleSystemInstruction,
        saDomains: input.saDomains,
        history: input.history,
        userMessage: singleUserMessage,
        attachments: workspace.toolPermissions.includes('project_documents') ? input.attachments : [],
        webResearchRequested:
          input.webResearchRequested && workspace.toolPermissions.includes('web_research'),
        toolId: input.toolId,
        signal: input.signal,
        adapterOverrides: input.adapterOverrides,
        callbacks: {
          onMeta: (meta) => {
            execRecord.providerId = (meta.provider as ProviderId | undefined) || execRecord.providerId;
            execRecord.modelId = meta.model || execRecord.modelId;
            upsertExecRecord(execRecord);
            input.onMeta({
              ...meta,
              workspaceId: workspace.id,
              workspaceName: workspace.name,
              runId,
            });
          },
          onChunk: (text) => {
            input.onChunk(text);
            emit('response_chunk', { text });
          },
          onDone: (res) => {
            capture.value = res;
          },
        },
      });

      if (input.signal?.aborted) {
        throw new Error('Generation stopped by user.');
      }
      if (!capture.value) {
        throw new Error('AI stream finished without final response payload.');
      }
      const finalized: StreamedTurnPayload = capture.value;

      const execDuration = Date.now() - startedAtMs;
      execRecord.providerId = finalized.provider;
      execRecord.modelId = finalized.model;
      execRecord.promptTokens = finalized.promptTokens;
      execRecord.completionTokens = finalized.completionTokens;
      execRecord.estimatedCostUsd = finalized.costUsd || 0;
      execRecord.status = 'completed';
      execRecord.durationMs = execDuration;
      execRecord.summary = summarizeText(finalized.fullText);
      execRecord.completedAt = new Date().toISOString();
      upsertExecRecord(execRecord);

      db.prepare(`
        INSERT INTO agent_executions (
          id, run_id, user_id, subtask_id, agent_id, agent_name, agent_role, task_title,
          depends_on_json, provider_id, model_id, status, attempt_count,
          prompt_tokens, completion_tokens, reported_cost_usd, estimated_cost_usd,
          duration_ms, summary, output_text, error_message, started_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, 'completed', 1, ?, ?, NULL, ?, ?, ?, ?, NULL, ?, ?)
      `).run(
        execRecord.id,
        runId,
        input.userId,
        execRecord.subtaskId,
        execRecord.agentId,
        execRecord.agentName,
        execRecord.agentRole,
        execRecord.taskTitle,
        execRecord.providerId,
        execRecord.modelId,
        execRecord.promptTokens,
        execRecord.completionTokens,
        execRecord.estimatedCostUsd,
        execRecord.durationMs,
        execRecord.summary,
        finalized.fullText.slice(0, 12000),
        execRecord.startedAt,
        execRecord.completedAt
      );

      setStep('executing', 'done', `${specialist.name} completed`, execDuration);
      setStep('reviewing', 'skipped', 'Fast direct turn');
      setStep('synthesizing', 'done', 'Response delivered');

      usage.totalPromptTokens += finalized.promptTokens;
      usage.totalCompletionTokens += finalized.completionTokens;
      usage.totalEstimatedCostUsd = Number((usage.totalEstimatedCostUsd + (finalized.costUsd || 0)).toFixed(6));
      usage.effectiveCostUsd = usage.totalEstimatedCostUsd;
      usage.totalDurationMs = Date.now() - startedAtMs;
      usage.agentCallsCompleted = 1;

      const completedAtIso = new Date().toISOString();
      persistRunState({
        runId,
        status: 'completed',
        effectiveMode,
        plan,
        steps,
        reviews: allReviews,
        usage,
        completedAt: completedAtIso,
        durationMs: usage.totalDurationMs,
      });

      const finalSnap = getOrchestrationRunSnapshot(input.userId, runId)!;
      emit('agent_completed', { agent: execRecord, toolsUsed: finalSnap.toolsUsed });
      emit('task_completed', { status: 'completed', toolsUsed: finalSnap.toolsUsed });

      return {
        runId,
        workspace,
        snapshot: finalSnap,
        fullText: finalized.fullText,
        citations: [...singleToolRun.citations, ...(finalized.citations || [])],
        searchExecuted: Boolean(finalized.searchExecuted || singleToolRun.searchExecuted),
        knowledgeMode:
          singleToolRun.citations.length > 0 ? 'live_data' : finalized.knowledgeMode,
        provider: finalized.provider,
        model: finalized.model,
        promptTokens: usage.totalPromptTokens,
        completionTokens: usage.totalCompletionTokens,
        latencyMs: usage.totalDurationMs,
        totalCostUsd: usage.effectiveCostUsd,
      };
    }

    // MULTI-AGENT / REVIEWED EXECUTION PATH
    const schedulerRes = await runScheduledSubtasks({
      runId,
      userId: input.userId,
      userRole: resolvedRole,
      conversationId: input.conversationId,
      planTier: input.planTier,
      presetId: input.presetId,
      workspace,
      plan,
      agentsById,
      baseSystemInstruction: input.baseSystemInstruction,
      saDomains: input.saDomains,
      history: input.history,
      userMessage: input.userMessage,
      attachments: input.attachments,
      webResearchRequested: input.webResearchRequested,
      googleWorkspaceToken: input.googleWorkspaceToken,
      sharedContext,
      currentSpentCostUsd: usage.effectiveCostUsd,
      signal: input.signal,
      adapterOverrides: input.adapterOverrides,
      callbacks: {
        onAgentAssigned: (rec) => {
          upsertExecRecord(rec);
          emit('agent_assigned', { agent: rec });
        },
        onAgentStarted: (rec) => {
          upsertExecRecord(rec);
          emit('agent_started', { agent: rec });
        },
        onAgentProgress: (rec, detail) => {
          upsertExecRecord(rec);
          emit('agent_progress', { agent: rec, detail });
        },
        onAgentRetrying: (rec, attempt, reason) => {
          upsertExecRecord(rec);
          emit('agent_retrying', { agent: rec, attempt, reason });
        },
        onAgentCompleted: (rec) => {
          upsertExecRecord(rec);
          emit('agent_completed', { agent: rec });
        },
        onAgentFailed: (rec) => {
          upsertExecRecord(rec);
          emit('agent_failed', { agent: rec });
        },
      },
    });

    usage.totalPromptTokens += schedulerRes.totalPromptTokens;
    usage.totalCompletionTokens += schedulerRes.totalCompletionTokens;
    usage.totalEstimatedCostUsd = Number((usage.totalEstimatedCostUsd + schedulerRes.totalCostUsd).toFixed(6));
    usage.effectiveCostUsd = usage.totalEstimatedCostUsd;
    usage.budgetReached = usage.budgetReached || schedulerRes.budgetReached;

    const outputsBySubtask = new Map<string, SpecialistRunOutput>(schedulerRes.outputsBySubtaskId);
    const completedCount = allExecutions.filter((e) => e.status === 'completed').length;
    const failedCount = allExecutions.filter((e) => e.status === 'failed' || e.status === 'skipped').length;
    usage.agentCallsCompleted = completedCount;
    usage.agentCallsFailed = failedCount;

    setStep(
      'executing',
      completedCount > 0 ? 'done' : 'failed',
      `${completedCount}/${allExecutions.length} specialist tasks completed`
    );

    // JUDGE / QA REVIEW + BOUNDED REVISION LOOP
    const maxReviewsAllowed =
      effectiveMode === 'consensus' ? 2 : Math.min(workspace.limits.maxReviews, 2);
    if (plan.requiresReview && maxReviewsAllowed > 0 && completedCount > 0) {
      setStep('reviewing', 'in_progress', `Running ${reviewMode} quality review`);
      persistRunState({
        runId,
        status: 'reviewing',
        effectiveMode,
        plan,
        steps,
        reviews: allReviews,
        usage,
        durationMs: Date.now() - startedAtMs,
      });
      emit('review_started', { status: 'reviewing', round: 1 });

      const auditorAgent = availableAgents.find((a) => a.id === 'agent-auditor');
      let round = 1;
      const judgeRes = await evaluateWithJudge({
        runId,
        userId: input.userId,
        planTier: input.planTier,
        presetId: input.presetId,
        workspace,
        reviewMode,
        round,
        auditorAgent,
        activeAgents: availableAgents,
        userMessage: input.userMessage,
        history: input.history,
        specialistOutputs: Array.from(outputsBySubtask.values()),
        sharedContext,
        budgetRemainingUsd: Math.max(0, workspace.limits.maxBudgetUsd - usage.effectiveCostUsd),
        signal: input.signal,
        adapterOverrides: input.adapterOverrides,
      });

      allReviews.push(...judgeRes.reports);
      usage.reviewCount = allReviews.length;
      usage.totalPromptTokens += judgeRes.promptTokens;
      usage.totalCompletionTokens += judgeRes.completionTokens;
      usage.totalEstimatedCostUsd = Number((usage.totalEstimatedCostUsd + judgeRes.costUsd).toFixed(6));
      usage.effectiveCostUsd = usage.totalEstimatedCostUsd;
      emit('review_completed', { status: 'reviewing', round, reports: judgeRes.reports });

      // Bounded targeted revision if Judge flags 'revise' / 'fail' (or score < 65) and budget/time/rounds remain
      const explicitRevisionTargets = judgeRes.reports.flatMap((r) =>
        r.verdict === 'revise' || r.verdict === 'fail' ? r.revisionTargets : []
      );
      const needsFallbackTargets = judgeRes.reports.some(
        (r) =>
          (r.verdict === 'fail' || r.overallScore < 65 || (r.verdict === 'revise' && r.issues.length > 0)) &&
          r.revisionTargets.length === 0
      );
      const fallbackRevisionTargets =
        explicitRevisionTargets.length === 0 && needsFallbackTargets
          ? (() => {
              const reasonText =
                judgeRes.reports
                  .flatMap((r) => (r.issues.length > 0 ? r.issues : [r.summary]))
                  .filter(Boolean)
                  .slice(0, 3)
                  .join('; ') || 'Address quality assurance concerns identified in round 1.';
              const specialistSubs = plan.subtasks.filter(
                (s) => s.agentId !== 'agent-auditor' && s.agentId !== 'agent-architect'
              );
              const pool = (specialistSubs.length > 0 ? specialistSubs : plan.subtasks).slice(0, 2);
              return pool.map((s) => ({ agentId: s.agentId, instruction: reasonText.slice(0, 400) }));
            })()
          : [];
      const revisionTargets =
        explicitRevisionTargets.length > 0 ? explicitRevisionTargets : fallbackRevisionTargets;

      if (
        revisionTargets.length > 0 &&
        round < maxReviewsAllowed &&
        usage.effectiveCostUsd < workspace.limits.maxBudgetUsd &&
        Date.now() - startedAtMs < workspace.limits.maxDurationMs - 8000
      ) {
        round += 1;
        const revMap = new Map<string, string>();
        for (const t of revisionTargets) {
          revMap.set(t.agentId, t.instruction);
        }
        const targetSubtasks = plan.subtasks.filter((s) => revMap.has(s.agentId)).slice(0, 2);
        if (targetSubtasks.length > 0) {
          const revPlan: ExecutionPlan = {
            ...plan,
            strategy: 'parallel',
            subtasks: targetSubtasks.map((s) => ({ ...s, dependsOn: [] })),
          };
          const revRes = await runScheduledSubtasks({
            runId,
            userId: input.userId,
            userRole: resolvedRole,
            conversationId: input.conversationId,
            planTier: input.planTier,
            presetId: input.presetId,
            workspace,
            plan: revPlan,
            agentsById,
            baseSystemInstruction: input.baseSystemInstruction,
            saDomains: input.saDomains,
            history: input.history,
            userMessage: input.userMessage,
            attachments: input.attachments,
            webResearchRequested: input.webResearchRequested,
            googleWorkspaceToken: input.googleWorkspaceToken,
            sharedContext,
            currentSpentCostUsd: usage.effectiveCostUsd,
            signal: input.signal,
            adapterOverrides: input.adapterOverrides,
            revisionInstructionsByAgent: revMap,
            callbacks: {
              onAgentAssigned: (rec) => {
                upsertExecRecord(rec);
                emit('agent_assigned', { agent: rec });
              },
              onAgentStarted: (rec) => {
                upsertExecRecord(rec);
                emit('agent_started', { agent: rec });
              },
              onAgentCompleted: (rec) => {
                upsertExecRecord(rec);
                emit('agent_completed', { agent: rec });
              },
              onAgentFailed: (rec) => {
                upsertExecRecord(rec);
                emit('agent_failed', { agent: rec });
              },
            },
          });

          for (const [k, v] of revRes.outputsBySubtaskId.entries()) {
            if (v.execution.status === 'completed') outputsBySubtask.set(k, v);
          }
          usage.totalPromptTokens += revRes.totalPromptTokens;
          usage.totalCompletionTokens += revRes.totalCompletionTokens;
          usage.totalEstimatedCostUsd = Number((usage.totalEstimatedCostUsd + revRes.totalCostUsd).toFixed(6));
          usage.effectiveCostUsd = usage.totalEstimatedCostUsd;
          usage.agentCallsCompleted = allExecutions.filter((e) => e.status === 'completed').length;

          const followUpJudge = await evaluateWithJudge({
            runId,
            userId: input.userId,
            planTier: input.planTier,
            presetId: input.presetId,
            workspace,
            reviewMode: 'single',
            round,
            auditorAgent,
            activeAgents: availableAgents,
            userMessage: input.userMessage,
            history: input.history,
            specialistOutputs: Array.from(outputsBySubtask.values()),
            sharedContext,
            budgetRemainingUsd: Math.max(0, workspace.limits.maxBudgetUsd - usage.effectiveCostUsd),
            signal: input.signal,
            adapterOverrides: input.adapterOverrides,
          });
          allReviews.push(...followUpJudge.reports);
          usage.reviewCount = allReviews.length;
          usage.totalPromptTokens += followUpJudge.promptTokens;
          usage.totalCompletionTokens += followUpJudge.completionTokens;
          usage.totalEstimatedCostUsd = Number((usage.totalEstimatedCostUsd + followUpJudge.costUsd).toFixed(6));
          usage.effectiveCostUsd = usage.totalEstimatedCostUsd;
          emit('review_completed', { status: 'reviewing', round, reports: followUpJudge.reports });
        }
      }

      const latestReview = allReviews[allReviews.length - 1];
      setStep(
        'reviewing',
        latestReview?.verdict === 'fail' ? 'failed' : 'done',
        latestReview
          ? `${latestReview.verdict.toUpperCase()} · Score ${latestReview.overallScore}/100`
          : 'QA review incomplete'
      );
    } else if (reviewMode !== 'none') {
      setStep('reviewing', 'skipped', 'Direct pass');
    }

    // SYNTHESIS STREAMING
    setStep('synthesizing', 'in_progress', 'Merging specialist contributions');
    persistRunState({
      runId,
      status: 'synthesizing',
      effectiveMode,
      plan,
      steps,
      reviews: allReviews,
      usage,
      durationMs: Date.now() - startedAtMs,
    });
    emit('synthesis_started', { status: 'synthesizing' });

    const synthRes = await streamSynthesizedResponse({
      userId: input.userId,
      planTier: input.planTier,
      presetId: input.presetId,
      workspace,
      preferredProvider: input.preferredProvider,
      baseSystemInstruction: input.baseSystemInstruction,
      saDomains: input.saDomains,
      history: input.history,
      userMessage: input.userMessage,
      attachments: input.attachments,
      webResearchRequested: input.webResearchRequested,
      toolId: input.toolId,
      sharedContext,
      specialistOutputs: Array.from(outputsBySubtask.values()),
      judgeReports: allReviews,
      signal: input.signal,
      adapterOverrides: input.adapterOverrides,
      onMeta: (meta) =>
        input.onMeta({
          ...meta,
          workspaceId: workspace.id,
          workspaceName: workspace.name,
          runId,
        }),
      onChunk: (text) => {
        input.onChunk(text);
        emit('response_chunk', { text });
      },
    });

    usage.totalPromptTokens += synthRes.promptTokens;
    usage.totalCompletionTokens += synthRes.completionTokens;
    usage.totalEstimatedCostUsd = Number((usage.totalEstimatedCostUsd + synthRes.costUsd).toFixed(6));
    usage.effectiveCostUsd = usage.totalEstimatedCostUsd;
    usage.totalDurationMs = Date.now() - startedAtMs;

    setStep('synthesizing', 'done', 'Final response synthesized');
    const finalStatus: OrchestrationRunStatus = usage.agentCallsFailed > 0 ? 'partial' : 'completed';
    const completedAtIso = new Date().toISOString();

    persistRunState({
      runId,
      status: finalStatus,
      effectiveMode,
      plan,
      steps,
      reviews: allReviews,
      usage,
      completedAt: completedAtIso,
      durationMs: usage.totalDurationMs,
    });

    const finalSnapshot = getOrchestrationRunSnapshot(input.userId, runId)!;
    emit('task_completed', { status: finalStatus, toolsUsed: finalSnapshot.toolsUsed });

    return {
      runId,
      workspace,
      snapshot: finalSnapshot,
      fullText: synthRes.fullText,
      citations: synthRes.citations,
      searchExecuted: synthRes.searchExecuted,
      knowledgeMode: synthRes.knowledgeMode,
      provider: synthRes.provider,
      model: synthRes.model,
      promptTokens: usage.totalPromptTokens,
      completionTokens: usage.totalCompletionTokens,
      latencyMs: usage.totalDurationMs,
      totalCostUsd: usage.effectiveCostUsd,
    };
  } catch (err) {
    const isAborted = Boolean(input.signal?.aborted);
    const finalStatus: OrchestrationRunStatus = isAborted ? 'cancelled' : 'failed';
    const msg = err instanceof Error ? err.message : 'Orchestration failed.';
    usage.totalDurationMs = Date.now() - startedAtMs;
    persistRunState({
      runId,
      status: finalStatus,
      effectiveMode,
      plan,
      steps,
      reviews: allReviews,
      usage,
      errorMessage: msg.slice(0, 400),
      completedAt: new Date().toISOString(),
      durationMs: usage.totalDurationMs,
    });
    if (isAborted) {
      emit('task_cancelled', { status: 'cancelled' });
    }
    throw err;
  }
}
