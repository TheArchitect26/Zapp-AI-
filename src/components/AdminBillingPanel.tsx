import { AlertTriangle, Check, CreditCard, DollarSign, ShieldAlert, TrendingUp } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import type { PlanTier } from '../types';

export interface AdminPlanRow {
  id: PlanTier;
  name: string;
  tagline: string;
  monthly_price_zar: number;
  monthly_credits: number;
  ai_cost_target_zar: number;
  max_credits_per_request: number;
  daily_request_limit: number;
  allow_vision: boolean;
  allow_heavy_docs: boolean;
  allow_complex_reasoning: boolean;
  is_recommended: boolean;
  is_active: boolean;
}

export interface AdminTopupRow {
  id: string;
  name: string;
  description: string;
  price_zar: number;
  credits: number;
  expiry_days: number;
  is_active: boolean;
}

export interface AdminBillingData {
  subscribers: {
    totalUsers: number;
    payingActiveSubscribers: number;
    byPlan: Record<PlanTier, number>;
    byStatus: Record<string, number>;
  };
  revenue: {
    mrrZar: number;
    mtdSubscriptionRevenueZar: number;
    mtdTopupRevenueZar: number;
    mtdTotalRevenueZar: number;
    mtdRefundsZar: number;
    mtdPaymentFeesZar: number;
    mtdFailedPaymentsCount: number;
    mtdFailedPaymentsZar: number;
    lifetimeRevenueZar: number;
  };
  usage: {
    totalRequests: number;
    mtdRequests: number;
    successfulRequests: number;
    failedRequests: number;
    totalAllocatedCredits: number;
    totalMonthlyUsedCredits: number;
    totalMonthlyRemainingCredits: number;
    totalTopupRemainingCredits: number;
    settledReservations: number;
    totalSettledCredits: number;
    totalRefundedReservedCredits: number;
    heavyUsers: Array<{
      id: string;
      email: string;
      full_name: string;
      plan_id: PlanTier;
      credits_used: number;
      credits_allocated: number;
      topup_remaining: number;
      mtd_requests: number;
      ai_spend_zar: number;
      cost_target_zar: number;
      exceeds_target: boolean;
    }>;
  };
  cost: {
    mtdAiCostUsd: number;
    mtdAiCostZar: number;
    totalAiCostUsd: number;
    totalAiCostZar: number;
    avgCostPerRequestZar: number;
    avgCostPerActiveUserZar: number;
    globalMonthlyAiLimitZar: number;
    globalLimitUsedPercent: number;
    costByPlan: Array<{
      plan_id: PlanTier;
      plan_name: string;
      users: number;
      requests: number;
      ai_cost_zar: number;
      avg_cost_per_user_zar: number;
      target_per_user_zar: number;
    }>;
    costByProvider: Array<{
      provider_id: string;
      requests: number;
      total_tokens: number;
      mtd_cost_usd: number;
      mtd_cost_zar: number;
    }>;
  };
  profitability: {
    netRealizedRevenueZar: number;
    mtdAiCostZar: number;
    mtdPaymentFeesZar: number;
    grossProfitAfterAiAndFeesZar: number;
    fixedMonthlyOverheadZar: number;
    netOperatingContributionZar: number;
    grossMarginPercent: number;
  };
  alerts: Array<{ severity: 'warning' | 'critical'; title: string; detail: string }>;
  plans: AdminPlanRow[];
  topups: AdminTopupRow[];
  billingConfig: {
    usdToZarRate: number;
    usdPerCredit: number;
    creditMarkupMultiplier: number;
    paymentFeePercent: number;
    paymentFeeFixedZar: number;
    monthlyHostingCostZar: number;
    monthlyOpsCostZar: number;
    globalMonthlyAiLimitZar: number;
    maxSingleRequestCostZar: number;
    emergencyRestrictExpensive: boolean;
    gracePeriodDays: number;
    topupExpiryDays: number;
    activePaymentGateway: string;
  };
  paymentGatewayStatus: {
    activeProvider: string;
    configured: boolean;
    missingEnvVars: string[];
  };
  recentPayments: Array<{
    id: string;
    user_email: string | null;
    kind: string;
    target_id: string;
    gateway: string;
    gateway_reference: string | null;
    amount_zar: number;
    fee_zar: number;
    status: string;
    created_at: string;
  }>;
  recentLedger: Array<{
    id: string;
    user_email: string | null;
    transaction_type: string;
    bucket: string;
    amount: number;
    balance_after: number;
    reason: string;
    created_at: string;
  }>;
}

