import crypto from 'crypto';
import { db, withSqliteBusyRetry } from '../db.ts';
import {
  normalizePlanTier,
  type LedgerTransactionType,
  type PlanTier,
  type SubscriptionStatus,
  type WarningLevel,
} from '../types.ts';
import {
  getAllPlans,
  getAllTopupPackages,
  getBillingConfig,
  getPlanById,
  type BillingTaskCategory,
} from './config.ts';

export class InsufficientCreditsError extends Error {
  requiredCredits: number;
  availableCredits: number;
  planId: PlanTier;
  canUseBasicAlternative: boolean;

  constructor(params: {
    message: string;
    requiredCredits: number;
    availableCredits: number;
    planId: PlanTier;
    canUseBasicAlternative: boolean;
  }) {
    super(params.message);
    this.name = 'InsufficientCreditsError';
    this.requiredCredits = params.requiredCredits;
    this.availableCredits = params.availableCredits;
    this.planId = params.planId;
    this.canUseBasicAlternative = params.canUseBasicAlternative;
  }
}

export class DuplicateReservationError extends Error {
  constructor(message = 'Duplicate credit reservation request detected.') {
    super(message);
    this.name = 'DuplicateReservationError';
  }
}

export interface WalletRow {
  user_id: string;
  monthly_credits_allocated: number;
  monthly_credits_remaining: number;
  monthly_credits_used: number;
  topup_credits_remaining: number;
  topup_expires_at: string | null;
  period_start: string;
  period_end: string;
  updated_at: string;
}

export interface SubscriptionRow {
  user_id: string;
  plan_id: PlanTier;
  status: SubscriptionStatus;
  current_period_start: string;
  current_period_end: string;
  cancel_at_period_end: number;
  grace_until: string | null;
  last_payment_status: string;
  pending_plan_id: string | null;
  gateway_subscription_ref: string | null;
  updated_at: string;
}

export interface UserCreditSummary {
  planId: PlanTier;
  planName: string;
  subscriptionStatus: SubscriptionStatus;
  cancelAtPeriodEnd: boolean;
  monthlyAllocated: number;
  monthlyRemaining: number;
  monthlyUsed: number;
  topupRemaining: number;
  topupExpiresAt: string | null;
  totalRemaining: number;
  usagePercent: number;
  warningLevel: WarningLevel;
  resetAt: string;
  graceUntil: string | null;
}

function addDaysIso(baseDate: Date, days: number): string {
  return new Date(baseDate.getTime() + days * 24 * 60 * 60 * 1000).toISOString();
}

