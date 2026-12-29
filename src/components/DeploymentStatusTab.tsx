import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  History,
  KeyRound,
  Loader2,
  RefreshCw,
  Rocket,
  RotateCcw,
  Server,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { DeploymentStatusPayload } from '../../shared/deployment';
import { ownerApi } from '../lib/ownerApi';

export function DeploymentStatusTab() {
  const [data, setData] = useState<DeploymentStatusPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      setData(await ownerApi.getDeploymentStatus());
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load deployment status.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading && !data) {
    return (
      <div className="flex items-center justify-center py-16 text-xs text-[var(--zapp-text-secondary)]">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        Loading deployment status...
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl space-y-5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <Rocket className="h-4 w-4 text-amber-400" />
            Automated Deployment, Dependencies & AWS Health
          </h2>
          <p className="text-[11px] text-[var(--zapp-text-secondary)]">
            Admin-only release visibility. Secret values and private infrastructure credentials are never displayed.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-3 py-1.5 text-[11px] hover:border-amber-500/50 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh Status
        </button>
      </div>

      {errorMsg && (
        <div className="flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-red-400">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {data && (
        <>
          {/* Current Release & Health KPIs */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4">
              <div className="text-[11px] text-[var(--zapp-text-secondary)]">Commit / Version</div>
              <div className="text-base font-bold mt-1 font-mono truncate">{data.currentRelease.commitSha.slice(0, 12)}</div>
              <div className="text-[10px] text-[var(--zapp-text-secondary)] mt-0.5">
                v{data.currentRelease.version} · {data.currentRelease.environment}
              </div>
            </div>
            <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4">
              <div className="text-[11px] text-[var(--zapp-text-secondary)]">Application Health</div>
              <div className={`text-base font-bold mt-1 uppercase ${data.health.status === 'ok' ? 'text-emerald-400' : data.health.status === 'degraded' ? 'text-amber-400' : 'text-red-400'}`}>
                {data.health.status}
              </div>
              <div className="text-[10px] text-[var(--zapp-text-secondary)] mt-0.5">
                Uptime {data.health.uptimeSeconds}s · {data.health.checks.runtime.memoryRssMb} MB RSS
              </div>
            </div>
            <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4">
              <div className="text-[11px] text-[var(--zapp-text-secondary)]">Hosting Target</div>
              <div className="text-sm font-bold mt-1 truncate">{data.currentRelease.targetService}</div>
              <div className="text-[10px] text-[var(--zapp-text-secondary)] mt-0.5">
                Node {data.currentRelease.nodeVersion} · {data.dependencies.lockfileType}
              </div>
            </div>
            <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4">
              <div className="text-[11px] text-[var(--zapp-text-secondary)]">Deploys / Rollbacks</div>
              <div className="text-base font-bold mt-1">
                {data.history.length} / {data.rollbackHistory.length}
              </div>
              <div className="text-[10px] text-[var(--zapp-text-secondary)] mt-0.5">
                {data.failedDeployments.length} failed · {data.migrations.length} migration(s)
              </div>
            </div>
          </div>

          {/* Deep Subsystem Health Checks */}
          <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
            <h3 className="text-sm font-semibold flex items-center gap-2">
              <Server className="h-4 w-4 text-amber-400" />
              Deep Health Verification
            </h3>
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {[
                {
                  name: 'SQLite Database',
                  ok: data.health.checks.database.ok,
                  detail: `${data.health.checks.database.journalMode.toUpperCase()} · ${data.health.checks.database.integrity} (${data.health.checks.database.latencyMs}ms)`,
                },
                {
                  name: 'Knowledge Network',
                  ok: data.health.checks.knowledgeNetwork.ok,
                  detail: `${data.health.checks.knowledgeNetwork.connectorsSeeded}/${data.health.checks.knowledgeNetwork.connectorsRegistered} seeded · ${data.health.checks.knowledgeNetwork.connectorsEnabled} enabled · ${data.health.checks.knowledgeNetwork.connectorsAuthRequired} auth-req · ${data.health.checks.knowledgeNetwork.documentsIndexed} docs`,
                },
                {
                  name: 'Central Zapp Algorithm',
                  ok: data.health.checks.centralAlgorithm.ok,
                  detail: `${data.health.checks.centralAlgorithm.algorithmId} · ${data.health.checks.centralAlgorithm.profilesCount} profiles`,
                },
                {
                  name: 'AI Providers',
                  ok: data.health.checks.aiProviders.ok,
                  detail: `${data.health.checks.aiProviders.healthyCount}/${data.health.checks.aiProviders.configuredCount} configured ready`,
                },
                {
                  name: 'Persistent Storage',
                  ok: data.health.checks.storage.ok,
                  detail: `${data.health.checks.storage.dataDirWritable ? 'Writable' : 'Read-only'} · ${data.health.checks.storage.backupsCount} backup(s)`,
                },
                {
                  name: 'Runtime Memory',
                  ok: data.health.checks.runtime.ok,
                  detail: `Heap ${data.health.checks.runtime.memoryHeapUsedMb} MB · RSS ${data.health.checks.runtime.memoryRssMb} MB`,
                },
              ].map((check) => (
                <div key={check.name} className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] p-3 flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold">{check.name}</div>
                    <div className="text-[10px] text-[var(--zapp-text-secondary)] truncate">{check.detail}</div>
                  </div>
                  {check.ok ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                  ) : (
                    <XCircle className="h-4 w-4 text-red-400 shrink-0" />
                  )}
                </div>
              ))}
            </div>
          </section>

          {/* Environment Readiness (Names Only) & Dependencies */}
          <div className="grid lg:grid-cols-2 gap-4">
            <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-2.5">
              <h3 className="text-sm font-semibold flex items-center gap-2">
                <KeyRound className="h-4 w-4 text-amber-400" />
                Environment Configuration (Names Only)
              </h3>
              <div className="text-[11px] text-[var(--zapp-text-secondary)]">
                Mode: <strong>{data.environmentValidation.mode}</strong> · Missing required (prod):{' '}
                <strong>{data.environmentValidation.requiredMissing.length}</strong> · Optional unset:{' '}
                <strong>{data.environmentValidation.optionalMissing.length}</strong>
              </div>
              <div className="space-y-1 max-h-56 overflow-y-auto pr-1">
                {data.environmentValidation.items.map((item) => (
                  <div key={item.name} className="flex items-center justify-between gap-2 rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-2.5 py-1.5">
                    <div className="min-w-0">
                      <span className="font-mono text-[11px]">{item.name}</span>
                      {item.requiredInProduction && (
                        <span className="ml-1.5 text-[9px] uppercase text-amber-400">required</span>
                      )}
                      <div className="text-[10px] text-[var(--zapp-text-secondary)] truncate">{item.note}</div>
                    </div>
                    <span className={`text-[10px] font-medium shrink-0 ${item.configured ? 'text-emerald-400' : item.requiredInProduction ? 'text-red-400' : 'text-[var(--zapp-text-secondary)]'}`}>
                      {item.configured ? 'Configured' : 'Unset'}
                    </span>
                  </div>
                ))}
              </div>
            </section>

            <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-2.5">
              <h3 className="text-sm font-semibold flex items-center gap-2">
                <Cpu className="h-4 w-4 text-amber-400" />
                Installed Dependencies & Python Scientific Runtime
              </h3>
              <div className="text-[11px] text-[var(--zapp-text-secondary)]">
                Python: <strong>{data.dependencies.pythonVersion}</strong> ({data.dependencies.pythonVenvPresent ? '.venv active' : 'system python'})
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {data.dependencies.scientificTools.map((t) => (
                  <div key={t.id} className="flex items-center justify-between rounded border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-2.5 py-1.5 text-[10px]">
                    <span className="font-medium">{t.displayName}</span>
                    <span className={t.installed ? 'text-emerald-400' : 'text-amber-400'}>
                      {t.installed ? `v${t.version}` : 'Missing'}
                    </span>
                  </div>
                ))}
              </div>
              <div className="pt-2 border-t border-[var(--zapp-border)] flex flex-wrap gap-1.5">
                {Object.entries(data.dependencies.nodeCoreVersions).map(([pkg, ver]) => (
                  <span key={pkg} className="rounded border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-2 py-0.5 font-mono text-[10px] text-[var(--zapp-text-secondary)]">
                    {pkg}@{ver}
                  </span>
                ))}
              </div>
            </section>
          </div>

          {/* Deployment & Rollback History */}
          <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
            <h3 className="text-sm font-semibold flex items-center gap-2">
              <History className="h-4 w-4 text-amber-400" />
              Deployment & Rollback History ({data.history.length})
            </h3>
            {data.history.length === 0 ? (
              <p className="text-[var(--zapp-text-secondary)]">
                No automated AWS deployments recorded yet. Configure GitHub Secrets and push approved changes to <code>main</code> after staging verification.
              </p>
            ) : (
              <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                {data.history.map((rec) => (
                  <div key={rec.id} className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] p-3 space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono font-semibold inline-flex items-center gap-1.5">
                        {rec.action === 'rollback' && <RotateCcw className="h-3.5 w-3.5 text-amber-400" />}
                        {rec.commitSha.slice(0, 12)} · v{rec.versionTag} ({rec.environment})
                      </span>
                      <span className={`uppercase font-mono text-[10px] px-2 py-0.5 rounded ${rec.status === 'healthy' ? 'bg-emerald-500/15 text-emerald-400' : rec.status === 'failed' ? 'bg-red-500/15 text-red-400' : 'bg-amber-500/15 text-amber-400'}`}>
                        {rec.action} · {rec.status}
                      </span>
                    </div>
                    <div className="text-[10px] text-[var(--zapp-text-secondary)]">
                      {new Date(rec.deployedAt).toLocaleString()} · by {rec.deployedBy} · build: {rec.buildStatus}
                      {rec.previousCommitSha ? ` · prev: ${rec.previousCommitSha.slice(0, 12)}` : ''}
                    </div>
                    {(rec.testSummary || rec.securitySummary || rec.notes) && (
                      <div className="text-[10px] text-[var(--zapp-text-secondary)]">
                        {rec.testSummary && <span>Tests: {rec.testSummary} · </span>}
                        {rec.securitySummary && <span>Security: {rec.securitySummary} · </span>}
                        {rec.notes}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
