import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Layers,
  Loader2,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { useState } from 'react';
import type {
  AgentExecutionRecord,
  OrchestrationRunSnapshot,
} from '../types';

interface AgentProgressPanelProps {
  run: OrchestrationRunSnapshot;
  isStreaming?: boolean;
}

function formatDuration(ms?: number): string {
  if (!ms || ms < 1) return '0.0s';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function StatusIcon({ status }: { status: string }) {
  switch (status) {
    case 'completed':
    case 'done':
    case 'pass':
      return <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />;
    case 'running':
    case 'in_progress':
    case 'planning':
    case 'reviewing':
    case 'synthesizing':
      return <Loader2 className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 animate-spin shrink-0" />;
    case 'retrying':
      return <RefreshCw className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 animate-spin shrink-0" />;
    case 'failed':
    case 'fail':
      return <XCircle className="h-3.5 w-3.5 text-red-600 dark:text-red-400 shrink-0" />;
    case 'revise':
    case 'partial':
    case 'skipped':
      return <AlertCircle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 shrink-0" />;
    default:
      return <Clock className="h-3.5 w-3.5 text-zinc-400 shrink-0" />;
  }
}

function formatAgentStatusText(agent: AgentExecutionRecord): string {
  if (agent.status === 'completed') return 'Done';
  if (agent.status === 'running') return 'Running';
  if (agent.status === 'retrying') return `Retrying (${agent.attemptCount})`;
  if (agent.status === 'failed') return 'Failed';
  if (agent.status === 'skipped') return 'Skipped';
  if (agent.status === 'cancelled') return 'Cancelled';
  return 'Queued';
}

export function AgentProgressPanel({ run, isStreaming = false }: AgentProgressPanelProps) {
  const isMultiOrReviewed =
    run.effectiveMode !== 'single' || run.agents.length > 1 || run.reviews.length > 0;

  const [manualExpanded, setManualExpanded] = useState<boolean | null>(null);
  const expanded = manualExpanded !== null ? manualExpanded : isStreaming && isMultiOrReviewed;

  const completedAgents = run.agents.filter((a) => a.status === 'completed').length;
  const totalAgents = run.agents.length;
  const latestReview = run.reviews.length > 0 ? run.reviews[run.reviews.length - 1] : null;
  const currentActiveStep = run.steps.find((s) => s.status === 'in_progress');

  const modeLabel =
    run.effectiveMode === 'parallel'
      ? 'Parallel Team'
      : run.effectiveMode === 'sequential'
      ? 'Sequential Pipeline'
      : run.effectiveMode === 'consensus'
      ? 'Consensus Cross-Check'
      : 'Single Agent';

  return (
    <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] text-xs">
      <button
        type="button"
        onClick={() => setManualExpanded((prev) => !(prev !== null ? prev : expanded))}
        aria-expanded={expanded}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-zinc-50 dark:hover:bg-zinc-900/60 transition-colors rounded-xl"
      >
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 text-zinc-400 shrink-0" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 text-zinc-400 shrink-0" />
          )}
          <StatusIcon status={isStreaming ? currentActiveStep?.status || 'running' : run.status} />
          <span className="font-medium text-zinc-800 dark:text-zinc-200 truncate">
            {run.workspaceName}
          </span>
          <span className="text-zinc-400" aria-hidden="true">
            ·
          </span>
          <span className="inline-flex items-center gap-1 text-zinc-600 dark:text-zinc-400">
            <Layers className="h-3 w-3 shrink-0" />
            {modeLabel}
          </span>
          {totalAgents > 0 && (
            <>
              <span className="text-zinc-400" aria-hidden="true">
                ·
              </span>
              <span className="font-mono tabular-nums text-zinc-600 dark:text-zinc-400">
                {completedAgents}/{totalAgents} {totalAgents === 1 ? 'agent' : 'agents'}
              </span>
            </>
          )}
          {latestReview && (
            <>
              <span className="text-zinc-400" aria-hidden="true">
                ·
              </span>
              <span
                className={`inline-flex items-center gap-1 font-mono tabular-nums ${
                  latestReview.verdict === 'pass'
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-amber-600 dark:text-amber-400'
                }`}
              >
                <ShieldCheck className="h-3 w-3 shrink-0" />
                QA {latestReview.overallScore}/100
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0 font-mono tabular-nums text-[11px] text-zinc-500 dark:text-zinc-400">
          {isStreaming && currentActiveStep ? (
            <span className="hidden sm:inline text-blue-600 dark:text-blue-400">
              {currentActiveStep.label}
            </span>
          ) : null}
          {run.usage?.totalDurationMs ? (
            <span>{formatDuration(run.usage.totalDurationMs)}</span>
          ) : null}
        </div>
      </button>

      {expanded && (
        <div className="border-t border-zinc-200 dark:border-zinc-800 px-3 py-3 space-y-3">
          {/* Ordered Orchestration Checklist */}
          {run.steps.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
              {run.steps.map((step) => (
                <div
                  key={step.id}
                  className="flex items-start gap-2 rounded-lg border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/70 dark:bg-[#09090B] px-2.5 py-2"
                >
                  <div className="mt-0.5">
                    <StatusIcon status={step.status} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-medium text-zinc-800 dark:text-zinc-200 truncate">
                        {step.label}
                      </span>
                      {step.durationMs ? (
                        <span className="font-mono tabular-nums text-[10px] text-zinc-400 shrink-0">
                          {formatDuration(step.durationMs)}
                        </span>
                      ) : null}
                    </div>
                    {step.detail && (
                      <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400 line-clamp-2">
                        {step.detail}
                      </p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Specialist Agent Execution Cards */}
          {run.agents.length > 0 && (
            <div>
              <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                Specialist Agents
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {run.agents.map((agent) => (
                  <div
                    key={agent.id}
                    className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50/50 dark:bg-[#09090B] p-2.5 space-y-1.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <StatusIcon status={agent.status} />
                        <span className="font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                          {agent.agentName}
                        </span>
                      </div>
                      <span className="font-mono tabular-nums text-[10px] text-zinc-500 dark:text-zinc-400 shrink-0">
                        {formatAgentStatusText(agent)}
                        {agent.durationMs > 0 ? ` · ${formatDuration(agent.durationMs)}` : ''}
                      </span>
                    </div>

                    <p className="text-[11px] font-medium text-zinc-700 dark:text-zinc-300 truncate">
                      {agent.taskTitle}
                    </p>

                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400 line-clamp-2">
                      {agent.errorMessage || agent.summary}
                    </p>

                    {(agent.providerId || agent.modelId || agent.promptTokens > 0) && (
                      <div className="flex flex-wrap items-center justify-between gap-1 pt-0.5 border-t border-zinc-200/70 dark:border-zinc-800/80 text-[10px] font-mono tabular-nums text-zinc-400">
                        <span className="truncate">
                          {agent.providerId || 'auto'}
                          {agent.modelId ? ` / ${agent.modelId}` : ''}
                        </span>
                        {(agent.promptTokens > 0 || agent.completionTokens > 0) && (
                          <span>
                            {(agent.promptTokens + agent.completionTokens).toLocaleString()} tok
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Judge / QA Reports */}
          {run.reviews.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                Quality Assurance Review
              </p>
              <div className="space-y-1.5">
                {run.reviews.map((rev) => (
                  <div
                    key={rev.id}
                    className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50/50 dark:bg-[#09090B] px-2.5 py-2 space-y-1"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <StatusIcon status={rev.verdict} />
                        <span className="font-medium text-zinc-800 dark:text-zinc-200">
                          {rev.reviewerLabel} (Round {rev.round})
                        </span>
                      </div>
                      <span className="font-mono tabular-nums text-[11px] text-zinc-600 dark:text-zinc-300">
                        {rev.verdict.toUpperCase()} · {rev.overallScore}/100
                      </span>
                    </div>
                    <p className="text-[11px] text-zinc-600 dark:text-zinc-400">{rev.summary}</p>
                    {rev.conflictsDetected && rev.conflictsDetected.length > 0 && (
                      <div className="mt-1">
                        <p className="text-[10px] font-semibold text-red-600 dark:text-red-400">Conflicts Detected:</p>
                        <ul className="list-disc pl-4 text-[11px] text-red-700 dark:text-red-300 space-y-0.5">
                          {rev.conflictsDetected.map((conf, cIdx) => (
                            <li key={cIdx}>{conf}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {rev.evidenceGaps && rev.evidenceGaps.length > 0 && (
                      <div className="mt-1">
                        <p className="text-[10px] font-semibold text-amber-600 dark:text-amber-400">Evidence Gaps:</p>
                        <ul className="list-disc pl-4 text-[11px] text-amber-700 dark:text-amber-300 space-y-0.5">
                          {rev.evidenceGaps.map((gap, gIdx) => (
                            <li key={gIdx}>{gap}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {rev.issues.length > 0 && (
                      <ul className="list-disc pl-4 text-[11px] text-amber-700 dark:text-amber-300 space-y-0.5">
                        {rev.issues.map((issue, idx) => (
                          <li key={idx}>{issue}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Execution Trace (Routing & Tools) */}
          {((run.routingTraces && run.routingTraces.length > 0) || (run.toolsUsed && run.toolsUsed.length > 0)) && (
            <div className="pt-2 border-t border-zinc-200 dark:border-zinc-800 space-y-2">
              <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                Transparent Execution Trace
              </p>
              {run.routingTraces && run.routingTraces.length > 0 && (
                <div className="space-y-1">
                  <p className="text-[10px] font-medium text-zinc-400">Routing Decisions:</p>
                  {run.routingTraces.map((tr, tIdx) => (
                    <div key={tIdx} className="rounded border border-zinc-200 dark:border-zinc-800 bg-zinc-50/40 dark:bg-[#09090B] p-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span className="font-mono text-zinc-800 dark:text-zinc-200">
                        [{tr.stage}] {tr.providerId} / {tr.modelId} {tr.wasFallback ? '(fallback)' : ''}
                      </span>
                      <span className="font-mono tabular-nums text-zinc-500">
                        ${(tr.actualCostUsd || tr.estimatedCostUsd || 0).toFixed(5)} · {tr.latencyMs}ms
                      </span>
                      <p className="w-full text-zinc-500 text-[10px]">{tr.selectionReason}</p>
                    </div>
                  ))}
                </div>
              )}
              {run.toolsUsed && run.toolsUsed.length > 0 && (
                <div className="space-y-1">
                  <p className="text-[10px] font-medium text-zinc-400">Tools Invoked:</p>
                  {run.toolsUsed.map((tu, tuIdx) => (
                    <div key={tuIdx} className="rounded border border-zinc-200 dark:border-zinc-800 bg-zinc-50/40 dark:bg-[#09090B] p-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span className="font-mono text-zinc-800 dark:text-zinc-200">
                        {tu.toolName || tu.toolId}
                        <span className="text-zinc-400"> · </span>
                        <span className={
                          tu.status === 'executed'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : tu.status === 'pending_approval' || tu.status === 'requires_credentials'
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-red-600 dark:text-red-400'
                        }>
                          {tu.status || 'executed'}
                        </span>
                      </span>
                      <span className="text-zinc-500 text-[10px] truncate max-w-[280px]">{tu.summary}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Telemetry & Guardrails Footer */}
          {run.usage && (run.usage.totalPromptTokens > 0 || run.usage.budgetReached) && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-zinc-200 dark:border-zinc-800 text-[11px] font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
              <span>
                Tokens: {(run.usage.totalPromptTokens + run.usage.totalCompletionTokens).toLocaleString()}
              </span>
              <span>
                Cap: ${run.usage.budgetCapUsd.toFixed(2)}
                {run.usage.budgetReached ? ' (budget cap reached)' : ''}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
