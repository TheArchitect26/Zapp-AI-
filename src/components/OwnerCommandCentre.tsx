import {
  Activity,
  AlertTriangle,
  BookOpen,
  Brain,
  CheckCircle2,
  ClipboardCheck,
  Database,
  GitPullRequest,
  Layers,
  Loader2,
  Menu,
  MessageSquare,
  Play,
  Rocket,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sigma,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type {
  AdaptiveRoutingDecision,
  AlgorithmAuditReport,
  BayesianCalibrationStat,
  IntelligenceMode,
  OwnerMessageItem,
  OwnerUpgradeReport,
  ResearchIndexEntry,
} from '../../shared/intelligence';
import { ownerApi, type OwnerOverviewPayload } from '../lib/ownerApi';
import type { SafeUser } from '../types';
import { MarkdownRenderer } from './MarkdownRenderer';
import { KnowledgeNetworkTab } from './KnowledgeNetworkTab';
import { DeploymentStatusTab } from './DeploymentStatusTab';
import { CerebralIntelligenceTab } from './CerebralIntelligenceTab';
import { McyCollectivePanel } from './McyCollectivePanel';

interface OwnerCommandCentreProps {
  user: SafeUser;
  onOpenMobileMenu: () => void;
}

type CommandTab = 'mcy' | 'collective' | 'cerebral' | 'dashboard' | 'auditor' | 'calibration' | 'research' | 'knowledge' | 'deployment' | 'upgrades';

export function OwnerCommandCentre({ user, onOpenMobileMenu }: OwnerCommandCentreProps) {
  const [tab, setTab] = useState<CommandTab>('mcy');
  const [overview, setOverview] = useState<OwnerOverviewPayload | null>(null);
  const [messages, setMessages] = useState<OwnerMessageItem[]>([]);
  const [audits, setAudits] = useState<AlgorithmAuditReport[]>([]);
  const [decisions, setDecisions] = useState<
    Array<AdaptiveRoutingDecision & { userId: string | null; messagePreview: string }>
  >([]);
  const [calibration, setCalibration] = useState<BayesianCalibrationStat[]>([]);
  const [research, setResearch] = useState<ResearchIndexEntry[]>([]);
  const [upgrades, setUpgrades] = useState<OwnerUpgradeReport[]>([]);

  const [chatInput, setChatInput] = useState('');
  const [sending, setSending] = useState(false);
  const [auditing, setAuditing] = useState(false);
  const [decisionFilter, setDecisionFilter] = useState<IntelligenceMode | ''>('');
  const [researchQuery, setResearchQuery] = useState('');
  const [researchTopic, setResearchTopic] = useState('');
  const [researchRunning, setResearchRunning] = useState(false);
  const [researchNote, setResearchNote] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const loadAll = useCallback(async () => {
    try {
      const [ov, msgs, aud, dec, cal, resIdx, upg] = await Promise.all([
        ownerApi.getOverview(),
        ownerApi.getMessages(50),
        ownerApi.getAudits(15),
        ownerApi.getDecisions(decisionFilter || undefined, 50),
        ownerApi.getCalibration(),
        ownerApi.getResearch(researchQuery),
        ownerApi.getUpgrades(),
      ]);
      setOverview(ov);
      setMessages(msgs.messages);
      setAudits(aud.audits);
      setDecisions(dec.decisions);
      setCalibration(cal.stats);
      setResearch(resIdx.entries);
      setUpgrades(upg.upgrades);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load Command Centre.');
    }
  }, [decisionFilter, researchQuery]);

  useEffect(() => {
    if (user.role === 'admin') {
      void loadAll();
    }
  }, [user.role, loadAll]);

  if (user.role !== 'admin') {
    return (
      <div className="flex flex-1 items-center justify-center bg-[var(--zapp-bg-app)] p-6 text-center">
        <div className="max-w-md rounded-2xl border border-red-500/30 bg-red-500/10 p-6 space-y-2">
          <ShieldAlert className="mx-auto h-8 w-8 text-red-400" />
          <h2 className="text-base font-semibold">MCY Algorithm — Owner Access Required</h2>
          <p className="text-xs text-[var(--zapp-text-secondary)]">
            MCY Algorithm (Musa&apos;s private Jarvis intelligence system) is strictly restricted to authenticated administrators.
          </p>
        </div>
      </div>
    );
  }

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = chatInput.trim();
    if (!trimmed || sending) return;
    setSending(true);
    setErrorMsg('');
    try {
      const res = await ownerApi.sendChat(trimmed);
      setMessages((prev) => [...prev, res.ownerMessage, res.assistantMessage]);
      setChatInput('');
      void ownerApi.getOverview().then(setOverview).catch(() => {});
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not send message.');
    } finally {
      setSending(false);
    }
  };

  const handleRunAudit = async () => {
    setAuditing(true);
    setErrorMsg('');
    try {
      await ownerApi.runAudit();
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Audit run failed.');
    } finally {
      setAuditing(false);
    }
  };

  const handleResearchSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!researchTopic.trim() || researchRunning) return;
    setResearchRunning(true);
    setResearchNote('');
    setErrorMsg('');
    try {
      const res = await ownerApi.runResearchSearch(researchTopic.trim());
      setResearchNote(res.note);
      setResearchTopic('');
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Live technical research failed.');
    } finally {
      setResearchRunning(false);
    }
  };

  const handleDecideUpgrade = async (
    upg: OwnerUpgradeReport,
    decision: 'approved' | 'rejected' | 'rolled_back'
  ) => {
    setErrorMsg('');
    try {
      await ownerApi.decideUpgrade(upg.source, upg.id, decision);
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to apply owner decision.');
    }
  };

  const tabs: Array<{ id: CommandTab; label: string; icon: typeof MessageSquare }> = [
    { id: 'mcy', label: 'Personal AI', icon: MessageSquare },
    { id: 'collective', label: 'Collective & Models', icon: Layers },
    { id: 'cerebral', label: 'Cerebral AI', icon: Brain },
    { id: 'dashboard', label: 'Health', icon: Activity },
    { id: 'auditor', label: 'Auditor', icon: ClipboardCheck },
    { id: 'calibration', label: 'Calibration & Decisions', icon: Sigma },
    { id: 'research', label: 'Research Index', icon: BookOpen },
    { id: 'knowledge', label: 'Knowledge Network', icon: Database },
    { id: 'deployment', label: 'Deployments', icon: Rocket },
    { id: 'upgrades', label: 'Upgrades', icon: GitPullRequest },
  ];

  const latestAudit = audits[0] || null;

  return (
    <div className="flex flex-1 flex-col h-full min-w-0 bg-[var(--zapp-bg-app)] text-[var(--zapp-text-primary)] overflow-hidden">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-4 py-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            className="lg:hidden rounded-lg p-1.5 text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-hover)]"
            aria-label="Open menu"
          >
            <Menu className="h-5 w-5" />
          </button>
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400 shrink-0">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h1 className="text-base font-semibold truncate">MCY Algorithm</h1>
            <p className="text-xs text-[var(--zapp-text-secondary)] truncate">
              Personal Intelligence · Musa&apos;s Private Jarvis ({user.email})
            </p>
          </div>
        </div>

        <nav className="flex flex-wrap gap-1 rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] p-0.5">
          {tabs.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                tab === id
                  ? 'bg-amber-600 text-white'
                  : 'text-[var(--zapp-text-secondary)] hover:text-[var(--zapp-text-primary)]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span className="hidden md:inline">{label}</span>
            </button>
          ))}
        </nav>
      </header>

      {errorMsg && (
        <div className="mx-4 mt-3 flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span className="flex-1">{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg('')} className="text-red-300 hover:text-white">
            Dismiss
          </button>
        </div>
      )}

      <main className="flex-1 overflow-y-auto px-4 py-4 md:px-6">
        {/* ==================== MCY ASSISTANT ==================== */}
        {tab === 'mcy' && (
          <div className="mx-auto flex h-full max-w-4xl flex-col gap-4">
            <div className="flex-1 space-y-3 overflow-y-auto pr-1">
              {messages.length === 0 ? (
                <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-6 space-y-2 text-sm">
                  <p className="font-semibold text-amber-400">MCY ALGORITHM — Personal Intelligence</p>
                  <p className="text-[var(--zapp-text-secondary)] text-xs leading-relaxed">
                    Welcome back, Musa. Talk naturally as you would with Jarvis — one unified voice powered by the single Central MCY Algorithm, with <strong>Google Gemini and OpenRouter</strong> as primary intelligence &amp; engineering partners alongside OpenAI, DeepSeek, Grok, Mistral, Cohere, Cloudflare AI, and Cerebral AI. Nothing in production is ever modified without your explicit approval.
                  </p>
                </div>
              ) : (
                messages.map((m) => (
                  <div
                    key={m.id}
                    className={`rounded-2xl border p-4 text-sm ${
                      m.role === 'owner'
                        ? 'ml-8 border-amber-500/30 bg-amber-500/10'
                        : 'mr-8 border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)]'
                    }`}
                  >
                    <div className="flex items-center justify-between text-[11px] text-[var(--zapp-text-secondary)] mb-1.5">
                      <span className="font-semibold uppercase tracking-wide">
                        {m.role === 'owner'
                          ? 'Musa'
                          : m.isFallback
                          ? 'MCY Algorithm (offline fallback)'
                          : `MCY Algorithm (${m.providerUsed})`}
                      </span>
                      <span>{new Date(m.createdAt).toLocaleTimeString()}</span>
                    </div>
                    <MarkdownRenderer content={m.content} />
                    {m.evidenceRefs.length > 0 && !/^(hi|hello|hey|yo|sup|how are you|let's chat)/i.test(m.content) && (
                      <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-[var(--zapp-border)] pt-2">
                        {m.evidenceRefs.map((ref, idx) => (
                          <span
                            key={idx}
                            className="rounded border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-2 py-0.5 text-[10px] text-[var(--zapp-text-secondary)]"
                          >
                            <strong>{ref.label}:</strong> {ref.detail} ({ref.epistemic})
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>

            <form
              onSubmit={handleSendChat}
              className="flex items-end gap-2 rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-3 shrink-0"
            >
              <textarea
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    if (chatInput.trim() && !sending) {
                      void handleSendChat(e as unknown as React.FormEvent);
                    }
                  }
                }}
                rows={2}
                placeholder="Talk to MCY Algorithm — chat naturally or ask about audits, models, calibration, or upgrades..."
                className="flex-1 resize-none bg-transparent text-sm outline-none"
              />
              <button
                type="submit"
                disabled={sending || !chatInput.trim()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
              >
                {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                <span>Send</span>
              </button>
            </form>
          </div>
        )}

        {/* ==================== OWNER DASHBOARD ==================== */}
        {tab === 'dashboard' && overview && (
          <div className="mx-auto max-w-5xl space-y-5">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              {[
                {
                  label: 'Algorithm Audit Score',
                  value: overview.algorithmHealth.latestAuditScore !== null ? `${overview.algorithmHealth.latestAuditScore}/100` : 'Not run',
                  sub: `${overview.algorithmHealth.latestAuditFindings} finding(s)`,
                },
                {
                  label: 'API Providers Ready',
                  value: `${overview.providers.configuredCount}/${overview.providers.totalCount}`,
                  sub: 'Unconfigured remain disabled honestly',
                },
                {
                  label: 'Total Tracked Spend',
                  value: `$${overview.usage.totalCostUsd.toFixed(4)}`,
                  sub: `${overview.usage.totalCalls} calls · ${overview.usage.avgLatencyMs}ms avg`,
                },
                {
                  label: 'Upgrades Pending',
                  value: String(overview.upgrades.pendingCount),
                  sub: `${overview.upgrades.approvedCount} approved · ${overview.upgrades.rejectedCount} rejected`,
                },
                {
                  label: 'DB & Backups',
                  value: overview.appHealth.dbHealthy ? 'Healthy' : 'Check Needed',
                  sub: `${overview.appHealth.backupsCount} backup(s) saved`,
                },
                {
                  label: 'Open Incidents',
                  value: String(overview.appHealth.openIncidentsCount),
                  sub: `${overview.appHealth.criticalIncidentsCount} critical`,
                },
                {
                  label: 'Calibrated Pairs',
                  value: `${overview.algorithmHealth.calibratedPairsCount}/${overview.algorithmHealth.totalCalibrationPairs}`,
                  sub: 'Requires ≥3 objective outcomes',
                },
                {
                  label: 'Research Index',
                  value: String(overview.algorithmHealth.researchIndexCount),
                  sub: 'Accessible indexed references',
                },
              ].map((card) => (
                <div
                  key={card.label}
                  className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4"
                >
                  <div className="text-[11px] text-[var(--zapp-text-secondary)]">{card.label}</div>
                  <div className="text-xl font-bold mt-1">{card.value}</div>
                  <div className="text-[11px] text-[var(--zapp-text-secondary)] mt-0.5">{card.sub}</div>
                </div>
              ))}
            </div>

            <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
              <h2 className="text-sm font-semibold">Provider Availability Matrix</h2>
              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2 text-xs">
                {overview.providers.list.map((p) => (
                  <div
                    key={p.id}
                    className="flex items-center justify-between rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-3 py-2"
                  >
                    <span className="font-medium truncate">{p.displayName}</span>
                    {p.configured && p.enabled && p.healthy ? (
                      <span className="text-emerald-400 inline-flex items-center gap-1">
                        <CheckCircle2 className="h-3 w-3" /> Ready
                      </span>
                    ) : (
                      <span className="text-[var(--zapp-text-secondary)]">
                        {!p.configured ? 'No key' : !p.enabled ? 'Disabled' : 'Unhealthy'}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}

        {/* ==================== ALGORITHM AUDITOR ==================== */}
        {tab === 'auditor' && (
          <div className="mx-auto max-w-5xl space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4">
              <div>
                <h2 className="text-sm font-semibold">Independent Algorithm & Codebase Auditor</h2>
                <p className="text-xs text-[var(--zapp-text-secondary)]">
                  Scans accessible server, frontend, shared, and test files, runs defensive SAST, checks SQLite WAL/integrity, audits itself, and lists inaccessible resources honestly.
                </p>
              </div>
              <button
                type="button"
                onClick={handleRunAudit}
                disabled={auditing}
                className="inline-flex items-center gap-1.5 rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
              >
                {auditing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                <span>Run Full Audit</span>
              </button>
            </div>

            {latestAudit && (
              <div className="space-y-4">
                <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-semibold text-sm">
                      Latest Audit: {latestAudit.overallScore}/100 ({latestAudit.status})
                    </div>
                    <div className="text-[var(--zapp-text-secondary)]">
                      {latestAudit.filesScanned} files scanned · {latestAudit.durationMs}ms · Self-audit {latestAudit.summary.selfAuditChecksPassed}/{latestAudit.summary.selfAuditChecksTotal}
                    </div>
                  </div>
                  {latestAudit.inaccessible.length > 0 && (
                    <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 space-y-1">
                      <div className="font-semibold text-amber-400">Inaccessible / Scope Limitations (Not Claimed Audited)</div>
                      <ul className="list-disc pl-4 space-y-0.5 text-[var(--zapp-text-secondary)]">
                        {latestAudit.inaccessible.map((item, i) => (
                          <li key={i}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
                    {latestAudit.findings.map((f) => (
                      <div key={f.id} className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] p-3 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold">{f.title}</span>
                          <span
                            className={`rounded px-2 py-0.5 uppercase font-mono text-[10px] ${
                              f.severity === 'critical' || f.severity === 'high'
                                ? 'bg-red-500/15 text-red-400'
                                : f.severity === 'medium'
                                ? 'bg-amber-500/15 text-amber-400'
                                : 'bg-zinc-500/15 text-[var(--zapp-text-secondary)]'
                            }`}
                          >
                            {f.severity} · {f.category}
                          </span>
                        </div>
                        <div className="font-mono text-[11px] text-[var(--zapp-text-secondary)]">{f.file}</div>
                        <p className="text-[var(--zapp-text-secondary)]">{f.detail}</p>
                        <p className="text-emerald-400/90">Remediation: {f.remediation}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ==================== CALIBRATION & DECISIONS ==================== */}
        {tab === 'calibration' && (
          <div className="mx-auto max-w-5xl space-y-5">
            <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
              <h2 className="text-sm font-semibold">Bayesian Calibrated Confidence (Beta-Binomial)</h2>
              {calibration.length === 0 ? (
                <p className="text-xs text-[var(--zapp-text-secondary)]">
                  No verified outcomes recorded yet. Zapp reports insufficient_data rather than fabricating arbitrary confidence percentages.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="border-b border-[var(--zapp-border)] text-[var(--zapp-text-secondary)]">
                      <tr>
                        <th className="py-2 pr-3">Provider</th>
                        <th className="py-2 pr-3">Task</th>
                        <th className="py-2 pr-3">Obj / Opin</th>
                        <th className="py-2 pr-3">Posterior Mean</th>
                        <th className="py-2 pr-3">95% CI</th>
                        <th className="py-2 pr-3">Brier</th>
                        <th className="py-2 pr-3">ECE</th>
                        <th className="py-2">Basis</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--zapp-border)]">
                      {calibration.map((c) => (
                        <tr key={`${c.providerId}-${c.taskType}`}>
                          <td className="py-2 pr-3 font-medium">{c.providerId}</td>
                          <td className="py-2 pr-3">{c.taskType}</td>
                          <td className="py-2 pr-3">{c.objectiveCount} / {c.opinionCount}</td>
                          <td className="py-2 pr-3">{c.posteriorMean !== null ? `${(c.posteriorMean * 100).toFixed(1)}%` : '—'}</td>
                          <td className="py-2 pr-3">
                            {c.credibleIntervalLow !== null && c.credibleIntervalHigh !== null
                              ? `[${(c.credibleIntervalLow * 100).toFixed(0)}%, ${(c.credibleIntervalHigh * 100).toFixed(0)}%]`
                              : '—'}
                          </td>
                          <td className="py-2 pr-3">{c.brierScore ?? '—'}</td>
                          <td className="py-2 pr-3">{c.expectedCalibrationError ?? '—'}</td>
                          <td className="py-2 text-[var(--zapp-text-secondary)]">{c.basis}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">Adaptive Routing Decision Log</h2>
                <select
                  value={decisionFilter}
                  onChange={(e) => setDecisionFilter(e.target.value as IntelligenceMode | '')}
                  className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-2.5 py-1 text-xs"
                >
                  <option value="">All Modes</option>
                  {['friendly', 'quick_answer', 'professional', 'research', 'technical', 'collective_intelligence', 'owner_mode'].map((m) => (
                    <option key={m} value={m}>{m}</option>
                  ))}
                </select>
              </div>
              <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1 text-xs">
                {decisions.length === 0 ? (
                  <p className="text-[var(--zapp-text-secondary)]">No routing decisions logged yet.</p>
                ) : (
                  decisions.map((d) => (
                    <div key={d.id} className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] p-3 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono text-amber-400 uppercase">{d.primaryMode}</span>
                        <span className="text-[var(--zapp-text-secondary)]">
                          {d.complexity} · cost: {d.estimatedCostTier} · {new Date(d.createdAt).toLocaleString()}
                        </span>
                      </div>
                      <div className="font-medium truncate">{d.messagePreview}</div>
                      <div className="text-[var(--zapp-text-secondary)]">{d.rationale}</div>
                    </div>
                  ))
                )}
              </div>
            </section>
          </div>
        )}

        {/* ==================== RESEARCH INDEX ==================== */}
        {tab === 'research' && (
          <div className="mx-auto max-w-5xl space-y-4">
            <form onSubmit={handleResearchSearch} className="flex flex-wrap gap-2 rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4">
              <input
                value={researchTopic}
                onChange={(e) => setResearchTopic(e.target.value)}
                placeholder="Live technical research topic (e.g. Bayesian confidence calibration paper)"
                className="flex-1 min-w-[220px] rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-3 py-2 text-xs"
              />
              <button
                type="submit"
                disabled={researchRunning || !researchTopic.trim()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
              >
                {researchRunning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
                <span>Research & Index</span>
              </button>
            </form>
            {researchNote && <p className="text-xs text-[var(--zapp-text-secondary)] px-1">{researchNote}</p>}

            <div className="flex items-center gap-2">
              <input
                value={researchQuery}
                onChange={(e) => setResearchQuery(e.target.value)}
                placeholder="Filter indexed knowledge..."
                className="flex-1 rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-3 py-1.5 text-xs"
              />
            </div>

            <div className="space-y-2">
              {research.length === 0 ? (
                <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-6 text-center text-xs text-[var(--zapp-text-secondary)]">
                  No indexed technical sources yet.
                </div>
              ) : (
                research.map((r) => (
                  <div key={r.id} className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-1.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <a href={r.sourceUrl} target="_blank" rel="noreferrer" className="font-semibold text-amber-400 hover:underline">
                        {r.title}
                      </a>
                      <span className="rounded border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-2 py-0.5 uppercase font-mono text-[10px]">
                        {r.sourceType} · {r.reliabilityTier}
                      </span>
                    </div>
                    <p className="text-[var(--zapp-text-secondary)]">{r.summary}</p>
                    <div className="text-[10px] text-[var(--zapp-text-secondary)]">
                      Topic: {r.topic} · Published: {r.publishedAt || 'unknown'} · Verified by: {r.verifiedBy}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* ==================== KNOWLEDGE NETWORK ==================== */}
        {tab === 'knowledge' && <KnowledgeNetworkTab />}

        {/* ==================== DEPLOYMENT & AWS CI/CD ==================== */}
        {tab === 'deployment' && <DeploymentStatusTab />}

        {/* ==================== UPGRADES & APPROVALS ==================== */}
        {tab === 'upgrades' && (
          <div className="mx-auto max-w-5xl space-y-3">
            {upgrades.length === 0 ? (
              <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-8 text-center text-xs text-[var(--zapp-text-secondary)]">
                No proposed upgrades recorded yet. Production code is never modified without explicit owner approval.
              </div>
            ) : (
              upgrades.map((u) => (
                <div key={`${u.source}-${u.id}`} className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="uppercase font-mono text-[10px] text-amber-400">{u.source}</span>
                      <h3 className="text-sm font-semibold">{u.title}</h3>
                    </div>
                    <span className="rounded border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-2 py-0.5 uppercase font-mono text-[10px]">
                      {u.status}
                    </span>
                  </div>
                  <div className="grid sm:grid-cols-2 gap-2 text-[var(--zapp-text-secondary)]">
                    <div><strong>Why:</strong> {u.whyItShouldChange}</div>
                    <div><strong>Tests:</strong> {u.testResults.summary}</div>
                    <div><strong>Security:</strong> {u.securityImplications}</div>
                    <div>
                      <strong>Benchmarks:</strong>{' '}
                      {u.benchmarkComparison.hasMeasuredImprovement
                        ? 'Measured comparison attached'
                        : 'No measured improvement yet'}
                    </div>
                  </div>
                  <div className="text-[var(--zapp-text-secondary)]"><strong>Risks:</strong> {u.knownRisks}</div>
                  {['proposed', 'benchmarked', 'tested', 'pr_ready'].includes(u.status) && (
                    <div className="flex flex-wrap gap-2 pt-2 border-t border-[var(--zapp-border)]">
                      <button
                        type="button"
                        onClick={() => handleDecideUpgrade(u, 'approved')}
                        className="rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-500"
                      >
                        Approve Upgrade
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDecideUpgrade(u, 'rejected')}
                        className="rounded-lg bg-red-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-red-500"
                      >
                        Reject
                      </button>
                    </div>
                  )}
                  {u.status === 'approved' && u.source !== 'zci_experiment' && (
                    <div className="pt-2 border-t border-[var(--zapp-border)]">
                      <button
                        type="button"
                        onClick={() => handleDecideUpgrade(u, 'rolled_back')}
                        className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-[11px] font-semibold text-amber-400 hover:bg-amber-500/20"
                      >
                        Roll Back
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {tab === 'collective' && <McyCollectivePanel />}
        {tab === 'cerebral' && <CerebralIntelligenceTab />}
      </main>
    </div>
  );
}
