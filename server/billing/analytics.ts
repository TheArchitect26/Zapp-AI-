import { db } from '../db.ts';
import type { PlanTier } from '../types.ts';
import { getAllPlans, getAllTopupPackages, getBillingConfig } from './config.ts';
import { getPaymentGatewayStatus } from './payments.ts';

export function getAdminBillingDashboard() {
  const cfg = getBillingConfig();
  const plans = getAllPlans(true);
  const topups = getAllTopupPackages(true);
  const planMap = new Map<PlanTier, (typeof plans)[number]>(plans.map((p) => [p.id, p]));

  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0)).toISOString();
  const fourteenDaysAgo = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000).toISOString();

  // 1. Real subscriber counts & status breakdown
  const subscriberRows = db
    .prepare(`
      SELECT
        COALESCE(s.plan_id, u.plan_tier) AS plan_id,
        COALESCE(s.status, 'active') AS sub_status,
        COUNT(*) AS count
      FROM users u
      LEFT JOIN user_subscriptions s ON s.user_id = u.id
      GROUP BY COALESCE(s.plan_id, u.plan_tier), COALESCE(s.status, 'active')
    `)
    .all() as Array<{ plan_id: PlanTier; sub_status: string; count: number }>;

  const subscribersByPlan: Record<PlanTier, number> = { free: 0, starter: 0, plus: 0, pro: 0 };
  const subscribersByStatus: Record<string, number> = { active: 0, past_due: 0, cancelled: 0, expired: 0 };

  let mrrZar = 0;
  let totalUsers = 0;
  let payingActiveSubscribers = 0;

  for (const row of subscriberRows) {
    const pid = row.plan_id in subscribersByPlan ? row.plan_id : 'free';
    subscribersByPlan[pid] += row.count;
    subscribersByStatus[row.sub_status] = (subscribersByStatus[row.sub_status] || 0) + row.count;
    totalUsers += row.count;
    const plan = planMap.get(pid);
    if (plan && plan.monthly_price_zar > 0 && row.sub_status === 'active') {
      mrrZar += plan.monthly_price_zar * row.count;
      payingActiveSubscribers += row.count;
    }
  }

  // 2. Real Revenue from payment_transactions (paid vs refunded vs failed)
  const paymentAgg = db
    .prepare(`
      SELECT
        SUM(CASE WHEN status = 'paid' AND created_at >= ? AND kind IN ('subscription', 'renewal') THEN amount_zar ELSE 0 END) AS mtd_subscription_zar,
        SUM(CASE WHEN status = 'paid' AND created_at >= ? AND kind = 'topup' THEN amount_zar ELSE 0 END) AS mtd_topup_zar,
        SUM(CASE WHEN status = 'paid' AND created_at >= ? THEN fee_zar ELSE 0 END) AS mtd_fees_zar,
        SUM(CASE WHEN status = 'paid' THEN amount_zar ELSE 0 END) AS lifetime_revenue_zar,
        SUM(CASE WHEN status = 'refunded' AND created_at >= ? THEN amount_zar ELSE 0 END) AS mtd_refunds_zar,
        SUM(CASE WHEN status = 'failed' AND created_at >= ? THEN 1 ELSE 0 END) AS mtd_failed_count,
        SUM(CASE WHEN status = 'failed' AND created_at >= ? THEN amount_zar ELSE 0 END) AS mtd_failed_zar
      FROM payment_transactions
    `)
    .get(monthStart, monthStart, monthStart, monthStart, monthStart, monthStart) as Record<string, number | null>;

  const mtdSubscriptionRevenueZar = Number(paymentAgg?.mtd_subscription_zar || 0);
  const mtdTopupRevenueZar = Number(paymentAgg?.mtd_topup_zar || 0);
  const mtdTotalRevenueZar = Number((mtdSubscriptionRevenueZar + mtdTopupRevenueZar).toFixed(2));
  const mtdPaymentFeesZar = Number(paymentAgg?.mtd_fees_zar || 0);
  const mtdRefundsZar = Number(paymentAgg?.mtd_refunds_zar || 0);
  const mtdFailedPaymentsCount = Number(paymentAgg?.mtd_failed_count || 0);
  const mtdFailedPaymentsZar = Number(paymentAgg?.mtd_failed_zar || 0);
  const lifetimeRevenueZar = Number(paymentAgg?.lifetime_revenue_zar || 0);

  const revenueByPlanRows = db
    .prepare(`
      SELECT target_id AS plan_id, COUNT(*) AS payments, COALESCE(SUM(amount_zar), 0) AS revenue_zar
      FROM payment_transactions
      WHERE status = 'paid' AND kind IN ('subscription', 'renewal') AND created_at >= ?
      GROUP BY target_id
    `)
    .all(monthStart) as Array<{ plan_id: string; payments: number; revenue_zar: number }>;

  // 3. Usage, Credits Consumed/Allocated & Failed Requests
  const creditWalletTotals = db
    .prepare(`
      SELECT
        COALESCE(SUM(monthly_credits_allocated), 0) AS total_allocated,
        COALESCE(SUM(monthly_credits_used), 0) AS total_monthly_used,
        COALESCE(SUM(monthly_credits_remaining), 0) AS total_monthly_remaining,
        COALESCE(SUM(topup_credits_remaining), 0) AS total_topup_remaining
      FROM credit_wallets
    `)
    .get() as Record<string, number | null>;

  const creditsByPlan = db
    .prepare(`
      SELECT
        COALESCE(s.plan_id, u.plan_tier) AS plan_id,
        COUNT(*) AS accounts,
        COALESCE(AVG(w.monthly_credits_used), 0) AS avg_credits_used,
        COALESCE(SUM(w.monthly_credits_used), 0) AS total_credits_used
      FROM users u
      LEFT JOIN user_subscriptions s ON s.user_id = u.id
      LEFT JOIN credit_wallets w ON w.user_id = u.id
      GROUP BY COALESCE(s.plan_id, u.plan_tier)
    `)
    .all() as Array<{ plan_id: PlanTier; accounts: number; avg_credits_used: number; total_credits_used: number }>;

  const requestStats = db
    .prepare(`
      SELECT
        COUNT(*) AS total_requests,
        SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) AS successful_requests,
        SUM(CASE WHEN status != 'success' THEN 1 ELSE 0 END) AS failed_requests,
        COALESCE(SUM(estimated_cost_usd), 0) AS total_cost_usd,
        SUM(CASE WHEN created_at >= ? AND status = 'success' THEN estimated_cost_usd ELSE 0 END) AS mtd_cost_usd,
        SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS mtd_requests
      FROM usage_logs
    `)
    .get(monthStart, monthStart) as Record<string, number | null>;

  const totalRequests = Number(requestStats?.total_requests || 0);
  const successfulRequests = Number(requestStats?.successful_requests || 0);
  const failedRequests = Number(requestStats?.failed_requests || 0);
  const totalCostUsd = Number(requestStats?.total_cost_usd || 0);
  const mtdCostUsd = Number(requestStats?.mtd_cost_usd || 0);
  const mtdRequests = Number(requestStats?.mtd_requests || 0);

  const mtdAiCostZar = Number((mtdCostUsd * cfg.usdToZarRate).toFixed(2));
  const totalAiCostZar = Number((totalCostUsd * cfg.usdToZarRate).toFixed(2));
  const avgCostPerRequestZar = mtdRequests > 0 ? Number((mtdAiCostZar / mtdRequests).toFixed(4)) : 0;
  const avgCostPerActiveUserZar = totalUsers > 0 ? Number((mtdAiCostZar / totalUsers).toFixed(2)) : 0;

  // Cost vs Plan Targets (per user AI spend in current month compared to plan AI cost target)
  const userSpendRows = db
    .prepare(`
      SELECT
        u.id,
        u.email,
        u.full_name,
        COALESCE(s.plan_id, u.plan_tier) AS plan_id,
        COALESCE(w.monthly_credits_used, 0) AS credits_used,
        COALESCE(w.monthly_credits_allocated, 100) AS credits_allocated,
        COALESCE(w.topup_credits_remaining, 0) AS topup_remaining,
        COALESCE((
          SELECT SUM(l.estimated_cost_usd) FROM usage_logs l
          WHERE l.user_id = u.id AND l.created_at >= ? AND l.status = 'success'
        ), 0) AS mtd_cost_usd,
        (
          SELECT COUNT(*) FROM usage_logs l
          WHERE l.user_id = u.id AND l.created_at >= ?
        ) AS mtd_requests
      FROM users u
      LEFT JOIN user_subscriptions s ON s.user_id = u.id
      LEFT JOIN credit_wallets w ON w.user_id = u.id
      ORDER BY mtd_cost_usd DESC, credits_used DESC
      LIMIT 15
    `)
    .all(monthStart, monthStart) as Array<{
      id: string;
      email: string;
      full_name: string;
      plan_id: PlanTier;
      credits_used: number;
      credits_allocated: number;
      topup_remaining: number;
      mtd_cost_usd: number;
      mtd_requests: number;
    }>;

  const heavyUsers = userSpendRows.map((u) => {
    const plan = planMap.get(u.plan_id);
    const aiSpendZar = Number((u.mtd_cost_usd * cfg.usdToZarRate).toFixed(2));
    const costTargetZar = plan?.ai_cost_target_zar || 2;
    const exceedsTarget = aiSpendZar > costTargetZar;
    return {
      id: u.id,
      email: u.email,
      full_name: u.full_name,
      plan_id: u.plan_id,
      credits_used: u.credits_used,
      credits_allocated: u.credits_allocated,
      topup_remaining: u.topup_remaining,
      mtd_requests: u.mtd_requests,
      ai_spend_zar: aiSpendZar,
      cost_target_zar: costTargetZar,
      exceeds_target: exceedsTarget,
    };
  });

  // Cost by Plan (MTD)
  const costByPlanRows = db
    .prepare(`
      SELECT
        COALESCE(s.plan_id, u.plan_tier, 'free') AS plan_id,
        COUNT(DISTINCT u.id) AS users,
        COALESCE(SUM(l.estimated_cost_usd), 0) AS mtd_cost_usd,
        COUNT(l.id) AS requests
      FROM users u
      LEFT JOIN user_subscriptions s ON s.user_id = u.id
      LEFT JOIN usage_logs l ON l.user_id = u.id AND l.created_at >= ? AND l.status = 'success'
      GROUP BY COALESCE(s.plan_id, u.plan_tier, 'free')
    `)
    .all(monthStart) as Array<{ plan_id: PlanTier; users: number; mtd_cost_usd: number; requests: number }>;

  const costByPlan = costByPlanRows.map((row) => {
    const plan = planMap.get(row.plan_id);
    const totalZar = Number((row.mtd_cost_usd * cfg.usdToZarRate).toFixed(2));
    const avgUserZar = row.users > 0 ? Number((totalZar / row.users).toFixed(2)) : 0;
    return {
      plan_id: row.plan_id,
      plan_name: plan?.name || row.plan_id,
      users: row.users,
      requests: row.requests,
      ai_cost_zar: totalZar,
      avg_cost_per_user_zar: avgUserZar,
      target_per_user_zar: plan?.ai_cost_target_zar || 0,
    };
  });

  // Provider Expenditure (Admin-only)
  const costByProvider = db
    .prepare(`
      SELECT
        provider_id,
        COUNT(*) AS requests,
        COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS total_tokens,
        COALESCE(SUM(estimated_cost_usd), 0) AS mtd_cost_usd
      FROM usage_logs
      WHERE created_at >= ? AND status = 'success'
      GROUP BY provider_id
      ORDER BY mtd_cost_usd DESC
    `)
    .all(monthStart) as Array<{ provider_id: string; requests: number; total_tokens: number; mtd_cost_usd: number }>;

  // Daily trend (last 14 days)
  const dailyTrend = db
    .prepare(`
      SELECT
        SUBSTR(created_at, 1, 10) AS day,
        COUNT(*) AS requests,
        COALESCE(SUM(estimated_cost_usd), 0) AS cost_usd
      FROM usage_logs
      WHERE created_at >= ?
      GROUP BY SUBSTR(created_at, 1, 10)
      ORDER BY day ASC
    `)
    .all(fourteenDaysAgo) as Array<{ day: string; requests: number; cost_usd: number }>;

  // Credit reservations metered vs fallback stats
  const meteringStats = db
    .prepare(`
      SELECT
        COUNT(*) AS settled_reservations,
        COALESCE(SUM(actual_credits), 0) AS total_settled_credits,
        COALESCE(SUM(estimated_credits - COALESCE(actual_credits, estimated_credits)), 0) AS total_refunded_reserved_credits
      FROM credit_reservations
      WHERE status = 'settled'
    `)
    .get() as { settled_reservations: number; total_settled_credits: number; total_refunded_reserved_credits: number };

  // Profitability & Contribution Calculation (never confusing revenue with profit!)
  const netRealizedRevenueZar = Number((mtdTotalRevenueZar - mtdRefundsZar).toFixed(2));
  const grossProfitAfterAiAndFeesZar = Number((netRealizedRevenueZar - mtdAiCostZar - mtdPaymentFeesZar).toFixed(2));
  const fixedMonthlyOverheadZar = Number((cfg.monthlyHostingCostZar + cfg.monthlyOpsCostZar).toFixed(2));
  const netOperatingContributionZar = Number((grossProfitAfterAiAndFeesZar - fixedMonthlyOverheadZar).toFixed(2));
  const grossMarginPercent =
    netRealizedRevenueZar > 0 ? Number(((grossProfitAfterAiAndFeesZar / netRealizedRevenueZar) * 100).toFixed(1)) : 0;

  // Cost Alerts
  const alerts: Array<{ severity: 'warning' | 'critical'; title: string; detail: string }> = [];
  const globalLimitRatio = cfg.globalMonthlyAiLimitZar > 0 ? mtdAiCostZar / cfg.globalMonthlyAiLimitZar : 0;
  if (globalLimitRatio >= 0.95) {
    alerts.push({
      severity: 'critical',
      title: 'Global Monthly AI Spend Near Cap',
      detail: `MTD AI cost is R${mtdAiCostZar.toFixed(2)} of R${cfg.globalMonthlyAiLimitZar.toFixed(2)} configured limit (${Math.round(globalLimitRatio * 100)}%).`,
    });
  } else if (globalLimitRatio >= 0.75) {
    alerts.push({
      severity: 'warning',
      title: 'Global Monthly AI Spend Above 75%',
      detail: `MTD AI cost is R${mtdAiCostZar.toFixed(2)} of R${cfg.globalMonthlyAiLimitZar.toFixed(2)} configured limit.`,
    });
  }
  for (const hu of heavyUsers.filter((u) => u.exceeds_target).slice(0, 5)) {
    alerts.push({
      severity: 'warning',
      title: `User Exceeding ${hu.plan_id.toUpperCase()} AI Target`,
      detail: `${hu.email} spent R${hu.ai_spend_zar.toFixed(2)} this month (target R${hu.cost_target_zar.toFixed(2)}).`,
    });
  }
  if (cfg.emergencyRestrictExpensive) {
    alerts.push({
      severity: 'critical',
      title: 'Emergency Cost Protection Active',
      detail: 'Expensive reasoning, vision, and heavy document requests are currently restricted.',
    });
  }

  const recentPayments = db
    .prepare(`
      SELECT p.*, u.email AS user_email
      FROM payment_transactions p
      LEFT JOIN users u ON u.id = p.user_id
      ORDER BY p.created_at DESC
      LIMIT 30
    `)
    .all();

  const recentLedger = db
    .prepare(`
      SELECT l.*, u.email AS user_email
      FROM credit_ledger l
      LEFT JOIN users u ON u.id = l.user_id
      ORDER BY l.created_at DESC
      LIMIT 40
    `)
    .all();

  return {
    subscribers: {
      totalUsers,
      payingActiveSubscribers,
      byPlan: subscribersByPlan,
      byStatus: subscribersByStatus,
    },
    revenue: {
      mrrZar: Number(mrrZar.toFixed(2)),
      mtdSubscriptionRevenueZar,
      mtdTopupRevenueZar,
      mtdTotalRevenueZar,
      mtdRefundsZar,
      mtdPaymentFeesZar,
      mtdFailedPaymentsCount,
      mtdFailedPaymentsZar,
      lifetimeRevenueZar,
      revenueByPlan: revenueByPlanRows,
    },
    usage: {
      totalRequests,
      mtdRequests,
      successfulRequests,
      failedRequests,
      totalAllocatedCredits: Number(creditWalletTotals?.total_allocated || 0),
      totalMonthlyUsedCredits: Number(creditWalletTotals?.total_monthly_used || 0),
      totalMonthlyRemainingCredits: Number(creditWalletTotals?.total_monthly_remaining || 0),
      totalTopupRemainingCredits: Number(creditWalletTotals?.total_topup_remaining || 0),
      settledReservations: Number(meteringStats?.settled_reservations || 0),
      totalSettledCredits: Number(meteringStats?.total_settled_credits || 0),
      totalRefundedReservedCredits: Number(meteringStats?.total_refunded_reserved_credits || 0),
      creditsByPlan,
      heavyUsers,
      dailyTrend: dailyTrend.map((d) => ({
        day: d.day,
        requests: d.requests,
        costZar: Number((d.cost_usd * cfg.usdToZarRate).toFixed(2)),
      })),
    },
    cost: {
      mtdAiCostUsd: Number(mtdCostUsd.toFixed(4)),
      mtdAiCostZar,
      totalAiCostUsd: Number(totalCostUsd.toFixed(4)),
      totalAiCostZar,
      avgCostPerRequestZar,
      avgCostPerActiveUserZar,
      globalMonthlyAiLimitZar: cfg.globalMonthlyAiLimitZar,
      globalLimitUsedPercent: Number(Math.min(100, globalLimitRatio * 100).toFixed(1)),
      costByPlan,
      costByProvider: costByProvider.map((p) => ({
        provider_id: p.provider_id,
        requests: p.requests,
        total_tokens: p.total_tokens,
        mtd_cost_usd: Number(p.mtd_cost_usd.toFixed(4)),
        mtd_cost_zar: Number((p.mtd_cost_usd * cfg.usdToZarRate).toFixed(2)),
      })),
    },
    profitability: {
      netRealizedRevenueZar,
      mtdAiCostZar,
      mtdPaymentFeesZar,
      grossProfitAfterAiAndFeesZar,
      fixedMonthlyOverheadZar,
      netOperatingContributionZar,
      grossMarginPercent,
    },
    alerts,
    plans,
    topups,
    billingConfig: cfg,
    paymentGatewayStatus: getPaymentGatewayStatus(),
    recentPayments,
    recentLedger,
  };
}
