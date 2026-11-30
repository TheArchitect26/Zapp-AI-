import { Calculator, RotateCcw } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { PlanTier } from '../types';
import type { AdminPlanRow } from './AdminBillingPanel';

interface AdminSimulatorPanelProps {
  plans: AdminPlanRow[];
  defaults: {
    hostingZar: number;
    opsZar: number;
    feePercent: number;
    feeFixedZar: number;
    usdToZarRate: number;
    usdPerCredit: number;
    creditMarkupMultiplier: number;
  };
}

type UsageIntensity = 'light' | 'average' | 'heavy' | 'max';
type MixPresetId = 'balanced' | 'free_heavy' | 'plus_focused' | 'starter_only' | 'plus_only' | 'pro_only' | 'custom';

const USER_COUNT_PRESETS = [100, 500, 1000, 2500, 5000, 10000] as const;

const INTENSITY_TIERS: Array<{ id: UsageIntensity; label: string; shortLabel: string; ratio: number }> = [
  { id: 'light', label: 'Light Usage (35% credits)', shortLabel: 'Light · 35%', ratio: 0.35 },
  { id: 'average', label: 'Average Usage (60% credits)', shortLabel: 'Average · 60%', ratio: 0.6 },
  { id: 'heavy', label: 'Heavy Usage (85% credits)', shortLabel: 'Heavy · 85%', ratio: 0.85 },
  { id: 'max', label: 'Max Allowance (100% credits)', shortLabel: 'Max · 100%', ratio: 1.0 },
];

const MIX_PRESETS: Array<{ id: Exclude<MixPresetId, 'custom'>; label: string; mix: Record<PlanTier, number> }> = [
  { id: 'balanced', label: 'Balanced Growth', mix: { free: 65, starter: 18, plus: 12, pro: 5 } },
  { id: 'free_heavy', label: 'Free-Heavy Viral', mix: { free: 80, starter: 11, plus: 7, pro: 2 } },
  { id: 'plus_focused', label: 'Plus-Focused', mix: { free: 45, starter: 20, plus: 25, pro: 10 } },
  { id: 'starter_only', label: '100% Starter', mix: { free: 0, starter: 100, plus: 0, pro: 0 } },
  { id: 'plus_only', label: '100% Plus', mix: { free: 0, starter: 0, plus: 100, pro: 0 } },
  { id: 'pro_only', label: '100% Pro', mix: { free: 0, starter: 0, plus: 0, pro: 100 } },
];

