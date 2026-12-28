#!/usr/bin/env python3
"""
Institutional-Grade Paper Risk & Execution Engine (Python 3.11 stdlib only).

Independent of AI agents: evaluates hard pre-trade risk limits, idempotency,
staleness, liquidity, slippage, drawdown, daily loss, cash/position balances,
partial fills, execution timeouts, and broker reconciliation deterministically.

Protocol: reads a single JSON command from stdin and writes a single JSON result
to stdout. Fails closed on missing, malformed, non-finite (NaN/Inf), or unsafe
inputs. No network calls, no arbitrary code execution.
"""

from __future__ import annotations

import json
import math
import sys
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple


DEFAULT_POLICY: Dict[str, Any] = {
    "maxPortfolioExposurePct": 0.85,
    "maxAssetExposurePct": 0.25,
    "maxPositionSizePct": 0.15,
    "maxPositionNotionalUsd": 25000.0,
    "maxDrawdownPct": 0.15,
    "maxDailyLossPct": 0.05,
    "maxSlippageBps": 50.0,
    "minLiquidityAdvUsd": 100000.0,
    "maxOrderPctOfAdv": 0.05,
    "maxStaleDataSeconds": 120.0,
    "executionTimeoutMs": 10000.0,
    "allowShortSelling": False,
    "allowMargin": False,
}


def _finite_number(value: Any, name: str, allow_none: bool = False) -> Optional[float]:
    if value is None:
        if allow_none:
            return None
        raise ValueError(f"Missing required numeric field: {name}")
    if isinstance(value, bool):
        raise ValueError(f"Boolean is not a valid number for field: {name}")
    try:
        num = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Invalid numeric field '{name}': {value!r}") from exc
    if not math.isfinite(num):
        raise ValueError(f"Non-finite numeric value for field '{name}'")
    return num