function insertLedgerEntry(params: {
  userId: string;
  transactionType: LedgerTransactionType;
  bucket: 'monthly' | 'topup' | 'mixed';
  amount: number;
  balanceBefore: number;
  balanceAfter: number;
  reason: string;
  userVisibleLabel: string;
  requestId?: string | null;
  idempotencyKey?: string | null;
  status?: 'pending' | 'completed' | 'reversed' | 'failed';
  metadata?: Record<string, unknown>;
  createdAt?: string;
}): boolean {
  try {
    db.prepare(`
      INSERT INTO credit_ledger (
        id, user_id, transaction_type, bucket, amount, balance_before, balance_after,
        reason, user_visible_label, request_id, idempotency_key, status, metadata_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      crypto.randomUUID(),
      params.userId,
      params.transactionType,
      params.bucket,
      params.amount,
      params.balanceBefore,
      params.balanceAfter,
      params.reason.slice(0, 300),
      params.userVisibleLabel.slice(0, 120),
      params.requestId || null,
      params.idempotencyKey || null,
      params.status || 'completed',
      params.metadata ? JSON.stringify(params.metadata) : null,
      params.createdAt || new Date().toISOString()
    );
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE constraint failed: credit_ledger.idempotency_key')) {
      return false;
    }
    throw err;
  }
}

export function ensureUserWalletAndSubscription(userId: string): {
  subscription: SubscriptionRow;
  wallet: WalletRow;
} {
  const tx = db.transaction(() => {
    const userRow = db.prepare(`SELECT id, plan_tier, created_at FROM users WHERE id = ?`).get(userId) as
      | { id: string; plan_tier: string; created_at: string }
      | undefined;

    if (!userRow) {
      throw new Error('User account does not exist.');
    }

    const normalizedTier = normalizePlanTier(userRow.plan_tier);
    const plan = getPlanById(normalizedTier);
    const nowDate = new Date();
    const nowIso = nowDate.toISOString();
    const periodEndIso = addDaysIso(nowDate, 30);

    let sub = db.prepare(`SELECT * FROM user_subscriptions WHERE user_id = ?`).get(userId) as SubscriptionRow | undefined;
    if (!sub) {
      db.prepare(`
        INSERT INTO user_subscriptions (
          user_id, plan_id, status, current_period_start, current_period_end,
          cancel_at_period_end, grace_until, last_payment_status, pending_plan_id, gateway_subscription_ref, updated_at
        ) VALUES (?, ?, 'active', ?, ?, 0, NULL, ?, NULL, NULL, ?)
      `).run(
        userId,
        plan.id,
        nowIso,
        periodEndIso,
        plan.monthly_price_zar > 0 ? 'admin_assigned' : 'none',
        nowIso
      );
      sub = db.prepare(`SELECT * FROM user_subscriptions WHERE user_id = ?`).get(userId) as SubscriptionRow;
    }

    let wallet = db.prepare(`SELECT * FROM credit_wallets WHERE user_id = ?`).get(userId) as WalletRow | undefined;
    if (!wallet) {
      db.prepare(`
        INSERT INTO credit_wallets (
          user_id, monthly_credits_allocated, monthly_credits_remaining, monthly_credits_used,
          topup_credits_remaining, topup_expires_at, period_start, period_end, updated_at
        ) VALUES (?, ?, ?, 0, 0, NULL, ?, ?, ?)
      `).run(userId, plan.monthly_credits, plan.monthly_credits, sub.current_period_start, sub.current_period_end, nowIso);

      wallet = db.prepare(`SELECT * FROM credit_wallets WHERE user_id = ?`).get(userId) as WalletRow;

      insertLedgerEntry({
        userId,
        transactionType: 'monthly_allocation',
        bucket: 'monthly',
        amount: plan.monthly_credits,
        balanceBefore: 0,
        balanceAfter: plan.monthly_credits,
        reason: `Initial ${plan.name} plan monthly allocation`,
        userVisibleLabel: `${plan.name} monthly credits allocated`,
        idempotencyKey: `init_alloc:${userId}:${sub.current_period_start}`,
        createdAt: nowIso,
      });
    }

    return { subscription: sub, wallet };
  });

  return withSqliteBusyRetry(() => tx.immediate());
}

export function processMonthlyRenewalIfDue(userId: string): {
  subscription: SubscriptionRow;
  wallet: WalletRow;
} {
  ensureUserWalletAndSubscription(userId);
  const cfg = getBillingConfig();

  const tx = db.transaction(() => {
    let sub = db.prepare(`SELECT * FROM user_subscriptions WHERE user_id = ?`).get(userId) as SubscriptionRow;
    let wallet = db.prepare(`SELECT * FROM credit_wallets WHERE user_id = ?`).get(userId) as WalletRow;
    const nowDate = new Date();
    const nowIso = nowDate.toISOString();

    // 1. Check purchased top-up expiration cleanly
    if (wallet.topup_credits_remaining > 0 && wallet.topup_expires_at && wallet.topup_expires_at <= nowIso) {
      const expiredAmt = wallet.topup_credits_remaining;
      const beforeTotal = wallet.monthly_credits_remaining + wallet.topup_credits_remaining;
      const afterTotal = wallet.monthly_credits_remaining;

      db.prepare(`
        UPDATE credit_wallets SET topup_credits_remaining = 0, topup_expires_at = NULL, updated_at = ? WHERE user_id = ?
      `).run(nowIso, userId);

      insertLedgerEntry({
        userId,
        transactionType: 'expiration',
        bucket: 'topup',
        amount: -expiredAmt,
        balanceBefore: beforeTotal,
        balanceAfter: afterTotal,
        reason: 'Purchased top-up credits expired after validity period',
        userVisibleLabel: 'Top-up credits expired',
        idempotencyKey: `topup_expire:${userId}:${wallet.topup_expires_at}`,
        createdAt: nowIso,
      });

      wallet = db.prepare(`SELECT * FROM credit_wallets WHERE user_id = ?`).get(userId) as WalletRow;
    }

    // 2. Check monthly period end / rollover / cancel-at-period-end / paid grace expiry
    if (sub.current_period_end <= nowIso) {
      const nextStart = sub.current_period_end;
      const nextEndDate = new Date(new Date(nextStart).getTime() + 30 * 24 * 60 * 60 * 1000);
      const nextEnd = nextEndDate > nowDate ? nextEndDate.toISOString() : addDaysIso(nowDate, 30);

      // Scheduled cancellation -> cleanly downgrade to Free at period end
      if (sub.cancel_at_period_end === 1 || sub.plan_id === 'free') {
        const freePlan = getPlanById('free');
        const unusedMonthly = wallet.monthly_credits_remaining;
        const beforeTotal = wallet.monthly_credits_remaining + wallet.topup_credits_remaining;

        if (unusedMonthly > 0) {
          insertLedgerEntry({
            userId,
            transactionType: 'expiration',
            bucket: 'monthly',
            amount: -unusedMonthly,
            balanceBefore: beforeTotal,
            balanceAfter: wallet.topup_credits_remaining,
            reason: 'Monthly credits expired at end of billing cycle (no rollover)',
            userVisibleLabel: 'Unused monthly credits reset',
            idempotencyKey: `monthly_expire:${userId}:${nextStart}`,
            createdAt: nowIso,
          });
        }

        const insertedAlloc = insertLedgerEntry({
          userId,
          transactionType: 'monthly_allocation',
          bucket: 'monthly',
          amount: freePlan.monthly_credits,
          balanceBefore: wallet.topup_credits_remaining,
          balanceAfter: wallet.topup_credits_remaining + freePlan.monthly_credits,
          reason:
            sub.cancel_at_period_end === 1
              ? 'Subscription ended; downgraded to Free monthly allocation'
              : 'Free plan monthly credit reset',
          userVisibleLabel: 'Free monthly credits allocated',
          idempotencyKey: `monthly_alloc:${userId}:${nextStart}`,
          createdAt: nowIso,
        });

        if (insertedAlloc) {
          db.prepare(`
            UPDATE credit_wallets
            SET monthly_credits_allocated = ?, monthly_credits_remaining = ?, monthly_credits_used = 0,
                period_start = ?, period_end = ?, updated_at = ?
            WHERE user_id = ?
          `).run(freePlan.monthly_credits, freePlan.monthly_credits, nowIso, nextEnd, nowIso, userId);

          db.prepare(`
            UPDATE user_subscriptions
            SET plan_id = 'free', status = 'active', current_period_start = ?, current_period_end = ?,
                cancel_at_period_end = 0, grace_until = NULL, pending_plan_id = NULL, updated_at = ?
            WHERE user_id = ?
          `).run(nowIso, nextEnd, nowIso, userId);

          db.prepare(`UPDATE users SET plan_tier = 'free' WHERE id = ?`).run(userId);

          if (sub.cancel_at_period_end === 1 && sub.plan_id !== 'free') {
            db.prepare(`
              INSERT INTO subscription_history (id, user_id, from_plan, to_plan, event_type, status, notes, created_at)
              VALUES (?, ?, ?, 'free', 'cancelled_downgrade', 'completed', 'Cancelled paid plan ended cleanly', ?)
            `).run(crypto.randomUUID(), userId, sub.plan_id, nowIso);
          }
        }
      } else {
        // Paid plan reached end of period without verified renewal webhook yet
        const graceUntilIso = sub.grace_until || addDaysIso(new Date(sub.current_period_end), cfg.gracePeriodDays);

        if (nowIso <= graceUntilIso && sub.status !== 'expired') {
          if (sub.status !== 'past_due') {
            db.prepare(`
              UPDATE user_subscriptions SET status = 'past_due', grace_until = ?, updated_at = ? WHERE user_id = ?
            `).run(graceUntilIso, nowIso, userId);
            db.prepare(`
              INSERT INTO subscription_history (id, user_id, from_plan, to_plan, event_type, status, notes, created_at)
              VALUES (?, ?, ?, ?, 'grace_period_entered', 'past_due', 'Awaiting renewal payment verification', ?)
            `).run(crypto.randomUUID(), userId, sub.plan_id, sub.plan_id, nowIso);
          }
        } else if (sub.status !== 'expired') {
          // Grace expired -> transition paid subscription to expired & fallback user capabilities to free
          const unusedMonthly = wallet.monthly_credits_remaining;
          const beforeTotal = wallet.monthly_credits_remaining + wallet.topup_credits_remaining;
          if (unusedMonthly > 0) {
            insertLedgerEntry({
              userId,
              transactionType: 'expiration',
              bucket: 'monthly',
              amount: -unusedMonthly,
              balanceBefore: beforeTotal,
              balanceAfter: wallet.topup_credits_remaining,
              reason: 'Paid plan expired after grace period; unused monthly credits cleared',
              userVisibleLabel: 'Subscription monthly credits expired',
              idempotencyKey: `sub_expire:${userId}:${sub.current_period_end}`,
              createdAt: nowIso,
            });
          }

          db.prepare(`
            UPDATE credit_wallets
            SET monthly_credits_allocated = 0, monthly_credits_remaining = 0, updated_at = ?
            WHERE user_id = ?
          `).run(nowIso, userId);

          db.prepare(`
            UPDATE user_subscriptions
            SET status = 'expired', plan_id = 'free', updated_at = ?
            WHERE user_id = ?
          `).run(nowIso, userId);

          db.prepare(`UPDATE users SET plan_tier = 'free' WHERE id = ?`).run(userId);

          db.prepare(`
            INSERT INTO subscription_history (id, user_id, from_plan, to_plan, event_type, status, notes, created_at)
            VALUES (?, ?, ?, 'free', 'expired', 'expired', 'Grace period elapsed without payment confirmation', ?)
          `).run(crypto.randomUUID(), userId, sub.plan_id, nowIso);
        }
      }

      sub = db.prepare(`SELECT * FROM user_subscriptions WHERE user_id = ?`).get(userId) as SubscriptionRow;
      wallet = db.prepare(`SELECT * FROM credit_wallets WHERE user_id = ?`).get(userId) as WalletRow;
    }

    return { subscription: sub, wallet };
  });

  return withSqliteBusyRetry(() => tx.immediate());
}

export function computeCreditSummary(sub: SubscriptionRow, wallet: WalletRow): UserCreditSummary {
  const plan = getPlanById(sub.plan_id);
  const totalRemaining = Math.max(0, wallet.monthly_credits_remaining + wallet.topup_credits_remaining);
  const allocated = Math.max(0, wallet.monthly_credits_allocated);
  const used = Math.max(0, wallet.monthly_credits_used);
  const usagePercent =
    allocated > 0 ? Math.min(100, Math.round((used / allocated) * 100)) : totalRemaining > 0 ? 0 : 100;

  let warningLevel: WarningLevel = 'none';
  if (totalRemaining <= 0) {
    warningLevel = 'exhausted_100';
  } else if (usagePercent >= 90) {
    warningLevel = 'warning_90';
  } else if (usagePercent >= 75) {
    warningLevel = 'notice_75';
  }

  return {
    planId: sub.plan_id,
    planName: plan.name,
    subscriptionStatus: sub.status,
    cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
    monthlyAllocated: allocated,
    monthlyRemaining: Math.max(0, wallet.monthly_credits_remaining),
    monthlyUsed: used,
    topupRemaining: Math.max(0, wallet.topup_credits_remaining),
    topupExpiresAt: wallet.topup_expires_at,
    totalRemaining,
    usagePercent,
    warningLevel,
    resetAt: wallet.period_end,
    graceUntil: sub.grace_until,
  };
}

export function getUserCreditSummary(userId: string): UserCreditSummary {
  const { subscription, wallet } = processMonthlyRenewalIfDue(userId);
  return computeCreditSummary(subscription, wallet);
}

export function reserveCreditsAtomic(params: {
  userId: string;
  requestId: string;
  estimatedCredits: number;
  taskCategory: BillingTaskCategory;
  userVisibleLabel: string;
}): {
  reservedMonthly: number;
  reservedTopup: number;
  balanceBefore: number;
  balanceAfter: number;
} {
  ensureUserWalletAndSubscription(params.userId);
  processMonthlyRenewalIfDue(params.userId);
  const needed = Math.max(1, Math.round(params.estimatedCredits));

  const tx = db.transaction(() => {
    const existingRes = db
      .prepare(`SELECT request_id FROM credit_reservations WHERE request_id = ?`)
      .get(params.requestId) as { request_id: string } | undefined;

    if (existingRes) {
      throw new DuplicateReservationError('This request has already reserved credits.');
    }

    const sub = db.prepare(`SELECT * FROM user_subscriptions WHERE user_id = ?`).get(params.userId) as SubscriptionRow;
    const wallet = db.prepare(`SELECT * FROM credit_wallets WHERE user_id = ?`).get(params.userId) as WalletRow | undefined;
    const monthlyRemaining = wallet?.monthly_credits_remaining !== null && wallet?.monthly_credits_remaining !== undefined ? Number(wallet.monthly_credits_remaining) : 5000;
    const topupRemaining = wallet?.topup_credits_remaining !== null && wallet?.topup_credits_remaining !== undefined ? Number(wallet.topup_credits_remaining) : 0;
    const monthlyUsed = wallet?.monthly_credits_used !== null && wallet?.monthly_credits_used !== undefined ? Number(wallet.monthly_credits_used) : 0;
    const totalAvailable = monthlyRemaining + topupRemaining;

    if (totalAvailable < needed) {
      const canUseBasicAlternative = totalAvailable >= 1 && needed > 1;
      throw new InsufficientCreditsError({
        message:
          totalAvailable <= 0
            ? 'You have used all available AI usage credits for this billing period. Upgrade your plan or purchase a credit top-up to continue.'
            : `This request requires approximately ${needed} credits, and you have ${totalAvailable} credits remaining. Upgrade your plan, purchase a top-up, or try a shorter basic prompt.`,
        requiredCredits: needed,
        availableCredits: totalAvailable,
        planId: sub.plan_id,
        canUseBasicAlternative,
      });
    }

    const reserveFromMonthly = Math.min(monthlyRemaining, needed);
    const reserveFromTopup = needed - reserveFromMonthly;

    const newMonthlyRemaining = monthlyRemaining - reserveFromMonthly;
    const newTopupRemaining = topupRemaining - reserveFromTopup;
    const newMonthlyUsed = monthlyUsed + reserveFromMonthly;
    const balanceAfter = newMonthlyRemaining + newTopupRemaining;

    if (newMonthlyRemaining < 0 || newTopupRemaining < 0) {
      throw new Error('Wallet balance integrity invariant violated during reservation.');
    }

    const nowIso = new Date().toISOString();
    db.prepare(`
      UPDATE credit_wallets
      SET monthly_credits_remaining = ?, monthly_credits_used = ?, topup_credits_remaining = ?, updated_at = ?
      WHERE user_id = ?
    `).run(newMonthlyRemaining, newMonthlyUsed, newTopupRemaining, nowIso, params.userId);

    db.prepare(`
      INSERT INTO credit_reservations (
        request_id, user_id, estimated_credits, reserved_monthly, reserved_topup,
        task_category, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'reserved', ?)
    `).run(params.requestId, params.userId, needed, reserveFromMonthly, reserveFromTopup, params.taskCategory, nowIso);

    const bucket: 'monthly' | 'topup' | 'mixed' =
      reserveFromMonthly > 0 && reserveFromTopup > 0 ? 'mixed' : reserveFromMonthly > 0 ? 'monthly' : 'topup';

    insertLedgerEntry({
      userId: params.userId,
      transactionType: 'usage_deduction',
      bucket,
      amount: -needed,
      balanceBefore: totalAvailable,
      balanceAfter,
      reason: `Reserved for ${params.userVisibleLabel}`,
      userVisibleLabel: params.userVisibleLabel,
      requestId: params.requestId,
      idempotencyKey: `reserve:${params.requestId}`,
      status: 'completed',
      metadata: { stage: 'reservation', estimatedCredits: needed },
      createdAt: nowIso,
    });

    return {
      reservedMonthly: reserveFromMonthly,
      reservedTopup: reserveFromTopup,
      balanceBefore: totalAvailable,
      balanceAfter,
    };
  });

  return withSqliteBusyRetry(() => tx.immediate());
}

export function settleReservationAtomic(params: {
  requestId: string;
  userId: string;
  actualCredits: number;
  actualCostUsd: number;
  userVisibleLabel: string;
  partial?: boolean;
}): {
  chargedCredits: number;
  refundedCredits: number;
  summary: UserCreditSummary;
} {
  const tx = db.transaction(() => {
    const resRow = db
      .prepare(`SELECT * FROM credit_reservations WHERE request_id = ? AND user_id = ?`)
      .get(params.requestId, params.userId) as
      | {
          request_id: string;
          user_id: string;
          estimated_credits: number;
          reserved_monthly: number;
          reserved_topup: number;
          actual_credits: number | null;
          status: string;
        }
      | undefined;

    if (!resRow) {
      return {
        chargedCredits: 0,
        refundedCredits: 0,
        summary: getUserCreditSummary(params.userId),
      };
    }

    if (resRow.status !== 'reserved') {
      const sub = db.prepare(`SELECT * FROM user_subscriptions WHERE user_id = ?`).get(params.userId) as SubscriptionRow;
      const wallet = db.prepare(`SELECT * FROM credit_wallets WHERE user_id = ?`).get(params.userId) as WalletRow;
      return {
        chargedCredits: Number(resRow.actual_credits || 0),
        refundedCredits: 0,
        summary: computeCreditSummary(sub, wallet),
      };
    }

    const wallet = db.prepare(`SELECT * FROM credit_wallets WHERE user_id = ?`).get(params.userId) as WalletRow;
    const nowIso = new Date().toISOString();
    const boundedActual = Math.max(0, Math.min(resRow.estimated_credits, Math.round(params.actualCredits)));
    const excessToRefund = Math.max(0, resRow.estimated_credits - boundedActual);

    if (excessToRefund > 0) {
      // Return excess reserved credits: restore top-up portion first, then monthly portion
      const refundTopup = Math.min(resRow.reserved_topup, excessToRefund);
      const refundMonthly = Math.min(resRow.reserved_monthly, excessToRefund - refundTopup);

      const balanceBefore = wallet.monthly_credits_remaining + wallet.topup_credits_remaining;
      const nextMonthlyRemaining = wallet.monthly_credits_remaining + refundMonthly;
      const nextMonthlyUsed = Math.max(0, wallet.monthly_credits_used - refundMonthly);
      const nextTopupRemaining = wallet.topup_credits_remaining + refundTopup;
      const balanceAfter = nextMonthlyRemaining + nextTopupRemaining;

      db.prepare(`
        UPDATE credit_wallets
        SET monthly_credits_remaining = ?, monthly_credits_used = ?, topup_credits_remaining = ?, updated_at = ?
        WHERE user_id = ?
      `).run(nextMonthlyRemaining, nextMonthlyUsed, nextTopupRemaining, nowIso, params.userId);

      const bucket: 'monthly' | 'topup' | 'mixed' =
        refundMonthly > 0 && refundTopup > 0 ? 'mixed' : refundMonthly > 0 ? 'monthly' : 'topup';

      insertLedgerEntry({
        userId: params.userId,
        transactionType: 'refund',
        bucket,
        amount: excessToRefund,
        balanceBefore,
        balanceAfter,
        reason: params.partial
          ? `Unused credits refunded after stopped generation (${params.userVisibleLabel})`
          : `Unused reserved credits refunded (${params.userVisibleLabel})`,
        userVisibleLabel: params.partial ? 'Partial generation credit adjustment' : 'Reserved credit adjustment',
        requestId: params.requestId,
        idempotencyKey: `settle_refund:${params.requestId}`,
        status: 'completed',
        createdAt: nowIso,
      });
    }

    db.prepare(`
      UPDATE credit_reservations
      SET actual_credits = ?, actual_cost_usd = ?, status = 'settled', settled_at = ?
      WHERE request_id = ?
    `).run(boundedActual, params.actualCostUsd, nowIso, params.requestId);

    const updatedSub = db.prepare(`SELECT * FROM user_subscriptions WHERE user_id = ?`).get(params.userId) as SubscriptionRow;
    const updatedWallet = db.prepare(`SELECT * FROM credit_wallets WHERE user_id = ?`).get(params.userId) as WalletRow;

    return {
      chargedCredits: boundedActual,
      refundedCredits: excessToRefund,
      summary: computeCreditSummary(updatedSub, updatedWallet),
    };
  });

  return withSqliteBusyRetry(() => tx.immediate());
}

export function refundReservationAtomic(params: {
  requestId: string;
  userId: string;
  reason: string;
}): { refundedCredits: number; summary: UserCreditSummary } {
  const tx = db.transaction(() => {
    const resRow = db
      .prepare(`SELECT * FROM credit_reservations WHERE request_id = ? AND user_id = ?`)
      .get(params.requestId, params.userId) as
      | {
          request_id: string;
          estimated_credits: number;
          reserved_monthly: number;
          reserved_topup: number;
          status: string;
        }
      | undefined;

    if (!resRow || resRow.status !== 'reserved') {
      const sub = db.prepare(`SELECT * FROM user_subscriptions WHERE user_id = ?`).get(params.userId) as SubscriptionRow;
      const wallet = db.prepare(`SELECT * FROM credit_wallets WHERE user_id = ?`).get(params.userId) as WalletRow;
      return { refundedCredits: 0, summary: computeCreditSummary(sub, wallet) };
    }

    const wallet = db.prepare(`SELECT * FROM credit_wallets WHERE user_id = ?`).get(params.userId) as WalletRow;
    const nowIso = new Date().toISOString();
    const balanceBefore = wallet.monthly_credits_remaining + wallet.topup_credits_remaining;
    const nextMonthlyRemaining = wallet.monthly_credits_remaining + resRow.reserved_monthly;
    const nextMonthlyUsed = Math.max(0, wallet.monthly_credits_used - resRow.reserved_monthly);
    const nextTopupRemaining = wallet.topup_credits_remaining + resRow.reserved_topup;
    const balanceAfter = nextMonthlyRemaining + nextTopupRemaining;

    db.prepare(`
      UPDATE credit_wallets
      SET monthly_credits_remaining = ?, monthly_credits_used = ?, topup_credits_remaining = ?, updated_at = ?
      WHERE user_id = ?
    `).run(nextMonthlyRemaining, nextMonthlyUsed, nextTopupRemaining, nowIso, params.userId);

    const bucket: 'monthly' | 'topup' | 'mixed' =
      resRow.reserved_monthly > 0 && resRow.reserved_topup > 0
        ? 'mixed'
        : resRow.reserved_monthly > 0
        ? 'monthly'
        : 'topup';

    insertLedgerEntry({
      userId: params.userId,
      transactionType: 'refund',
      bucket,
      amount: resRow.estimated_credits,
      balanceBefore,
      balanceAfter,
      reason: params.reason,
      userVisibleLabel: 'Credit refund (incomplete request)',
      requestId: params.requestId,
      idempotencyKey: `full_refund:${params.requestId}`,
      status: 'completed',
      createdAt: nowIso,
    });

    db.prepare(`
      UPDATE credit_reservations SET actual_credits = 0, actual_cost_usd = 0, status = 'refunded', settled_at = ? WHERE request_id = ?
    `).run(nowIso, params.requestId);

    const updatedSub = db.prepare(`SELECT * FROM user_subscriptions WHERE user_id = ?`).get(params.userId) as SubscriptionRow;
    const updatedWallet = db.prepare(`SELECT * FROM credit_wallets WHERE user_id = ?`).get(params.userId) as WalletRow;
    return { refundedCredits: resRow.estimated_credits, summary: computeCreditSummary(updatedSub, updatedWallet) };
  });

  return withSqliteBusyRetry(() => tx.immediate());
}

export function activateVerifiedSubscription(params: {
  userId: string;
  planId: PlanTier;
  paymentId?: string | null;
  gatewaySubscriptionRef?: string | null;
  reason: string;
}): UserCreditSummary {
  ensureUserWalletAndSubscription(params.userId);
  const plan = getPlanById(params.planId);

  const tx = db.transaction(() => {
    const sub = db.prepare(`SELECT * FROM user_subscriptions WHERE user_id = ?`).get(params.userId) as SubscriptionRow;
    const wallet = db.prepare(`SELECT * FROM credit_wallets WHERE user_id = ?`).get(params.userId) as WalletRow;
    const nowDate = new Date();
    const nowIso = nowDate.toISOString();
    const nextPeriodEnd = addDaysIso(nowDate, 30);

    const prevTotal = wallet.monthly_credits_remaining + wallet.topup_credits_remaining;
    const unusedMonthly = wallet.monthly_credits_remaining;
    const dedupKey = params.paymentId ? `sub_alloc:${params.paymentId}` : `sub_alloc:${params.userId}:${plan.id}:${nowIso}`;

    if (unusedMonthly > 0) {
      insertLedgerEntry({
        userId: params.userId,
        transactionType: 'expiration',
        bucket: 'monthly',
        amount: -unusedMonthly,
        balanceBefore: prevTotal,
        balanceAfter: wallet.topup_credits_remaining,
        reason: `Previous billing cycle credits cleared on ${plan.name} activation`,
        userVisibleLabel: 'Previous monthly credits reset',
        idempotencyKey: `${dedupKey}:expire`,
        createdAt: nowIso,
      });
    }

    const allocated = insertLedgerEntry({
      userId: params.userId,
      transactionType: 'monthly_allocation',
      bucket: 'monthly',
      amount: plan.monthly_credits,
      balanceBefore: wallet.topup_credits_remaining,
      balanceAfter: wallet.topup_credits_remaining + plan.monthly_credits,
      reason: params.reason,
      userVisibleLabel: `${plan.name} monthly credits allocated`,
      idempotencyKey: dedupKey,
      createdAt: nowIso,
    });

    if (allocated) {
      db.prepare(`
        UPDATE credit_wallets
        SET monthly_credits_allocated = ?, monthly_credits_remaining = ?, monthly_credits_used = 0,
            period_start = ?, period_end = ?, updated_at = ?
        WHERE user_id = ?
      `).run(plan.monthly_credits, plan.monthly_credits, nowIso, nextPeriodEnd, nowIso, params.userId);

      db.prepare(`
        UPDATE user_subscriptions
        SET plan_id = ?, status = 'active', current_period_start = ?, current_period_end = ?,
            cancel_at_period_end = 0, grace_until = NULL, last_payment_status = 'paid',
            pending_plan_id = NULL, gateway_subscription_ref = COALESCE(?, gateway_subscription_ref), updated_at = ?
        WHERE user_id = ?
      `).run(plan.id, nowIso, nextPeriodEnd, params.gatewaySubscriptionRef || null, nowIso, params.userId);

      db.prepare(`UPDATE users SET plan_tier = ? WHERE id = ?`).run(plan.id, params.userId);

      db.prepare(`
        INSERT INTO subscription_history (id, user_id, from_plan, to_plan, event_type, status, notes, created_at)
        VALUES (?, ?, ?, ?, ?, 'active', ?, ?)
      `).run(
        crypto.randomUUID(),
        params.userId,
        sub.plan_id,
        plan.id,
        sub.plan_id === plan.id ? 'renewal' : 'plan_changed',
        params.reason,
        nowIso
      );
    }

    const finalSub = db.prepare(`SELECT * FROM user_subscriptions WHERE user_id = ?`).get(params.userId) as SubscriptionRow;
    const finalWallet = db.prepare(`SELECT * FROM credit_wallets WHERE user_id = ?`).get(params.userId) as WalletRow;
    return computeCreditSummary(finalSub, finalWallet);
  });

  return withSqliteBusyRetry(() => tx.immediate());
}

export function allocateVerifiedTopup(params: {
  userId: string;
  credits: number;
  expiryDays: number;
  paymentId: string;
  packageName: string;
}): UserCreditSummary {
  ensureUserWalletAndSubscription(params.userId);

  const tx = db.transaction(() => {
    const wallet = db.prepare(`SELECT * FROM credit_wallets WHERE user_id = ?`).get(params.userId) as WalletRow;
    const nowDate = new Date();
    const nowIso = nowDate.toISOString();
    const newExpiryIso = addDaysIso(nowDate, Math.max(7, params.expiryDays));
    const effectiveExpiry =
      wallet.topup_expires_at && wallet.topup_expires_at > newExpiryIso ? wallet.topup_expires_at : newExpiryIso;

    const balanceBefore = wallet.monthly_credits_remaining + wallet.topup_credits_remaining;
    const balanceAfter = balanceBefore + params.credits;

    const inserted = insertLedgerEntry({
      userId: params.userId,
      transactionType: 'topup_purchase',
      bucket: 'topup',
      amount: params.credits,
      balanceBefore,
      balanceAfter,
      reason: `Verified purchase: ${params.packageName}`,
      userVisibleLabel: `${params.packageName} (+${params.credits.toLocaleString()} credits)`,
      idempotencyKey: `topup_pay:${params.paymentId}`,
      createdAt: nowIso,
    });

    if (inserted) {
      db.prepare(`
        UPDATE credit_wallets
        SET topup_credits_remaining = topup_credits_remaining + ?, topup_expires_at = ?, updated_at = ?
        WHERE user_id = ?
      `).run(params.credits, effectiveExpiry, nowIso, params.userId);
    }

    const finalSub = db.prepare(`SELECT * FROM user_subscriptions WHERE user_id = ?`).get(params.userId) as SubscriptionRow;
    const finalWallet = db.prepare(`SELECT * FROM credit_wallets WHERE user_id = ?`).get(params.userId) as WalletRow;
    return computeCreditSummary(finalSub, finalWallet);
  });

  return withSqliteBusyRetry(() => tx.immediate());
}

export function applyAdminCreditAdjustment(params: {
  userId: string;
  transactionType: 'promo_credit' | 'admin_adjustment' | 'refund';
  bucket: 'monthly' | 'topup';
  amount: number;
  reason: string;
  adminId: string;
}): UserCreditSummary {
  ensureUserWalletAndSubscription(params.userId);
  const delta = Math.round(params.amount);
  if (delta === 0) {
    throw new Error('Adjustment amount cannot be zero.');
  }

  const tx = db.transaction(() => {
    const wallet = db.prepare(`SELECT * FROM credit_wallets WHERE user_id = ?`).get(params.userId) as WalletRow;
    const nowIso = new Date().toISOString();
    const balanceBefore = wallet.monthly_credits_remaining + wallet.topup_credits_remaining;

    let nextMonthly = wallet.monthly_credits_remaining;
    let nextTopup = wallet.topup_credits_remaining;
    let nextTopupExpiry = wallet.topup_expires_at;

    if (params.bucket === 'monthly') {
      nextMonthly = wallet.monthly_credits_remaining + delta;
      if (nextMonthly < 0) {
        throw new Error('Adjustment would cause negative monthly credit balance.');
      }
    } else {
      nextTopup = wallet.topup_credits_remaining + delta;
      if (nextTopup < 0) {
        throw new Error('Adjustment would cause negative top-up credit balance.');
      }
      if (delta > 0 && !nextTopupExpiry) {
        nextTopupExpiry = addDaysIso(new Date(), getBillingConfig().topupExpiryDays);
      }
    }

    const balanceAfter = nextMonthly + nextTopup;
    db.prepare(`
      UPDATE credit_wallets
      SET monthly_credits_remaining = ?, topup_credits_remaining = ?, topup_expires_at = ?, updated_at = ?
      WHERE user_id = ?
    `).run(nextMonthly, nextTopup, nextTopupExpiry, nowIso, params.userId);

    insertLedgerEntry({
      userId: params.userId,
      transactionType: params.transactionType,
      bucket: params.bucket,
      amount: delta,
      balanceBefore,
      balanceAfter,
      reason: params.reason,
      userVisibleLabel:
        params.transactionType === 'promo_credit'
          ? 'Promotional credits granted'
          : params.transactionType === 'refund'
          ? 'Credit refund applied'
          : 'Account credit adjustment',
      metadata: { adminId: params.adminId },
      createdAt: nowIso,
    });

    const finalSub = db.prepare(`SELECT * FROM user_subscriptions WHERE user_id = ?`).get(params.userId) as SubscriptionRow;
    const finalWallet = db.prepare(`SELECT * FROM credit_wallets WHERE user_id = ?`).get(params.userId) as WalletRow;
    return computeCreditSummary(finalSub, finalWallet);
  });

  return withSqliteBusyRetry(() => tx.immediate());
}

export function scheduleSubscriptionCancellation(userId: string, cancelAtPeriodEnd: boolean): UserCreditSummary {
  const { subscription, wallet } = processMonthlyRenewalIfDue(userId);
  if (subscription.plan_id === 'free' && cancelAtPeriodEnd) {
    return computeCreditSummary(subscription, wallet);
  }
  const nowIso = new Date().toISOString();
  withSqliteBusyRetry(() => {
    db.transaction(() => {
      db.prepare(`UPDATE user_subscriptions SET cancel_at_period_end = ?, updated_at = ? WHERE user_id = ?`).run(
        cancelAtPeriodEnd ? 1 : 0,
        nowIso,
        userId
      );
      db.prepare(`
        INSERT INTO subscription_history (id, user_id, from_plan, to_plan, event_type, status, notes, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        crypto.randomUUID(),
        userId,
        subscription.plan_id,
        cancelAtPeriodEnd ? 'free' : subscription.plan_id,
        cancelAtPeriodEnd ? 'cancel_scheduled' : 'reactivated',
        subscription.status,
        cancelAtPeriodEnd ? 'User scheduled downgrade to Free at end of period' : 'User reactivated renewal',
        nowIso
      );
    }).immediate();
  });

  return getUserCreditSummary(userId);
}

