import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CreditCard,
  Menu,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import type { BillingOverviewResponse, CreditSummary, PlanTier } from '../types';

interface SubscriptionViewProps {
  onOpenMobileMenu: () => void;
  onSummaryUpdated: (summary: CreditSummary) => void;
}

function formatZar(amount: number): string {
  return `R${Number(amount || 0).toLocaleString('en-ZA', {
    minimumFractionDigits: amount % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatDateLabel(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium' }).format(d);
}

function formatLedgerTypeLabel(type: string): string {
  switch (type) {
    case 'monthly_allocation':
      return 'Monthly Allocation';
    case 'usage_deduction':
      return 'AI Usage';
    case 'refund':
      return 'Credit Refund';
    case 'topup_purchase':
      return 'Top-Up Purchase';
    case 'promo_credit':
      return 'Promotional Credit';
    case 'admin_adjustment':
      return 'Account Adjustment';
    case 'expiration':
      return 'Expiration';
    default:
      return type;
  }
}

const CANONICAL_TIER_ORDER: PlanTier[] = ['free', 'starter', 'plus', 'pro'];

export function SubscriptionView({ onOpenMobileMenu, onSummaryUpdated }: SubscriptionViewProps) {
  const [data, setData] = useState<BillingOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const [overviewRes, plansRes] = await Promise.all([
        api.getBillingOverview(),
        api.getBillingPlans().catch(() => null),
      ]);
      const rawPlans = plansRes?.plans?.length ? plansRes.plans : overviewRes.plans;
      const orderedPlans = [...rawPlans].sort(
        (a, b) => CANONICAL_TIER_ORDER.indexOf(a.id) - CANONICAL_TIER_ORDER.indexOf(b.id)
      );
      setData({
        ...overviewRes,
        plans: orderedPlans,
      });
      onSummaryUpdated(overviewRes.summary);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load subscription and usage details.');
    } finally {
      setLoading(false);
    }
  }, [onSummaryUpdated]);

  useEffect(() => {
    const url = new URL(window.location.href);
    const billingState = url.searchParams.get('billing');
    const ref = (
      url.searchParams.get('ref') ||
      url.searchParams.get('reference') ||
      url.searchParams.get('trxref') ||
      ''
    ).trim();

    if (!billingState && !ref) {
      void loadOverview();
      return;
    }

    // Clean callback query params from address bar
    url.searchParams.delete('billing');
    url.searchParams.delete('ref');
    url.searchParams.delete('reference');
    url.searchParams.delete('trxref');
    window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);

    if (billingState === 'cancelled') {
      setNotice('Checkout was cancelled. No charge was applied.');
      void loadOverview();
      return;
    }

    if (ref) {
      setLoading(true);
      api
        .verifyPaystackTransaction(ref)
        .then((res) => {
          if (res.summary) {
            onSummaryUpdated(res.summary);
          }
          if (res.ok) {
            setNotice(
              res.kind === 'topup'
                ? 'Paystack payment verified! Your top-up credits have been added.'
                : 'Paystack subscription verified! Your plan and monthly credits are now active.'
            );
          } else {
            setErrorMsg(res.message || 'Payment verification is pending or incomplete.');
          }
        })
        .catch((err) => {
          setErrorMsg(err instanceof Error ? err.message : 'Unable to verify Paystack payment.');
        })
        .finally(() => {
          void loadOverview();
        });
      return;
    }

    void loadOverview();
  }, [loadOverview, onSummaryUpdated]);

  const submitCheckoutPayload = (checkout: {
    checkoutUrl: string;
    method: 'GET' | 'POST';
    formFields?: Record<string, string>;
    gatewayReference: string;
  }) => {
    if (checkout.method === 'POST' && checkout.formFields) {
      const form = document.createElement('form');
      form.method = 'POST';
      form.action = checkout.checkoutUrl;
      for (const [k, v] of Object.entries(checkout.formFields)) {
        const input = document.createElement('input');
        input.type = 'hidden';
        input.name = k;
        input.value = v;
        form.appendChild(input);
      }
      document.body.appendChild(form);
      form.submit();
      return;
    }
    window.location.assign(checkout.checkoutUrl);
  };

  const handleSelectPlan = async (planId: PlanTier) => {
    setBusyId(`plan:${planId}`);
    setErrorMsg('');
    setNotice('');
    try {
      const res = await api.selectSubscriptionPlan(planId);
      if (res.mode === 'scheduled_downgrade') {
        setNotice(res.message || 'Your subscription change has been scheduled.');
        await loadOverview();
      } else if (res.mode === 'checkout' && res.checkout) {
        submitCheckoutPayload(res.checkout);
      } else {
        await loadOverview();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not update subscription.');
      await loadOverview();
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleCancellation = async (cancel: boolean) => {
    setBusyId('cancel-toggle');
    setErrorMsg('');
    setNotice('');
    try {
      if (cancel) {
        await api.cancelSubscription();
        setNotice('Cancellation scheduled. You retain access to your current plan until the end of this billing period.');
      } else {
        await api.reactivateSubscription();
        setNotice('Subscription renewal reactivated.');
      }
      await loadOverview();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to update cancellation setting.');
    } finally {
      setBusyId(null);
    }
  };

  const handleBuyTopup = async (packageId: string) => {
    setBusyId(`topup:${packageId}`);
    setErrorMsg('');
    setNotice('');
    try {
      const res = await api.checkoutTopup(packageId);
      if (res.checkout) {
        submitCheckoutPayload(res.checkout);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to start credit top-up checkout.');
      await loadOverview();
    } finally {
      setBusyId(null);
    }
  };

  const summary = data?.summary;
  const barColor =
    summary?.warningLevel === 'exhausted_100'
      ? 'bg-red-500'
      : summary?.warningLevel === 'warning_90'
      ? 'bg-red-500'
      : summary?.warningLevel === 'notice_75'
      ? 'bg-amber-500'
      : 'bg-blue-600';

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
          <CreditCard className="h-4 w-4 text-blue-500" />
          <h1 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
            Plans, Usage & Credits
          </h1>
        </div>

        <button
          type="button"
          onClick={() => void loadOverview()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </header>

      <div className="flex-1 overflow-y-auto p-4 sm:p-6">
        <div className="mx-auto max-w-6xl space-y-6">
          {errorMsg && (
            <div className="rounded-xl border border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/35 px-4 py-3 text-sm text-red-700 dark:text-red-300">
              {errorMsg}
            </div>
          )}

          {notice && (
            <div className="rounded-xl border border-emerald-300 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/35 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-300">
              {notice}
            </div>
          )}

          {loading ? (
            <div className="space-y-4">
              <div className="h-40 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] animate-pulse" />
              <div className="h-72 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] animate-pulse" />
            </div>
          ) : !data || !summary ? (
            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-6 text-center space-y-3">
              <p className="text-sm text-zinc-700 dark:text-zinc-300">
                Could not load live subscription plans right now.
              </p>
              <button
                type="button"
                onClick={() => void loadOverview()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 px-4 py-2 text-xs font-medium text-white"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Retry loading plans</span>
              </button>
            </div>
          ) : (
            <>
              {/* Usage Warning Thresholds */}
              {summary.warningLevel === 'exhausted_100' && (
                <div className="rounded-xl border border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 p-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <AlertTriangle className="h-5 w-5 text-red-500 shrink-0 mt-0.5" />
                    <div>
                      <p className="text-sm font-semibold text-red-800 dark:text-red-200">
                        Monthly credits exhausted (0 credits remaining)
                      </p>
                      <p className="text-xs text-red-700 dark:text-red-300 mt-0.5">
                        Upgrade your subscription plan or purchase a credit top-up below to continue using Zapp AI before your reset on {formatDateLabel(summary.resetAt)}.
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {summary.warningLevel === 'warning_90' && (
                <div className="rounded-xl border border-amber-300 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 p-4 flex items-start gap-3">
                  <AlertTriangle className="h-5 w-5 text-amber-500 shrink-0 mt-0.5" />
                  <div>
                    <p className="text-sm font-semibold text-amber-900 dark:text-amber-200">
                      Low credit warning ({summary.usagePercent}% of monthly credits used)
                    </p>
                    <p className="text-xs text-amber-800 dark:text-amber-300 mt-0.5">
                      You have {summary.totalRemaining.toLocaleString()} credits remaining until {formatDateLabel(summary.resetAt)}. Consider adding a top-up pack or upgrading to avoid interruption.
                    </p>
                  </div>
                </div>
              )}

              {summary.warningLevel === 'notice_75' && (
                <div className="rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/25 p-4 flex items-start gap-3">
                  <Sparkles className="h-5 w-5 text-blue-500 shrink-0 mt-0.5" />
                  <div>
                    <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                      Usage notice: {summary.usagePercent}% of monthly allowance consumed
                    </p>
                    <p className="text-xs text-zinc-600 dark:text-zinc-400 mt-0.5">
                      {summary.totalRemaining.toLocaleString()} credits remain available before your monthly reset on {formatDateLabel(summary.resetAt)}.
                    </p>
                  </div>
                </div>
              )}

              {/* Current Usage & Wallet Summary Card */}
              <section className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-5">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <div className="flex items-center gap-2.5">
                      <h2 className="font-display text-lg font-semibold text-zinc-900 dark:text-zinc-100">
                        Zapp {summary.planName} Plan
                      </h2>
                      <span
                        className={`text-xs font-medium capitalize ${
                          summary.subscriptionStatus === 'active'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : summary.subscriptionStatus === 'past_due'
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-red-600 dark:text-red-400'
                        }`}
                      >
                        · {summary.subscriptionStatus.replace('_', ' ')}
                      </span>
                    </div>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
                      Monthly credit reset date:{' '}
                      <span className="font-medium text-zinc-800 dark:text-zinc-200 tabular-nums">
                        {formatDateLabel(summary.resetAt)}
                      </span>
                      {summary.cancelAtPeriodEnd && ' · Scheduled to downgrade to Free at period end'}
                    </p>
                  </div>

                  {summary.planId !== 'free' && (
                    <div>
                      {summary.cancelAtPeriodEnd ? (
                        <button
                          type="button"
                          disabled={busyId === 'cancel-toggle'}
                          onClick={() => void handleToggleCancellation(false)}
                          className="rounded-lg border border-blue-500/40 bg-blue-500/10 px-3 py-1.5 text-xs font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-500/20"
                        >
                          Reactivate renewal
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={busyId === 'cancel-toggle'}
                          onClick={() => void handleToggleCancellation(true)}
                          className="rounded-lg border border-zinc-300 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                        >
                          Cancel renewal
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* KPI Strip */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/50 p-3.5">
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">Monthly Allowance</p>
                    <p className="mt-1 font-mono tabular-nums text-lg font-semibold text-zinc-900 dark:text-zinc-100">
                      {summary.monthlyAllocated.toLocaleString()}
                    </p>
                  </div>
                  <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/50 p-3.5">
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">Credits Consumed</p>
                    <p className="mt-1 font-mono tabular-nums text-lg font-semibold text-zinc-900 dark:text-zinc-100">
                      {summary.monthlyUsed.toLocaleString()}
                    </p>
                  </div>
                  <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/50 p-3.5">
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">Monthly Remaining</p>
                    <p className="mt-1 font-mono tabular-nums text-lg font-semibold text-zinc-900 dark:text-zinc-100">
                      {summary.monthlyRemaining.toLocaleString()}
                    </p>
                  </div>
                  <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/50 p-3.5">
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">Purchased Top-Up Credits</p>
                    <p className="mt-1 font-mono tabular-nums text-lg font-semibold text-blue-600 dark:text-blue-400">
                      {summary.topupRemaining.toLocaleString()}
                    </p>
                    {summary.topupRemaining > 0 && summary.topupExpiresAt && (
                      <p className="text-[11px] text-zinc-500 mt-0.5">
                        Valid until {formatDateLabel(summary.topupExpiresAt)}
                      </p>
                    )}
                  </div>
                </div>

                {/* Progress Bar */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-zinc-600 dark:text-zinc-400">
                      Monthly allowance usage ({summary.monthlyUsed.toLocaleString()} of{' '}
                      {summary.monthlyAllocated.toLocaleString()} credits)
                    </span>
                    <span className="font-mono tabular-nums font-semibold text-zinc-900 dark:text-zinc-100">
                      {summary.usagePercent}% used · {summary.totalRemaining.toLocaleString()} total available
                    </span>
                  </div>
                  <div className="h-2.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                    <div
                      className={`h-full transition-all duration-300 ${barColor}`}
                      style={{ width: `${Math.min(100, Math.max(0, summary.usagePercent))}%` }}
                    />
                  </div>
                </div>
              </section>

              {/* Subscription Plans */}
              <section className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
                      Subscription Plans
                    </h2>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      Monthly credits renew each billing cycle and match the depth of your AI tasks. Monthly credits do not roll over.
                    </p>
                  </div>
                  <div className="text-xs text-zinc-500 dark:text-zinc-400 flex items-center gap-1.5">
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
                    <span>
                      Gateway: <strong className="uppercase">{data.gateway.activeProvider}</strong>{' '}
                      ({data.gateway.configured ? 'Ready' : 'Awaiting merchant credentials'})
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
                  {data.plans.map((plan) => {
                    const isCurrent = summary.planId === plan.id && summary.subscriptionStatus !== 'expired';
                    const isBusy = busyId === `plan:${plan.id}`;
                    const isHighlighted = plan.is_recommended || plan.id === 'plus';
                    return (
                      <div
                        key={plan.id}
                        data-plan-tier={plan.id}
                        className={`relative flex flex-col justify-between rounded-xl border p-5 transition-colors ${
                          isHighlighted
                            ? 'border-blue-500 ring-1 ring-blue-500/35 bg-white dark:bg-[#131722]'
                            : isCurrent
                            ? 'border-zinc-400 dark:border-zinc-600 bg-white dark:bg-[#111114]'
                            : 'border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114]'
                        }`}
                      >
                        <div className="space-y-4">
                          <div>
                            <div className="flex items-center justify-between gap-2">
                              <h3 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
                                {plan.name}
                              </h3>
                              {isHighlighted ? (
                                <span className="text-[11px] font-semibold uppercase tracking-wider text-blue-600 dark:text-blue-400">
                                  Recommended
                                </span>
                              ) : isCurrent ? (
                                <span className="text-[11px] font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                                  Active
                                </span>
                              ) : null}
                            </div>
                            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400 min-h-[2rem]">
                              {plan.tagline}
                            </p>
                          </div>

                          <div>
                            <div className="flex items-baseline gap-1">
                              <span className="font-display text-2xl font-bold tabular-nums text-zinc-900 dark:text-zinc-50">
                                {formatZar(plan.monthly_price_zar)}
                              </span>
                              <span className="text-xs text-zinc-500">/month</span>
                            </div>
                            <p className="mt-1 text-xs font-medium text-blue-600 dark:text-blue-400 font-mono tabular-nums">
                              {plan.monthly_credits.toLocaleString()} monthly credits
                            </p>
                          </div>

                          <div className="grid grid-cols-2 gap-1.5 border-t border-zinc-200 dark:border-zinc-800 pt-3 text-[11px] text-zinc-600 dark:text-zinc-400">
                            <span>
                              Reasoning: <strong className="text-zinc-800 dark:text-zinc-200">{plan.allow_complex_reasoning ? 'Included' : 'Standard'}</strong>
                            </span>
                            <span>
                              Vision: <strong className="text-zinc-800 dark:text-zinc-200">{plan.allow_vision ? 'Included' : 'Upgrade'}</strong>
                            </span>
                            <span>
                              Deep Docs: <strong className="text-zinc-800 dark:text-zinc-200">{plan.allow_heavy_docs ? 'Included' : 'Limited'}</strong>
                            </span>
                            <span>
                              Modes: <strong className="text-zinc-800 dark:text-zinc-200 tabular-nums">{plan.allowed_presets.length}/4</strong>
                            </span>
                          </div>

                          <ul className="space-y-2 border-t border-zinc-200 dark:border-zinc-800 pt-3.5 text-xs text-zinc-700 dark:text-zinc-300">
                            {plan.features.map((feat, idx) => (
                              <li key={idx} className="flex items-start gap-2">
                                <Check className="h-3.5 w-3.5 text-blue-500 shrink-0 mt-0.5" />
                                <span>{feat}</span>
                              </li>
                            ))}
                          </ul>
                        </div>

                        <div className="pt-5">
                          <button
                            type="button"
                            disabled={isCurrent || isBusy}
                            onClick={() => void handleSelectPlan(plan.id)}
                            className={`w-full inline-flex items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors ${
                              isCurrent
                                ? 'border border-zinc-300 dark:border-zinc-700 bg-zinc-100 dark:bg-zinc-900 text-zinc-500 cursor-default'
                                : isHighlighted
                                ? 'bg-blue-600 hover:bg-blue-500 text-white'
                                : 'border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-900 dark:text-zinc-100'
                            }`}
                          >
                            {isCurrent ? (
                              <span>Current Plan</span>
                            ) : isBusy ? (
                              <span>Preparing...</span>
                            ) : plan.monthly_price_zar === 0 ? (
                              <span>Downgrade to {plan.name}</span>
                            ) : (
                              <>
                                <span>Select {plan.name}</span>
                                <ArrowUpRight className="h-3.5 w-3.5" />
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* Top-Up Credit Packages */}
              <section className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-4">
                <div>
                  <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
                    <Zap className="h-4 w-4 text-blue-500" />
                    <span>Credit Top-Up Packs</span>
                  </h2>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                    Add extra AI credits whenever you need them. Purchased top-ups are tracked separately from monthly plan credits and only consumed after monthly credits.
                  </p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  {data.topups.map((pkg) => {
                    const isBusy = busyId === `topup:${pkg.id}`;
                    return (
                      <div
                        key={pkg.id}
                        className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/50 p-4 flex flex-col justify-between gap-4"
                      >
                        <div>
                          <div className="flex items-baseline justify-between gap-2">
                            <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                              {pkg.name}
                            </h3>
                            <span className="font-display text-lg font-bold tabular-nums text-zinc-900 dark:text-zinc-50">
                              {formatZar(pkg.price_zar)}
                            </span>
                          </div>
                          <p className="mt-1 font-mono tabular-nums text-xs font-medium text-blue-600 dark:text-blue-400">
                            +{pkg.credits.toLocaleString()} credits · Valid {pkg.expiry_days} days
                          </p>
                          <p className="mt-1.5 text-xs text-zinc-500 dark:text-zinc-400">{pkg.description}</p>
                        </div>

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleBuyTopup(pkg.id)}
                          className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 hover:border-blue-500 hover:text-blue-600 dark:hover:text-blue-400 px-3 py-2 text-xs font-medium text-zinc-800 dark:text-zinc-200 transition-colors"
                        >
                          {isBusy ? 'Preparing checkout...' : `Buy ${pkg.credits.toLocaleString()} credits`}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* Recent Usage & Credit Activity + Purchase History */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <section className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] overflow-hidden">
                  <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800">
                    <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                      Recent Credit Activity
                    </h2>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                      Audit trail of monthly allocations, AI usage, refunds, and top-ups.
                    </p>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
                        <tr>
                          <th className="px-4 py-2.5 font-medium">Activity</th>
                          <th className="px-4 py-2.5 font-medium text-right">Credits</th>
                          <th className="px-4 py-2.5 font-medium text-right">Balance</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                        {data.ledger.length === 0 ? (
                          <tr>
                            <td colSpan={3} className="px-4 py-4 text-zinc-500">
                              No credit activity recorded yet.
                            </td>
                          </tr>
                        ) : (
                          data.ledger.map((item) => (
                            <tr key={item.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-900/40">
                              <td className="px-4 py-2.5">
                                <p className="font-medium text-zinc-900 dark:text-zinc-100">{item.reason}</p>
                                <p className="text-[11px] text-zinc-500">
                                  {formatLedgerTypeLabel(item.transaction_type)} · {formatDateLabel(item.created_at)}
                                </p>
                              </td>
                              <td
                                className={`px-4 py-2.5 text-right font-mono tabular-nums font-medium ${
                                  item.amount >= 0
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : 'text-zinc-800 dark:text-zinc-200'
                                }`}
                              >
                                {item.amount >= 0 ? `+${item.amount.toLocaleString()}` : item.amount.toLocaleString()}
                              </td>
                              <td className="px-4 py-2.5 text-right font-mono tabular-nums text-zinc-500">
                                {item.balance_after.toLocaleString()}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </section>

                <section className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] overflow-hidden">
                  <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800">
                    <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                      Payment & Billing History
                    </h2>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                      Verified subscription and top-up payment transactions in ZAR.
                    </p>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
                        <tr>
                          <th className="px-4 py-2.5 font-medium">Reference</th>
                          <th className="px-4 py-2.5 font-medium text-right">Amount</th>
                          <th className="px-4 py-2.5 font-medium text-right">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                        {data.payments.length === 0 ? (
                          <tr>
                            <td colSpan={3} className="px-4 py-4 text-zinc-500">
                              No payments recorded yet.
                            </td>
                          </tr>
                        ) : (
                          data.payments.map((pay) => (
                            <tr key={pay.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-900/40">
                              <td className="px-4 py-2.5">
                                <p className="font-medium text-zinc-900 dark:text-zinc-100 capitalize">
                                  {pay.kind} · {pay.target_id}
                                </p>
                                <p className="text-[11px] font-mono text-zinc-500">
                                  {pay.gateway_reference || pay.id.slice(0, 8)} · {formatDateLabel(pay.created_at)}
                                </p>
                              </td>
                              <td className="px-4 py-2.5 text-right font-mono tabular-nums font-medium text-zinc-900 dark:text-zinc-100">
                                {formatZar(pay.amount_zar)}
                              </td>
                              <td className="px-4 py-2.5 text-right capitalize">
                                <span
                                  className={`font-medium ${
                                    pay.status === 'paid'
                                      ? 'text-emerald-600 dark:text-emerald-400'
                                      : pay.status === 'failed' || pay.status === 'refunded'
                                      ? 'text-red-600 dark:text-red-400'
                                      : 'text-zinc-500'
                                  }`}
                                >
                                  {pay.status}
                                </span>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </section>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