def _parse_iso_timestamp(ts: Any, name: str) -> datetime:
    if not isinstance(ts, str) or not ts.strip():
        raise ValueError(f"Missing or invalid timestamp field: {name}")
    normalized = ts.strip()
    if normalized.endswith("Z"):
        normalized = normalized[:-1] + "+00:00"
    dt = datetime.fromisoformat(normalized)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _merge_policy(raw_policy: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    merged = dict(DEFAULT_POLICY)
    if isinstance(raw_policy, dict):
        for key in DEFAULT_POLICY:
            if key in raw_policy and raw_policy[key] is not None:
                if isinstance(DEFAULT_POLICY[key], bool):
                    merged[key] = bool(raw_policy[key])
                else:
                    merged[key] = _finite_number(raw_policy[key], f"policy.{key}")
    return merged


def _compute_portfolio_snapshot(
    account: Dict[str, Any],
    positions: List[Dict[str, Any]],
    override_symbol: Optional[str] = None,
    override_price: Optional[float] = None,
) -> Dict[str, Any]:
    cash = _finite_number(account.get("cashBalanceUsd"), "account.cashBalanceUsd") or 0.0
    equity_input = _finite_number(account.get("accountEquityUsd"), "account.accountEquityUsd")
    peak_equity = _finite_number(account.get("peakEquityUsd"), "account.peakEquityUsd") or 0.0
    daily_start = _finite_number(account.get("dailyStartEquityUsd"), "account.dailyStartEquityUsd") or 0.0
    daily_realized = _finite_number(account.get("dailyRealizedPnlUsd"), "account.dailyRealizedPnlUsd") or 0.0

    gross_exposure = 0.0
    symbol_exposure: Dict[str, float] = {}
    position_qty: Dict[str, float] = {}
    position_avg_entry: Dict[str, float] = {}
    unrealized_pnl = 0.0

    for pos in positions:
        sym = str(pos.get("symbol", "")).upper().strip()
        if not sym:
            continue
        qty = _finite_number(pos.get("quantity"), f"position.{sym}.quantity") or 0.0
        avg_entry = _finite_number(pos.get("avgEntryPrice"), f"position.{sym}.avgEntryPrice") or 0.0
        mkt_price = _finite_number(pos.get("marketPrice"), f"position.{sym}.marketPrice") or avg_entry
        if override_symbol and sym == override_symbol and override_price is not None:
            mkt_price = override_price
        notional = abs(qty * mkt_price)
        gross_exposure += notional
        symbol_exposure[sym] = symbol_exposure.get(sym, 0.0) + notional
        position_qty[sym] = position_qty.get(sym, 0.0) + qty
        position_avg_entry[sym] = avg_entry
        unrealized_pnl += qty * (mkt_price - avg_entry)

    computed_equity = cash + sum(
        (position_qty[s] * (override_price if (override_symbol == s and override_price is not None) else (
            next((float(p.get("marketPrice") or p.get("avgEntryPrice") or 0.0) for p in positions if str(p.get("symbol", "")).upper().strip() == s), 0.0)
        )))
        for s in position_qty
    )
    equity = computed_equity if computed_equity > 0 or not equity_input else equity_input
    effective_peak = max(peak_equity, equity)
    drawdown_pct = ((effective_peak - equity) / effective_peak) if effective_peak > 0 else 0.0
    daily_loss_pct = ((daily_start - equity) / daily_start) if daily_start > 0 else 0.0

    return {
        "cashBalanceUsd": round(cash, 6),
        "equityUsd": round(equity, 6),
        "peakEquityUsd": round(effective_peak, 6),
        "dailyStartEquityUsd": round(daily_start, 6),
        "dailyRealizedPnlUsd": round(daily_realized, 6),
        "unrealizedPnlUsd": round(unrealized_pnl, 6),
        "grossExposureUsd": round(gross_exposure, 6),
        "drawdownPct": round(max(0.0, drawdown_pct), 6),
        "dailyLossPct": round(max(0.0, daily_loss_pct), 6),
        "symbolExposure": symbol_exposure,
        "positionQty": position_qty,
        "positionAvgEntry": position_avg_entry,
    }


def _evaluate_order(payload: Dict[str, Any]) -> Dict[str, Any]:
    reasons: List[str] = []
    checks: Dict[str, bool] = {}

    # Hard rule: AI agents cannot pass override flags to bypass risk engine.
    actor_type = str(payload.get("actorType", "user")).lower().strip()
    if payload.get("overrideRiskLimits") is True or payload.get("bypassKillSwitch") is True:
        reasons.append("Risk limit override or kill-switch bypass is strictly prohibited.")
        checks["no_ai_override"] = False
        return {
            "ok": False,
            "approved": False,
            "status": "rejected",
            "reasons": reasons,
            "checks": checks,
            "filledQty": 0.0,
            "avgFillPrice": None,
            "notionalUsd": 0.0,
            "riskSnapshot": {"actorType": actor_type},
        }
    checks["no_ai_override"] = True

    policy = _merge_policy(payload.get("policy"))
    kill_switch_active = bool(payload.get("killSwitchActive", False))
    kill_switch_reason = str(payload.get("killSwitchReason", "") or "").strip()

    if kill_switch_active:
        msg = f"Persistent kill switch is active{': ' + kill_switch_reason if kill_switch_reason else ''}."
        reasons.append(msg)
        checks["kill_switch"] = False
    else:
        checks["kill_switch"] = True

    order = payload.get("order") or {}
    idempotency_key = str(order.get("idempotencyKey", "")).strip()
    existing_keys = {str(k).strip() for k in (payload.get("existingIdempotencyKeys") or []) if k}
    if not idempotency_key:
        reasons.append("Missing required idempotencyKey.")
        checks["idempotency"] = False
    elif idempotency_key in existing_keys:
        reasons.append(f"Duplicate order prevented: idempotencyKey '{idempotency_key}' already exists.")
        checks["idempotency"] = False
    else:
        checks["idempotency"] = True

    symbol = str(order.get("symbol", "")).upper().strip()
    side = str(order.get("side", "")).lower().strip()
    order_type = str(order.get("orderType", "market")).lower().strip()
    if not symbol or len(symbol) > 20 or not all(ch.isalnum() or ch in "-._/" for ch in symbol):
        reasons.append("Invalid or missing instrument symbol.")
    if side not in ("buy", "sell"):
        reasons.append("Invalid order side; expected 'buy' or 'sell'.")
    if order_type not in ("market", "limit"):
        reasons.append("Invalid orderType; expected 'market' or 'limit'.")

    try:
        quantity = _finite_number(order.get("quantity"), "order.quantity")
        if quantity is None or quantity <= 0:
            raise ValueError("order.quantity must be positive.")
        market_price = _finite_number(order.get("marketPrice"), "order.marketPrice")
        if market_price is None or market_price <= 0:
            raise ValueError("order.marketPrice must be positive.")
        limit_price = _finite_number(order.get("limitPrice"), "order.limitPrice", allow_none=True)
        if order_type == "limit" and (limit_price is None or limit_price <= 0):
            raise ValueError("order.limitPrice must be positive for limit orders.")
        adv_usd = _finite_number(order.get("avgDailyVolumeUsd"), "order.avgDailyVolumeUsd")
        if adv_usd is None or adv_usd < 0:
            raise ValueError("order.avgDailyVolumeUsd must be non-negative.")
        estimated_slippage_bps = _finite_number(
            order.get("estimatedSlippageBps", 0.0), "order.estimatedSlippageBps"
        ) or 0.0
        elapsed_ms = _finite_number(order.get("elapsedMs", 0.0), "order.elapsedMs") or 0.0
        available_fill_ratio = _finite_number(
            order.get("availableFillRatio", 1.0), "order.availableFillRatio"
        )
        if available_fill_ratio is None or available_fill_ratio < 0.0 or available_fill_ratio > 1.0:
            raise ValueError("order.availableFillRatio must be between 0 and 1.")
    except ValueError as exc:
        reasons.append(str(exc))
        checks["valid_order_inputs"] = False
        return {
            "ok": True,
            "approved": False,
            "status": "rejected",
            "reasons": reasons,
            "checks": checks,
            "filledQty": 0.0,
            "avgFillPrice": None,
            "notionalUsd": 0.0,
            "riskSnapshot": {"symbol": symbol, "actorType": actor_type},
        }
    checks["valid_order_inputs"] = True

    # Stale market data check
    try:
        data_ts = _parse_iso_timestamp(order.get("marketDataTimestamp"), "order.marketDataTimestamp")
        now_ts = (
            _parse_iso_timestamp(payload.get("nowTimestamp"), "nowTimestamp")
            if payload.get("nowTimestamp")
            else datetime.now(timezone.utc)
        )
        age_seconds = (now_ts - data_ts).total_seconds()
        if age_seconds > policy["maxStaleDataSeconds"]:
            reasons.append(
                f"Stale market data rejected: age {age_seconds:.1f}s exceeds limit {policy['maxStaleDataSeconds']:.1f}s."
            )
            checks["fresh_market_data"] = False
        elif age_seconds < -60.0:
            reasons.append(f"Market data timestamp is in the future ({age_seconds:.1f}s).")
            checks["fresh_market_data"] = False
        else:
            checks["fresh_market_data"] = True
    except ValueError as exc:
        reasons.append(f"Market data timestamp invalid: {exc}")
        checks["fresh_market_data"] = False
        age_seconds = None

    # Execution timeout check
    if elapsed_ms > policy["executionTimeoutMs"]:
        reasons.append(
            f"Execution timed out: {elapsed_ms:.0f}ms exceeds timeout {policy['executionTimeoutMs']:.0f}ms."
        )
        checks["execution_timeout"] = False
    else:
        checks["execution_timeout"] = True

    # Portfolio snapshot with mark-to-market override for target symbol
    account = payload.get("account") or {}
    positions = payload.get("positions") or []
    snap = _compute_portfolio_snapshot(account, positions, override_symbol=symbol, override_price=market_price)

    equity = snap["equityUsd"]
    cash = snap["cashBalanceUsd"]
    order_ref_price = limit_price if (order_type == "limit" and limit_price is not None) else market_price
    order_notional = quantity * order_ref_price

    if equity <= 0:
        reasons.append("Account equity is non-positive; new orders are blocked.")
        checks["positive_equity"] = False
    else:
        checks["positive_equity"] = True

    # Drawdown & Daily loss checks
    if snap["drawdownPct"] >= policy["maxDrawdownPct"]:
        reasons.append(
            f"Max drawdown breached: {snap['drawdownPct'] * 100:.2f}% >= {policy['maxDrawdownPct'] * 100:.2f}%."
        )
        checks["max_drawdown"] = False
    else:
        checks["max_drawdown"] = True

    if snap["dailyLossPct"] >= policy["maxDailyLossPct"]:
        reasons.append(
            f"Daily loss limit breached: {snap['dailyLossPct'] * 100:.2f}% >= {policy['maxDailyLossPct'] * 100:.2f}%."
        )
        checks["daily_loss_limit"] = False
    else:
        checks["daily_loss_limit"] = True

    # Slippage protection
    if estimated_slippage_bps < 0 or estimated_slippage_bps > policy["maxSlippageBps"]:
        reasons.append(
            f"Slippage limit breached: {estimated_slippage_bps:.1f} bps exceeds max {policy['maxSlippageBps']:.1f} bps."
        )
        checks["slippage"] = False
    else:
        checks["slippage"] = True

    if order_type == "limit" and limit_price is not None:
        if side == "buy" and limit_price < market_price:
            implied_slip_bps = 0.0
        elif side == "sell" and limit_price > market_price:
            implied_slip_bps = 0.0
        else:
            implied_slip_bps = abs(limit_price - market_price) / market_price * 10000.0
        if implied_slip_bps > policy["maxSlippageBps"] * 4.0:
            reasons.append(
                f"Limit price deviates {implied_slip_bps:.1f} bps from market price (above guard band)."
            )
            checks["limit_price_band"] = False
        else:
            checks["limit_price_band"] = True

    # Liquidity check
    if adv_usd < policy["minLiquidityAdvUsd"]:
        reasons.append(
            f"Liquidity check failed: ADV ${adv_usd:,.2f} is below minimum ${policy['minLiquidityAdvUsd']:,.2f}."
        )
        checks["liquidity_min_adv"] = False
    else:
        checks["liquidity_min_adv"] = True

    if adv_usd > 0 and (order_notional / adv_usd) > policy["maxOrderPctOfAdv"]:
        reasons.append(
            f"Order exceeds max liquidity share: {order_notional / adv_usd * 100:.2f}% of ADV > {policy['maxOrderPctOfAdv'] * 100:.2f}%."
        )
        checks["liquidity_order_share"] = False
    else:
        checks["liquidity_order_share"] = adv_usd > 0

    # Balance / position / short-selling checks
    current_qty = snap["positionQty"].get(symbol, 0.0)
    current_sym_exp = snap["symbolExposure"].get(symbol, 0.0)

    if side == "buy":
        if not policy["allowMargin"] and order_notional > cash + 1e-6:
            reasons.append(
                f"Insufficient cash balance: required ${order_notional:,.2f}, available ${cash:,.2f}."
            )
            checks["balance_check"] = False
        else:
            checks["balance_check"] = True
        projected_qty = current_qty + quantity
        projected_sym_exp = abs(projected_qty * market_price)
        projected_gross = snap["grossExposureUsd"] - current_sym_exp + projected_sym_exp
    else:
        if not policy["allowShortSelling"] and quantity > current_qty + 1e-9:
            reasons.append(
                f"Insufficient position for sell (short selling disabled): holding {current_qty:.6f}, selling {quantity:.6f}."
            )
            checks["position_check"] = False
        else:
            checks["position_check"] = True
        checks["balance_check"] = True
        projected_qty = current_qty - quantity
        projected_sym_exp = abs(projected_qty * market_price)
        projected_gross = snap["grossExposureUsd"] - current_sym_exp + projected_sym_exp

    # Position sizing & exposure caps (skip for risk-reducing sells)
    is_risk_reducing = side == "sell" and current_qty > 0 and abs(projected_qty) < abs(current_qty)
    if not is_risk_reducing and equity > 0:
        if order_notional > policy["maxPositionNotionalUsd"] + 1e-6:
            reasons.append(
                f"Max position notional breached: ${order_notional:,.2f} > ${policy['maxPositionNotionalUsd']:,.2f}."
            )
            checks["max_position_notional"] = False
        else:
            checks["max_position_notional"] = True

        pos_pct = order_notional / equity
        if pos_pct > policy["maxPositionSizePct"] + 1e-9:
            reasons.append(
                f"Max single-order position size breached: {pos_pct * 100:.2f}% > {policy['maxPositionSizePct'] * 100:.2f}%."
            )
            checks["max_position_size_pct"] = False
        else:
            checks["max_position_size_pct"] = True

        asset_exp_pct = projected_sym_exp / equity
        if asset_exp_pct > policy["maxAssetExposurePct"] + 1e-9:
            reasons.append(
                f"Max asset exposure breached for {symbol}: {asset_exp_pct * 100:.2f}% > {policy['maxAssetExposurePct'] * 100:.2f}%."
            )
            checks["max_asset_exposure"] = False
        else:
            checks["max_asset_exposure"] = True

        port_exp_pct = projected_gross / equity
        if port_exp_pct > policy["maxPortfolioExposurePct"] + 1e-9:
            reasons.append(
                f"Max portfolio exposure breached: {port_exp_pct * 100:.2f}% > {policy['maxPortfolioExposurePct'] * 100:.2f}%."
            )
            checks["max_portfolio_exposure"] = False
        else:
            checks["max_portfolio_exposure"] = True
    else:
        checks["max_position_notional"] = True
        checks["max_position_size_pct"] = True
        checks["max_asset_exposure"] = True
        checks["max_portfolio_exposure"] = True

    risk_snapshot = {
        "actorType": actor_type,
        "symbol": symbol,
        "side": side,
        "orderType": order_type,
        "orderNotionalUsd": round(order_notional, 2),
        "equityUsd": round(equity, 2),
        "cashBalanceUsd": round(cash, 2),
        "drawdownPct": round(snap["drawdownPct"], 6),
        "dailyLossPct": round(snap["dailyLossPct"], 6),
        "projectedGrossExposureUsd": round(projected_gross, 2),
        "projectedAssetExposureUsd": round(projected_sym_exp, 2),
        "projectedGrossExposurePct": round((projected_gross / equity) if equity > 0 else 0.0, 6),
        "projectedAssetExposurePct": round((projected_sym_exp / equity) if equity > 0 else 0.0, 6),
        "dataAgeSeconds": round(age_seconds, 2) if age_seconds is not None else None,
        "estimatedSlippageBps": round(estimated_slippage_bps, 2),
        "advUsd": round(adv_usd, 2),
    }

    if reasons:
        final_status = "timed_out" if (checks.get("execution_timeout") is False and len(reasons) == 1) else "rejected"
        return {
            "ok": True,
            "approved": False,
            "status": final_status,
            "reasons": reasons,
            "checks": checks,
            "filledQty": 0.0,
            "avgFillPrice": None,
            "notionalUsd": round(order_notional, 2),
            "riskSnapshot": risk_snapshot,
            "updatedAccount": None,
            "updatedPosition": None,
        }

    # Simulated paper fill with explicit slippage & partial fill support
    slip_mult = estimated_slippage_bps / 10000.0
    if side == "buy":
        fill_price = market_price * (1.0 + slip_mult)
        if order_type == "limit" and limit_price is not None and fill_price > limit_price:
            # Limit not marketable at slipped price -> pending
            return {
                "ok": True,
                "approved": True,
                "status": "pending",
                "reasons": [],
                "checks": checks,
                "filledQty": 0.0,
                "avgFillPrice": None,
                "notionalUsd": round(order_notional, 2),
                "riskSnapshot": risk_snapshot,
                "updatedAccount": None,
                "updatedPosition": None,
            }
    else:
        fill_price = market_price * (1.0 - slip_mult)
        if order_type == "limit" and limit_price is not None and fill_price < limit_price:
            return {
                "ok": True,
                "approved": True,
                "status": "pending",
                "reasons": [],
                "checks": checks,
                "filledQty": 0.0,
                "avgFillPrice": None,
                "notionalUsd": round(order_notional, 2),
                "riskSnapshot": risk_snapshot,
                "updatedAccount": None,
                "updatedPosition": None,
            }

    filled_qty = round(quantity * available_fill_ratio, 8)
    if filled_qty <= 0:
        status = "pending"
        avg_fill_price = None
        new_cash = cash
        new_qty = current_qty
        new_avg_entry = snap["positionAvgEntry"].get(symbol, 0.0)
        realized_delta = 0.0
    else:
        status = "filled" if available_fill_ratio >= 0.999999 else "partially_filled"
        avg_fill_price = round(fill_price, 6)
        fill_notional = filled_qty * avg_fill_price
        prev_avg = snap["positionAvgEntry"].get(symbol, 0.0)
        if side == "buy":
            new_cash = cash - fill_notional
            new_qty = current_qty + filled_qty
            new_avg_entry = ((current_qty * prev_avg) + fill_notional) / new_qty if new_qty > 0 else 0.0
            realized_delta = 0.0
        else:
            new_cash = cash + fill_notional
            new_qty = max(0.0, current_qty - filled_qty)
            realized_delta = filled_qty * (avg_fill_price - prev_avg)
            new_avg_entry = prev_avg if new_qty > 1e-9 else 0.0

    # Recompute equity post-fill
    other_mkt_value = sum(
        snap["positionQty"][s] * (
            next((float(p.get("marketPrice") or p.get("avgEntryPrice") or 0.0) for p in positions if str(p.get("symbol", "")).upper().strip() == s), 0.0)
        )
        for s in snap["positionQty"]
        if s != symbol
    )
    new_equity = new_cash + other_mkt_value + (new_qty * market_price)
    new_peak = max(snap["peakEquityUsd"], new_equity)
    new_daily_realized = snap["dailyRealizedPnlUsd"] + realized_delta

    return {
        "ok": True,
        "approved": True,
        "status": status,
        "reasons": [],
        "checks": checks,
        "filledQty": filled_qty,
        "avgFillPrice": avg_fill_price,
        "notionalUsd": round(order_notional, 2),
        "riskSnapshot": risk_snapshot,
        "updatedAccount": {
            "cashBalanceUsd": round(new_cash, 6),
            "accountEquityUsd": round(new_equity, 6),
            "peakEquityUsd": round(new_peak, 6),
            "dailyRealizedPnlUsd": round(new_daily_realized, 6),
        },
        "updatedPosition": {
            "symbol": symbol,
            "quantity": round(new_qty, 8),
            "avgEntryPrice": round(new_avg_entry, 6),
            "marketPrice": round(market_price, 6),
            "marketValueUsd": round(new_qty * market_price, 2),
        },
    }


def _reconcile_positions(payload: Dict[str, Any]) -> Dict[str, Any]:
    internal_positions = payload.get("internalPositions") or []
    broker_positions = payload.get("brokerPositions") or []
    tolerance_qty = float(payload.get("toleranceQty", 1e-6))

    internal_map: Dict[str, float] = {}
    for p in internal_positions:
        sym = str(p.get("symbol", "")).upper().strip()
        if sym:
            internal_map[sym] = internal_map.get(sym, 0.0) + (_finite_number(p.get("quantity"), f"internal.{sym}") or 0.0)

    broker_map: Dict[str, float] = {}
    for p in broker_positions:
        sym = str(p.get("symbol", "")).upper().strip()
        if sym:
            broker_map[sym] = broker_map.get(sym, 0.0) + (_finite_number(p.get("quantity"), f"broker.{sym}") or 0.0)

    all_symbols = sorted(set(internal_map) | set(broker_map))
    discrepancies: List[Dict[str, Any]] = []
    for sym in all_symbols:
        iq = internal_map.get(sym, 0.0)
        bq = broker_map.get(sym, 0.0)
        diff = bq - iq
        if abs(diff) > tolerance_qty:
            discrepancies.append({
                "symbol": sym,
                "internalQty": round(iq, 8),
                "brokerQty": round(bq, 8),
                "deltaQty": round(diff, 8),
            })

    internal_cash = _finite_number(payload.get("internalCashUsd", 0.0), "internalCashUsd") or 0.0
    broker_cash = _finite_number(payload.get("brokerCashUsd", 0.0), "brokerCashUsd") or 0.0
    cash_delta = broker_cash - internal_cash
    cash_match = abs(cash_delta) <= 0.05

    status = "matched" if (not discrepancies and cash_match) else "mismatched"
    return {
        "ok": True,
        "status": status,
        "checkedSymbols": len(all_symbols),
        "discrepancies": discrepancies,
        "internalCashUsd": round(internal_cash, 2),
        "brokerCashUsd": round(broker_cash, 2),
        "cashDeltaUsd": round(cash_delta, 2),
        "recommendKillSwitch": status == "mismatched",
    }


def main() -> int:
    try:
        raw = sys.stdin.read()
        if not raw.strip():
            raise ValueError("Empty stdin payload.")
        payload = json.loads(raw)
        if not isinstance(payload, dict):
            raise ValueError("Input payload must be a JSON object.")
        action = str(payload.get("action", "evaluate_order")).strip()
        if action == "evaluate_order":
            result = _evaluate_order(payload)
        elif action == "reconcile":
            result = _reconcile_positions(payload)
        elif action == "health":
            result = {"ok": True, "engine": "RiskExecutionEngine", "version": "1.0.0", "python": sys.version.split()[0]}
        else:
            raise ValueError(f"Unsupported action: {action}")
        sys.stdout.write(json.dumps(result))
        return 0
    except Exception as exc:
        # Fail closed on any unexpected error
        sys.stdout.write(json.dumps({
            "ok": False,
            "approved": False,
            "status": "rejected",
            "reasons": [f"RiskExecutionEngine fail-closed error: {exc}"],
            "checks": {"engine_error": False},
        }))
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
