import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  Cpu,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  Scale,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { FullDiscoveryReport, McyTaskTier } from '../../shared/mcy';
import type {
  McyPartnerEcosystemStatus,
  PartnerCollaborationResult,
  PartnerJointAuditResult,
} from '../../shared/mcy-partners';
import type { ZciMode, ZciSessionResult } from '../../shared/collective';
import { ownerApi } from '../lib/ownerApi';
import { MarkdownRenderer } from './MarkdownRenderer';

function fmtMs(ms: number | null | undefined): string {
  return typeof ms === 'number' && Number.isFinite(ms) ? `${Math.round(ms)}ms` : '—';
}

export function McyCollectivePanel() {
  const [discovery, setDiscovery] = useState<FullDiscoveryReport | null>(null);
  const [partnerStatus, setPartnerStatus] = useState<McyPartnerEcosystemStatus | null>(null);
  const [sessions, setSessions] = useState<ZciSessionResult[]>([]);
  const [activeSession, setActiveSession] = useState<ZciSessionResult | null>(null);
  const [partnerCollab, setPartnerCollab] = useState<PartnerCollaborationResult | null>(null);
  const [jointAudit, setJointAudit] = useState<PartnerJointAuditResult | null>(null);

  const [question, setQuestion] = useState('');
  const [mode, setMode] = useState<ZciMode>('full_collective');
  const [includeCerebral, setIncludeCerebral] = useState(true);
  const [enableWebSearch, setEnableWebSearch] = useState(false);

  const [collabTopic, setCollabTopic] = useState('');
  const [collabTier, setCollabTier] = useState<McyTaskTier>('deep_reasoning');

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [noteMsg, setNoteMsg] = useState('');

  const loadAll = useCallback(async () => {
    setErrorMsg('');
    try {
      const [disc, partners, sess] = await Promise.all([
        ownerApi.discoverModels(false),
        ownerApi.getPartnerStatus(false),
        ownerApi.getCollectiveSessions(12),
      ]);
      setDiscovery(disc);
      setPartnerStatus(partners);
      setSessions(sess.sessions);
      if (!activeSession && sess.sessions.length > 0) {
        setActiveSession(sess.sessions[0]);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load MCY Collective & Model telemetry.');
    } finally {
      setLoading(false);
    }
  }, [activeSession]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleRefreshDiscovery = async () => {
    setBusy('discover');
    setErrorMsg('');
    setNoteMsg('');
    try {
      const [report, partners] = await Promise.all([
        ownerApi.discoverModels(true),
        ownerApi.getPartnerStatus(true),
      ]);
      setDiscovery(report);
      setPartnerStatus(partners);
      setNoteMsg(
        `Discovered ${report.totalModelsDiscovered} models across ${report.totalProviders} providers (${report.liveDiscoveredProviders} live API, ${report.configuredProviders} configured).`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Model discovery failed.');
    } finally {
      setBusy('');
    }
  };

  const handleRunDebate = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = question.trim();
    if (!q || busy) return;
    setBusy('debate');
    setErrorMsg('');
    setNoteMsg('');
    try {
      const res = await ownerApi.runCollectiveDebate({
        question: q,
        mode,
        includeCerebral,
        enableWebSearch,
      });
      setActiveSession(res.session);
      setSessions((prev) => [res.session, ...prev.filter((s) => s.id !== res.session.id)].slice(0, 12));
      setQuestion('');
      setNoteMsg(
        `Debate finished (${res.session.roundsCompleted} round(s), ${res.session.participatingProviders.length} brain(s), disagreement=${res.session.disagreementLevel}).`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Collective debate failed.');
    } finally {
      setBusy('');
    }
  };

  const handleRunPartnerCollab = async (e: React.FormEvent) => {
    e.preventDefault();
    const topic = collabTopic.trim();
    if (!topic || busy) return;
    setBusy('collab');
    setErrorMsg('');
    setNoteMsg('');
    try {
      const res = await ownerApi.runPartnerCollaboration({
        topic,
        taskTier: collabTier,
        includeCodeContext: true,
      });
      setPartnerCollab(res.result);
      setCollabTopic('');
      setNoteMsg(
        `Gemini (${res.result.gemini.modelUsed}) + OpenRouter (${res.result.openrouter.modelUsed}) joint review completed.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gemini + OpenRouter collaboration failed.');
    } finally {
      setBusy('');
    }
  };

  const handleRunJointAudit = async () => {
    if (busy) return;
    setBusy('audit');
    setErrorMsg('');
    setNoteMsg('');
    try {
      const report = await ownerApi.runPartnerJointAudit({
        focus: collabTopic.trim() || undefined,
        taskTier: 'deep_reasoning',
      });
      setJointAudit(report);
      setPartnerCollab(report.collaboration);
      setNoteMsg(
        `Joint architecture audit completed: score ${report.algorithmAuditScore}/100, ${report.defectFindingsCount} finding(s) (${report.highOrCriticalDefects} high/critical).`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Joint partner audit failed.');
    } finally {
      setBusy('');
    }
  };

  if (loading && !discovery) {
    return (
      <div className="flex flex-1 items-center justify-center p-10 text-xs text-[var(--zapp-text-secondary)] gap-2">
        <Loader2 className="h-4 w-4 animate-spin text-amber-400" />
        Discovering MCY Algorithm primary partners, models, and collective debate history...
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      {/* Banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400 shrink-0">
            <Layers className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold">MCY Algorithm — Primary Partners, Collective & Model Discovery</h2>
            <p className="text-xs text-[var(--zapp-text-secondary)]">
              Single Central Brain ({partnerStatus?.centralAlgorithmId || 'zapp-central-v1'}) coordinated with Primary Partners (<strong>Gemini + OpenRouter</strong>) and additional brains (OpenAI, DeepSeek, Grok, Mistral, Cohere, Cloudflare, Cerebral). 7-stage collective reasoning — majority opinion never overrides evidence.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void handleRefreshDiscovery()}
          disabled={busy === 'discover'}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-3 py-1.5 text-xs font-medium hover:bg-[var(--zapp-bg-hover)] disabled:opacity-50"
        >
          {busy === 'discover' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5 text-amber-400" />}
          Discover Models
        </button>
      </div>

      {errorMsg && (
        <div className="flex items-center gap-2 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-2.5 text-xs text-red-300">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}
      {noteMsg && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-300">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{noteMsg}</span>
        </div>
      )}

      {/* Partner Ecosystem Hierarchy */}
      {partnerStatus && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="rounded-2xl border border-cyan-500/35 bg-[var(--zapp-bg-surface)] p-4 space-y-2">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-cyan-300">
              <Sparkles className="h-4 w-4" />
              Primary Intelligence & Engineering Partners
            </div>
            <div className="space-y-2">
              {partnerStatus.primaryPartners.map((p) => (
                <div key={p.providerId} className="flex items-center justify-between gap-2 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-3 py-2 text-xs">
                  <div>
                    <div className="font-semibold">{p.displayName}</div>
                    <div className="text-[10px] text-[var(--zapp-text-secondary)]">
                      Best reasoning: <span className="font-mono">{p.selectedModels.deep_reasoning || '—'}</span> · Best coding: <span className="font-mono">{p.selectedModels.coding || '—'}</span>
                    </div>
                  </div>
                  <span className={`text-[10px] font-semibold ${p.configured ? (p.healthy ? 'text-emerald-400' : 'text-red-400') : 'text-[var(--zapp-text-secondary)]'}`}>
                    {p.configured ? (p.healthy ? 'Healthy' : 'Degraded') : 'Key Needed'}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-2">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-[var(--zapp-text-secondary)]">
              <Cpu className="h-4 w-4 text-amber-400" />
              Additional Providers (Incl. Cohere & Cerebral)
            </div>
            <div className="flex flex-wrap gap-1.5">
              {partnerStatus.additionalProviders.map((p) => (
                <span
                  key={p.providerId}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-2.5 py-1 text-[11px]"
                  title={p.roleLabel}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${p.configured && p.healthy ? 'bg-emerald-400' : 'bg-[var(--zapp-text-secondary)]/50'}`} />
                  {p.providerId}
                </span>
              ))}
            </div>
            <p className="text-[10px] text-[var(--zapp-text-secondary)] pt-1">
              Lifecycle: {partnerStatus.improvementLifecycle.join(' → ')}
            </p>
          </div>
        </div>
      )}

      {/* Gemini + OpenRouter Primary Engineering Review & Joint Audit */}
      <div className="rounded-2xl border border-cyan-500/30 bg-[var(--zapp-bg-surface)] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Sparkles className="h-4 w-4 text-cyan-400" />
            Google Gemini ↔ OpenRouter Joint Engineering & Audit
          </div>
          <button
            type="button"
            onClick={() => void handleRunJointAudit()}
            disabled={busy === 'audit' || busy === 'collab'}
            className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-300 hover:bg-amber-500/25 disabled:opacity-50"
          >
            {busy === 'audit' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
            Run Joint Audit
          </button>
        </div>
        <p className="text-xs text-[var(--zapp-text-secondary)]">
          Both Gemini (highest-capability non-deprecated model) and OpenRouter (value-weighted quality/context/speed/cost model) independently investigate authorized code, challenge each other&apos;s findings, and synthesize proposals through MCY Algorithm. Neither can self-approve production changes.
        </p>
        <form onSubmit={handleRunPartnerCollab} className="flex flex-wrap gap-2">
          <input
            value={collabTopic}
            onChange={(e) => setCollabTopic(e.target.value)}
            placeholder="e.g. Audit routing resilience, security controls, and calibration drift..."
            className="flex-1 min-w-[220px] rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-3 py-2 text-xs outline-none focus:border-cyan-500/60"
          />
          <select
            value={collabTier}
            onChange={(e) => setCollabTier(e.target.value as McyTaskTier)}
            className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-2.5 py-2 text-xs"
          >
            <option value="deep_reasoning">deep_reasoning</option>
            <option value="coding">coding</option>
            <option value="multimodal">multimodal</option>
            <option value="fast">fast</option>
          </select>
          <button
            type="submit"
            disabled={!collabTopic.trim() || busy === 'collab' || busy === 'audit'}
            className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
          >
            {busy === 'collab' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Brain className="h-3.5 w-3.5" />}
            Run Joint Review
          </button>
        </form>

        {jointAudit && (
          <div className="flex flex-wrap gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
            <span>Audit Score: <strong>{jointAudit.algorithmAuditScore}/100</strong></span>
            <span>Files Indexed: <strong>{jointAudit.totalAuthorizedFiles}</strong></span>
            <span>Findings: <strong>{jointAudit.defectFindingsCount}</strong> ({jointAudit.highOrCriticalDefects} high/critical)</span>
            <span>Health OK: <strong>{jointAudit.healthOk ? 'Yes' : 'Check Needed'}</strong></span>
          </div>
        )}

        {partnerCollab && (
          <div className="rounded-xl border border-cyan-500/30 bg-[var(--zapp-bg-app)] p-3 space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="font-semibold text-cyan-300">{partnerCollab.topic}</span>
              <span className="font-mono text-[10px] text-[var(--zapp-text-secondary)]">
                Gemini: {partnerCollab.gemini.modelUsed} · OpenRouter: {partnerCollab.openrouter.modelUsed} · {partnerCollab.latencyMs}ms
              </span>
            </div>
            {partnerCollab.honestyNotice && (
              <div className="rounded border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[10px] text-amber-300">
                {partnerCollab.honestyNotice}
              </div>
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="space-y-1">
                <div className="text-[10px] font-semibold uppercase text-cyan-400">Gemini Independent Findings</div>
                <p className="text-[11px] text-[var(--zapp-text-secondary)] whitespace-pre-wrap">{partnerCollab.gemini.independentFindings}</p>
                <div className="text-[10px] font-semibold uppercase text-cyan-300/80 pt-1">Gemini Challenge to OpenRouter</div>
                <p className="text-[11px] text-[var(--zapp-text-secondary)] whitespace-pre-wrap">{partnerCollab.gemini.challengeToPeer}</p>
              </div>
              <div className="space-y-1">
                <div className="text-[10px] font-semibold uppercase text-emerald-400">OpenRouter Independent Findings</div>
                <p className="text-[11px] text-[var(--zapp-text-secondary)] whitespace-pre-wrap">{partnerCollab.openrouter.independentFindings}</p>
                <div className="text-[10px] font-semibold uppercase text-emerald-300/80 pt-1">OpenRouter Challenge to Gemini</div>
                <p className="text-[11px] text-[var(--zapp-text-secondary)] whitespace-pre-wrap">{partnerCollab.openrouter.challengeToPeer}</p>
              </div>
            </div>
            {partnerCollab.synthesizedRecommendations.length > 0 && (
              <ul className="list-disc pl-4 text-[11px] text-emerald-300/90 space-y-0.5 pt-1 border-t border-[var(--zapp-border)]">
                {partnerCollab.synthesizedRecommendations.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      {/* Dynamic Model Discovery Table */}
      <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3 overflow-x-auto">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Cpu className="h-4 w-4 text-cyan-400" />
            Active AI Providers & Best Available Model per Task
          </div>
          <span className="text-[11px] text-[var(--zapp-text-secondary)]">
            {discovery?.configuredProviders ?? 0}/{discovery?.totalProviders ?? 0} configured · {discovery?.liveDiscoveredProviders ?? 0} live API discovery · {discovery?.totalModelsDiscovered ?? 0} models indexed
          </span>
        </div>

        <table className="w-full text-left text-xs">
          <thead className="border-b border-[var(--zapp-border)] text-[10px] uppercase text-[var(--zapp-text-secondary)]">
            <tr>
              <th className="px-2 py-2">Provider</th>
              <th className="px-2 py-2">Health</th>
              <th className="px-2 py-2">Source</th>
              <th className="px-2 py-2">Deep Reasoning</th>
              <th className="px-2 py-2">Coding</th>
              <th className="px-2 py-2">Multimodal</th>
              <th className="px-2 py-2">Fast</th>
              <th className="px-2 py-2">Latency</th>
              <th className="px-2 py-2">Cost</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--zapp-border)]">
            {(discovery?.providers || []).map((p) => (
              <tr key={p.providerId}>
                <td className="px-2 py-2 font-medium">{p.displayName}</td>
                <td className="px-2 py-2">
                  <span className={p.configured ? (p.healthy ? 'text-emerald-400' : 'text-red-400') : 'text-[var(--zapp-text-secondary)]'}>
                    {p.configured ? (p.healthy ? 'Healthy' : 'Degraded') : 'Unconfigured'}
                  </span>
                </td>
                <td className="px-2 py-2 font-mono text-[10px] text-[var(--zapp-text-secondary)]">{p.source}</td>
                <td className="px-2 py-2 font-mono text-[10px]">{p.bestModels.deep_reasoning || '—'}</td>
                <td className="px-2 py-2 font-mono text-[10px]">{p.bestModels.coding || '—'}</td>
                <td className="px-2 py-2 font-mono text-[10px]">{p.bestModels.multimodal || '—'}</td>
                <td className="px-2 py-2 font-mono text-[10px]">{p.bestModels.fast || '—'}</td>
                <td className="px-2 py-2 font-mono">{fmtMs(p.latencyMs)}</td>
                <td className="px-2 py-2 font-mono">${p.totalEstimatedCostUsd.toFixed(4)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* 7-Stage Collective Debate Engine */}
      <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-4">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Scale className="h-4 w-4 text-amber-400" />
          7-Stage Collective Debate & Independent Judge
        </div>

        <form onSubmit={handleRunDebate} className="space-y-2">
          <div className="flex flex-wrap gap-2">
            <input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask the MCY Algorithm multi-AI collective a complex question..."
              className="flex-1 min-w-[240px] rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-3 py-2 text-xs outline-none focus:border-amber-500/60"
            />
            <select
              value={mode}
              onChange={(e) => setMode(e.target.value as ZciMode)}
              className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-2.5 py-2 text-xs"
            >
              <option value="full_collective">full_collective</option>
              <option value="deep_research">deep_research</option>
              <option value="balanced">balanced</option>
              <option value="fast">fast</option>
            </select>
            <button
              type="submit"
              disabled={!question.trim() || busy === 'debate'}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
            >
              {busy === 'debate' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
              Launch Debate
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-4 text-[11px] text-[var(--zapp-text-secondary)]">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={includeCerebral} onChange={(e) => setIncludeCerebral(e.target.checked)} />
              Include Cerebral AI (additional provider)
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={enableWebSearch} onChange={(e) => setEnableWebSearch(e.target.checked)} />
              Ground with live web search
            </label>
          </div>
        </form>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="space-y-1.5 max-h-[360px] overflow-y-auto">
            <div className="text-[10px] font-semibold uppercase text-[var(--zapp-text-secondary)]">
              Recent Debate Sessions ({sessions.length})
            </div>
            {sessions.length === 0 ? (
              <p className="text-xs text-[var(--zapp-text-secondary)]">No debate sessions yet.</p>
            ) : (
              sessions.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setActiveSession(s)}
                  className={`w-full rounded-xl border p-2.5 text-left text-xs transition-colors ${
                    activeSession?.id === s.id
                      ? 'border-amber-500/50 bg-amber-500/10'
                      : 'border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] hover:bg-[var(--zapp-bg-hover)]'
                  }`}
                >
                  <div className="font-medium truncate">{s.question}</div>
                  <div className="mt-0.5 text-[10px] text-[var(--zapp-text-secondary)]">
                    {s.roundsCompleted}r · {s.participatingProviders.length} brains · {s.disagreementLevel} disagreement · ${s.totalCostUsd.toFixed(4)}
                  </div>
                </button>
              ))
            )}
          </div>

          <div className="lg:col-span-2 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] p-4 space-y-3 text-xs">
            {!activeSession ? (
              <p className="text-[var(--zapp-text-secondary)]">Launch or select a debate session to inspect all rounds, Judge rankings, and final synthesis.</p>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--zapp-border)] pb-2">
                  <div className="font-semibold">{activeSession.question}</div>
                  <span className="font-mono text-[10px] text-amber-300">
                    {activeSession.status} · {activeSession.roundsCompleted}/{activeSession.maxRounds} rounds · {activeSession.confidenceScore}% conf · {activeSession.totalLatencyMs}ms
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                  <div className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-2">
                    <div className="text-[10px] text-[var(--zapp-text-secondary)]">R1 Independent</div>
                    <div className="font-semibold">{activeSession.round1Answers.length}</div>
                  </div>
                  <div className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-2">
                    <div className="text-[10px] text-[var(--zapp-text-secondary)]">R2–R3 Debate</div>
                    <div className="font-semibold">{activeSession.round2Critiques.length}</div>
                  </div>
                  <div className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-2">
                    <div className="text-[10px] text-[var(--zapp-text-secondary)]">R4 Revisions</div>
                    <div className="font-semibold">{activeSession.round3Revisions.length}</div>
                  </div>
                  <div className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-2">
                    <div className="text-[10px] text-[var(--zapp-text-secondary)]">R5 Judge</div>
                    <div className="font-semibold truncate">
                      {activeSession.judgeResult.judgeProviderId} ({activeSession.judgeResult.isIndependentJudge ? 'indep.' : 'panel'})
                    </div>
                  </div>
                </div>

                {activeSession.judgeResult.rankings.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[10px] font-semibold uppercase text-[var(--zapp-text-secondary)]">Judge Rankings</div>
                    <div className="flex flex-wrap gap-1.5">
                      {activeSession.judgeResult.rankings.map((r) => (
                        <span
                          key={r.providerId}
                          className={`rounded-md border px-2 py-0.5 text-[10px] font-mono ${
                            r.rank === 1
                              ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                              : 'border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)]'
                          }`}
                        >
                          #{r.rank} {r.displayName} ({r.overallScore}/100)
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                <div className="space-y-1 pt-2 border-t border-[var(--zapp-border)]">
                  <div className="text-[10px] font-semibold uppercase text-cyan-400">
                    R6–R7 Final Synthesis ({activeSession.synthesisStrategy})
                  </div>
                  <div className="max-h-[260px] overflow-y-auto rounded-lg bg-[var(--zapp-bg-surface)] p-3">
                    <MarkdownRenderer content={activeSession.finalAnswer} />
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
