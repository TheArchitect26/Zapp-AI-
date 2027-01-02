import { Coins, KeyRound, Menu, RefreshCw, Search, Shield, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { AdminBillingPanel, type AdminBillingData } from './AdminBillingPanel';
import { AdminSimulatorPanel } from './AdminSimulatorPanel';
import { AdminToolsMcpPanel } from './AdminToolsMcpPanel';
import { AdminWorkspacesPanel } from './AdminWorkspacesPanel';

interface AdminViewProps {
  onOpenMobileMenu: () => void;
  onRefreshModels: () => Promise<void>;
  onRefreshUser?: () => Promise<void>;
}

interface AdminOverviewData {
  metrics: {
    usersCount: number;
    activeConversations: number;
    total_requests: number;
    total_tokens: number;
    total_cost_usd: number;
    avg_latency_ms: number;
  };
  providers: Array<{
    id: string;
    display_name: string;
    env_var_name: string;
    base_url: string;
    is_enabled: number;
    priority: number;
    available_models: string[];
    configured: boolean;
    status?: 'ready' | 'unconfigured' | 'disabled';
    requiredEnvVars?: string[];
    missingEnvVars?: string[];
    openRouterBridgeAvailable?: boolean;
  }>;
  providerHealth?: Array<{
    provider_id: string;
    display_name: string;
    configured: boolean;
    enabled: boolean;
    state: 'closed' | 'open' | 'half_open';
    consecutive_failures: number;
    total_requests: number;
    total_failures: number;
    avg_latency_ms: number;
    last_success_at: string | null;
    last_failure_at: string | null;
    last_error: string | null;
  }>;
  capabilities?: Array<{
    id: string;
    provider_id: string;
    model_id: string;
    display_name: string;
    capabilities: string[];
    context_window: number;
    supports_vision: number;
    supports_documents: number;
    supports_streaming: number;
    supports_search: number;
    coding_score: number;
    reasoning_score: number;
    speed_tier: 'fast' | 'balanced' | 'deliberate';
    cost_tier: 'economy' | 'standard' | 'premium';
    input_cost_per_1m_usd: number;
    output_cost_per_1m_usd: number;
    is_enabled: number;
    available: boolean;
  }>;
  routing: Array<{
    preset_id: string;
    display_name: string;
    description: string;
    primary_provider_id: string;
    primary_model: string;
    fallback_provider_id: string | null;
    fallback_model: string | null;
    thinking_level: string;
    enable_search: number;
  }>;
  routingEvents?: Array<{
    id: string;
    email: string | null;
    preset_id: string;
    task_type: string;
    complexity: string;
    selected_provider_id: string;
    selected_model_id: string;
    was_fallback: number;
    fallback_from_provider: string | null;
    estimated_cost_usd: number;
    actual_cost_usd: number;
    latency_ms: number;
    status: string;
    reason_summary: string;
    created_at: string;
  }>;
  routingSummary?: Array<{
    provider_id: string;
    model_id: string;
    requests: number;
    fallbacks: number;
    errors: number;
    total_cost_usd: number;
    avg_latency_ms: number;
  }>;
  settings: Record<string, string>;
  recentUsage: Array<{
    id: string;
    email: string | null;
    provider_id: string;
    model_id: string;
    preset_id: string;
    prompt_tokens: number;
    completion_tokens: number;
    estimated_cost_usd: number;
    latency_ms: number;
    status: string;
    created_at: string;
  }>;
  errorLogs: Array<{
    id: string;
    email: string | null;
    source: string;
    provider_id: string | null;
    error_code: string | null;
    message: string;
    created_at: string;
  }>;
  emailDelivery?: {
    configured: boolean;
    provider: 'resend' | 'postmark' | 'smtp' | 'none';
  };
}

interface AdminUserRow {
  id: string;
  email: string;
  full_name: string;
  role: 'user' | 'admin';
  plan_tier: 'free' | 'starter' | 'plus' | 'pro';
  status: 'active' | 'suspended';
  subscription_status?: string;
  monthly_credits_allocated?: number;
  monthly_credits_remaining?: number;
  monthly_credits_used?: number;
  topup_credits_remaining?: number;
  created_at: string;
  last_login_at: string | null;
}

type AdminTab = 'routing' | 'tools' | 'workspaces' | 'billing' | 'simulator' | 'users' | 'telemetry' | 'controls';

export function AdminView({ onOpenMobileMenu, onRefreshModels, onRefreshUser }: AdminViewProps) {
  const [tab, setTab] = useState<AdminTab>('routing');
  const [overview, setOverview] = useState<AdminOverviewData | null>(null);
  const [billing, setBilling] = useState<AdminBillingData | null>(null);
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [userSearch, setUserSearch] = useState('');
  const [creditTargetUser, setCreditTargetUser] = useState<AdminUserRow | null>(null);
  const [allocAmount, setAllocAmount] = useState('500');
  const [allocBucket, setAllocBucket] = useState<'topup' | 'monthly'>('topup');
  const [allocType, setAllocType] = useState<'promo_credit' | 'admin_adjustment' | 'refund'>('admin_adjustment');
  const [allocReason, setAllocReason] = useState('Administrator credit allocation');
  const [allocSaving, setAllocSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [issuedCode, setIssuedCode] = useState<{ email: string; code: string } | null>(null);
  const [probingAll, setProbingAll] = useState(false);
  const [liveProbeMap, setLiveProbeMap] = useState<
    Record<string, { reachable: boolean; latencyMs?: number; detail?: string }>
  >({});

  const [settingsForm, setSettingsForm] = useState<Record<string, string>>({});

  const loadData = async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const [ovRes, usersRes, billingRes] = await Promise.all([
        api.adminOverview(),
        api.adminUsers(),
        api.adminBillingOverview(),
      ]);
      const ov = ovRes as unknown as AdminOverviewData;
      setOverview(ov);
      setSettingsForm(ov.settings || {});
      setUsers(usersRes.users as unknown as AdminUserRow[]);
      setBilling(billingRes as unknown as AdminBillingData);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load administrator workspace.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const flashStatus = (msg: string) => {
    setStatusMsg(msg);
    setTimeout(() => setStatusMsg(''), 2500);
  };

  const handleToggleProvider = async (id: string, currentlyEnabled: number) => {
    try {
      await api.adminUpdateProvider(id, { is_enabled: !Boolean(currentlyEnabled) });
      await loadData();
      await onRefreshModels();
      flashStatus('Provider status updated.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update provider.');
    }
  };

  const handleTestProvider = async (providerId: string) => {
    try {
      const res = await api.adminTestProvider(providerId);
      setLiveProbeMap((prev) => ({
        ...prev,
        [providerId]: {
          reachable: Boolean(res.ok),
          latencyMs: res.latencyMs,
          detail: res.error || (res.ok ? 'Reachable' : 'Failed'),
        },
      }));
      flashStatus(`Provider ${providerId} test ${res.ok ? 'passed' : 'failed'} (${res.latencyMs}ms)${res.error ? `: ${res.error}` : ''}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Provider test failed.');
    }
  };

  const handleProbeAllProviders = async () => {
    setProbingAll(true);
    setErrorMsg('');
    try {
      const res = await api.adminHealthProbe();
      const nextMap: Record<string, { reachable: boolean; latencyMs?: number; detail?: string }> = {};
      for (const p of res.liveProbes || []) {
        nextMap[p.providerId] = {
          reachable: p.reachable,
          latencyMs: p.latencyMs,
          detail: p.detail,
        };
      }
      setLiveProbeMap(nextMap);
      const reachableCount = (res.liveProbes || []).filter((p) => p.reachable).length;
      const configuredCount = (res.liveProbes || []).filter((p) => p.configured).length;
      flashStatus(`Live probe completed: ${reachableCount}/${configuredCount} configured providers reachable.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Live provider probe failed.');
    } finally {
      setProbingAll(false);
    }
  };

  const handleUpdateRouting = async (
    presetId: string,
    updates: {
      primary_provider_id?: string;
      primary_model?: string;
      fallback_provider_id?: string | null;
      fallback_model?: string | null;
      thinking_level?: string;
      enable_search?: boolean;
    }
  ) => {
    try {
      await api.adminUpdateRouting(presetId, updates);
      await loadData();
      await onRefreshModels();
      flashStatus(`Routing updated for ${presetId}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update routing.');
    }
  };

  const handleUpdateUser = async (id: string, updates: { role?: string; plan_tier?: string; status?: string }) => {
    try {
      await api.adminUpdateUser(id, updates);
      await loadData();
      flashStatus('User account updated.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update user.');
    }
  };

  const handleIssueReset = async (id: string) => {
    try {
      const res = await api.adminIssueResetCode(id);
      setIssuedCode({ email: res.email, code: res.resetCode });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to generate reset code.');
    }
  };

  const openAllocateCredits = (target: AdminUserRow) => {
    setErrorMsg('');
    setCreditTargetUser(target);
    setAllocAmount('500');
    setAllocBucket('topup');
    setAllocType('admin_adjustment');
    setAllocReason('Administrator credit allocation');
  };

  const handleAllocateCredits = async (e: FormEvent) => {
    e.preventDefault();
    if (!creditTargetUser) return;
    const numericAmount = Math.round(Number(allocAmount));
    const trimmedReason = allocReason.trim();
    if (!Number.isFinite(numericAmount) || numericAmount === 0) {
      setErrorMsg('Enter a valid non-zero credit amount (positive to add, negative to deduct).');
      return;
    }
    if (trimmedReason.length < 3) {
      setErrorMsg('Enter a brief reason (at least 3 characters) for the credit ledger.');
      return;
    }
    setAllocSaving(true);
    setErrorMsg('');
    try {
      const res = await api.adminAdjustCredits({
        userId: creditTargetUser.id,
        transactionType: allocType,
        bucket: allocBucket,
        amount: numericAmount,
        reason: trimmedReason,
      });
      const email = creditTargetUser.email;
      setCreditTargetUser(null);
      await loadData();
      if (onRefreshUser) {
        await onRefreshUser();
      }
      const actionVerb = numericAmount > 0 ? `Allocated +${numericAmount.toLocaleString()}` : `Adjusted ${numericAmount.toLocaleString()}`;
      flashStatus(`${actionVerb} credits for ${email} (new balance: ${res.summary.totalRemaining.toLocaleString()}).`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to allocate credits.');
    } finally {
      setAllocSaving(false);
    }
  };

  const handleToggleCapability = async (id: string, currentlyEnabled: number) => {
    try {
      await api.adminUpdateCapability(id, { is_enabled: !Boolean(currentlyEnabled) });
      await loadData();
      await onRefreshModels();
      flashStatus('Model capability status updated.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update capability.');
    }
  };

  const handleResetCircuit = async (providerId: string) => {
    try {
      await api.adminResetProviderHealth(providerId);
      await loadData();
      flashStatus(`Circuit breaker reset for ${providerId}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to reset provider health.');
    }
  };

  const handleSaveSettings = async () => {
    try {
      await api.adminUpdateSettings(settingsForm);
      await loadData();
      await onRefreshModels();
      flashStatus('System limits & feature flags saved.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save settings.');
    }
  };

  return (
    <div className="flex h-full flex-1 flex-col min-w-0 bg-zinc-50 dark:bg-[#09090B]">
      <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-[#09090B] px-4 sm:px-6">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            aria-label="Open navigation menu"
            className="lg:hidden inline-flex h-11 w-11 items-center justify-center rounded-lg text-zinc-600 dark:text-zinc-300"
          >
            <Menu className="h-5 w-5" />
          </button>
          <Shield className="h-4 w-4 text-blue-500" />
          <h1 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
            Admin Workspace
          </h1>
        </div>

        <button
          type="button"
          onClick={() => void loadData()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>Refresh</span>
        </button>
      </header>

      <div className="flex-1 overflow-y-auto p-4 sm:p-6">
        <div className="mx-auto max-w-6xl space-y-6">
          {errorMsg && (
            <div className="rounded-lg border border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-2.5 text-sm text-red-700 dark:text-red-300">
              {errorMsg}
            </div>
          )}

          {statusMsg && (
            <div className="rounded-lg border border-emerald-300 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 px-4 py-2.5 text-sm text-emerald-700 dark:text-emerald-300">
              {statusMsg}
            </div>
          )}

          {issuedCode && (
            <div className="rounded-lg border border-blue-300 dark:border-blue-900/60 bg-blue-50 dark:bg-blue-950/30 px-4 py-3 text-xs text-blue-900 dark:text-blue-200">
              One-time password reset code for <strong>{issuedCode.email}</strong>:{' '}
              <span className="font-mono font-semibold">{issuedCode.code}</span> (valid for 30 minutes).
            </div>
          )}

          {/* KPI Strip */}
          {overview && (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              {[
                { label: 'Users', value: overview.metrics.usersCount },
                { label: 'Conversations', value: overview.metrics.activeConversations },
                { label: 'AI Requests', value: overview.metrics.total_requests },
                { label: 'Total Tokens', value: overview.metrics.total_tokens.toLocaleString() },
                { label: 'Est. Cost (USD)', value: `$${Number(overview.metrics.total_cost_usd || 0).toFixed(4)}` },
                { label: 'Avg Latency', value: `${Math.round(overview.metrics.avg_latency_ms || 0)} ms` },
              ].map((stat) => (
                <div
                  key={stat.label}
                  className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-4"
                >
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">{stat.label}</p>
                  <p className="mt-1 font-mono tabular-nums text-lg font-semibold text-zinc-900 dark:text-zinc-100">
                    {stat.value}
                  </p>
                </div>
              ))}
            </div>
          )}

          {/* Tabs */}
          <div className="flex items-center gap-1 rounded-lg bg-zinc-200/70 dark:bg-zinc-900 p-1 w-full sm:w-fit max-w-full overflow-x-auto">
            {[
              { id: 'routing', label: 'Providers & Routing' },
              { id: 'tools', label: 'Tools & MCP' },
              { id: 'workspaces', label: 'Workspaces' },
              { id: 'billing', label: 'Billing & Revenue' },
              { id: 'simulator', label: 'Profitability Simulator' },
              { id: 'users', label: 'Users' },
              { id: 'telemetry', label: 'Usage & Error Logs' },
              { id: 'controls', label: 'Limits & Features' },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id as AdminTab)}
                className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  tab === t.id
                    ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {loading || !overview ? (
            <div className="h-48 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] animate-pulse" />
          ) : (
            <>
              {tab === 'tools' && (
                <AdminToolsMcpPanel
                  onFlashStatus={flashStatus}
                  onError={setErrorMsg}
                />
              )}

              {tab === 'workspaces' && (
                <AdminWorkspacesPanel
                  onFlashStatus={flashStatus}
                  onError={setErrorMsg}
                />
              )}

              {tab === 'billing' && billing && (
                <AdminBillingPanel
                  billing={billing}
                  users={users}
                  onRefresh={loadData}
                  onFlashStatus={flashStatus}
                  onError={setErrorMsg}
                />
              )}

              {tab === 'simulator' && billing && (
                <AdminSimulatorPanel
                  plans={billing.plans}
                  defaults={{
                    hostingZar: billing.billingConfig.monthlyHostingCostZar,
                    opsZar: billing.billingConfig.monthlyOpsCostZar,
                    feePercent: billing.billingConfig.paymentFeePercent,
                    feeFixedZar: billing.billingConfig.paymentFeeFixedZar,
                    usdToZarRate: billing.billingConfig.usdToZarRate,
                    usdPerCredit: billing.billingConfig.usdPerCredit,
                    creditMarkupMultiplier: billing.billingConfig.creditMarkupMultiplier,
                  }}
                />
              )}
              {tab === 'routing' && (
                <div className="space-y-6">
                  {/* Provider Status Table */}
                  <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] overflow-hidden">
                    <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                          AI Provider Infrastructure
                        </h2>
                        <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 font-mono tabular-nums">
                          {overview.providers.filter((p) => p.configured && p.is_enabled).length} Ready ·{' '}
                          {overview.providers.filter((p) => !p.configured).length} Unconfigured server env keys · Secrets stay server-side
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={probingAll}
                        onClick={() => void handleProbeAllProviders()}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-800 dark:text-zinc-200 hover:border-blue-500/60 hover:text-blue-600 dark:hover:text-blue-400 disabled:opacity-50 transition-colors"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${probingAll ? 'animate-spin' : ''}`} />
                        <span>{probingAll ? 'Probing...' : 'Probe All Configured'}</span>
                      </button>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
                          <tr>
                            <th className="px-4 py-3 font-medium">Provider</th>
                            <th className="px-4 py-3 font-medium">Required Server Env</th>
                            <th className="px-4 py-3 font-medium">Key & Reachability</th>
                            <th className="px-4 py-3 font-medium">Models</th>
                            <th className="px-4 py-3 font-medium text-right">Enabled</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                          {overview.providers.map((p) => {
                            const probe = liveProbeMap[p.id];
                            const envLabel = p.requiredEnvVars?.length ? p.requiredEnvVars.join(' + ') : p.env_var_name;
                            const missingLabel = p.missingEnvVars?.length ? p.missingEnvVars.join(', ') : p.env_var_name;
                            return (
                              <tr key={p.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-900/50">
                                <td className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">
                                  <div>{p.display_name}</div>
                                  {!p.configured && p.openRouterBridgeAvailable && (
                                    <div className="text-[11px] font-normal text-blue-600 dark:text-blue-400">
                                      Fallback models available via OpenRouter
                                    </div>
                                  )}
                                </td>
                                <td className="px-4 py-3 font-mono text-zinc-600 dark:text-zinc-400">
                                  {envLabel}
                                </td>
                                <td className="px-4 py-3">
                                  <div
                                    className={
                                      p.configured
                                        ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                                        : 'text-amber-600 dark:text-amber-400'
                                    }
                                  >
                                    {p.configured ? 'Configured' : `Missing: ${missingLabel}`}
                                  </div>
                                  {probe && (
                                    <div
                                      className={`text-[11px] font-mono tabular-nums mt-0.5 ${
                                        probe.reachable ? 'text-emerald-500' : 'text-zinc-500 dark:text-zinc-400'
                                      }`}
                                    >
                                      {probe.reachable ? `Reachable (${probe.latencyMs ?? 0}ms)` : probe.detail || 'Unreachable'}
                                    </div>
                                  )}
                                </td>
                                <td className="px-4 py-3 font-mono text-zinc-600 dark:text-zinc-400">
                                  {p.available_models.join(', ')}
                                </td>
                                <td className="px-4 py-3 text-right">
                                  <div className="inline-flex items-center gap-2 justify-end">
                                    <button
                                      type="button"
                                      onClick={() => void handleTestProvider(p.id)}
                                      className="rounded-md border border-zinc-300 dark:border-zinc-700 px-2.5 py-1 text-xs hover:bg-zinc-100 dark:hover:bg-zinc-800"
                                    >
                                      Test
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleToggleProvider(p.id, p.is_enabled)}
                                      className={`rounded-md px-2.5 py-1 text-xs font-medium border transition-colors ${
                                        p.is_enabled
                                          ? 'border-blue-500/40 bg-blue-500/10 text-blue-600 dark:text-blue-400'
                                          : 'border-zinc-300 dark:border-zinc-700 text-zinc-500'
                                      }`}
                                    >
                                      {p.is_enabled ? 'Enabled' : 'Disabled'}
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Preset Routing Config */}
                  <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-4">
                    <div>
                      <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                        Zapp Model Preset Routing
                      </h2>
                      <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                        Map user-facing Zapp presets to primary and fallback providers.
                      </p>
                    </div>

                    <div className="space-y-4">
                      {overview.routing.map((route) => {
                        const primaryProv = overview.providers.find((p) => p.id === route.primary_provider_id);
                        return (
                          <div
                            key={route.preset_id}
                            className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-4 grid grid-cols-1 md:grid-cols-4 gap-3 items-end"
                          >
                            <div>
                              <p className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                                {route.display_name}
                              </p>
                              <p className="text-xs text-zinc-500 dark:text-zinc-400">{route.description}</p>
                            </div>

                            <div>
                              <label className="block text-[11px] text-zinc-500 mb-1">Primary Provider</label>
                              <select
                                value={route.primary_provider_id}
                                onChange={(e) => {
                                  const nextProv = overview.providers.find((p) => p.id === e.target.value);
                                  void handleUpdateRouting(route.preset_id, {
                                    primary_provider_id: e.target.value,
                                    primary_model: nextProv?.available_models[0] || route.primary_model,
                                  });
                                }}
                                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-1.5 text-xs"
                              >
                                {overview.providers.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.display_name} {!p.configured ? '(No Key)' : ''}
                                  </option>
                                ))}
                              </select>
                            </div>

                            <div>
                              <label className="block text-[11px] text-zinc-500 mb-1">Primary Model</label>
                              <select
                                value={route.primary_model}
                                onChange={(e) =>
                                  void handleUpdateRouting(route.preset_id, { primary_model: e.target.value })
                                }
                                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-1.5 text-xs font-mono"
                              >
                                {(primaryProv?.available_models || [route.primary_model]).map((m) => (
                                  <option key={m} value={m}>
                                    {m}
                                  </option>
                                ))}
                              </select>
                            </div>

                            <div>
                              <label className="block text-[11px] text-zinc-500 mb-1">Thinking / Search</label>
                              <div className="flex items-center gap-2">
                                <select
                                  value={route.thinking_level}
                                  onChange={(e) =>
                                    void handleUpdateRouting(route.preset_id, { thinking_level: e.target.value })
                                  }
                                  className="flex-1 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2 py-1.5 text-xs"
                                >
                                  <option value="LOW">LOW</option>
                                  <option value="MEDIUM">MEDIUM</option>
                                  <option value="HIGH">HIGH</option>
                                </select>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleUpdateRouting(route.preset_id, {
                                      enable_search: !Boolean(route.enable_search),
                                    })
                                  }
                                  className={`rounded-lg border px-2.5 py-1.5 text-xs ${
                                    route.enable_search
                                      ? 'border-blue-500 bg-blue-500/10 text-blue-600 dark:text-blue-400'
                                      : 'border-zinc-300 dark:border-zinc-700 text-zinc-500'
                                  }`}
                                >
                                  Search
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Provider Health & Circuit Breakers */}
                  {overview.providerHealth && (
                    <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] overflow-hidden">
                      <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800">
                        <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                          Provider Health & Circuit Breakers
                        </h2>
                        <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                          Live health monitoring, latency, and automatic circuit isolation for failing providers.
                        </p>
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
                            <tr>
                              <th className="px-4 py-3 font-medium">Provider</th>
                              <th className="px-4 py-3 font-medium">Circuit State</th>
                              <th className="px-4 py-3 font-medium text-right">Requests / Fails</th>
                              <th className="px-4 py-3 font-medium text-right">Avg Latency</th>
                              <th className="px-4 py-3 font-medium">Last Error</th>
                              <th className="px-4 py-3 font-medium text-right">Action</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                            {overview.providerHealth.map((h) => (
                              <tr key={h.provider_id} className="hover:bg-zinc-50 dark:hover:bg-zinc-900/50">
                                <td className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">
                                  {h.display_name}
                                </td>
                                <td className="px-4 py-3">
                                  <span
                                    className={`font-mono font-medium ${
                                      h.state === 'closed'
                                        ? 'text-emerald-600 dark:text-emerald-400'
                                        : h.state === 'half_open'
                                        ? 'text-amber-600 dark:text-amber-400'
                                        : 'text-red-600 dark:text-red-400'
                                    }`}
                                  >
                                    {h.state.toUpperCase()}
                                  </span>
                                </td>
                                <td className="px-4 py-3 text-right font-mono tabular-nums">
                                  {h.total_requests} / {h.total_failures}
                                </td>
                                <td className="px-4 py-3 text-right font-mono tabular-nums">
                                  {h.avg_latency_ms} ms
                                </td>
                                <td className="px-4 py-3 text-zinc-500 max-w-xs truncate">
                                  {h.last_error || 'Healthy'}
                                </td>
                                <td className="px-4 py-3 text-right">
                                  <button
                                    type="button"
                                    onClick={() => void handleResetCircuit(h.provider_id)}
                                    className="rounded border border-zinc-300 dark:border-zinc-700 px-2.5 py-1 text-xs hover:bg-zinc-100 dark:hover:bg-zinc-800"
                                  >
                                    Reset
                                  </button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {/* Model Capability Registry */}
                  {overview.capabilities && (
                    <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] overflow-hidden">
                      <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800">
                        <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                          Model Capability Registry
                        </h2>
                        <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                          Internal model capabilities, context windows, cost tiers, and availability used by automated routing.
                        </p>
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
                            <tr>
                              <th className="px-4 py-3 font-medium">Model</th>
                              <th className="px-4 py-3 font-medium">Modalities</th>
                              <th className="px-4 py-3 font-medium text-right">Context</th>
                              <th className="px-4 py-3 font-medium text-right">Code / Reason</th>
                              <th className="px-4 py-3 font-medium">Tier / Speed</th>
                              <th className="px-4 py-3 font-medium text-right">$/1M (In/Out)</th>
                              <th className="px-4 py-3 font-medium text-right">Status</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                            {overview.capabilities.map((cap) => (
                              <tr key={cap.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-900/50">
                                <td className="px-4 py-3">
                                  <p className="font-medium text-zinc-900 dark:text-zinc-100">{cap.display_name}</p>
                                  <p className="font-mono text-[11px] text-zinc-500">{cap.provider_id} · {cap.model_id}</p>
                                </td>
                                <td className="px-4 py-3 text-zinc-600 dark:text-zinc-400">
                                  {[
                                    cap.supports_vision ? 'Vision' : null,
                                    cap.supports_search ? 'Search' : null,
                                    cap.supports_documents ? 'Docs' : null,
                                  ]
                                    .filter(Boolean)
                                    .join(', ')}
                                </td>
                                <td className="px-4 py-3 text-right font-mono tabular-nums">
                                  {Math.round(cap.context_window / 1000)}k
                                </td>
                                <td className="px-4 py-3 text-right font-mono tabular-nums">
                                  {cap.coding_score} / {cap.reasoning_score}
                                </td>
                                <td className="px-4 py-3 capitalize">
                                  {cap.cost_tier} · {cap.speed_tier}
                                </td>
                                <td className="px-4 py-3 text-right font-mono tabular-nums">
                                  ${cap.input_cost_per_1m_usd} / ${cap.output_cost_per_1m_usd}
                                </td>
                                <td className="px-4 py-3 text-right">
                                  <button
                                    type="button"
                                    onClick={() => void handleToggleCapability(cap.id, cap.is_enabled)}
                                    className={`rounded-md px-2.5 py-1 text-xs font-medium border transition-colors ${
                                      cap.is_enabled
                                        ? cap.available
                                          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                                          : 'border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400'
                                        : 'border-zinc-300 dark:border-zinc-700 text-zinc-500'
                                    }`}
                                  >
                                    {cap.is_enabled ? (cap.available ? 'Active' : 'Needs Key') : 'Disabled'}
                                  </button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {tab === 'users' && (
                <div className="space-y-4">
                  {creditTargetUser && (
                    <form
                      onSubmit={handleAllocateCredits}
                      className="rounded-xl border border-blue-500/40 bg-white dark:bg-[#111114] p-5 space-y-4 shadow-sm"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
                            <Coins className="h-4 w-4 text-blue-500" />
                            <span>Allocate Credits to {creditTargetUser.full_name}</span>
                          </h3>
                          <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                            {creditTargetUser.email} · Current: {(creditTargetUser.monthly_credits_remaining ?? 0).toLocaleString()} monthly
                            {creditTargetUser.topup_credits_remaining ? ` + ${creditTargetUser.topup_credits_remaining.toLocaleString()} top-up` : ''}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setCreditTargetUser(null)}
                          aria-label="Close credit allocation form"
                          className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">Quick amounts:</span>
                        {[100, 250, 500, 1000, 5000].map((presetAmt) => (
                          <button
                            key={presetAmt}
                            type="button"
                            onClick={() => setAllocAmount(String(presetAmt))}
                            className={`rounded-lg border px-2.5 py-1 text-xs font-mono transition-colors ${
                              allocAmount === String(presetAmt)
                                ? 'border-blue-500 bg-blue-500/15 text-blue-600 dark:text-blue-400 font-medium'
                                : 'border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:border-blue-500/50'
                            }`}
                          >
                            +{presetAmt.toLocaleString()}
                          </button>
                        ))}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
                        <div>
                          <label className="block text-[11px] text-zinc-500 mb-1">Credit Amount (+ or -)</label>
                          <input
                            type="number"
                            required
                            value={allocAmount}
                            onChange={(e) => setAllocAmount(e.target.value)}
                            className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-2 font-mono tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-zinc-500 mb-1">Credit Bucket</label>
                          <select
                            value={allocBucket}
                            onChange={(e) => setAllocBucket(e.target.value as 'topup' | 'monthly')}
                            className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-2"
                          >
                            <option value="topup">Bonus / Top-Up (90d)</option>
                            <option value="monthly">Monthly Allowance</option>
                          </select>
                        </div>
                        <div>
                          <label className="block text-[11px] text-zinc-500 mb-1">Allocation Type</label>
                          <select
                            value={allocType}
                            onChange={(e) =>
                              setAllocType(e.target.value as 'promo_credit' | 'admin_adjustment' | 'refund')
                            }
                            className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-2"
                          >
                            <option value="admin_adjustment">Admin Allocation</option>
                            <option value="promo_credit">Promotional Credit</option>
                            <option value="refund">Credit Refund</option>
                          </select>
                        </div>
                        <div>
                          <label className="block text-[11px] text-zinc-500 mb-1">Audit Reason</label>
                          <input
                            type="text"
                            required
                            value={allocReason}
                            onChange={(e) => setAllocReason(e.target.value)}
                            placeholder="Reason for allocation"
                            className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-2"
                          />
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setCreditTargetUser(null)}
                          className="rounded-lg border border-zinc-300 dark:border-zinc-700 px-3.5 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={allocSaving}
                          className="rounded-lg bg-[#1F6FFF] hover:bg-blue-500 disabled:opacity-60 px-4 py-1.5 text-xs font-medium text-white transition-colors"
                        >
                          {allocSaving ? 'Allocating...' : 'Confirm Credit Allocation'}
                        </button>
                      </div>
                    </form>
                  )}

                  <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] overflow-hidden">
                    <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-3">
                      <p className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                        Registered Accounts ({users.length})
                      </p>
                      <div className="relative w-full sm:w-64">
                        <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-zinc-400" />
                        <input
                          type="text"
                          value={userSearch}
                          onChange={(e) => setUserSearch(e.target.value)}
                          placeholder="Filter by name or email..."
                          className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 pl-8 pr-3 py-1.5 text-xs"
                        />
                      </div>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
                          <tr>
                            <th className="px-4 py-3 font-medium">User</th>
                            <th className="px-4 py-3 font-medium">Role</th>
                            <th className="px-4 py-3 font-medium">Plan Tier</th>
                            <th className="px-4 py-3 font-medium text-right">Credits (Mo / Top-Up)</th>
                            <th className="px-4 py-3 font-medium">Status</th>
                            <th className="px-4 py-3 font-medium text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                          {users
                            .filter((u) => {
                              const q = userSearch.trim().toLowerCase();
                              if (!q) return true;
                              return u.email.toLowerCase().includes(q) || u.full_name.toLowerCase().includes(q);
                            })
                            .map((u) => (
                              <tr key={u.id}>
                                <td className="px-4 py-3">
                                  <p className="font-medium text-zinc-900 dark:text-zinc-100">{u.full_name}</p>
                                  <p className="text-zinc-500">{u.email}</p>
                                </td>
                                <td className="px-4 py-3">
                                  <select
                                    value={u.role}
                                    onChange={(e) => void handleUpdateUser(u.id, { role: e.target.value })}
                                    className="rounded border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2 py-1 text-xs"
                                  >
                                    <option value="user">user</option>
                                    <option value="admin">admin</option>
                                  </select>
                                </td>
                                <td className="px-4 py-3">
                                  <select
                                    value={u.plan_tier}
                                    onChange={(e) => void handleUpdateUser(u.id, { plan_tier: e.target.value })}
                                    className="rounded border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2 py-1 text-xs"
                                  >
                                    <option value="free">Free</option>
                                    <option value="starter">Starter</option>
                                    <option value="plus">Plus</option>
                                    <option value="pro">Pro</option>
                                  </select>
                                </td>
                                <td className="px-4 py-3 text-right font-mono tabular-nums text-zinc-700 dark:text-zinc-300">
                                  {(u.monthly_credits_remaining ?? 0).toLocaleString()} / {(u.monthly_credits_allocated ?? 100).toLocaleString()}
                                  {u.topup_credits_remaining ? ` (+${u.topup_credits_remaining.toLocaleString()})` : ''}
                                </td>
                                <td className="px-4 py-3">
                                  <select
                                    value={u.status}
                                    onChange={(e) => void handleUpdateUser(u.id, { status: e.target.value })}
                                    className="rounded border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2 py-1 text-xs"
                                  >
                                    <option value="active">active</option>
                                    <option value="suspended">suspended</option>
                                  </select>
                                </td>
                                <td className="px-4 py-3 text-right">
                                  <div className="inline-flex items-center justify-end gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => openAllocateCredits(u)}
                                      className="inline-flex items-center gap-1 rounded border border-blue-500/40 bg-blue-500/10 px-2.5 py-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-500/20"
                                    >
                                      <Coins className="h-3 w-3" />
                                      <span>Allocate</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleIssueReset(u.id)}
                                      className="inline-flex items-center gap-1 rounded border border-zinc-300 dark:border-zinc-700 px-2.5 py-1 text-xs hover:bg-zinc-100 dark:hover:bg-zinc-800"
                                    >
                                      <KeyRound className="h-3 w-3" />
                                      <span>Reset code</span>
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}

              {tab === 'telemetry' && (
                <div className="space-y-6">
                  {overview.routingSummary && (
                    <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] overflow-hidden">
                      <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800">
                        <h2 className="font-display text-sm font-semibold">Routing & Cost Summary by Model</h2>
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500">
                            <tr>
                              <th className="px-4 py-2.5 font-medium">Provider / Model</th>
                              <th className="px-4 py-2.5 font-medium text-right">Requests</th>
                              <th className="px-4 py-2.5 font-medium text-right">Failovers</th>
                              <th className="px-4 py-2.5 font-medium text-right">Errors</th>
                              <th className="px-4 py-2.5 font-medium text-right">Avg Latency</th>
                              <th className="px-4 py-2.5 font-medium text-right">Total Cost</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                            {overview.routingSummary.length === 0 ? (
                              <tr>
                                <td colSpan={6} className="px-4 py-4 text-zinc-500">
                                  No routing telemetry recorded yet.
                                </td>
                              </tr>
                            ) : (
                              overview.routingSummary.map((row) => (
                                <tr key={`${row.provider_id}:${row.model_id}`}>
                                  <td className="px-4 py-2.5 font-mono text-zinc-800 dark:text-zinc-200">
                                    {row.provider_id} · {row.model_id}
                                  </td>
                                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{row.requests}</td>
                                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{row.fallbacks}</td>
                                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{row.errors}</td>
                                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                                    {Math.round(row.avg_latency_ms || 0)} ms
                                  </td>
                                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                                    ${Number(row.total_cost_usd || 0).toFixed(5)}
                                  </td>
                                </tr>
                              ))
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {overview.routingEvents && (
                    <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] overflow-hidden">
                      <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800">
                        <h2 className="font-display text-sm font-semibold">Recent Routing & Failover Decisions</h2>
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500">
                            <tr>
                              <th className="px-4 py-2.5 font-medium">Task / Complexity</th>
                              <th className="px-4 py-2.5 font-medium">Selected Engine</th>
                              <th className="px-4 py-2.5 font-medium">Reason</th>
                              <th className="px-4 py-2.5 font-medium text-right">Est / Actual Cost</th>
                              <th className="px-4 py-2.5 font-medium text-right">Latency</th>
                              <th className="px-4 py-2.5 font-medium">Outcome</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                            {overview.routingEvents.length === 0 ? (
                              <tr>
                                <td colSpan={6} className="px-4 py-4 text-zinc-500">
                                  No routing decisions recorded yet.
                                </td>
                              </tr>
                            ) : (
                              overview.routingEvents.map((ev) => (
                                <tr key={ev.id}>
                                  <td className="px-4 py-2.5">
                                    <span className="font-medium text-zinc-900 dark:text-zinc-100">{ev.task_type}</span>{' '}
                                    <span className="text-zinc-500">({ev.complexity})</span>
                                  </td>
                                  <td className="px-4 py-2.5 font-mono text-zinc-700 dark:text-zinc-300">
                                    {ev.selected_provider_id} · {ev.selected_model_id}
                                    {ev.was_fallback ? ` (fallback from ${ev.fallback_from_provider})` : ''}
                                  </td>
                                  <td className="px-4 py-2.5 text-zinc-500 max-w-xs truncate">{ev.reason_summary}</td>
                                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                                    ${Number(ev.estimated_cost_usd || 0).toFixed(5)} / ${Number(ev.actual_cost_usd || 0).toFixed(5)}
                                  </td>
                                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{ev.latency_ms} ms</td>
                                  <td className="px-4 py-2.5">{ev.status}</td>
                                </tr>
                              ))
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] overflow-hidden">
                    <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800">
                      <h2 className="font-display text-sm font-semibold">Recent AI Usage Logs</h2>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500">
                          <tr>
                            <th className="px-4 py-2.5 font-medium">User</th>
                            <th className="px-4 py-2.5 font-medium">Preset / Model</th>
                            <th className="px-4 py-2.5 font-medium text-right">Tokens</th>
                            <th className="px-4 py-2.5 font-medium text-right">Latency</th>
                            <th className="px-4 py-2.5 font-medium">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                          {overview.recentUsage.length === 0 ? (
                            <tr>
                              <td colSpan={5} className="px-4 py-4 text-zinc-500">
                                No AI usage recorded yet.
                              </td>
                            </tr>
                          ) : (
                            overview.recentUsage.map((log) => (
                              <tr key={log.id}>
                                <td className="px-4 py-2.5 text-zinc-700 dark:text-zinc-300">
                                  {log.email || 'Unknown'}
                                </td>
                                <td className="px-4 py-2.5 font-mono text-zinc-600 dark:text-zinc-400">
                                  {log.preset_id} · {log.model_id}
                                </td>
                                <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                                  {(log.prompt_tokens + log.completion_tokens).toLocaleString()}
                                </td>
                                <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                                  {log.latency_ms} ms
                                </td>
                                <td className="px-4 py-2.5">{log.status}</td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] overflow-hidden">
                    <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800">
                      <h2 className="font-display text-sm font-semibold">Recent Error Logs</h2>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500">
                          <tr>
                            <th className="px-4 py-2.5 font-medium">Source</th>
                            <th className="px-4 py-2.5 font-medium">Code</th>
                            <th className="px-4 py-2.5 font-medium">Message</th>
                            <th className="px-4 py-2.5 font-medium">Time</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                          {overview.errorLogs.length === 0 ? (
                            <tr>
                              <td colSpan={4} className="px-4 py-4 text-zinc-500">
                                No errors logged.
                              </td>
                            </tr>
                          ) : (
                            overview.errorLogs.map((err) => (
                              <tr key={err.id}>
                                <td className="px-4 py-2.5 font-mono">{err.source}</td>
                                <td className="px-4 py-2.5 font-mono text-red-500">{err.error_code || '-'}</td>
                                <td className="px-4 py-2.5 text-zinc-700 dark:text-zinc-300 max-w-md truncate">
                                  {err.message}
                                </td>
                                <td className="px-4 py-2.5 font-mono text-zinc-500">
                                  {new Date(err.created_at).toLocaleString()}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}

              {tab === 'controls' && (
                <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-5">
                  <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    Rate Limits & Feature Toggles
                  </h2>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
                    {[
                      { key: 'free_daily_messages', label: 'Free Daily Req Limit' },
                      { key: 'starter_daily_messages', label: 'Starter Daily Req Limit' },
                      { key: 'plus_daily_messages', label: 'Plus Daily Req Limit' },
                      { key: 'pro_daily_messages', label: 'Pro Daily Req Limit' },
                      { key: 'max_upload_mb', label: 'Max Upload Size (MB)' },
                    ].map((field) => (
                      <div key={field.key}>
                        <label className="block text-xs text-zinc-600 dark:text-zinc-400 mb-1.5">
                          {field.label}
                        </label>
                        <input
                          type="number"
                          min={1}
                          value={settingsForm[field.key] || ''}
                          onChange={(e) =>
                            setSettingsForm((prev) => ({ ...prev, [field.key]: e.target.value }))
                          }
                          className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-3 py-2 text-sm font-mono tabular-nums"
                        />
                      </div>
                    ))}
                  </div>

                  <div className="space-y-3 pt-2">
                    {[
                      {
                        key: 'feature_smart_routing',
                        label: 'Automated Cost & Task-Aware Model Routing (Internal Engine)',
                      },
                      {
                        key: 'feature_web_research',
                        label: 'Web Research Mode (Live Search Grounding)',
                      },
                      {
                        key: 'feature_memory',
                        label: 'User Opt-In Memory Layer',
                      },
                      {
                        key: 'feature_sa_intelligence',
                        label: 'South African Intelligence Retrieval Layer',
                      },
                    ].map((toggle) => (
                      <label key={toggle.key} className="flex items-center gap-3 cursor-pointer text-sm">
                        <input
                          type="checkbox"
                          checked={settingsForm[toggle.key] === 'true'}
                          onChange={(e) =>
                            setSettingsForm((prev) => ({
                              ...prev,
                              [toggle.key]: e.target.checked ? 'true' : 'false',
                            }))
                          }
                          className="h-4 w-4 rounded border-zinc-300 text-blue-600"
                        />
                        <span className="text-zinc-800 dark:text-zinc-200">{toggle.label}</span>
                      </label>
                    ))}
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => void handleSaveSettings()}
                      className="rounded-lg bg-blue-600 hover:bg-blue-500 px-4 py-2 text-xs font-medium text-white transition-colors"
                    >
                      Save configuration
                    </button>
                  </div>

                  <div className="border-t border-zinc-200 dark:border-zinc-800 pt-4 text-xs text-zinc-600 dark:text-zinc-400 flex flex-wrap items-center justify-between gap-2">
                    <span>
                      Password Reset Email Delivery:{' '}
                      <strong className={overview.emailDelivery?.configured ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>
                        {overview.emailDelivery?.configured
                          ? `Configured (${overview.emailDelivery.provider.toUpperCase()})`
                          : 'Not configured (admin one-time code fallback active)'}
                      </strong>
                    </span>
                    <span className="font-mono text-[11px] text-zinc-500">
                      Set RESEND_API_KEY, POSTMARK_SERVER_TOKEN, or SMTP_HOST/USER/PASS in Secrets
                    </span>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