interface AdminBillingPanelProps {
  billing: AdminBillingData;
  users: Array<{ id: string; email: string; full_name: string; plan_tier: string }>;
  onRefresh: () => Promise<void>;
  onFlashStatus: (msg: string) => void;
  onError: (msg: string) => void;
}

function fmtZar(v: number): string {
  const num = Number(v || 0);
  const abs = Math.abs(num);
  const formatted = `R${abs.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return num < 0 ? `-${formatted}` : formatted;
}

export function AdminBillingPanel({
  billing,
  users,
  onRefresh,
  onFlashStatus,
  onError,
}: AdminBillingPanelProps) {
  const [planEdits, setPlanEdits] = useState<Record<string, AdminPlanRow>>({});
  const [topupEdits, setTopupEdits] = useState<Record<string, AdminTopupRow>>({});
  const [cfgForm, setCfgForm] = useState<Record<string, string>>({});

  const [adjustUserId, setAdjustUserId] = useState('');
  const [adjustType, setAdjustType] = useState<'promo_credit' | 'admin_adjustment' | 'refund'>('promo_credit');
  const [adjustBucket, setAdjustBucket] = useState<'topup' | 'monthly'>('topup');
  const [adjustAmount, setAdjustAmount] = useState('100');
  const [adjustReason, setAdjustReason] = useState('');
  const [savingId, setSavingId] = useState<string | null>(null);

  useEffect(() => {
    const pMap: Record<string, AdminPlanRow> = {};
    for (const p of billing.plans) pMap[p.id] = { ...p };
    setPlanEdits(pMap);

    const tMap: Record<string, AdminTopupRow> = {};
    for (const t of billing.topups) tMap[t.id] = { ...t };
    setTopupEdits(tMap);

    setCfgForm({
      usd_to_zar_rate: String(billing.billingConfig.usdToZarRate),
      usd_per_credit: String(billing.billingConfig.usdPerCredit),
      credit_markup_multiplier: String(billing.billingConfig.creditMarkupMultiplier),
      payment_fee_percent: String(billing.billingConfig.paymentFeePercent),
      payment_fee_fixed_zar: String(billing.billingConfig.paymentFeeFixedZar),
      monthly_hosting_cost_zar: String(billing.billingConfig.monthlyHostingCostZar),
      monthly_ops_cost_zar: String(billing.billingConfig.monthlyOpsCostZar),
      global_monthly_ai_limit_zar: String(billing.billingConfig.globalMonthlyAiLimitZar),
      max_single_request_cost_zar: String(billing.billingConfig.maxSingleRequestCostZar),
      emergency_restrict_expensive: billing.billingConfig.emergencyRestrictExpensive ? 'true' : 'false',
      grace_period_days: String(billing.billingConfig.gracePeriodDays),
      topup_expiry_days: String(billing.billingConfig.topupExpiryDays),
      active_payment_gateway: billing.billingConfig.activePaymentGateway,
    });

    if (!adjustUserId && users.length > 0) {
      setAdjustUserId(users[0].id);
    }
  }, [billing, users, adjustUserId]);

  const handleSavePlan = async (planId: PlanTier) => {
    const draft = planEdits[planId];
    if (!draft) return;
    setSavingId(`plan:${planId}`);
    try {
      await api.adminUpdatePlan(planId, {
        name: draft.name,
        monthly_price_zar: Number(draft.monthly_price_zar),
        monthly_credits: Number(draft.monthly_credits),
        ai_cost_target_zar: Number(draft.ai_cost_target_zar),
        max_credits_per_request: Number(draft.max_credits_per_request),
        daily_request_limit: Number(draft.daily_request_limit),
        allow_vision: draft.allow_vision,
        allow_heavy_docs: draft.allow_heavy_docs,
        allow_complex_reasoning: draft.allow_complex_reasoning,
        is_recommended: draft.is_recommended,
      });
      await onRefresh();
      onFlashStatus(`Saved ${draft.name} plan settings.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to update plan.');
    } finally {
      setSavingId(null);
    }
  };

  const handleSaveTopup = async (pkgId: string) => {
    const draft = topupEdits[pkgId];
    if (!draft) return;
    setSavingId(`topup:${pkgId}`);
    try {
      await api.adminUpdateTopup(pkgId, {
        name: draft.name,
        price_zar: Number(draft.price_zar),
        credits: Number(draft.credits),
        expiry_days: Number(draft.expiry_days),
        is_active: draft.is_active,
      });
      await onRefresh();
      onFlashStatus(`Saved ${draft.name} top-up package.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to update top-up package.');
    } finally {
      setSavingId(null);
    }
  };

  const handleSaveBillingConfig = async (overrideEmergency?: boolean) => {
    setSavingId('billing-cfg');
    try {
      const payload = {
        ...cfgForm,
        ...(overrideEmergency !== undefined
          ? { emergency_restrict_expensive: overrideEmergency ? 'true' : 'false' }
          : {}),
      };
      await api.adminUpdateSettings(payload);
      await onRefresh();
      onFlashStatus('Billing, cost protection & gateway settings saved.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to save billing settings.');
    } finally {
      setSavingId(null);
    }
  };

  const handleAdjustCredits = async (e: FormEvent) => {
    e.preventDefault();
    const numericAmount = Math.round(Number(adjustAmount));
    if (!adjustUserId || !numericAmount || adjustReason.trim().length < 3) {
      onError('Select a user, non-zero amount, and reason (3+ chars).');
      return;
    }
    setSavingId('adjust');
    try {
      await api.adminAdjustCredits({
        userId: adjustUserId,
        transactionType: adjustType,
        bucket: adjustBucket,
        amount: numericAmount,
        reason: adjustReason.trim(),
      });
      setAdjustReason('');
      await onRefresh();
      onFlashStatus('Credit ledger adjustment recorded.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to adjust credits.');
    } finally {
      setSavingId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Live Revenue & Profitability KPIs */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        {[
          { label: 'Active MRR', value: fmtZar(billing.revenue.mrrZar), sub: `${billing.subscribers.payingActiveSubscribers} paid subs` },
          {
            label: 'MTD Net Revenue',
            value: fmtZar(billing.profitability.netRealizedRevenueZar),
            sub: `Subs ${fmtZar(billing.revenue.mtdSubscriptionRevenueZar)} · Top-ups ${fmtZar(billing.revenue.mtdTopupRevenueZar)}`,
          },
          {
            label: 'MTD AI Cost (ZAR)',
            value: fmtZar(billing.cost.mtdAiCostZar),
            sub: `$${billing.cost.mtdAiCostUsd.toFixed(4)} USD · ${billing.cost.globalLimitUsedPercent}% of cap`,
          },
          {
            label: 'Gateway Fees + Refunds',
            value: fmtZar(billing.revenue.mtdPaymentFeesZar + billing.revenue.mtdRefundsZar),
            sub: `Failed: ${billing.revenue.mtdFailedPaymentsCount} (${fmtZar(billing.revenue.mtdFailedPaymentsZar)})`,
          },
          {
            label: 'Gross Contribution',
            value: fmtZar(billing.profitability.grossProfitAfterAiAndFeesZar),
            sub: `${billing.profitability.grossMarginPercent}% gross margin`,
          },
          {
            label: 'Net Operating Profit',
            value: fmtZar(billing.profitability.netOperatingContributionZar),
            sub: `After ${fmtZar(billing.profitability.fixedMonthlyOverheadZar)} fixed overhead`,
          },
        ].map((kpi) => (
          <div
            key={kpi.label}
            className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-4"
          >
            <p className="text-xs text-zinc-500 dark:text-zinc-400">{kpi.label}</p>
            <p className="mt-1 font-mono tabular-nums text-lg font-semibold text-zinc-900 dark:text-zinc-100">
              {kpi.value}
            </p>
            <p className="mt-0.5 text-[11px] text-zinc-500 tabular-nums truncate">{kpi.sub}</p>
          </div>
        ))}
      </div>

      {/* Cost & Spend Alerts */}
      {billing.alerts.length > 0 && (
        <div className="rounded-xl border border-amber-300 dark:border-amber-900/60 bg-amber-50/80 dark:bg-amber-950/25 p-4 space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-amber-900 dark:text-amber-200">
            <AlertTriangle className="h-4 w-4 text-amber-500" />
            <span>Active Cost & Margin Alerts ({billing.alerts.length})</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {billing.alerts.map((al, i) => (
              <div
                key={i}
                className={`rounded-lg border px-3 py-2 text-xs ${
                  al.severity === 'critical'
                    ? 'border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-200'
                    : 'border-amber-200 dark:border-amber-900/50 bg-white/80 dark:bg-zinc-900/60 text-zinc-800 dark:text-zinc-200'
                }`}
              >
                <p className="font-semibold">{al.title}</p>
                <p className="text-[11px] opacity-90">{al.detail}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Subscribers by Plan & Status + Provider Cost Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Subscribers & Plan Cost vs Target (MTD)
            </h3>
            <span className="text-xs text-zinc-500 font-mono tabular-nums">
              {billing.subscribers.totalUsers} accounts
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500">
                <tr>
                  <th className="py-2 pr-3 font-medium">Plan</th>
                  <th className="py-2 px-2 font-medium text-right">Users</th>
                  <th className="py-2 px-2 font-medium text-right">Requests</th>
                  <th className="py-2 px-2 font-medium text-right">Avg AI / User</th>
                  <th className="py-2 pl-2 font-medium text-right">Target</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {billing.cost.costByPlan.map((row) => {
                  const over = row.avg_cost_per_user_zar > row.target_per_user_zar && row.target_per_user_zar > 0;
                  return (
                    <tr key={row.plan_id}>
                      <td className="py-2.5 pr-3 font-medium text-zinc-900 dark:text-zinc-100">{row.plan_name}</td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums">{row.users}</td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums">{row.requests}</td>
                      <td
                        className={`py-2.5 px-2 text-right font-mono tabular-nums ${
                          over ? 'text-red-600 dark:text-red-400 font-semibold' : ''
                        }`}
                      >
                        {fmtZar(row.avg_cost_per_user_zar)}
                      </td>
                      <td className="py-2.5 pl-2 text-right font-mono tabular-nums text-zinc-500">
                        {fmtZar(row.target_per_user_zar)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="border-t border-zinc-200 dark:border-zinc-800 pt-3 flex flex-wrap gap-4 text-[11px] text-zinc-500">
            <span>Active: {billing.subscribers.byStatus.active || 0}</span>
            <span>Past due: {billing.subscribers.byStatus.past_due || 0}</span>
            <span>Cancelled: {billing.subscribers.byStatus.cancelled || 0}</span>
            <span>Expired: {billing.subscribers.byStatus.expired || 0}</span>
            <span>Avg req cost: {fmtZar(billing.cost.avgCostPerRequestZar)}</span>
          </div>
        </div>

        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              AI Spend by Provider & Gateway Status
            </h3>
            <span
              className={`text-xs font-medium ${
                billing.paymentGatewayStatus.configured
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-amber-600 dark:text-amber-400'
              }`}
            >
              {billing.paymentGatewayStatus.activeProvider.toUpperCase()} ·{' '}
              {billing.paymentGatewayStatus.configured ? 'Configured' : 'Needs Merchant Keys'}
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500">
                <tr>
                  <th className="py-2 pr-3 font-medium">Provider</th>
                  <th className="py-2 px-2 font-medium text-right">MTD Requests</th>
                  <th className="py-2 px-2 font-medium text-right">Tokens</th>
                  <th className="py-2 px-2 font-medium text-right">USD</th>
                  <th className="py-2 pl-2 font-medium text-right">ZAR</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {billing.cost.costByProvider.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-4 text-zinc-500">
                      No AI provider expenditure logged this month yet.
                    </td>
                  </tr>
                ) : (
                  billing.cost.costByProvider.map((p) => (
                    <tr key={p.provider_id}>
                      <td className="py-2.5 pr-3 font-mono font-medium uppercase">{p.provider_id}</td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums">{p.requests}</td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                        {p.total_tokens.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                        ${p.mtd_cost_usd.toFixed(4)}
                      </td>
                      <td className="py-2.5 pl-2 text-right font-mono tabular-nums">{fmtZar(p.mtd_cost_zar)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {!billing.paymentGatewayStatus.configured && billing.paymentGatewayStatus.missingEnvVars.length > 0 && (
            <p className="rounded-lg border border-amber-200 dark:border-amber-900/50 bg-amber-50/70 dark:bg-amber-950/20 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-300 font-mono">
              Missing gateway env vars: {billing.paymentGatewayStatus.missingEnvVars.join(', ')}
            </p>
          )}
        </div>
      </div>

      {/* Cost Protection, Conversion Multipliers & Gateway Config */}
      <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-blue-500" />
              <span>Cost Protection, Credit Pricing & Gateway Settings</span>
            </h3>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
              Control USD/ZAR conversion, credit pricing markup, safety caps, and active SA payment gateway.
            </p>
          </div>
          <button
            type="button"
            disabled={savingId === 'billing-cfg'}
            onClick={() => void handleSaveBillingConfig(!billing.billingConfig.emergencyRestrictExpensive)}
            className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
              billing.billingConfig.emergencyRestrictExpensive
                ? 'border-red-500 bg-red-600 text-white hover:bg-red-500'
                : 'border-amber-400 dark:border-amber-700 text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/30'
            }`}
          >
            {billing.billingConfig.emergencyRestrictExpensive
              ? 'Emergency Throttle: ON (Click to Lift)'
              : 'Enable Emergency Throttle'}
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          {[
            { key: 'usd_to_zar_rate', label: 'USD → ZAR Rate' },
            { key: 'usd_per_credit', label: 'USD per Base Credit' },
            { key: 'credit_markup_multiplier', label: 'Markup Multiplier' },
            { key: 'global_monthly_ai_limit_zar', label: 'Global AI Cap (ZAR/mo)' },
            { key: 'max_single_request_cost_zar', label: 'Max Request Cost (ZAR)' },
            { key: 'monthly_hosting_cost_zar', label: 'Hosting Cost (ZAR/mo)' },
            { key: 'monthly_ops_cost_zar', label: 'Ops Cost (ZAR/mo)' },
            { key: 'payment_fee_percent', label: 'Gateway Fee (%)' },
            { key: 'payment_fee_fixed_zar', label: 'Gateway Fixed Fee (ZAR)' },
            { key: 'grace_period_days', label: 'Grace Period (Days)' },
          ].map((f) => (
            <div key={f.key}>
              <label className="block text-[11px] text-zinc-500 mb-1">{f.label}</label>
              <input
                type="number"
                step="any"
                value={cfgForm[f.key] ?? ''}
                onChange={(e) => setCfgForm((prev) => ({ ...prev, [f.key]: e.target.value }))}
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-1.5 text-xs font-mono tabular-nums"
              />
            </div>
          ))}

          <div>
            <label className="block text-[11px] text-zinc-500 mb-1">Active SA Gateway</label>
            <select
              value={cfgForm.active_payment_gateway ?? 'paystack'}
              onChange={(e) => setCfgForm((prev) => ({ ...prev, active_payment_gateway: e.target.value }))}
              className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-1.5 text-xs"
            >
              <option value="paystack">Paystack (SA)</option>
              <option value="payfast">PayFast (SA)</option>
              <option value="yoco">Yoco (SA)</option>
              <option value="ozow">Ozow (Instant EFT)</option>
            </select>
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="button"
            disabled={savingId === 'billing-cfg'}
            onClick={() => void handleSaveBillingConfig()}
            className="rounded-lg bg-blue-600 hover:bg-blue-500 px-4 py-2 text-xs font-medium text-white transition-colors"
          >
            {savingId === 'billing-cfg' ? 'Saving...' : 'Save billing settings'}
          </button>
        </div>
      </div>

      {/* Editable Subscription Plans */}
      <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-4">
        <div>
          <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
            <CreditCard className="h-4 w-4 text-blue-500" />
            <span>Configurable Subscription Plans</span>
          </h3>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
            Adjust monthly ZAR pricing, credit allowances, AI spend targets, and entitlements live in the database.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {billing.plans.map((p) => {
            const draft = planEdits[p.id] || p;
            return (
              <div key={p.id} className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    {draft.name} <span className="font-mono text-[11px] text-zinc-500">({p.id})</span>
                  </span>
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-600 dark:text-zinc-400 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.is_recommended}
                      onChange={(e) =>
                        setPlanEdits((prev) => ({
                          ...prev,
                          [p.id]: { ...draft, is_recommended: e.target.checked },
                        }))
                      }
                    />
                    <span>Recommended</span>
                  </label>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
                  <div>
                    <label className="block text-[11px] text-zinc-500 mb-1">Price (ZAR/mo)</label>
                    <input
                      type="number"
                      min={0}
                      value={draft.monthly_price_zar}
                      onChange={(e) =>
                        setPlanEdits((prev) => ({
                          ...prev,
                          [p.id]: { ...draft, monthly_price_zar: Number(e.target.value) },
                        }))
                      }
                      className="w-full rounded border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2 py-1 font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-zinc-500 mb-1">Monthly Credits</label>
                    <input
                      type="number"
                      min={10}
                      value={draft.monthly_credits}
                      onChange={(e) =>
                        setPlanEdits((prev) => ({
                          ...prev,
                          [p.id]: { ...draft, monthly_credits: Number(e.target.value) },
                        }))
                      }
                      className="w-full rounded border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2 py-1 font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-zinc-500 mb-1">AI Cost Target (ZAR)</label>
                    <input
                      type="number"
                      min={0}
                      step="0.5"
                      value={draft.ai_cost_target_zar}
                      onChange={(e) =>
                        setPlanEdits((prev) => ({
                          ...prev,
                          [p.id]: { ...draft, ai_cost_target_zar: Number(e.target.value) },
                        }))
                      }
                      className="w-full rounded border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2 py-1 font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-zinc-500 mb-1">Max Credits/Req</label>
                    <input
                      type="number"
                      min={1}
                      value={draft.max_credits_per_request}
                      onChange={(e) =>
                        setPlanEdits((prev) => ({
                          ...prev,
                          [p.id]: { ...draft, max_credits_per_request: Number(e.target.value) },
                        }))
                      }
                      className="w-full rounded border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2 py-1 font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-zinc-500 mb-1">Daily Req Cap</label>
                    <input
                      type="number"
                      min={1}
                      value={draft.daily_request_limit}
                      onChange={(e) =>
                        setPlanEdits((prev) => ({
                          ...prev,
                          [p.id]: { ...draft, daily_request_limit: Number(e.target.value) },
                        }))
                      }
                      className="w-full rounded border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2 py-1 font-mono tabular-nums"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-zinc-600 dark:text-zinc-400">
                    <label className="inline-flex items-center gap-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={draft.allow_vision}
                        onChange={(e) =>
                          setPlanEdits((prev) => ({ ...prev, [p.id]: { ...draft, allow_vision: e.target.checked } }))
                        }
                      />
                      <span>Vision</span>
                    </label>
                    <label className="inline-flex items-center gap-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={draft.allow_heavy_docs}
                        onChange={(e) =>
                          setPlanEdits((prev) => ({
                            ...prev,
                            [p.id]: { ...draft, allow_heavy_docs: e.target.checked },
                          }))
                        }
                      />
                      <span>Heavy Docs</span>
                    </label>
                    <label className="inline-flex items-center gap-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={draft.allow_complex_reasoning}
                        onChange={(e) =>
                          setPlanEdits((prev) => ({
                            ...prev,
                            [p.id]: { ...draft, allow_complex_reasoning: e.target.checked },
                          }))
                        }
                      />
                      <span>Deep Reasoning</span>
                    </label>
                  </div>

                  <button
                    type="button"
                    disabled={savingId === `plan:${p.id}`}
                    onClick={() => void handleSavePlan(p.id)}
                    className="inline-flex items-center gap-1 rounded-md border border-zinc-300 dark:border-zinc-700 px-3 py-1 text-xs font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800"
                  >
                    <Check className="h-3 w-3" />
                    <span>{savingId === `plan:${p.id}` ? 'Saving...' : 'Save Plan'}</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Top-up Packages + Manual Credit Adjustment */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-4">
          <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
            <TrendingUp className="h-4 w-4 text-blue-500" />
            <span>Configurable Credit Top-Up Packs</span>
          </h3>
          <div className="space-y-3">
            {billing.topups.map((pkg) => {
              const draft = topupEdits[pkg.id] || pkg;
              return (
                <div
                  key={pkg.id}
                  className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-3 grid grid-cols-2 sm:grid-cols-4 gap-2 items-end text-xs"
                >
                  <div>
                    <label className="block text-[11px] text-zinc-500 mb-1">Pack Name</label>
                    <input
                      type="text"
                      value={draft.name}
                      onChange={(e) =>
                        setTopupEdits((prev) => ({ ...prev, [pkg.id]: { ...draft, name: e.target.value } }))
                      }
                      className="w-full rounded border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2 py-1"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-zinc-500 mb-1">Price (ZAR)</label>
                    <input
                      type="number"
                      min={1}
                      value={draft.price_zar}
                      onChange={(e) =>
                        setTopupEdits((prev) => ({
                          ...prev,
                          [pkg.id]: { ...draft, price_zar: Number(e.target.value) },
                        }))
                      }
                      className="w-full rounded border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2 py-1 font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-zinc-500 mb-1">Credits</label>
                    <input
                      type="number"
                      min={10}
                      value={draft.credits}
                      onChange={(e) =>
                        setTopupEdits((prev) => ({
                          ...prev,
                          [pkg.id]: { ...draft, credits: Number(e.target.value) },
                        }))
                      }
                      className="w-full rounded border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2 py-1 font-mono tabular-nums"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={savingId === `topup:${pkg.id}`}
                    onClick={() => void handleSaveTopup(pkg.id)}
                    className="rounded-md border border-zinc-300 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800"
                  >
                    {savingId === `topup:${pkg.id}` ? 'Saving...' : 'Save Pack'}
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        <form
          onSubmit={handleAdjustCredits}
          className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-4"
        >
          <div>
            <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
              <DollarSign className="h-4 w-4 text-blue-500" />
              <span>Manual Credit Adjustment & Promo Grants</span>
            </h3>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
              Every adjustment writes an immutable audit entry to the backend credit ledger.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="sm:col-span-2">
              <label className="block text-[11px] text-zinc-500 mb-1">Target Account</label>
              <select
                value={adjustUserId}
                onChange={(e) => setAdjustUserId(e.target.value)}
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-2"
              >
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.email} ({u.plan_tier})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-zinc-500 mb-1">Transaction Type</label>
              <select
                value={adjustType}
                onChange={(e) => setAdjustType(e.target.value as 'promo_credit' | 'admin_adjustment' | 'refund')}
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-2"
              >
                <option value="promo_credit">Promotional Credit</option>
                <option value="admin_adjustment">Admin Adjustment</option>
                <option value="refund">Credit Refund</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-zinc-500 mb-1">Credit Bucket</label>
              <select
                value={adjustBucket}
                onChange={(e) => setAdjustBucket(e.target.value as 'topup' | 'monthly')}
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-2"
              >
                <option value="topup">Top-Up Balance (90d)</option>
                <option value="monthly">Monthly Allowance</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-zinc-500 mb-1">Credit Amount (+ or -)</label>
              <input
                type="number"
                required
                value={adjustAmount}
                onChange={(e) => setAdjustAmount(e.target.value)}
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-2 font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[11px] text-zinc-500 mb-1">Audit Reason</label>
              <input
                type="text"
                required
                minLength={3}
                placeholder="e.g. Launch promo or support refund"
                value={adjustReason}
                onChange={(e) => setAdjustReason(e.target.value)}
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-2"
              />
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={savingId === 'adjust'}
              className="rounded-lg bg-blue-600 hover:bg-blue-500 px-4 py-2 text-xs font-medium text-white"
            >
              {savingId === 'adjust' ? 'Applying...' : 'Apply Credit Adjustment'}
            </button>
          </div>
        </form>
      </div>

      {/* Heavy Users & AI Target Monitoring */}
      <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800">
          <h3 className="font-display text-sm font-semibold">Heavy Usage Accounts & AI Target Watch</h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">User</th>
                <th className="px-4 py-2.5 font-medium">Plan</th>
                <th className="px-4 py-2.5 font-medium text-right">Monthly Credits</th>
                <th className="px-4 py-2.5 font-medium text-right">Top-Up Left</th>
                <th className="px-4 py-2.5 font-medium text-right">MTD Reqs</th>
                <th className="px-4 py-2.5 font-medium text-right">MTD AI Spend / Target</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
              {billing.usage.heavyUsers.map((hu) => (
                <tr key={hu.id}>
                  <td className="px-4 py-2.5">
                    <p className="font-medium text-zinc-900 dark:text-zinc-100">{hu.email}</p>
                  </td>
                  <td className="px-4 py-2.5 uppercase font-mono">{hu.plan_id}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                    {hu.credits_used.toLocaleString()} / {hu.credits_allocated.toLocaleString()}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                    {hu.topup_remaining.toLocaleString()}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{hu.mtd_requests}</td>
                  <td
                    className={`px-4 py-2.5 text-right font-mono tabular-nums ${
                      hu.exceeds_target ? 'text-red-600 dark:text-red-400 font-semibold' : ''
                    }`}
                  >
                    {fmtZar(hu.ai_spend_zar)} / {fmtZar(hu.cost_target_zar)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Recent Payment Transactions & Credit Ledger Audit */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800">
            <h3 className="font-display text-sm font-semibold">Recent Payment Transactions</h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Account / Ref</th>
                  <th className="px-4 py-2.5 font-medium text-right">ZAR</th>
                  <th className="px-4 py-2.5 font-medium text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {billing.recentPayments.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="px-4 py-4 text-zinc-500">
                      No payment transactions recorded yet.
                    </td>
                  </tr>
                ) : (
                  billing.recentPayments.map((pay) => (
                    <tr key={pay.id}>
                      <td className="px-4 py-2.5">
                        <p className="font-medium text-zinc-900 dark:text-zinc-100">
                          {pay.user_email || 'Unknown'} · {pay.kind} ({pay.target_id})
                        </p>
                        <p className="text-[11px] font-mono text-zinc-500">
                          {pay.gateway.toUpperCase()} · {pay.gateway_reference || pay.id.slice(0, 8)}
                        </p>
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">{fmtZar(pay.amount_zar)}</td>
                      <td className="px-4 py-2.5 text-right capitalize font-medium">{pay.status}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800">
            <h3 className="font-display text-sm font-semibold">Recent Credit Ledger Audit</h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Account / Reason</th>
                  <th className="px-4 py-2.5 font-medium text-right">Delta</th>
                  <th className="px-4 py-2.5 font-medium text-right">Bal</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {billing.recentLedger.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="px-4 py-4 text-zinc-500">
                      No ledger entries recorded yet.
                    </td>
                  </tr>
                ) : (
                  billing.recentLedger.map((item) => (
                    <tr key={item.id}>
                      <td className="px-4 py-2.5">
                        <p className="font-medium text-zinc-900 dark:text-zinc-100 truncate max-w-[260px]">
                          {item.user_email || 'System'} · {item.reason}
                        </p>
                        <p className="text-[11px] text-zinc-500">
                          {item.transaction_type} · {item.bucket}
                        </p>
                      </td>
                      <td
                        className={`px-4 py-2.5 text-right font-mono tabular-nums font-medium ${
                          item.amount >= 0 ? 'text-emerald-600 dark:text-emerald-400' : ''
                        }`}
                      >
                        {item.amount >= 0 ? `+${item.amount}` : item.amount}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-zinc-500">
                        {item.balance_after}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
