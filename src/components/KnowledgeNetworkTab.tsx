import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Database,
  ExternalLink,
  FlaskConical,
  Loader2,
  RefreshCw,
  Scale,
  Search,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type {
  EvidenceRecord,
  KnowledgeConnectorId,
  KnowledgeConnectorInfo,
  KnowledgeOverviewPayload,
  KnowledgeRetrievalResponse,
  ReproducibleExperiment,
} from '../../shared/knowledge';
import { ownerApi } from '../lib/ownerApi';

export function KnowledgeNetworkTab() {
  const [overview, setOverview] = useState<KnowledgeOverviewPayload | null>(null);
  const [connectors, setConnectors] = useState<KnowledgeConnectorInfo[]>([]);
  const [evidence, setEvidence] = useState<EvidenceRecord[]>([]);
  const [contradictions, setContradictions] = useState<
    Array<{ topicKey: string; claimA: string; claimB: string; status: string }>
  >([]);
  const [experiments, setExperiments] = useState<ReproducibleExperiment[]>([]);
  const [licenses, setLicenses] = useState<
    Array<{ licenceClass: string; reusePolicy: string; count: number }>
  >([]);
  const [flaggedStale, setFlaggedStale] = useState<
    Array<{ id: string; title: string; originalUrl: string; freshnessStatus: string; staleWarning: string }>
  >([]);

  const [query, setQuery] = useState('');
  const [retrieval, setRetrieval] = useState<KnowledgeRetrievalResponse | null>(null);
  const [searching, setSearching] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [statusNote, setStatusNote] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const loadData = useCallback(async () => {
    try {
      const [ov, conn, ev, exp, lic, fresh] = await Promise.all([
        ownerApi.getKnowledgeOverview(),
        ownerApi.getKnowledgeConnectors(),
        ownerApi.getKnowledgeEvidence(),
        ownerApi.getKnowledgeExperiments(),
        ownerApi.getKnowledgeLicenses(),
        ownerApi.getKnowledgeFreshness(),
      ]);
      setOverview(ov);
      setConnectors(conn.connectors);
      setEvidence(ev.records);
      setContradictions(ev.contradictions);
      setExperiments(exp.experiments);
      setLicenses(lic.breakdown);
      setFlaggedStale(fresh.flaggedDocuments);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load Knowledge Network.');
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim() || searching) return;
    setSearching(true);
    setErrorMsg('');
    try {
      const res = await ownerApi.retrieveKnowledge(query.trim(), 8, true);
      setRetrieval(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Hybrid retrieval failed.');
    } finally {
      setSearching(false);
    }
  };

  const handleSyncConnector = async (id: KnowledgeConnectorId) => {
    setSyncingId(id);
    setStatusNote('');
    setErrorMsg('');
    try {
      const res = await ownerApi.syncKnowledgeConnector(id);
      const r = res.result;
      setStatusNote(
        `${r.connectorId}: ${r.status} — fetched ${r.fetchedCount}, inserted ${r.insertedCount}, deduped ${r.deduplicatedCount}${r.error ? ` (${r.error})` : ''}`
      );
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : `Sync failed for ${id}.`);
    } finally {
      setSyncingId(null);
    }
  };

  const handleRefreshFreshness = async () => {
    setRefreshing(true);
    setErrorMsg('');
    try {
      const res = await ownerApi.refreshKnowledgeFreshness();
      setStatusNote(
        `Freshness re-evaluated: ${res.refreshed.fresh || 0} fresh, ${res.refreshed.aging || 0} aging, ${res.refreshed.stale || 0} stale, ${res.refreshed.superseded || 0} superseded.`
      );
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Freshness refresh failed.');
    } finally {
      setRefreshing(false);
    }
  };

  const handleExperimentDecision = async (id: string, decision: 'approve' | 'reject' | 'rollback') => {
    setErrorMsg('');
    try {
      await ownerApi.decideKnowledgeExperiment(id, decision);
      setStatusNote(`Experiment decision recorded: ${decision}.`);
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to apply decision.');
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5 text-xs">
      {errorMsg && (
        <div className="flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-red-400">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span className="flex-1">{errorMsg}</span>
        </div>
      )}
      {statusNote && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-amber-300">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span className="flex-1">{statusNote}</span>
        </div>
      )}

      {/* Summary KPIs */}
      {overview && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {[
            { label: 'Source Connectors', value: `${overview.connectorsHealthyCount}/${overview.connectorsCount}`, sub: 'Public & advisory feeds' },
            { label: 'Indexed Documents', value: String(overview.totalDocuments), sub: `${overview.freshness.fresh} fresh · ${overview.freshness.stale + overview.freshness.superseded} stale/superseded` },
            { label: 'Evidence Ledger', value: String(Object.values(overview.evidenceCounts).reduce((a, b) => a + b, 0)), sub: `${overview.contestedEvidenceCount} contested` },
            { label: 'Experiments Pending', value: String(overview.pendingExperimentsCount), sub: `${overview.experimentsCount} total · human approval only` },
          ].map((kpi) => (
            <div key={kpi.label} className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4">
              <div className="text-[11px] text-[var(--zapp-text-secondary)]">{kpi.label}</div>
              <div className="text-xl font-bold mt-1">{kpi.value}</div>
              <div className="text-[11px] text-[var(--zapp-text-secondary)] mt-0.5">{kpi.sub}</div>
            </div>
          ))}
        </div>
      )}

      {/* Hybrid Retrieval Tester */}
      <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <Search className="h-4 w-4 text-amber-400" />
            Intelligent Retrieval & Hybrid Search
          </h2>
          <button
            type="button"
            onClick={handleRefreshFreshness}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-3 py-1.5 text-[11px] hover:border-amber-500/50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh Freshness
          </button>
        </div>

        <form onSubmit={handleSearch} className="flex gap-2">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Query technical knowledge (e.g. sqlite wal concurrency, CVE, Bayesian calibration, arXiv multi-agent)..."
            className="flex-1 rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-3 py-2 text-xs"
          />
          <button
            type="submit"
            disabled={searching || !query.trim()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-4 py-2 font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
          >
            {searching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
            Retrieve
          </button>
        </form>

        {retrieval && (
          <div className="space-y-2 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] p-3">
            <div className="flex flex-wrap gap-2 text-[11px] text-[var(--zapp-text-secondary)]">
              <span><strong>Domains:</strong> {retrieval.plan.domains.join(', ')}</span>
              <span><strong>Fresh check:</strong> {retrieval.plan.needsFreshInfo ? 'Yes' : 'No'}</span>
              <span><strong>Multi-source:</strong> {retrieval.plan.needsMultipleIndependentSources ? 'Yes' : 'No'}</span>
              <span><strong>Math verify:</strong> {retrieval.plan.needsMathComputation ? 'Yes' : 'No'}</span>
              <span><strong>Security check:</strong> {retrieval.plan.needsSecurityCheck ? 'Yes' : 'No'}</span>
            </div>
            {retrieval.freshnessSummary.warnings.length > 0 && (
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-amber-300 space-y-0.5">
                {retrieval.freshnessSummary.warnings.map((w, i) => (
                  <div key={i}>⚠ {w}</div>
                ))}
              </div>
            )}
            {retrieval.results.length === 0 ? (
              <p className="text-[var(--zapp-text-secondary)]">
                No indexed records matched yet. Sync one or more connectors below to populate the local knowledge store.
              </p>
            ) : (
              <div className="space-y-2">
                {retrieval.results.map((r) => (
                  <div key={r.document.id} className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-2.5 space-y-1">
                    <div className="flex items-start justify-between gap-2">
                      <a href={r.document.originalUrl} target="_blank" rel="noreferrer" className="font-semibold text-amber-400 hover:underline inline-flex items-center gap-1">
                        {r.document.title}
                        <ExternalLink className="h-3 w-3" />
                      </a>
                      <span className="font-mono text-[10px] text-[var(--zapp-text-secondary)] shrink-0">
                        score {r.combinedScore.toFixed(2)} · {r.document.freshnessStatus} · {r.document.licenceId}
                      </span>
                    </div>
                    <p className="text-[var(--zapp-text-secondary)]">{r.document.summary}</p>
                    <div className="text-[10px] text-[var(--zapp-text-secondary)]">
                      {r.document.attributionText}
                      {r.document.isUnverifiedCommunity ? ' · Unverified community source' : ''}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Local Scientific Computing Capabilities (Honest Probe) */}
      {overview && (
        <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <Cpu className="h-4 w-4 text-amber-400" />
              Local Scientific Computing Environment (Python {overview.pythonVersion})
            </h2>
            <span className="text-[11px] text-[var(--zapp-text-secondary)]">
              Uninstalled packages are reported honestly — never faked
            </span>
          </div>
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-2">
            {overview.scientificTools.map((tool) => (
              <div key={tool.id} className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] p-2.5 space-y-1">
                <div className="flex items-center justify-between gap-1">
                  <span className="font-semibold">{tool.displayName}</span>
                  {tool.installed ? (
                    <span className="text-emerald-400 inline-flex items-center gap-1 text-[10px]">
                      <CheckCircle2 className="h-3 w-3" /> v{tool.version}
                    </span>
                  ) : (
                    <span className="text-amber-400 inline-flex items-center gap-1 text-[10px]">
                      <XCircle className="h-3 w-3" /> Missing
                    </span>
                  )}
                </div>
                <p className="text-[10px] text-[var(--zapp-text-secondary)]">{tool.purpose}</p>
                {!tool.installed && tool.fallbackAvailable && (
                  <p className="text-[10px] text-[var(--zapp-text-secondary)]">Built-in JS math fallback available</p>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 16 Source Connectors */}
      <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
        <h2 className="text-sm font-semibold flex items-center gap-2">
          <Database className="h-4 w-4 text-amber-400" />
          Technical Source Connectors ({connectors.length})
        </h2>
        <div className="grid md:grid-cols-2 gap-2">
          {connectors.map((c) => (
            <div key={c.id} className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-semibold truncate">{c.displayName}</div>
                  <div className="text-[10px] text-[var(--zapp-text-secondary)] truncate">
                    {c.domains.join(', ')} · trust {c.baseTrustScore} · {c.defaultLicenceId}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleSyncConnector(c.id)}
                  disabled={syncingId === c.id}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-2.5 py-1 text-[11px] hover:border-amber-500/50 disabled:opacity-50 shrink-0"
                >
                  {syncingId === c.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                  Sync
                </button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-[var(--zapp-text-secondary)]">
                <span>
                  Status: <strong className={c.lastStatus === 'ok' ? 'text-emerald-400' : c.lastStatus === 'error' || c.lastStatus === 'auth_missing' ? 'text-amber-400' : ''}>{c.lastStatus}</strong>
                  {' · '}{c.totalDocuments} docs ({c.staleDocuments} stale)
                </span>
                {c.authEnvVar && (
                  <span>{c.authConfigured ? `${c.authEnvVar} set` : `${c.authEnvVar} unset${c.authRequired ? ' (required)' : ' (optional)'}`}</span>
                )}
              </div>
              {c.lastError && <div className="text-[10px] text-amber-400 truncate">{c.lastError}</div>}
            </div>
          ))}
        </div>
      </section>

      {/* Licensing Registry & Freshness Warnings */}
      <div className="grid lg:grid-cols-2 gap-4">
        <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-2.5">
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <Scale className="h-4 w-4 text-amber-400" />
            Licensing & Provenance Registry
          </h2>
          {licenses.length === 0 ? (
            <p className="text-[var(--zapp-text-secondary)]">No indexed documents yet. Licence enforcement runs on every ingested record.</p>
          ) : (
            <div className="space-y-1.5">
              {licenses.map((l) => (
                <div key={`${l.licenceClass}-${l.reusePolicy}`} className="flex items-center justify-between rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-3 py-2">
                  <span>{l.licenceClass} <span className="text-[var(--zapp-text-secondary)]">({l.reusePolicy})</span></span>
                  <span className="font-mono">{l.count}</span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-2.5">
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-amber-400" />
            Freshness & Stale Warnings ({flaggedStale.length})
          </h2>
          {flaggedStale.length === 0 ? (
            <p className="text-[var(--zapp-text-secondary)]">No aging, stale, or superseded records flagged.</p>
          ) : (
            <div className="space-y-1.5 max-h-52 overflow-y-auto pr-1">
              {flaggedStale.map((doc) => (
                <div key={doc.id} className="rounded-lg border border-amber-500/25 bg-amber-500/5 p-2 space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium truncate">{doc.title}</span>
                    <span className="uppercase font-mono text-[10px] text-amber-400">{doc.freshnessStatus}</span>
                  </div>
                  <div className="text-[10px] text-[var(--zapp-text-secondary)]">{doc.staleWarning}</div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Evidence Ledger & Contradictions */}
      <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
        <h2 className="text-sm font-semibold">Evidence Ledger ({evidence.length}) · Contradictions ({contradictions.length})</h2>
        {contradictions.length > 0 && (
          <div className="space-y-1.5">
            {contradictions.map((c, idx) => (
              <div key={idx} className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-[11px] space-y-1">
                <div className="font-semibold text-amber-300">Contested Topic: {c.topicKey} ({c.status})</div>
                <div>Claim A: {c.claimA}</div>
                <div>Claim B: {c.claimB}</div>
              </div>
            ))}
          </div>
        )}
        {evidence.length === 0 ? (
          <p className="text-[var(--zapp-text-secondary)]">No evidence entries recorded yet.</p>
        ) : (
          <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
            {evidence.map((ev) => (
              <div key={ev.id} className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] p-2.5 space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold">{ev.topicKey}</span>
                  <span className="font-mono text-[10px] text-amber-400">{ev.evidenceClass} · {ev.resolutionStatus}</span>
                </div>
                <p>{ev.claimSummary}</p>
                <div className="text-[10px] text-[var(--zapp-text-secondary)]">
                  Basis: {ev.confidenceBasis} ({(ev.confidence * 100).toFixed(0)}%) · Submitted by: {ev.submittedBy}
                  {ev.isUserCorrection ? ' · User correction (non-overriding)' : ''}
                  {ev.isAiConsensusOnly ? ' · AI consensus only (not proof)' : ''}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Reproducible Upgrade Experiments (Owner Approval Required) */}
      <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
        <h2 className="text-sm font-semibold flex items-center gap-2">
          <FlaskConical className="h-4 w-4 text-amber-400" />
          Reproducible Upgrade Experiments ({experiments.length})
        </h2>
        {experiments.length === 0 ? (
          <p className="text-[var(--zapp-text-secondary)]">
            No reproducible experiments recorded yet. Candidate improvements require baseline vs candidate proof and explicit owner approval before changing production code.
          </p>
        ) : (
          <div className="space-y-3">
            {experiments.map((exp) => (
              <div key={exp.id} className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] p-3.5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold">{exp.title}</h3>
                    <div className="text-[10px] text-[var(--zapp-text-secondary)]">
                      {exp.domain} · {exp.parentVersion} → {exp.candidateVersion}
                    </div>
                  </div>
                  <div className="flex gap-1.5 font-mono text-[10px] uppercase">
                    <span className={`rounded px-2 py-0.5 ${exp.verdict === 'demonstrably_better' ? 'bg-emerald-500/15 text-emerald-400' : exp.verdict === 'regressed' ? 'bg-red-500/15 text-red-400' : 'bg-amber-500/15 text-amber-400'}`}>
                      {exp.verdict}
                    </span>
                    <span className="rounded border border-[var(--zapp-border)] px-2 py-0.5">{exp.ownerStatus}</span>
                  </div>
                </div>
                <div className="grid sm:grid-cols-2 gap-2 text-[11px] text-[var(--zapp-text-secondary)]">
                  <div><strong>Problem:</strong> {exp.problemFound}</div>
                  <div><strong>Discovery:</strong> {exp.howDiscovered}</div>
                  <div><strong>Tests:</strong> {exp.testResults.summary}</div>
                  <div><strong>Security:</strong> {exp.securityResults.passed ? 'Passed' : 'Failed'}</div>
                  <div><strong>Metric Deltas:</strong> {JSON.stringify(exp.metricDeltas)}</div>
                  <div><strong>Licensing:</strong> {exp.licensingImplications}</div>
                </div>
                {exp.remainingRisks.length > 0 && (
                  <div className="text-[10px] text-amber-300"><strong>Risks:</strong> {exp.remainingRisks.join(' | ')}</div>
                )}
                {exp.ownerStatus === 'pending_approval' && (
                  <div className="flex gap-2 pt-2 border-t border-[var(--zapp-border)]">
                    <button
                      type="button"
                      onClick={() => handleExperimentDecision(exp.id, 'approve')}
                      disabled={exp.verdict !== 'demonstrably_better'}
                      className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
                    >
                      Approve Upgrade
                    </button>
                    <button
                      type="button"
                      onClick={() => handleExperimentDecision(exp.id, 'reject')}
                      className="rounded-lg bg-red-600 px-3 py-1.5 font-semibold text-white hover:bg-red-500"
                    >
                      Reject
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