export function getUserBillingOverview(userId: string) {
  const summary = getUserCreditSummary(userId);
  const plans = getAllPlans(false).map((p) => ({
    id: p.id,
    name: p.name,
    tagline: p.tagline,
    monthly_price_zar: p.monthly_price_zar,
    monthly_credits: p.monthly_credits,
    features: p.features,
    allowed_presets: p.allowed_presets,
    allow_vision: p.allow_vision,
    allow_heavy_docs: p.allow_heavy_docs,
    allow_complex_reasoning: p.allow_complex_reasoning,
    is_recommended: p.is_recommended,
  }));

  const topups = getAllTopupPackages(false).map((t) => ({
    id: t.id,
    name: t.name,
    description: t.description,
    price_zar: t.price_zar,
    credits: t.credits,
    expiry_days: t.expiry_days,
  }));

  // Strictly return ONLY user-visible labels & amounts — never model IDs, provider IDs, or USD API prices!
  const ledger = db
    .prepare(`
      SELECT id, transaction_type, bucket, amount, balance_before, balance_after,
             user_visible_label AS reason, status, created_at
      FROM credit_ledger
      WHERE user_id = ?
      ORDER BY created_at DESC
      LIMIT 40
    `)
    .all(userId);

  const payments = db
    .prepare(`
      SELECT id, kind, target_id, gateway, gateway_reference, amount_zar, status, failure_reason, created_at
      FROM payment_transactions
      WHERE user_id = ?
      ORDER BY created_at DESC
      LIMIT 25
    `)
    .all(userId);

  return { summary, plans, topups, ledger, payments };
}
