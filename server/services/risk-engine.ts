import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { db, withSqliteBusyRetry } from '../db.ts';
import { recordAuditLog } from './audit-service.ts';
import { recordSecurityEvent } from './security-events.ts';

export type RiskAssetClass = 'stock' | 'crypto' | 'etf' | 'other';
export type RiskOrderSide = 'buy' | 'sell';
export type RiskOrderType = 'market' | 'limit';
export type RiskActorType = 'user' | 'admin' | 'agent' | 'system';

export interface RiskPolicyConfig {
  maxPortfolioExposurePct: number;
  maxAssetExposurePct: number;
  maxPositionSizePct: number;
  maxPositionNotionalUsd: number;
  maxDrawdownPct: number;
  maxDailyLossPct: number;
  maxSlippageBps: number;
  minLiquidityAdvUsd: number;
  maxOrderPctOfAdv: number;
  maxStaleDataSeconds: number;
  executionTimeoutMs: number;
  allowShortSelling: boolean;
  allowMargin: boolean;
}

export const DEFAULT_RISK_POLICY: RiskPolicyConfig = {
  maxPortfolioExposurePct: 0.85,
  maxAssetExposurePct: 0.25,
  maxPositionSizePct: 0.15,
  maxPositionNotionalUsd: 25000,
  maxDrawdownPct: 0.15,
  maxDailyLossPct: 0.05,
  maxSlippageBps: 50,
  minLiquidityAdvUsd: 100000,
  maxOrderPctOfAdv: 0.05,
  maxStaleDataSeconds: 120,
  executionTimeoutMs: 10000,
  allowShortSelling: false,
  allowMargin: false,
};

export interface RiskEngineState {
  killSwitchActive: boolean;
  killSwitchReason: string;
  killSwitchUpdatedBy: string | null;
  killSwitchUpdatedAt: string | null;
  policy: RiskPolicyConfig;
  version: number;
  updatedAt: string;
}

export interface RiskAccount {
  userId: string;
  cashBalanceUsd: number;
  accountEquityUsd: number;
  peakEquityUsd: number;
  dailyDate: string;
  dailyStartEquityUsd: number;
  dailyRealizedPnlUsd: number;
  updatedAt: string;
}

export interface RiskPosition {
  userId: string;
  symbol: string;
  assetClass: RiskAssetClass;
  quantity: number;
  avgEntryPrice: number;
  marketPrice: number;
  marketValueUsd: number;
  updatedAt: string;
}

export interface PaperOrderInput {
  idempotencyKey: string;
  symbol: string;
  assetClass: RiskAssetClass;
  side: RiskOrderSide;
  orderType: RiskOrderType;
  quantity: number;
  limitPrice?: number | null;
  marketPrice: number;
  marketDataTimestamp: string;
  avgDailyVolumeUsd: number;
  estimatedSlippageBps?: number;
  elapsedMs?: number;
  availableFillRatio?: number;
  actorType?: RiskActorType;
  actorId?: string | null;
  overrideRiskLimits?: boolean;
  bypassKillSwitch?: boolean;
}

export interface PaperOrderResult {
  orderId: string;
  idempotencyKey: string;
  approved: boolean;
  status: 'rejected' | 'pending' | 'partially_filled' | 'filled' | 'timed_out' | 'cancelled';
  reasons: string[];
  checks: Record<string, boolean>;
  filledQty: number;
  avgFillPrice: number | null;
  notionalUsd: number;
  riskSnapshot: Record<string, unknown>;
  executionMode: 'paper';
  createdAt: string;
}

export interface ReconciliationResult {
  ok: boolean;
  status: 'matched' | 'mismatched';
  checkedSymbols: number;
  discrepancies: Array<{ symbol: string; internalQty: number; brokerQty: number; deltaQty: number }>;
  internalCashUsd: number;
  brokerCashUsd: number;
  cashDeltaUsd: number;
  recommendKillSwitch: boolean;
}

const PYTHON_ENGINE_PATH = path.resolve(process.cwd(), 'quant_core', 'risk_execution_engine.py');
const PYTHON_EXEC_TIMEOUT_MS = 8000;

// In-process per-user mutex to serialize concurrent order submissions safely alongside SQLite IMMEDIATE transactions
const userExecutionLocks = new Map<string, Promise<unknown>>();

