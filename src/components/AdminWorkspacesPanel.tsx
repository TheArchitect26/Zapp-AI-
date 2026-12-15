import { Briefcase, RefreshCw, ShieldAlert } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import type { AdminWorkspacesGovernanceOverview, WorkspaceFeatureStatusInfo } from '../types';

interface AdminWorkspacesPanelProps {
  onFlashStatus: (msg: string) => void;
  onError: (msg: string) => void;
}

export function AdminWorkspacesPanel({ onFlashStatus, onError }: AdminWorkspacesPanelProps) {
  const [data, setData] = useState<AdminWorkspacesGovernanceOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [enabled, setEnabled] = useState(true);
  const [killSwitchActive, setKillSwitchActive] = useState(false);
  const [rolloutStage, setRolloutStage] = useState<WorkspaceFeatureStatusInfo['rolloutStage']>('ga');
  const [rolloutPct, setRolloutPct] = useState('100');
  const [maxPerUser, setMaxPerUser] = useState('25');
  const [maxBudgetUsd, setMaxBudgetUsd] = useState('50');

  const [suspendReasons, setSuspendReasons] = useState<Record<string, string>>({});
  const [busyWorkspaceId, setBusyWorkspaceId] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.adminGetWorkspacesOverview();
      setData(res);
      setEnabled(res.config.enabled);
      setKillSwitchActive(res.config.killSwitchActive);
      setRolloutStage(res.config.rolloutStage);
      setRolloutPct(String(res.config.rolloutPct));
      setMaxPerUser(String(res.config.maxWorkspacesPerUser));
      setMaxBudgetUsd(String(res.config.maxBudgetUsd));
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to load workspace governance overview.');
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const handleSavePolicy = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const updated = await api.adminUpdateWorkspacesSettings({
        enabled,
        killSwitchActive,
        rolloutStage,
        rolloutPct: Math.min(100, Math.max(0, Number(rolloutPct) || 0)),
        maxWorkspacesPerUser: Math.max(1, Number(maxPerUser) || 25),
        maxBudgetUsd: Math.max(1, Number(maxBudgetUsd) || 50),
      });
      setData(updated);
      onFlashStatus('Workspaces rollout policy and limits updated.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to save workspace rollout settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleSuspension = async (wsId: string, currentlySuspended: boolean) => {
    setBusyWorkspaceId(wsId);
    try {
      if (currentlySuspended) {
        await api.adminUnsuspendWorkspace(wsId);
        onFlashStatus('Workspace unsuspended.');
      } else {
        const reason = suspendReasons[wsId]?.trim() || 'Suspended by administrator policy.';
        await api.adminSuspendWorkspace(wsId, reason);
        onFlashStatus('Workspace suspended.');
      }
      await loadOverview();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to change workspace suspension state.');
    } finally {
      setBusyWorkspaceId(null);
    }
  };

  if (loading || !data) {
    return (
      <div className="h-48 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] animate-pulse" />
    );
  }

  return (
    <div className="space-y-6">
      {/* KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
        {[
          { label: 'Workspaces Total', value: data.summary.totalWorkspaces },
          { label: 'Active', value: data.summary.activeWorkspaces },
          { label: 'Suspended', value: data.summary.suspendedWorkspaces },
          { label: 'Total Spent (USD)', value: `$${Number(data.summary.totalSpentUsd || 0).toFixed(4)}` },
          { label: 'Active Queue', value: data.queueHealth.activeQueue },
          { label: 'Awaiting Approval', value: data.queueHealth.awaitingApproval },
        ].map((kpi) => (
          <div
            key={kpi.label}
            className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-4"
          >
            <p className="text-xs text-zinc-500 dark:text-zinc-400">{kpi.label}</p>
            <p className="mt-1 font-mono tabular-nums text-lg font-semibold text-zinc-900 dark:text-zinc-100">
              {kpi.value}
            </p>
          </div>
        ))}
      </div>

      {/* Progressive Rollout & Kill Switch Controls */}
      <form
        onSubmit={handleSavePolicy}
        className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
              <Briefcase className="h-4 w-4 text-blue-500" />
              <span>Workspaces Feature Rollout &amp; Platform Governance</span>
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
              Control progressive rollout stage, kill switch, per-user quotas, and maximum workspace spend limits.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadOverview()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 px-3 py-1.5 text-xs hover:bg-zinc-100 dark:hover:bg-zinc-800"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Reload
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div>
            <label className="block text-zinc-500 mb-1">Rollout Stage</label>
            <select
              value={rolloutStage}
              onChange={(e) => setRolloutStage(e.target.value as WorkspaceFeatureStatusInfo['rolloutStage'])}
              className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-2"
            >
              <option value="internal">Internal (Admins Only)</option>
              <option value="testing">Testing</option>
              <option value="invite_beta">Invite Beta Users</option>
              <option value="percentage">Percentage Rollout</option>
              <option value="ga">General Availability (GA)</option>
            </select>
          </div>

          <div>
            <label className="block text-zinc-500 mb-1">Percentage Rollout (%)</label>
            <input
              type="number"
              min={0}
              max={100}
              value={rolloutPct}
              onChange={(e) => setRolloutPct(e.target.value)}
              className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-2 font-mono tabular-nums"
            />
          </div>

          <div>
            <label className="block text-zinc-500 mb-1">Max Workspaces / User</label>
            <input
              type="number"
              min={1}
              value={maxPerUser}
              onChange={(e) => setMaxPerUser(e.target.value)}
              className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-2 font-mono tabular-nums"
            />
          </div>

          <div>
            <label className="block text-zinc-500 mb-1">Max Budget Cap ($ USD)</label>
            <input
              type="number"
              step="1"
              min={1}
              value={maxBudgetUsd}
              onChange={(e) => setMaxBudgetUsd(e.target.value)}
              className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-2 font-mono tabular-nums"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-5 text-xs">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="h-4 w-4 rounded border-zinc-300 text-blue-600"
              />
              <span>Enable Master Workspaces</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer text-rose-600 dark:text-rose-400 font-medium">
              <input
                type="checkbox"
                checked={killSwitchActive}
                onChange={(e) => setKillSwitchActive(e.target.checked)}
                className="h-4 w-4 rounded border-zinc-300 text-rose-600"
              />
              <span>Emergency Kill Switch Active</span>
            </label>
          </div>
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 px-4 py-2 text-xs font-medium text-white"
          >
            {saving ? 'Saving...' : 'Save Workspaces Policy'}
          </button>
        </div>
      </form>

      {/* Privacy-Preserving Workspace Directory */}
      <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] overflow-hidden">
        <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Tenant Workspace Governance Directory ({data.directory.length})
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
              Privacy-preserving metadata view only — private objectives, files, and knowledge entries are never exposed.
            </p>
          </div>
          <span className="font-mono text-[11px] text-zinc-500">
            Completed: {data.queueHealth.completedTasks} · Failed: {data.queueHealth.failedTasks}
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
              <tr>
                <th className="px-4 py-3 font-medium">Owner / Workspace ID</th>
                <th className="px-4 py-3 font-medium">Type</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium text-right">Spent / Cap</th>
                <th className="px-4 py-3 font-medium text-right">Tasks</th>
                <th className="px-4 py-3 font-medium text-right">Governance Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
              {data.directory.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-zinc-500">
                    No workspaces provisioned yet.
                  </td>
                </tr>
              ) : (
                data.directory.map((ws) => {
                  const suspended = ws.status === 'suspended';
                  return (
                    <tr key={ws.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-900/50">
                      <td className="px-4 py-3">
                        <p className="font-medium text-zinc-900 dark:text-zinc-100">{ws.ownerEmail}</p>
                        <p className="font-mono text-[11px] text-zinc-500">{ws.id}</p>
                      </td>
                      <td className="px-4 py-3 font-mono text-zinc-600 dark:text-zinc-400">{ws.workspaceType}</td>
                      <td className="px-4 py-3">
                        <span
                          className={`font-mono font-medium ${
                            suspended
                              ? 'text-rose-600 dark:text-rose-400'
                              : ws.status === 'archived'
                              ? 'text-zinc-500'
                              : 'text-emerald-600 dark:text-emerald-400'
                          }`}
                        >
                          {ws.status.toUpperCase()}
                        </span>
                        {ws.suspendedReason && (
                          <p className="text-[11px] text-rose-500 max-w-xs truncate">{ws.suspendedReason}</p>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        ${ws.spentUsd.toFixed(4)} / ${ws.budgetLimitUsd.toFixed(2)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{ws.tasksCount}</td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-2 justify-end">
                          {!suspended && (
                            <input
                              type="text"
                              value={suspendReasons[ws.id] || ''}
                              onChange={(e) =>
                                setSuspendReasons((prev) => ({ ...prev, [ws.id]: e.target.value }))
                              }
                              placeholder="Reason..."
                              className="w-32 rounded border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2 py-1 text-[11px]"
                            />
                          )}
                          <button
                            type="button"
                            disabled={busyWorkspaceId === ws.id}
                            onClick={() => void handleToggleSuspension(ws.id, suspended)}
                            className={`rounded-md border px-2.5 py-1 text-xs font-medium ${
                              suspended
                                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                                : 'border-rose-500/40 bg-rose-500/10 text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {suspended ? 'Unsuspend' : 'Suspend'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Recent Failed Task Executions Metadata */}
      <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 flex items-center gap-2">
          <ShieldAlert className="h-4 w-4 text-amber-500" />
          <h2 className="font-display text-sm font-semibold">
            Recent Failed Task Executions ({data.recentFailedExecutions.length})
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">Task ID</th>
                <th className="px-4 py-2.5 font-medium">Attempt / Model</th>
                <th className="px-4 py-2.5 font-medium">Error Message</th>
                <th className="px-4 py-2.5 font-medium text-right">Duration</th>
                <th className="px-4 py-2.5 font-medium">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
              {data.recentFailedExecutions.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-4 text-zinc-500">
                    No failed task executions recorded.
                  </td>
                </tr>
              ) : (
                data.recentFailedExecutions.map((ex) => (
                  <tr key={ex.id}>
                    <td className="px-4 py-2.5 font-mono text-zinc-700 dark:text-zinc-300">{ex.task_id}</td>
                    <td className="px-4 py-2.5 font-mono text-zinc-500">
                      #{ex.attempt_number} · {ex.provider_id || 'orchestrator'}/{ex.model_id || 'auto'}
                    </td>
                    <td className="px-4 py-2.5 text-rose-500 max-w-md truncate">{ex.error_message || '-'}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{ex.duration_ms} ms</td>
                    <td className="px-4 py-2.5 font-mono text-zinc-500">
                      {new Date(ex.started_at).toLocaleString()}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
