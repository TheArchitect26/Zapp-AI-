import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  FlaskConical,
  Globe,
  History,
  Layers,
  Loader2,
  Menu,
  Network,
  Scale,
  Send,
  Square,
  ThumbsDown,
  ThumbsUp,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ZciMode,
  ZciProviderPerformanceRow,
  ZciSessionResult,
  ZciStreamEvent,
  ZciStructuredCritique,
  ZciTaskType,
} from '../../shared/collective';
import {
  collectiveApi,
  type ZciExperiment,
  type ZciProviderStatus,
} from '../lib/collectiveApi';
import type { SafeUser } from '../types';
import { MarkdownRenderer } from './MarkdownRenderer';

interface CollectiveDebateViewProps {
  user: SafeUser;
  onOpenMobileMenu: () => void;
}

const MODE_OPTIONS: Array<{ id: ZciMode; label: string; desc: string }> = [
  { id: 'full_collective', label: 'Full Collective', desc: 'All eligible providers, up to 3 debate rounds' },
  { id: 'balanced', label: 'Balanced', desc: 'Top 3 weighted providers, 2 rounds' },
  { id: 'fast', label: 'Fast', desc: 'Up to 2 providers, independent parallel only' },
  { id: 'deep_research', label: 'Deep Research', desc: 'All eligible + live web search, up to 4 rounds' },
];

const STRATEGY_LABELS: Record<string, string> = {
  selected_best: 'Selected Best Answer',
  combined_synthesis: 'Combined Collective Synthesis',
  multi_perspective: 'Multi-Perspective Synthesis',
  disagreement_explained: 'Disagreement & Uncertainty Explained',
  single_provider_fallback: 'Single-Provider Fallback',
};

const CRITIQUE_LABELS: Array<{ key: keyof ZciStructuredCritique; label: string }> = [
  { key: 'factualMistakes', label: 'Factual Mistakes' },
  { key: 'incorrectAssumptions', label: 'Incorrect Assumptions' },
  { key: 'weakArguments', label: 'Weak Arguments' },
  { key: 'missingInformation', label: 'Missing Information' },
  { key: 'contradictions', label: 'Contradictions' },
  { key: 'unsupportedClaims', label: 'Unsupported Claims' },
  { key: 'betterApproaches', label: 'Better Approaches' },
  { key: 'potentialRisks', label: 'Potential Risks' },
  { key: 'strongArguments', label: 'Strong Arguments Preserved' },
  { key: 'areasNeedingResearch', label: 'Areas Needing Research' },
];