async function withUserLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const prev = userExecutionLocks.get(userId) || Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => gate);
  userExecutionLocks.set(userId, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (userExecutionLocks.get(userId) === chained) {
      userExecutionLocks.delete(userId);
    }
  }
}

export async function runPythonRiskEngine<T extends object>(
  payload: Record<string, unknown>
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const child = spawn('python3', [PYTHON_ENGINE_PATH], {
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH || '/usr/bin:/bin', PYTHONDONTWRITEBYTECODE: '1' },
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      reject(new Error('Python RiskExecutionEngine timed out (fail-closed).'));
    }, PYTHON_EXEC_TIMEOUT_MS);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      if (stdout.length > 512_000 && !settled) {
        settled = true;
        clearTimeout(timer);
        child.kill('SIGKILL');
        reject(new Error('Python RiskExecutionEngine output exceeded size limit.'));
      }
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8').slice(0, 1024);
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Failed to invoke Python RiskExecutionEngine: ${err.message}`));
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!stdout.trim()) {
        reject(new Error(`RiskExecutionEngine exited (${code}) with empty output: ${stderr}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout) as T);
      } catch (err) {
        reject(new Error(`RiskExecutionEngine returned malformed JSON: ${err instanceof Error ? err.message : String(err)}`));
      }
    });

    child.stdin.write(JSON.stringify(payload));
    child.stdin.end();
  });
}

function todayUtcDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function parsePolicy(raw: string | null | undefined): RiskPolicyConfig {
  try {
    const parsed = JSON.parse(raw || '{}') as Partial<RiskPolicyConfig>;
    return {
      maxPortfolioExposurePct: Number.isFinite(parsed.maxPortfolioExposurePct) ? Number(parsed.maxPortfolioExposurePct) : DEFAULT_RISK_POLICY.maxPortfolioExposurePct,
      maxAssetExposurePct: Number.isFinite(parsed.maxAssetExposurePct) ? Number(parsed.maxAssetExposurePct) : DEFAULT_RISK_POLICY.maxAssetExposurePct,
      maxPositionSizePct: Number.isFinite(parsed.maxPositionSizePct) ? Number(parsed.maxPositionSizePct) : DEFAULT_RISK_POLICY.maxPositionSizePct,
      maxPositionNotionalUsd: Number.isFinite(parsed.maxPositionNotionalUsd) ? Number(parsed.maxPositionNotionalUsd) : DEFAULT_RISK_POLICY.maxPositionNotionalUsd,
      maxDrawdownPct: Number.isFinite(parsed.maxDrawdownPct) ? Number(parsed.maxDrawdownPct) : DEFAULT_RISK_POLICY.maxDrawdownPct,
      maxDailyLossPct: Number.isFinite(parsed.maxDailyLossPct) ? Number(parsed.maxDailyLossPct) : DEFAULT_RISK_POLICY.maxDailyLossPct,
      maxSlippageBps: Number.isFinite(parsed.maxSlippageBps) ? Number(parsed.maxSlippageBps) : DEFAULT_RISK_POLICY.maxSlippageBps,
      minLiquidityAdvUsd: Number.isFinite(parsed.minLiquidityAdvUsd) ? Number(parsed.minLiquidityAdvUsd) : DEFAULT_RISK_POLICY.minLiquidityAdvUsd,
      maxOrderPctOfAdv: Number.isFinite(parsed.maxOrderPctOfAdv) ? Number(parsed.maxOrderPctOfAdv) : DEFAULT_RISK_POLICY.maxOrderPctOfAdv,
      maxStaleDataSeconds: Number.isFinite(parsed.maxStaleDataSeconds) ? Number(parsed.maxStaleDataSeconds) : DEFAULT_RISK_POLICY.maxStaleDataSeconds,
      executionTimeoutMs: Number.isFinite(parsed.executionTimeoutMs) ? Number(parsed.executionTimeoutMs) : DEFAULT_RISK_POLICY.executionTimeoutMs,
      allowShortSelling: Boolean(parsed.allowShortSelling),
      allowMargin: Boolean(parsed.allowMargin),
    };
  } catch {
    return { ...DEFAULT_RISK_POLICY };
  }
}