function fmtZar(v: number): string {
  const num = Number(v || 0);
  const abs = Math.abs(num);
  const s = `R${abs.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return num < 0 ? `-${s}` : s;
}

function fmtUsd(v: number): string {
  const num = Number(v || 0);
  const abs = Math.abs(num);
  const s = `$${abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return num < 0 ? `-${s}` : s;
}

interface ProjectionParams {
  userCount: number;
  mix: Record<PlanTier, number>;
  usageRatio: number;
  topupAdoptionPct: number;
  avgTopupSpendZar: number;
  hostingZar: number;
  opsZar: number;
  feePercent: number;
  feeFixedZar: number;
  planMap: Map<PlanTier, AdminPlanRow>;
  usdToZarRate: number;
  usdPerCredit: number;
  creditMarkupMultiplier: number;
}

function computeProjection(params: ProjectionParams) {
  const safeUsers = Math.max(0, Number(params.userCount) || 0);
  const mixSum = params.mix.free + params.mix.starter + params.mix.plus + params.mix.pro;
  const normDivisor = mixSum > 0 ? mixSum : 100;
  const tiers: PlanTier[] = ['free', 'starter', 'plus', 'pro'];
  const impliedRawAiPerCreditZar =
    (params.usdPerCredit / Math.max(0.5, params.creditMarkupMultiplier)) * params.usdToZarRate;

  const rows = tiers.map((tier) => {
    const plan = params.planMap.get(tier);
    const pct = mixSum > 0 ? params.mix[tier] / normDivisor : 0.25;
    const usersCount = Math.round(safeUsers * pct);
    const priceZar = plan?.monthly_price_zar ?? 0;
    const targetAiZar = plan?.ai_cost_target_zar ?? 0;
    const monthlyCredits = plan?.monthly_credits ?? 100;

    const estimatedAiPerUserZar = Math.max(
      targetAiZar * params.usageRatio,
      monthlyCredits * params.usageRatio * impliedRawAiPerCreditZar
    );

    const subRevenueZar = usersCount * priceZar;
    const aiCostZar = usersCount * estimatedAiPerUserZar;
    const txFeesZar =
      priceZar > 0 ? usersCount * (priceZar * (params.feePercent / 100) + params.feeFixedZar) : 0;

    return {
      tier,
      name: plan?.name || tier.toUpperCase(),
      usersCount,
      sharePct: pct * 100,
      priceZar,
      monthlyCredits,
      subRevenueZar,
      aiCostZar,
      aiCostUsd: params.usdToZarRate > 0 ? aiCostZar / params.usdToZarRate : 0,
      txFeesZar,
    };
  });

  const subscriptionRevenueZar = rows.reduce((s, r) => s + r.subRevenueZar, 0);
  const topupBuyers = Math.round(safeUsers * (Math.max(0, Math.min(100, params.topupAdoptionPct)) / 100));
  const topupRevenueZar = topupBuyers * Math.max(0, params.avgTopupSpendZar);
  const topupAiCostZar = topupRevenueZar * (1 / Math.max(1, params.creditMarkupMultiplier)) * params.usageRatio;
  const topupFeesZar =
    topupBuyers > 0 ? topupBuyers * (params.avgTopupSpendZar * (params.feePercent / 100) + params.feeFixedZar) : 0;

  const totalRevenueZar = subscriptionRevenueZar + topupRevenueZar;
  const totalAiCostZar = rows.reduce((s, r) => s + r.aiCostZar, 0) + topupAiCostZar;
  const totalAiCostUsd = params.usdToZarRate > 0 ? totalAiCostZar / params.usdToZarRate : 0;
  const totalPaymentFeesZar = rows.reduce((s, r) => s + r.txFeesZar, 0) + topupFeesZar;
  const grossContributionZar = totalRevenueZar - totalAiCostZar - totalPaymentFeesZar;
  const fixedCostsZar = Math.max(0, params.hostingZar) + Math.max(0, params.opsZar);
  const netProfitZar = grossContributionZar - fixedCostsZar;
  const marginPercent = totalRevenueZar > 0 ? (netProfitZar / totalRevenueZar) * 100 : 0;
  const aiSpendRatioPercent = totalRevenueZar > 0 ? (totalAiCostZar / totalRevenueZar) * 100 : 0;

  const paidSubs = rows.filter((r) => r.priceZar > 0).reduce((s, r) => s + r.usersCount, 0);
  const arpuZar = safeUsers > 0 ? totalRevenueZar / safeUsers : 0;
  const avgAiPerUserZar = safeUsers > 0 ? totalAiCostZar / safeUsers : 0;
  const grossContributionPerUserZar = safeUsers > 0 ? grossContributionZar / safeUsers : 0;
  const breakEvenUsers =
    fixedCostsZar === 0
      ? 0
      : grossContributionPerUserZar > 0
      ? Math.ceil(fixedCostsZar / grossContributionPerUserZar)
      : null;

  return {
    rows,
    mixSum,
    paidSubs,
    topupBuyers,
    subscriptionRevenueZar,
    topupRevenueZar,
    totalRevenueZar,
    totalAiCostZar,
    totalAiCostUsd,
    totalPaymentFeesZar,
    grossContributionZar,
    fixedCostsZar,
    netProfitZar,
    marginPercent,
    aiSpendRatioPercent,
    arpuZar,
    avgAiPerUserZar,
    breakEvenUsers,
  };
}

export function AdminSimulatorPanel({ plans, defaults }: AdminSimulatorPanelProps) {
  const [totalUsers, setTotalUsers] = useState(1000);
  const [mixPreset, setMixPreset] = useState<MixPresetId>('balanced');
  const [mix, setMix] = useState<Record<PlanTier, number>>({
    free: 65,
    starter: 18,
    plus: 12,
    pro: 5,
  });
  const [intensity, setIntensity] = useState<UsageIntensity>('average');
  const [topupAdoptionPct, setTopupAdoptionPct] = useState(8);
  const [avgTopupSpendZar, setAvgTopupSpendZar] = useState(49);
  const [hostingZar, setHostingZar] = useState(defaults.hostingZar);
  const [opsZar, setOpsZar] = useState(defaults.opsZar);
  const [feePercent, setFeePercent] = useState(defaults.feePercent);
  const [feeFixedZar, setFeeFixedZar] = useState(defaults.feeFixedZar);

  useEffect(() => {
    setHostingZar(defaults.hostingZar);
    setOpsZar(defaults.opsZar);
    setFeePercent(defaults.feePercent);
    setFeeFixedZar(defaults.feeFixedZar);
  }, [defaults.hostingZar, defaults.opsZar, defaults.feePercent, defaults.feeFixedZar]);

  const planMap = useMemo(() => {
    const m = new Map<PlanTier, AdminPlanRow>();
    for (const p of plans) m.set(p.id, p);
    return m;
  }, [plans]);

  const usageRatio = useMemo(
    () => INTENSITY_TIERS.find((t) => t.id === intensity)?.ratio ?? 0.6,
    [intensity]
  );

  const projection = useMemo(
    () =>
      computeProjection({
        userCount: totalUsers,
        mix,
        usageRatio,
        topupAdoptionPct,
        avgTopupSpendZar,
        hostingZar,
        opsZar,
        feePercent,
        feeFixedZar,
        planMap,
        usdToZarRate: defaults.usdToZarRate,
        usdPerCredit: defaults.usdPerCredit,
        creditMarkupMultiplier: defaults.creditMarkupMultiplier,
      }),
    [
      totalUsers,
      mix,
      usageRatio,
      topupAdoptionPct,
      avgTopupSpendZar,
      hostingZar,
      opsZar,
      feePercent,
      feeFixedZar,
      planMap,
      defaults,
    ]
  );

  const scaleComparison = useMemo(
    () =>
      USER_COUNT_PRESETS.map((count) => ({
        userCount: count,
        ...computeProjection({
          userCount: count,
          mix,
          usageRatio,
          topupAdoptionPct,
          avgTopupSpendZar,
          hostingZar,
          opsZar,
          feePercent,
          feeFixedZar,
          planMap,
          usdToZarRate: defaults.usdToZarRate,
          usdPerCredit: defaults.usdPerCredit,
          creditMarkupMultiplier: defaults.creditMarkupMultiplier,
        }),
      })),
    [
      mix,
      usageRatio,
      topupAdoptionPct,
      avgTopupSpendZar,
      hostingZar,
      opsZar,
      feePercent,
      feeFixedZar,
      planMap,
      defaults,
    ]
  );

  const handleSelectMixPreset = (presetId: Exclude<MixPresetId, 'custom'>) => {
    const found = MIX_PRESETS.find((p) => p.id === presetId);
    if (!found) return;
    setMixPreset(presetId);
    setMix({ ...found.mix });
  };

  const handleResetDefaults = () => {
    setTotalUsers(1000);
    setMixPreset('balanced');
    setMix({ free: 65, starter: 18, plus: 12, pro: 5 });
    setIntensity('average');
    setTopupAdoptionPct(8);
    setAvgTopupSpendZar(49);
    setHostingZar(defaults.hostingZar);
    setOpsZar(defaults.opsZar);
    setFeePercent(defaults.feePercent);
    setFeeFixedZar(defaults.feeFixedZar);
  };

  const clampedUsers = Math.max(100, Math.min(10000, Math.round(Number(totalUsers) || 100)));

  const revenueDenominator = Math.max(
    projection.totalRevenueZar,
    projection.totalAiCostZar + projection.totalPaymentFeesZar + projection.fixedCostsZar,
    1
  );
  const aiBarPct = (projection.totalAiCostZar / revenueDenominator) * 100;
  const feesBarPct = (projection.totalPaymentFeesZar / revenueDenominator) * 100;
  const fixedBarPct = (projection.fixedCostsZar / revenueDenominator) * 100;
  const profitBarPct = Math.max(0, (projection.netProfitZar / revenueDenominator) * 100);

  return (
    <div className="space-y-6">
      {/* Header & Controls Surface */}
      <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-zinc-200 dark:border-zinc-800 pb-4">
          <div>
            <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
              <Calculator className="h-4 w-4 text-blue-500" />
              <span>Profitability Simulator</span>
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
              Project monthly ZAR revenue, AI provider expenditure, payment gateway fees, and operating margin across 100 to 10,000 users without affecting live billing data.
            </p>
          </div>
          <button
            type="button"
            onClick={handleResetDefaults}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reset Defaults</span>
          </button>
        </div>

        {/* User Scale Selector (100 - 10,000) */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label htmlFor="sim-user-range" className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
              Active User Scale (100 – 10,000)
            </label>
            <div className="flex flex-wrap items-center gap-1.5">
              {USER_COUNT_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setTotalUsers(preset)}
                  className={`rounded-md border px-2.5 py-1.5 text-xs font-mono tabular-nums transition-colors whitespace-nowrap shrink-0 ${
                    totalUsers === preset
                      ? 'border-blue-500 bg-blue-600 text-white font-medium'
                      : 'border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                  }`}
                >
                  {preset.toLocaleString()}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
            <input
              id="sim-user-range"
              type="range"
              min={100}
              max={10000}
              step={50}
              value={clampedUsers}
              onChange={(e) => setTotalUsers(Number(e.target.value))}
              className="flex-1 accent-blue-600 cursor-pointer"
            />
            <div className="flex items-center gap-2 shrink-0">
              <input
                type="number"
                min={100}
                max={10000}
                step={50}
                aria-label="Simulated total users"
                value={totalUsers}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setTotalUsers(Number.isFinite(val) ? Math.max(0, Math.min(100000, val)) : 100);
                }}
                className="w-28 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-3 py-1.5 text-sm font-mono tabular-nums text-right"
              />
              <span className="text-xs text-zinc-500 dark:text-zinc-400">users</span>
            </div>
          </div>
        </div>

        {/* Usage Tier & Plan Mix Toggles */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 border-t border-zinc-200 dark:border-zinc-800 pt-5">
          <div className="space-y-2.5">
            <p className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
              Usage Intensity Tier (Monthly Credit Consumption)
            </p>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 rounded-lg bg-zinc-100 dark:bg-zinc-900 p-1">
              {INTENSITY_TIERS.map((tier) => (
                <button
                  key={tier.id}
                  type="button"
                  onClick={() => setIntensity(tier.id)}
                  className={`rounded-md px-2.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    intensity === tier.id
                      ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                      : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                  }`}
                >
                  {tier.shortLabel}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              Models average monthly AI consumption per user relative to each plan’s credit allowance and target cost ceiling.
            </p>
          </div>

          <div className="space-y-2.5">
            <p className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
              Subscription Tier Mix Presets
            </p>
            <div className="flex flex-wrap gap-1.5">
              {MIX_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => handleSelectMixPreset(preset.id)}
                  className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    mixPreset === preset.id
                      ? 'border-blue-500 bg-blue-600 text-white'
                      : 'border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Fine-Grained Tier Mix & Cost Inputs */}
        <div className="space-y-3 text-xs border-t border-zinc-200 dark:border-zinc-800 pt-5">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {(['free', 'starter', 'plus', 'pro'] as PlanTier[]).map((tier) => (
              <div key={tier}>
                <label className="block text-[11px] text-zinc-500 dark:text-zinc-400 mb-1 capitalize">
                  {tier} Mix (%)
                </label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={mix[tier]}
                  onChange={(e) => {
                    setMixPreset('custom');
                    setMix((prev) => ({ ...prev, [tier]: Math.max(0, Number(e.target.value)) }));
                  }}
                  className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-1.5 font-mono tabular-nums"
                />
              </div>
            ))}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <div>
              <label className="block text-[11px] text-zinc-500 dark:text-zinc-400 mb-1">Top-Up Buyers (%)</label>
              <input
                type="number"
                min={0}
                max={100}
                value={topupAdoptionPct}
                onChange={(e) => setTopupAdoptionPct(Math.max(0, Math.min(100, Number(e.target.value))))}
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-1.5 font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[11px] text-zinc-500 dark:text-zinc-400 mb-1">Avg Top-Up (ZAR)</label>
              <input
                type="number"
                min={0}
                value={avgTopupSpendZar}
                onChange={(e) => setAvgTopupSpendZar(Math.max(0, Number(e.target.value)))}
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-1.5 font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[11px] text-zinc-500 dark:text-zinc-400 mb-1">Hosting (ZAR/mo)</label>
              <input
                type="number"
                min={0}
                value={hostingZar}
                onChange={(e) => setHostingZar(Math.max(0, Number(e.target.value)))}
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-1.5 font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[11px] text-zinc-500 dark:text-zinc-400 mb-1">Ops / Support (ZAR/mo)</label>
              <input
                type="number"
                min={0}
                value={opsZar}
                onChange={(e) => setOpsZar(Math.max(0, Number(e.target.value)))}
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-1.5 font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[11px] text-zinc-500 dark:text-zinc-400 mb-1">Gateway Fee (%)</label>
              <input
                type="number"
                step="0.1"
                min={0}
                value={feePercent}
                onChange={(e) => setFeePercent(Math.max(0, Number(e.target.value)))}
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-1.5 font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[11px] text-zinc-500 dark:text-zinc-400 mb-1">Gateway Fixed (ZAR/tx)</label>
              <input
                type="number"
                step="0.5"
                min={0}
                value={feeFixedZar}
                onChange={(e) => setFeeFixedZar(Math.max(0, Number(e.target.value)))}
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-1.5 font-mono tabular-nums"
              />
            </div>
          </div>
        </div>

        {projection.mixSum !== 100 && (
          <p className="text-[11px] text-amber-600 dark:text-amber-400">
            Plan mix weights currently sum to {projection.mixSum}%. Ratios are automatically normalized to 100%.
          </p>
        )}
      </div>

      {/* KPI Projection Strip */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        {[
          {
            label: 'Projected Revenue',
            value: fmtZar(projection.totalRevenueZar),
            sub: `Subs ${fmtZar(projection.subscriptionRevenueZar)} · Top-ups ${fmtZar(projection.topupRevenueZar)}`,
            tone: 'neutral' as const,
          },
          {
            label: 'Projected AI Spend',
            value: fmtZar(projection.totalAiCostZar),
            sub: `${fmtUsd(projection.totalAiCostUsd)} USD · ${projection.aiSpendRatioPercent.toFixed(1)}% of rev`,
            tone: 'neutral' as const,
          },
          {
            label: 'Gateway + Fixed Costs',
            value: fmtZar(projection.totalPaymentFeesZar + projection.fixedCostsZar),
            sub: `Fees ${fmtZar(projection.totalPaymentFeesZar)} · Fixed ${fmtZar(projection.fixedCostsZar)}`,
            tone: 'neutral' as const,
          },
          {
            label: 'Projected Net Profit',
            value: fmtZar(projection.netProfitZar),
            sub: projection.netProfitZar >= 0 ? 'Status: Profitable' : 'Status: Net Loss',
            tone: projection.netProfitZar >= 0 ? ('positive' as const) : ('negative' as const),
          },
          {
            label: 'Operating Margin',
            value: `${projection.marginPercent.toFixed(1)}%`,
            sub:
              projection.breakEvenUsers === null
                ? 'Break-even: Negative unit margin'
                : `Break-even: ${projection.breakEvenUsers.toLocaleString()} users`,
            tone: 'neutral' as const,
          },
          {
            label: 'Paying Subscribers',
            value: projection.paidSubs.toLocaleString(),
            sub: `ARPU ${fmtZar(projection.arpuZar)} / user`,
            tone: 'neutral' as const,
          },
        ].map((card) => (
          <div
            key={card.label}
            className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-4"
          >
            <p className="text-xs text-zinc-500 dark:text-zinc-400">{card.label}</p>
            <p
              className={`mt-1 font-mono tabular-nums text-lg font-semibold ${
                card.tone === 'positive'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : card.tone === 'negative'
                  ? 'text-red-600 dark:text-red-400'
                  : 'text-zinc-900 dark:text-zinc-100'
              }`}
            >
              {card.value}
            </p>
            <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400 truncate">{card.sub}</p>
          </div>
        ))}
      </div>

      {/* Revenue vs Cost Distribution Bar */}
      <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Revenue Allocation vs Expenditure
          </h3>
          <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-600 dark:text-zinc-400">
            <span>AI Spend: {fmtZar(projection.totalAiCostZar)}</span>
            <span aria-hidden="true">·</span>
            <span>Gateway Fees: {fmtZar(projection.totalPaymentFeesZar)}</span>
            <span aria-hidden="true">·</span>
            <span>Fixed Overhead: {fmtZar(projection.fixedCostsZar)}</span>
            <span aria-hidden="true">·</span>
            <span
              className={
                projection.netProfitZar >= 0
                  ? 'font-medium text-emerald-600 dark:text-emerald-400'
                  : 'font-medium text-red-600 dark:text-red-400'
              }
            >
              {projection.netProfitZar >= 0 ? 'Net Profit' : 'Deficit'}: {fmtZar(projection.netProfitZar)}
            </span>
          </div>
        </div>

        <div className="h-3 w-full overflow-hidden rounded-md bg-zinc-100 dark:bg-zinc-900 flex">
          {aiBarPct > 0 && (
            <div
              style={{ width: `${Math.min(100, aiBarPct)}%` }}
              className="h-full bg-amber-500"
              title={`AI Expenditure: ${fmtZar(projection.totalAiCostZar)}`}
            />
          )}
          {feesBarPct > 0 && (
            <div
              style={{ width: `${Math.min(100, feesBarPct)}%` }}
              className="h-full bg-zinc-400 dark:bg-zinc-600"
              title={`Payment Gateway Fees: ${fmtZar(projection.totalPaymentFeesZar)}`}
            />
          )}
          {fixedBarPct > 0 && (
            <div
              style={{ width: `${Math.min(100, fixedBarPct)}%` }}
              className="h-full bg-blue-500"
              title={`Fixed Hosting & Ops: ${fmtZar(projection.fixedCostsZar)}`}
            />
          )}
          {profitBarPct > 0 && (
            <div
              style={{ width: `${Math.min(100, profitBarPct)}%` }}
              className="h-full bg-emerald-600"
              title={`Projected Net Profit: ${fmtZar(projection.netProfitZar)}`}
            />
          )}
        </div>
      </div>

      {/* Scale Milestone Comparison Matrix (100 to 10,000 Users) */}
      <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Growth Scale Projection (100 – 10,000 Users)
          </h3>
          <span className="text-xs text-zinc-500 dark:text-zinc-400">
            Click any row to apply that user count
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
              <tr>
                <th className="px-4 py-2.5 font-medium">Total Users</th>
                <th className="px-4 py-2.5 font-medium text-right">Paid Subs</th>
                <th className="px-4 py-2.5 font-medium text-right">Monthly Revenue</th>
                <th className="px-4 py-2.5 font-medium text-right">AI Expenditure (ZAR)</th>
                <th className="px-4 py-2.5 font-medium text-right">AI Expenditure (USD)</th>
                <th className="px-4 py-2.5 font-medium text-right">Gateway + Fixed</th>
                <th className="px-4 py-2.5 font-medium text-right">Net Profit</th>
                <th className="px-4 py-2.5 font-medium text-right">Margin</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
              {scaleComparison.map((row) => {
                const isSelected = totalUsers === row.userCount;
                return (
                  <tr
                    key={row.userCount}
                    onClick={() => setTotalUsers(row.userCount)}
                    className={`cursor-pointer transition-colors ${
                      isSelected
                        ? 'bg-blue-50/70 dark:bg-blue-950/25'
                        : 'hover:bg-zinc-50 dark:hover:bg-zinc-900/50'
                    }`}
                  >
                    <td className="px-4 py-2.5 font-mono tabular-nums font-medium text-zinc-900 dark:text-zinc-100">
                      {row.userCount.toLocaleString()} users
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-zinc-600 dark:text-zinc-400">
                      {row.paidSubs.toLocaleString()}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                      {fmtZar(row.totalRevenueZar)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-zinc-700 dark:text-zinc-300">
                      {fmtZar(row.totalAiCostZar)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                      {fmtUsd(row.totalAiCostUsd)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-zinc-600 dark:text-zinc-400">
                      {fmtZar(row.totalPaymentFeesZar + row.fixedCostsZar)}
                    </td>
                    <td
                      className={`px-4 py-2.5 text-right font-mono tabular-nums font-medium ${
                        row.netProfitZar >= 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-red-600 dark:text-red-400'
                      }`}
                    >
                      {fmtZar(row.netProfitZar)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-zinc-700 dark:text-zinc-300">
                      {row.marginPercent.toFixed(1)}%
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Tier-by-Tier Simulated Unit Economics */}
      <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800">
          <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Simulated Tier Unit Economics ({totalUsers.toLocaleString()} Users)
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
              <tr>
                <th className="px-4 py-2.5 font-medium">Plan</th>
                <th className="px-4 py-2.5 font-medium text-right">Users (Share)</th>
                <th className="px-4 py-2.5 font-medium text-right">Sub Revenue (ZAR)</th>
                <th className="px-4 py-2.5 font-medium text-right">AI Cost (ZAR)</th>
                <th className="px-4 py-2.5 font-medium text-right">AI Cost (USD)</th>
                <th className="px-4 py-2.5 font-medium text-right">Gateway Fees</th>
                <th className="px-4 py-2.5 font-medium text-right">Tier Contribution</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
              {projection.rows.map((r) => {
                const net = r.subRevenueZar - r.aiCostZar - r.txFeesZar;
                return (
                  <tr key={r.tier} className="hover:bg-zinc-50 dark:hover:bg-zinc-900/50">
                    <td className="px-4 py-2.5 font-medium text-zinc-900 dark:text-zinc-100">
                      {r.name} ({fmtZar(r.priceZar)}/mo)
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-zinc-700 dark:text-zinc-300">
                      {r.usersCount.toLocaleString()} ({r.sharePct.toFixed(0)}%)
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                      {fmtZar(r.subRevenueZar)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-zinc-700 dark:text-zinc-300">
                      {fmtZar(r.aiCostZar)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                      {fmtUsd(r.aiCostUsd)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-zinc-600 dark:text-zinc-400">
                      {fmtZar(r.txFeesZar)}
                    </td>
                    <td
                      className={`px-4 py-2.5 text-right font-mono tabular-nums font-medium ${
                        net >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'
                      }`}
                    >
                      {fmtZar(net)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