export function CollectiveDebateView({ user, onOpenMobileMenu }: CollectiveDebateViewProps) {
  const [tab, setTab] = useState<'chat' | 'history' | 'evolution'>('chat');
  const [question, setQuestion] = useState('');
  const [mode, setMode] = useState<ZciMode>('full_collective');
  const [budgetUsd, setBudgetUsd] = useState(0.75);
  const [enableWebSearch, setEnableWebSearch] = useState(false);

  const [providers, setProviders] = useState<ZciProviderStatus[]>([]);
  const [sessions, setSessions] = useState<ZciSessionResult[]>([]);
  const [metrics, setMetrics] = useState<ZciProviderPerformanceRow[]>([]);
  const [experiments, setExperiments] = useState<ZciExperiment[]>([]);
  const [metricsTaskFilter, setMetricsTaskFilter] = useState<ZciTaskType | ''>('');

  const [activeSession, setActiveSession] = useState<ZciSessionResult | null>(null);
  const [debateOpen, setDebateOpen] = useState(false);
  const [debateTab, setDebateTab] = useState<'r1' | 'r2' | 'r3' | 'judge'>('r1');
  const [isRunning, setIsRunning] = useState(false);
  const [progressLog, setProgressLog] = useState<ZciStreamEvent[]>([]);
  const [errorMsg, setErrorMsg] = useState('');
  const [feedbackMap, setFeedbackMap] = useState<Record<string, 1 | -1>>({});

  const [expName, setExpName] = useState('');
  const [expHypothesis, setExpHypothesis] = useState('');
  const [expSaving, setExpSaving] = useState(false);

  const abortRef = useRef<AbortController | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [provRes, sessRes, metRes, expRes] = await Promise.all([
        collectiveApi.getProviders('general'),
        collectiveApi.getSessions(25),
        collectiveApi.getMetrics(metricsTaskFilter || undefined),
        collectiveApi.getExperiments(),
      ]);
      setProviders(provRes.providers);
      setSessions(sessRes.sessions);
      setMetrics(metRes.metrics);
      setExperiments(expRes.experiments);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load Collective AI data.');
    }
  }, [metricsTaskFilter]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleModeChange = (nextMode: ZciMode) => {
    setMode(nextMode);
    if (nextMode === 'deep_research') {
      setEnableWebSearch(true);
      setBudgetUsd(1.25);
    } else if (nextMode === 'balanced') {
      setBudgetUsd(0.35);
    } else if (nextMode === 'fast') {
      setBudgetUsd(0.15);
    } else {
      setBudgetUsd(0.75);
    }
  };

  const handleRun = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = question.trim();
    if (!trimmed || isRunning) return;

    setErrorMsg('');
    setProgressLog([]);
    setDebateOpen(false);
    setIsRunning(true);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const finalSession = await collectiveApi.streamCollective(
        {
          question: trimmed,
          mode,
          budgetUsd,
          enableWebSearch,
        },
        (ev) => {
          setProgressLog((prev) => [...prev.slice(-14), ev]);
        },
        controller.signal
      );
      if (finalSession) {
        setActiveSession(finalSession);
        setSessions((prev) => [finalSession, ...prev.filter((s) => s.id !== finalSession.id)].slice(0, 25));
      }
      await loadData();
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setErrorMsg(err instanceof Error ? err.message : 'Collective AI run failed.');
      }
    } finally {
      setIsRunning(false);
      abortRef.current = null;
    }
  };

  const handleStop = () => {
    abortRef.current?.abort();
  };

  const handleFeedback = async (sessionId: string, rating: 1 | -1) => {
    try {
      await collectiveApi.submitFeedback(sessionId, rating);
      setFeedbackMap((prev) => ({ ...prev, [sessionId]: rating }));
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not save feedback.');
    }
  };

  const handleCreateExperiment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!expName.trim() || !expHypothesis.trim()) return;
    setExpSaving(true);
    setErrorMsg('');
    try {
      await collectiveApi.createExperiment({
        name: expName.trim(),
        hypothesis: expHypothesis.trim(),
      });
      setExpName('');
      setExpHypothesis('');
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not create experiment.');
    } finally {
      setExpSaving(false);
    }
  };

  const handleDecideExperiment = async (id: string, decision: 'approved' | 'rejected') => {
    setErrorMsg('');
    try {
      await collectiveApi.decideExperiment(id, decision);
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not update experiment.');
    }
  };

  const eligibleProviders = providers.filter((p) => p.eligible);
  const unavailableProviders = providers.filter((p) => !p.eligible);

  return (
    <div className="flex flex-1 flex-col h-full min-w-0 bg-[var(--zapp-bg-app)] text-[var(--zapp-text-primary)] overflow-hidden">
      {/* Header */}
      <header className="flex items-center justify-between gap-3 border-b border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-4 py-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            className="lg:hidden rounded-lg p-1.5 text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-hover)]"
            aria-label="Open menu"
          >
            <Menu className="h-5 w-5" />
          </button>
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-500 shrink-0">
            <Network className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h1 className="text-base font-semibold truncate">Collective Intelligence</h1>
            <p className="text-xs text-[var(--zapp-text-secondary)] truncate">
              {eligibleProviders.length} eligible / {providers.length} total AI providers configured
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] p-0.5 shrink-0">
          {[
            { id: 'chat' as const, label: 'Debate', icon: Network },
            { id: 'history' as const, label: 'History', icon: History },
            { id: 'evolution' as const, label: 'Evolution', icon: FlaskConical },
          ].map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                tab === id
                  ? 'bg-indigo-600 text-white'
                  : 'text-[var(--zapp-text-secondary)] hover:text-[var(--zapp-text-primary)]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{label}</span>
            </button>
          ))}
        </div>
      </header>

      {errorMsg && (
        <div className="mx-4 mt-3 flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span className="flex-1">{errorMsg}</span>
          <button
            type="button"
            onClick={() => setErrorMsg('')}
            className="text-red-300 hover:text-white text-xs"
          >
            Dismiss
          </button>
        </div>
      )}

      <main className="flex-1 overflow-y-auto px-4 py-4 md:px-6">
        {tab === 'chat' && (
          <div className="mx-auto max-w-4xl space-y-5">
            {/* Mode & Prompt Composer */}
            <form
              onSubmit={handleRun}
              className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3"
            >
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {MODE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => handleModeChange(opt.id)}
                    className={`rounded-xl border px-3 py-2 text-left transition-colors ${
                      mode === opt.id
                        ? 'border-indigo-500 bg-indigo-500/10 text-[var(--zapp-text-primary)]'
                        : 'border-[var(--zapp-border)] hover:border-indigo-500/40 text-[var(--zapp-text-secondary)]'
                    }`}
                  >
                    <div className="text-xs font-semibold">{opt.label}</div>
                    <div className="text-[11px] opacity-80 line-clamp-1">{opt.desc}</div>
                  </button>
                ))}
              </div>

              <textarea
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                rows={3}
                placeholder="Ask a complex question for independent multi-model reasoning, 10-point cross-critique, and impartial judging..."
                className="w-full resize-none rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-3.5 py-2.5 text-sm outline-none focus:border-indigo-500"
              />

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--zapp-text-secondary)]">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={enableWebSearch}
                      onChange={(e) => setEnableWebSearch(e.target.checked)}
                      className="rounded border-[var(--zapp-border)]"
                    />
                    <Globe className="h-3.5 w-3.5" />
                    Verify with web search
                  </label>
                  <label className="inline-flex items-center gap-1.5">
                    <span>Budget ($)</span>
                    <input
                      type="number"
                      min={0.05}
                      max={10}
                      step={0.05}
                      value={budgetUsd}
                      onChange={(e) => setBudgetUsd(Number(e.target.value) || 0.5)}
                      className="w-16 rounded-md border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-2 py-0.5 text-xs text-[var(--zapp-text-primary)]"
                    />
                  </label>
                </div>

                <div className="flex items-center gap-2">
                  {isRunning ? (
                    <button
                      type="button"
                      onClick={handleStop}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-500"
                    >
                      <Square className="h-3.5 w-3.5" />
                      Stop
                    </button>
                  ) : (
                    <button
                      type="submit"
                      disabled={!question.trim()}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                    >
                      <Send className="h-3.5 w-3.5" />
                      Run Collective
                    </button>
                  )}
                </div>
              </div>
            </form>

            {/* Eligible vs Unavailable notice */}
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--zapp-text-secondary)]">
              <span className="font-medium text-[var(--zapp-text-primary)]">Active pool:</span>
              {eligibleProviders.length > 0 ? (
                eligibleProviders.map((p) => (
                  <span
                    key={p.providerId}
                    className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-emerald-400"
                  >
                    <CheckCircle2 className="h-3 w-3" />
                    {p.displayName}
                  </span>
                ))
              ) : (
                <span className="text-red-400">No providers configured on server</span>
              )}
              {unavailableProviders.length > 0 && (
                <span className="text-[var(--zapp-text-secondary)]">
                  · {unavailableProviders.length} unavailable (not configured, disabled, or circuit open)
                </span>
              )}
            </div>

            {/* Live Debate Progress */}
            {isRunning && (
              <div className="rounded-2xl border border-indigo-500/30 bg-indigo-500/5 p-4 space-y-2">
                <div className="flex items-center gap-2 text-sm font-medium text-indigo-400">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Collective Intelligence is collaborating...</span>
                </div>
                <div className="space-y-1">
                  {progressLog.map((ev, i) => (
                    <div key={`${ev.stage}-${i}`} className="text-xs text-[var(--zapp-text-secondary)] flex items-center gap-2">
                      <span className="font-mono text-[10px] uppercase text-indigo-400/80">
                        {ev.round ? `R${ev.round}` : 'INIT'}
                      </span>
                      <span>{ev.message}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Final Collective Answer */}
            {activeSession && (
              <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--zapp-border)] pb-3">
                  <div>
                    <div className="text-xs font-medium text-indigo-400">
                      {STRATEGY_LABELS[activeSession.synthesisStrategy] || activeSession.synthesisStrategy}
                    </div>
                    <h2 className="text-sm font-semibold mt-0.5">{activeSession.question}</h2>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="rounded-md bg-[var(--zapp-bg-app)] border border-[var(--zapp-border)] px-2 py-0.5">
                      Confidence: <strong>{activeSession.confidenceScore}%</strong>
                    </span>
                    <span
                      className={`rounded-md border px-2 py-0.5 ${
                        activeSession.disagreementLevel === 'high'
                          ? 'border-red-500/40 bg-red-500/10 text-red-400'
                          : activeSession.disagreementLevel === 'medium'
                          ? 'border-amber-500/40 bg-amber-500/10 text-amber-400'
                          : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
                      }`}
                    >
                      Disagreement: {activeSession.disagreementLevel}
                    </span>
                    <span className="rounded-md bg-[var(--zapp-bg-app)] border border-[var(--zapp-border)] px-2 py-0.5">
                      {activeSession.roundsCompleted} round(s) · ${activeSession.totalCostUsd.toFixed(4)}
                    </span>
                  </div>
                </div>

                <div className="prose prose-sm max-w-none dark:prose-invert">
                  <MarkdownRenderer content={activeSession.finalAnswer} />
                </div>

                {/* Participating & Unavailable transparency strip */}
                <div className="grid sm:grid-cols-2 gap-3 pt-2 border-t border-[var(--zapp-border)] text-xs">
                  <div>
                    <div className="font-medium text-[var(--zapp-text-secondary)] mb-1">
                      Participating ({activeSession.participatingProviders.length})
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {activeSession.participatingProviders.map((p) => (
                        <span
                          key={p.providerId}
                          className="inline-flex items-center gap-1 rounded bg-emerald-500/10 px-2 py-0.5 text-emerald-400"
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          {p.displayName}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div>
                    <div className="font-medium text-[var(--zapp-text-secondary)] mb-1">
                      Unavailable ({activeSession.unavailableProviders.length})
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {activeSession.unavailableProviders.slice(0, 6).map((u) => (
                        <span
                          key={`${u.providerId}-${u.reason}`}
                          title={u.detail}
                          className="inline-flex items-center gap-1 rounded bg-[var(--zapp-bg-app)] border border-[var(--zapp-border)] px-2 py-0.5 text-[var(--zapp-text-secondary)]"
                        >
                          <XCircle className="h-3 w-3 text-zinc-500" />
                          {u.displayName} ({u.reason})
                        </span>
                      ))}
                      {activeSession.unavailableProviders.length > 6 && (
                        <span className="text-[var(--zapp-text-secondary)]">
                          +{activeSession.unavailableProviders.length - 6} more
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Action bar: Explore AI Debate + Feedback */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--zapp-border)]">
                  <button
                    type="button"
                    onClick={() => setDebateOpen((v) => !v)}
                    className="inline-flex items-center gap-2 rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-3 py-1.5 text-xs font-medium text-indigo-400 hover:bg-indigo-500/20"
                  >
                    <Scale className="h-3.5 w-3.5" />
                    <span>Explore AI Debate</span>
                    {debateOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                  </button>

                  <div className="flex items-center gap-2 text-xs text-[var(--zapp-text-secondary)]">
                    <span>Was this helpful?</span>
                    <button
                      type="button"
                      onClick={() => handleFeedback(activeSession.id, 1)}
                      className={`rounded-md border p-1.5 transition-colors ${
                        feedbackMap[activeSession.id] === 1
                          ? 'border-emerald-500 bg-emerald-500/20 text-emerald-400'
                          : 'border-[var(--zapp-border)] hover:text-emerald-400'
                      }`}
                      aria-label="Helpful"
                    >
                      <ThumbsUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleFeedback(activeSession.id, -1)}
                      className={`rounded-md border p-1.5 transition-colors ${
                        feedbackMap[activeSession.id] === -1
                          ? 'border-red-500 bg-red-500/20 text-red-400'
                          : 'border-[var(--zapp-border)] hover:text-red-400'
                      }`}
                      aria-label="Needs improvement"
                    >
                      <ThumbsDown className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {/* Expandable Explore AI Debate Accordion */}
                {debateOpen && (
                  <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] p-4 space-y-4">
                    <div className="flex flex-wrap gap-1.5 border-b border-[var(--zapp-border)] pb-2">
                      {[
                        { id: 'r1' as const, label: `Round 1 (${activeSession.round1Answers.length})` },
                        { id: 'r2' as const, label: `Round 2 Critiques (${activeSession.round2Critiques.length})` },
                        { id: 'r3' as const, label: `Round 3 Revisions (${activeSession.round3Revisions.length})` },
                        { id: 'judge' as const, label: 'Judge & Synthesis' },
                      ].map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => setDebateTab(t.id)}
                          className={`rounded-lg px-2.5 py-1 text-xs font-medium ${
                            debateTab === t.id
                              ? 'bg-indigo-600 text-white'
                              : 'text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-surface)]'
                          }`}
                        >
                          {t.label}
                        </button>
                      ))}
                    </div>

                    {debateTab === 'r1' && (
                      <div className="space-y-3">
                        {activeSession.round1Answers.map((ans) => (
                          <div key={ans.providerId} className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-3 space-y-2">
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-semibold">
                                {ans.anonymousLabel} · {ans.displayName} <span className="font-normal text-[var(--zapp-text-secondary)]">({ans.model})</span>
                              </span>
                              <span className="text-[var(--zapp-text-secondary)] inline-flex items-center gap-1">
                                <Clock className="h-3 w-3" /> {ans.latencyMs}ms · ${ans.costUsd.toFixed(4)}
                              </span>
                            </div>
                            <MarkdownRenderer content={ans.answer} />
                          </div>
                        ))}
                      </div>
                    )}

                    {debateTab === 'r2' && (
                      <div className="space-y-3">
                        {activeSession.round2Critiques.length === 0 ? (
                          <div className="text-xs text-[var(--zapp-text-secondary)]">
                            No cross-model critiques ran for this session (single provider, fast mode, or budget stop).
                          </div>
                        ) : (
                          activeSession.round2Critiques.map((cr, idx) => (
                            <div key={`${cr.reviewerProviderId}-${cr.targetProviderId}-${idx}`} className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-3 space-y-2 text-xs">
                              <div className="font-semibold">
                                {cr.reviewerDisplayName} critiqued {cr.targetLabel}
                              </div>
                              <p className="text-[var(--zapp-text-secondary)]">{cr.rawSummary}</p>
                              <div className="grid sm:grid-cols-2 gap-2">
                                {CRITIQUE_LABELS.map(({ key, label }) => {
                                  const items = cr[key];
                                  if (!Array.isArray(items) || items.length === 0) return null;
                                  return (
                                    <div key={key} className="rounded bg-[var(--zapp-bg-app)] p-2">
                                      <div className="font-medium text-indigo-400 mb-1">{label}</div>
                                      <ul className="list-disc pl-4 space-y-0.5 text-[var(--zapp-text-secondary)]">
                                        {items.map((it, i) => (
                                          <li key={i}>{it}</li>
                                        ))}
                                      </ul>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    )}

                    {debateTab === 'r3' && (
                      <div className="space-y-3">
                        {activeSession.round3Revisions.length === 0 ? (
                          <div className="text-xs text-[var(--zapp-text-secondary)]">
                            Round 3 defense & revision was skipped (no actionable critique flaws, fast/balanced mode, or early stop).
                          </div>
                        ) : (
                          activeSession.round3Revisions.map((rev) => (
                            <div key={rev.providerId} className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-3 space-y-2 text-xs">
                              <div className="font-semibold">{rev.displayName} ({rev.anonymousLabel}) Revision</div>
                              <div className="text-[var(--zapp-text-secondary)]">{rev.changeSummary}</div>
                              {rev.concessions.length > 0 && (
                                <div>
                                  <span className="font-medium text-amber-400">Concessions: </span>
                                  {rev.concessions.join(' · ')}
                                </div>
                              )}
                              {rev.defenses.length > 0 && (
                                <div>
                                  <span className="font-medium text-emerald-400">Defenses: </span>
                                  {rev.defenses.join(' · ')}
                                </div>
                              )}
                              <div className="pt-2 border-t border-[var(--zapp-border)]">
                                <MarkdownRenderer content={rev.revisedAnswer} />
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    )}

                    {debateTab === 'judge' && (
                      <div className="space-y-3 text-xs">
                        <div className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-3 space-y-1">
                          <div className="font-semibold">
                            Judge: {activeSession.judgeResult.judgeProviderId} ({activeSession.judgeResult.judgeModel})
                            {' · '}
                            {activeSession.judgeResult.isIndependentJudge ? 'Independent Judge' : 'Panel/Fallback Judge'}
                          </div>
                          <div className="text-[var(--zapp-text-secondary)]">
                            Randomized presentation order: {activeSession.judgeResult.presentationOrder.join(' → ') || 'N/A'}
                          </div>
                          <div className="text-[var(--zapp-text-secondary)]">{activeSession.judgeResult.summary}</div>
                        </div>

                        <div className="space-y-2">
                          {activeSession.judgeResult.rankings.map((r) => (
                            <div key={r.providerId} className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-3 space-y-1.5">
                              <div className="flex items-center justify-between font-semibold">
                                <span>
                                  #{r.rank} {r.displayName} ({r.anonymousLabel})
                                </span>
                                <span>
                                  {r.overallScore}/100 · Hallucination risk: {r.hallucinationRisk}
                                </span>
                              </div>
                              <div className="text-[var(--zapp-text-secondary)]">{r.rationale}</div>
                              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[11px] text-[var(--zapp-text-secondary)]">
                                <span>Accuracy: {r.dimensions.factualAccuracy}</span>
                                <span>Evidence: {r.dimensions.evidenceQuality}</span>
                                <span>Logic: {r.dimensions.logicalConsistency}</span>
                                <span>Relevance: {r.dimensions.relevance}</span>
                                <span>Complete: {r.dimensions.completeness}</span>
                                <span>Clarity: {r.dimensions.clarity}</span>
                                <span>Utility: {r.dimensions.practicalUsefulness}</span>
                                <span>Uncertainty: {r.dimensions.uncertaintyHandling}</span>
                              </div>
                            </div>
                          ))}
                        </div>

                        {activeSession.contradictions.length > 0 && (
                          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3">
                            <div className="font-semibold text-amber-400 mb-1">Contradictions Detected</div>
                            <ul className="list-disc pl-4 space-y-0.5">
                              {activeSession.contradictions.map((c, i) => (
                                <li key={i}>{c}</li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {activeSession.verifiedFindings.length > 0 && (
                          <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3">
                            <div className="font-semibold text-emerald-400 mb-1">Verified Findings</div>
                            <ul className="list-disc pl-4 space-y-0.5">
                              {activeSession.verifiedFindings.map((f, i) => (
                                <li key={i}>{f}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {tab === 'history' && (
          <div className="mx-auto max-w-4xl space-y-3">
            {sessions.length === 0 ? (
              <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-8 text-center text-sm text-[var(--zapp-text-secondary)]">
                No Collective AI debate sessions saved yet.
              </div>
            ) : (
              sessions.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => {
                    setActiveSession(s);
                    setDebateOpen(false);
                    setTab('chat');
                  }}
                  className="w-full text-left rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 hover:border-indigo-500/50 transition-colors space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold truncate">{s.question}</span>
                    <span className="text-[11px] text-[var(--zapp-text-secondary)] shrink-0">
                      {new Date(s.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--zapp-text-secondary)]">
                    <span className="uppercase font-mono text-indigo-400">{s.taskType}</span>
                    <span>· {s.mode.replace('_', ' ')}</span>
                    <span>· {s.participatingProviders.length} provider(s)</span>
                    <span>· {s.roundsCompleted} round(s)</span>
                    <span>· {s.confidenceScore}% confidence</span>
                    <span>· ${s.totalCostUsd.toFixed(4)}</span>
                  </div>
                </button>
              ))
            )}
          </div>
        )}

        {tab === 'evolution' && (
          <div className="mx-auto max-w-5xl space-y-6">
            {/* Provider Pool Health Table */}
            <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
              <div className="flex items-center gap-2 text-sm font-semibold">
                <Layers className="h-4 w-4 text-indigo-400" />
                <span>Provider Pool & Availability</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="border-b border-[var(--zapp-border)] text-[var(--zapp-text-secondary)]">
                    <tr>
                      <th className="py-2 pr-3">Provider</th>
                      <th className="py-2 pr-3">Model</th>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2 pr-3">Weight</th>
                      <th className="py-2">Detail</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--zapp-border)]">
                    {providers.map((p) => (
                      <tr key={p.providerId}>
                        <td className="py-2 pr-3 font-medium">{p.displayName}</td>
                        <td className="py-2 pr-3 font-mono text-[11px] text-[var(--zapp-text-secondary)]">{p.model}</td>
                        <td className="py-2 pr-3">
                          {p.eligible ? (
                            <span className="text-emerald-400">Eligible</span>
                          ) : (
                            <span className="text-amber-400">{p.unavailableReason}</span>
                          )}
                        </td>
                        <td className="py-2 pr-3">{p.learnedWeight.toFixed(2)}</td>
                        <td className="py-2 text-[var(--zapp-text-secondary)]">{p.unavailableDetail || 'Ready'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Task-specific Learned Performance */}
            <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm font-semibold">Learned Performance Metrics</div>
                <select
                  value={metricsTaskFilter}
                  onChange={(e) => setMetricsTaskFilter(e.target.value as ZciTaskType | '')}
                  className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-2.5 py-1 text-xs"
                >
                  <option value="">All Task Types</option>
                  {['coding', 'research', 'mathematics', 'business', 'creative', 'general'].map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
              {metrics.length === 0 ? (
                <p className="text-xs text-[var(--zapp-text-secondary)]">
                  No metrics recorded yet. Run a Collective debate session to start tracking provider accuracy, latency, and win rates.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="border-b border-[var(--zapp-border)] text-[var(--zapp-text-secondary)]">
                      <tr>
                        <th className="py-2 pr-3">Provider</th>
                        <th className="py-2 pr-3">Task</th>
                        <th className="py-2 pr-3">Runs</th>
                        <th className="py-2 pr-3">Avg Judge</th>
                        <th className="py-2 pr-3">Win Rate</th>
                        <th className="py-2 pr-3">Avg Latency</th>
                        <th className="py-2 pr-3">Votes (+/-)</th>
                        <th className="py-2">Weight</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--zapp-border)]">
                      {metrics.map((m) => (
                        <tr key={`${m.providerId}-${m.taskType}`}>
                          <td className="py-2 pr-3 font-medium">{m.providerId}</td>
                          <td className="py-2 pr-3 uppercase font-mono text-[11px]">{m.taskType}</td>
                          <td className="py-2 pr-3">{m.successfulRuns}/{m.totalRuns}</td>
                          <td className="py-2 pr-3">{m.avgJudgeScore}</td>
                          <td className="py-2 pr-3">{Math.round(m.winRate * 100)}%</td>
                          <td className="py-2 pr-3">{m.avgLatencyMs}ms</td>
                          <td className="py-2 pr-3">+{m.userThumbsUp} / -{m.userThumbsDown}</td>
                          <td className="py-2 font-semibold text-indigo-400">{m.learnedWeight.toFixed(2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* Controlled Experiments (Admin Approval Gate) */}
            <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-4">
              <div>
                <div className="text-sm font-semibold">Routing & Debate Experiments</div>
                <p className="text-xs text-[var(--zapp-text-secondary)]">
                  Track proposed improvements safely. Human administrator approval is strictly required; autonomous production rewrites are disabled.
                </p>
              </div>

              <form onSubmit={handleCreateExperiment} className="grid sm:grid-cols-3 gap-2">
                <input
                  value={expName}
                  onChange={(e) => setExpName(e.target.value)}
                  placeholder="Experiment name"
                  className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-3 py-1.5 text-xs"
                />
                <input
                  value={expHypothesis}
                  onChange={(e) => setExpHypothesis(e.target.value)}
                  placeholder="Hypothesis & expected metric gain"
                  className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-3 py-1.5 text-xs"
                />
                <button
                  type="submit"
                  disabled={expSaving || !expName.trim() || !expHypothesis.trim()}
                  className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  Propose Experiment
                </button>
              </form>

              <div className="space-y-2">
                {experiments.map((exp) => (
                  <div
                    key={exp.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] p-3 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold">{exp.name}</div>
                      <div className="text-[var(--zapp-text-secondary)]">{exp.hypothesis}</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-[var(--zapp-bg-surface)] border border-[var(--zapp-border)] px-2 py-0.5 uppercase font-mono text-[10px]">
                        {exp.status}
                      </span>
                      {user.role === 'admin' && (exp.status === 'proposed' || exp.status === 'benchmarked') && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleDecideExperiment(exp.id, 'approved')}
                            className="rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-500"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDecideExperiment(exp.id, 'rejected')}
                            className="rounded bg-red-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-red-500"
                          >
                            Reject
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