function recordRiskAudit(params: {
  userId: string | null;
  eventType: string;
  orderId?: string | null;
  decision: string;
  details: Record<string, unknown>;
  actorType: RiskActorType;
  actorId?: string | null;
}): void {
  const now = new Date().toISOString();
  withSqliteBusyRetry(() => {
    db.prepare(`
      INSERT INTO risk_audit_log (id, user_id, event_type, order_id, decision, details_json, actor_type, actor_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      crypto.randomUUID(),
      params.userId,
      params.eventType,
      params.orderId || null,
      params.decision,
      JSON.stringify(params.details).slice(0, 4000),
      params.actorType,
      params.actorId || null,
      now
    );
  });
}

export function getRiskEngineState(): RiskEngineState {
  const row = db
    .prepare(`SELECT * FROM risk_engine_state WHERE id = 'global'`)
    .get() as {
      kill_switch_active: number;
      kill_switch_reason: string;
      kill_switch_updated_by: string | null;
      kill_switch_updated_at: string | null;
      policy_json: string;
      version: number;
      updated_at: string;
    } | undefined;

  if (!row) {
    // Fail-closed: if global policy row is missing, treat kill switch as active
    return {
      killSwitchActive: true,
      killSwitchReason: 'Risk policy state row missing (fail-closed).',
      killSwitchUpdatedBy: null,
      killSwitchUpdatedAt: null,
      policy: { ...DEFAULT_RISK_POLICY },
      version: 0,
      updatedAt: new Date().toISOString(),
    };
  }

  return {
    killSwitchActive: row.kill_switch_active === 1,
    killSwitchReason: row.kill_switch_reason || '',
    killSwitchUpdatedBy: row.kill_switch_updated_by || null,
    killSwitchUpdatedAt: row.kill_switch_updated_at || null,
    policy: parsePolicy(row.policy_json),
    version: row.version,
    updatedAt: row.updated_at,
  };
}

export function ensureRiskAccount(userId: string): RiskAccount {
  const today = todayUtcDate();
  const now = new Date().toISOString();
  return withSqliteBusyRetry(() => {
    const tx = db.transaction(() => {
      db.prepare(`
        INSERT OR IGNORE INTO risk_accounts (
          user_id, cash_balance_usd, account_equity_usd, peak_equity_usd,
          daily_date, daily_start_equity_usd, daily_realized_pnl_usd, updated_at
        ) VALUES (?, 100000, 100000, 100000, ?, 100000, 0, ?)
      `).run(userId, today, now);

      const row = db.prepare(`SELECT * FROM risk_accounts WHERE user_id = ?`).get(userId) as {
        user_id: string;
        cash_balance_usd: number;
        account_equity_usd: number;
        peak_equity_usd: number;
        daily_date: string;
        daily_start_equity_usd: number;
        daily_realized_pnl_usd: number;
        updated_at: string;
      };

      if (row.daily_date !== today) {
        db.prepare(`
          UPDATE risk_accounts
          SET daily_date = ?, daily_start_equity_usd = account_equity_usd, daily_realized_pnl_usd = 0, updated_at = ?
          WHERE user_id = ?
        `).run(today, now, userId);
        row.daily_date = today;
        row.daily_start_equity_usd = row.account_equity_usd;
        row.daily_realized_pnl_usd = 0;
        row.updated_at = now;
      }

      return {
        userId: row.user_id,
        cashBalanceUsd: row.cash_balance_usd,
        accountEquityUsd: row.account_equity_usd,
        peakEquityUsd: row.peak_equity_usd,
        dailyDate: row.daily_date,
        dailyStartEquityUsd: row.daily_start_equity_usd,
        dailyRealizedPnlUsd: row.daily_realized_pnl_usd,
        updatedAt: row.updated_at,
      };
    });
    return tx.immediate();
  });
}

export function listRiskPositions(userId: string): RiskPosition[] {
  const rows = db
    .prepare(`SELECT * FROM risk_positions WHERE user_id = ? AND quantity > 0 ORDER BY symbol ASC`)
    .all(userId) as Array<{
    user_id: string;
    symbol: string;
    asset_class: RiskAssetClass;
    quantity: number;
    avg_entry_price: number;
    market_price: number;
    market_value_usd: number;
    updated_at: string;
  }>;

  return rows.map((r) => ({
    userId: r.user_id,
    symbol: r.symbol,
    assetClass: r.asset_class,
    quantity: r.quantity,
    avgEntryPrice: r.avg_entry_price,
    marketPrice: r.market_price,
    marketValueUsd: r.market_value_usd,
    updatedAt: r.updated_at,
  }));
}

export function listRiskOrders(userId: string, limit = 50): Array<Record<string, unknown>> {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const rows = db
    .prepare(`SELECT * FROM risk_orders_ledger WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`)
    .all(userId, safeLimit) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: r.id,
    idempotencyKey: r.idempotency_key,
    symbol: r.symbol,
    assetClass: r.asset_class,
    side: r.side,
    orderType: r.order_type,
    quantity: r.quantity,
    limitPrice: r.limit_price,
    marketPrice: r.market_price,
    filledQty: r.filled_qty,
    avgFillPrice: r.avg_fill_price,
    notionalUsd: r.notional_usd,
    status: r.status,
    rejectionReasons: JSON.parse(String(r.rejection_reasons_json || '[]')),
    riskSnapshot: JSON.parse(String(r.risk_snapshot_json || '{}')),
    brokerReconciliationStatus: r.broker_reconciliation_status,
    executionMode: r.execution_mode,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

export function listRiskAuditLog(userId: string, isAdmin: boolean, limit = 100): Array<Record<string, unknown>> {
  const safeLimit = Math.max(1, Math.min(250, Math.floor(limit)));
  const rows = isAdmin
    ? (db.prepare(`SELECT * FROM risk_audit_log ORDER BY created_at DESC LIMIT ?`).all(safeLimit) as Array<Record<string, unknown>>)
    : (db.prepare(`SELECT * FROM risk_audit_log WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`).all(userId, safeLimit) as Array<Record<string, unknown>>);

  return rows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    eventType: r.event_type,
    orderId: r.order_id,
    decision: r.decision,
    details: JSON.parse(String(r.details_json || '{}')),
    actorType: r.actor_type,
    actorId: r.actor_id,
    createdAt: r.created_at,
  }));
}

export function setRiskKillSwitch(params: {
  active: boolean;
  reason: string;
  actorUserId: string;
  actorEmail: string;
  actorRole: string;
  actorAgentId?: string | null;
}): RiskEngineState {
  if (params.actorAgentId) {
    recordSecurityEvent({
      severity: 'critical',
      eventType: 'risk_kill_switch_ai_override_blocked',
      userId: params.actorUserId,
      resourceType: 'risk_engine',
      resourceId: 'global',
      details: { actorAgentId: params.actorAgentId, attemptedActive: params.active },
    });
    throw new Error('AI agents cannot modify the persistent risk kill switch.');
  }
  if (params.actorRole !== 'admin') {
    throw new Error('Administrator privileges are required to modify the risk kill switch.');
  }

  const now = new Date().toISOString();
  const cleanReason = String(params.reason || '').trim().slice(0, 500);
  withSqliteBusyRetry(() => {
    const tx = db.transaction(() => {
      db.prepare(`
        UPDATE risk_engine_state
        SET kill_switch_active = ?, kill_switch_reason = ?, kill_switch_updated_by = ?,
            kill_switch_updated_at = ?, version = version + 1, updated_at = ?
        WHERE id = 'global'
      `).run(params.active ? 1 : 0, cleanReason, params.actorUserId, now, now);
    });
    tx.immediate();
  });

  recordRiskAudit({
    userId: params.actorUserId,
    eventType: params.active ? 'kill_switch_activated' : 'kill_switch_cleared',
    decision: params.active ? 'halted' : 'resumed',
    details: { reason: cleanReason },
    actorType: 'admin',
    actorId: params.actorUserId,
  });
  recordAuditLog({
    actorUserId: params.actorUserId,
    actorEmail: params.actorEmail,
    actorRole: params.actorRole,
    action: params.active ? 'risk.kill_switch.activate' : 'risk.kill_switch.clear',
    resourceType: 'risk_engine',
    resourceId: 'global',
    status: 'success',
    details: { active: params.active, reason: cleanReason },
  });

  return getRiskEngineState();
}

export function updateRiskPolicy(params: {
  updates: Partial<RiskPolicyConfig>;
  actorUserId: string;
  actorEmail: string;
  actorRole: string;
  actorAgentId?: string | null;
}): RiskEngineState {
  if (params.actorAgentId) {
    recordSecurityEvent({
      severity: 'critical',
      eventType: 'risk_policy_ai_override_blocked',
      userId: params.actorUserId,
      resourceType: 'risk_engine',
      resourceId: 'global',
      details: { actorAgentId: params.actorAgentId },
    });
    throw new Error('AI agents cannot modify hard risk policy limits.');
  }
  if (params.actorRole !== 'admin') {
    throw new Error('Administrator privileges are required to update risk policy limits.');
  }

  const current = getRiskEngineState().policy;
  const next: RiskPolicyConfig = { ...current };
  const clamp = (val: unknown, min: number, max: number, fallback: number): number => {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  };

  if (params.updates.maxPortfolioExposurePct !== undefined) {
    next.maxPortfolioExposurePct = clamp(params.updates.maxPortfolioExposurePct, 0.05, 1.0, current.maxPortfolioExposurePct);
  }
  if (params.updates.maxAssetExposurePct !== undefined) {
    next.maxAssetExposurePct = clamp(params.updates.maxAssetExposurePct, 0.01, 1.0, current.maxAssetExposurePct);
  }
  if (params.updates.maxPositionSizePct !== undefined) {
    next.maxPositionSizePct = clamp(params.updates.maxPositionSizePct, 0.01, 0.5, current.maxPositionSizePct);
  }
  if (params.updates.maxPositionNotionalUsd !== undefined) {
    next.maxPositionNotionalUsd = clamp(params.updates.maxPositionNotionalUsd, 100, 10_000_000, current.maxPositionNotionalUsd);
  }
  if (params.updates.maxDrawdownPct !== undefined) {
    next.maxDrawdownPct = clamp(params.updates.maxDrawdownPct, 0.01, 0.5, current.maxDrawdownPct);
  }
  if (params.updates.maxDailyLossPct !== undefined) {
    next.maxDailyLossPct = clamp(params.updates.maxDailyLossPct, 0.005, 0.25, current.maxDailyLossPct);
  }
  if (params.updates.maxSlippageBps !== undefined) {
    next.maxSlippageBps = clamp(params.updates.maxSlippageBps, 1, 500, current.maxSlippageBps);
  }
  if (params.updates.minLiquidityAdvUsd !== undefined) {
    next.minLiquidityAdvUsd = clamp(params.updates.minLiquidityAdvUsd, 1000, 1_000_000_000, current.minLiquidityAdvUsd);
  }
  if (params.updates.maxOrderPctOfAdv !== undefined) {
    next.maxOrderPctOfAdv = clamp(params.updates.maxOrderPctOfAdv, 0.001, 0.25, current.maxOrderPctOfAdv);
  }
  if (params.updates.maxStaleDataSeconds !== undefined) {
    next.maxStaleDataSeconds = clamp(params.updates.maxStaleDataSeconds, 5, 3600, current.maxStaleDataSeconds);
  }
  if (params.updates.executionTimeoutMs !== undefined) {
    next.executionTimeoutMs = clamp(params.updates.executionTimeoutMs, 500, 60_000, current.executionTimeoutMs);
  }
  if (params.updates.allowShortSelling !== undefined) {
    next.allowShortSelling = Boolean(params.updates.allowShortSelling);
  }
  if (params.updates.allowMargin !== undefined) {
    next.allowMargin = Boolean(params.updates.allowMargin);
  }

  const now = new Date().toISOString();
  withSqliteBusyRetry(() => {
    const tx = db.transaction(() => {
      db.prepare(`
        UPDATE risk_engine_state
        SET policy_json = ?, version = version + 1, updated_at = ?
        WHERE id = 'global'
      `).run(JSON.stringify(next), now);
    });
    tx.immediate();
  });

  recordRiskAudit({
    userId: params.actorUserId,
    eventType: 'policy_updated',
    decision: 'updated',
    details: { before: current, after: next },
    actorType: 'admin',
    actorId: params.actorUserId,
  });
  recordAuditLog({
    actorUserId: params.actorUserId,
    actorEmail: params.actorEmail,
    actorRole: params.actorRole,
    action: 'risk.policy.update',
    resourceType: 'risk_engine',
    resourceId: 'global',
    status: 'success',
    details: { before: current, after: next },
  });

  return getRiskEngineState();
}

export async function evaluateAndSubmitPaperOrder(
  userId: string,
  input: PaperOrderInput
): Promise<PaperOrderResult> {
  return withUserLock(userId, async () => {
    const state = getRiskEngineState();
    const account = ensureRiskAccount(userId);
    const positions = listRiskPositions(userId);
    const existingKeys = (
      db.prepare(`SELECT idempotency_key FROM risk_orders_ledger WHERE idempotency_key = ?`).all(input.idempotencyKey) as Array<{ idempotency_key: string }>
    ).map((r) => r.idempotency_key);

    const enginePayload = {
      action: 'evaluate_order',
      actorType: input.actorType || 'user',
      overrideRiskLimits: Boolean(input.overrideRiskLimits),
      bypassKillSwitch: Boolean(input.bypassKillSwitch),
      killSwitchActive: state.killSwitchActive,
      killSwitchReason: state.killSwitchReason,
      policy: state.policy,
      existingIdempotencyKeys: existingKeys,
      account: {
        cashBalanceUsd: account.cashBalanceUsd,
        accountEquityUsd: account.accountEquityUsd,
        peakEquityUsd: account.peakEquityUsd,
        dailyStartEquityUsd: account.dailyStartEquityUsd,
        dailyRealizedPnlUsd: account.dailyRealizedPnlUsd,
      },
      positions: positions.map((p) => ({
        symbol: p.symbol,
        quantity: p.quantity,
        avgEntryPrice: p.avgEntryPrice,
        marketPrice: p.marketPrice,
      })),
      order: {
        idempotencyKey: input.idempotencyKey,
        symbol: input.symbol,
        side: input.side,
        orderType: input.orderType,
        quantity: input.quantity,
        limitPrice: input.limitPrice ?? null,
        marketPrice: input.marketPrice,
        marketDataTimestamp: input.marketDataTimestamp,
        avgDailyVolumeUsd: input.avgDailyVolumeUsd,
        estimatedSlippageBps: input.estimatedSlippageBps ?? 0,
        elapsedMs: input.elapsedMs ?? 0,
        availableFillRatio: input.availableFillRatio ?? 1,
      },
    };

    const pyResult = await runPythonRiskEngine<{
      ok: boolean;
      approved: boolean;
      status: PaperOrderResult['status'];
      reasons: string[];
      checks: Record<string, boolean>;
      filledQty: number;
      avgFillPrice: number | null;
      notionalUsd: number;
      riskSnapshot: Record<string, unknown>;
      updatedAccount?: {
        cashBalanceUsd: number;
        accountEquityUsd: number;
        peakEquityUsd: number;
        dailyRealizedPnlUsd: number;
      } | null;
      updatedPosition?: {
        symbol: string;
        quantity: number;
        avgEntryPrice: number;
        marketPrice: number;
        marketValueUsd: number;
      } | null;
    }>(enginePayload);

    const now = new Date().toISOString();
    const orderId = crypto.randomUUID();
    const cleanSymbol = String(input.symbol || '').toUpperCase().trim();
    const isDuplicate = existingKeys.includes(input.idempotencyKey);

    withSqliteBusyRetry(() => {
      const tx = db.transaction(() => {
        if (!isDuplicate && input.idempotencyKey.trim()) {
          db.prepare(`
            INSERT INTO risk_orders_ledger (
              id, idempotency_key, user_id, symbol, asset_class, side, order_type,
              quantity, limit_price, market_price, filled_qty, avg_fill_price, notional_usd,
              status, rejection_reasons_json, risk_snapshot_json,
              broker_reconciliation_status, execution_mode, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'paper', ?, ?)
          `).run(
            orderId,
            input.idempotencyKey.trim(),
            userId,
            cleanSymbol || 'UNKNOWN',
            input.assetClass,
            input.side,
            input.orderType,
            Number.isFinite(input.quantity) ? input.quantity : 0,
            input.limitPrice ?? null,
            Number.isFinite(input.marketPrice) ? input.marketPrice : 0,
            pyResult.filledQty || 0,
            pyResult.avgFillPrice ?? null,
            pyResult.notionalUsd || 0,
            pyResult.status || 'rejected',
            JSON.stringify(pyResult.reasons || []),
            JSON.stringify(pyResult.riskSnapshot || {}),
            pyResult.status === 'pending' || pyResult.status === 'partially_filled' ? 'pending_fill' : 'unreconciled',
            now,
            now
          );
        }

        if (pyResult.approved && pyResult.updatedAccount && pyResult.updatedPosition) {
          db.prepare(`
            UPDATE risk_accounts
            SET cash_balance_usd = ?, account_equity_usd = ?, peak_equity_usd = ?,
                daily_realized_pnl_usd = ?, updated_at = ?
            WHERE user_id = ?
          `).run(
            pyResult.updatedAccount.cashBalanceUsd,
            pyResult.updatedAccount.accountEquityUsd,
            pyResult.updatedAccount.peakEquityUsd,
            pyResult.updatedAccount.dailyRealizedPnlUsd,
            now,
            userId
          );

          if (pyResult.updatedPosition.quantity > 1e-9) {
            db.prepare(`
              INSERT INTO risk_positions (
                user_id, symbol, asset_class, quantity, avg_entry_price, market_price, market_value_usd, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(user_id, symbol) DO UPDATE SET
                quantity = excluded.quantity,
                avg_entry_price = excluded.avg_entry_price,
                market_price = excluded.market_price,
                market_value_usd = excluded.market_value_usd,
                updated_at = excluded.updated_at
            `).run(
              userId,
              pyResult.updatedPosition.symbol,
              input.assetClass,
              pyResult.updatedPosition.quantity,
              pyResult.updatedPosition.avgEntryPrice,
              pyResult.updatedPosition.marketPrice,
              pyResult.updatedPosition.marketValueUsd,
              now
            );
          } else {
            db.prepare(`DELETE FROM risk_positions WHERE user_id = ? AND symbol = ?`).run(
              userId,
              pyResult.updatedPosition.symbol
            );
          }
        }
      });
      tx.immediate();
    });

    recordRiskAudit({
      userId,
      eventType: isDuplicate ? 'duplicate_order_blocked' : 'order_evaluated',
      orderId: isDuplicate ? null : orderId,
      decision: pyResult.status || 'rejected',
      details: {
        symbol: cleanSymbol,
        side: input.side,
        quantity: input.quantity,
        idempotencyKey: input.idempotencyKey,
        reasons: pyResult.reasons || [],
        checks: pyResult.checks || {},
        executionMode: 'paper',
      },
      actorType: input.actorType || 'user',
      actorId: input.actorId || userId,
    });

    return {
      orderId: isDuplicate ? 'duplicate-blocked' : orderId,
      idempotencyKey: input.idempotencyKey,
      approved: Boolean(pyResult.approved),
      status: pyResult.status || 'rejected',
      reasons: pyResult.reasons || [],
      checks: pyResult.checks || {},
      filledQty: pyResult.filledQty || 0,
      avgFillPrice: pyResult.avgFillPrice ?? null,
      notionalUsd: pyResult.notionalUsd || 0,
      riskSnapshot: pyResult.riskSnapshot || {},
      executionMode: 'paper',
      createdAt: now,
    };
  });
}

export async function reconcileBrokerSnapshot(
  userId: string,
  brokerSnapshot: {
    brokerCashUsd: number;
    brokerPositions: Array<{ symbol: string; quantity: number }>;
    toleranceQty?: number;
  }
): Promise<ReconciliationResult> {
  const account = ensureRiskAccount(userId);
  const positions = listRiskPositions(userId);

  const result = await runPythonRiskEngine<ReconciliationResult>({
    action: 'reconcile',
    internalCashUsd: account.cashBalanceUsd,
    brokerCashUsd: brokerSnapshot.brokerCashUsd,
    internalPositions: positions.map((p) => ({ symbol: p.symbol, quantity: p.quantity })),
    brokerPositions: brokerSnapshot.brokerPositions,
    toleranceQty: brokerSnapshot.toleranceQty ?? 1e-6,
  });

  const now = new Date().toISOString();
  withSqliteBusyRetry(() => {
    db.prepare(`
      UPDATE risk_orders_ledger
      SET broker_reconciliation_status = ?, updated_at = ?
      WHERE user_id = ? AND status IN ('filled', 'partially_filled')
    `).run(result.status === 'matched' ? 'matched' : 'mismatched', now, userId);
  });

  recordRiskAudit({
    userId,
    eventType: 'broker_reconciliation',
    decision: result.status,
    details: result as unknown as Record<string, unknown>,
    actorType: 'system',
    actorId: userId,
  });

  return result;
}
