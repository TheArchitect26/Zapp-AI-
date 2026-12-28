import crypto from 'node:crypto';
import { db, withSqliteBusyRetry } from '../db.ts';

export type QuantAssetClass = 'stock' | 'crypto' | 'etf' | 'other';
export type QuantDataSourceStatus = 'user_supplied' | 'verified_live';

export interface OhlcvBar {
  timestamp: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface TechnicalIndicatorSnapshot {
  sma20: number | null;
  sma50: number | null;
  ema12: number | null;
  ema26: number | null;
  rsi14: number | null;
  macd: { line: number | null; signal: number | null; histogram: number | null };
  bollinger20: { upper: number | null; middle: number | null; lower: number | null };
  atr14: number | null;
  annualizedVolatility: number | null;
  currentDrawdownPct: number;
  maxDrawdownPct: number;
}

export interface MarketRegimeAssessment {
  regime: 'trending_up' | 'trending_down' | 'ranging' | 'high_volatility' | 'insufficient_data';
  confidenceProbability: number;
  evidence: string[];
  disclaimer: string;
}

export interface PerformanceMetrics {
  totalReturnPct: number;
  annualizedReturnPct: number;
  annualizedVolatilityPct: number;
  sharpeRatio: number;
  sortinoRatio: number;
  calmarRatio: number;
  maxDrawdownPct: number;
  var95DailyPct: number;
  cvar95DailyPct: number;
  winRatePct: number;
  profitFactor: number;
  totalTrades: number;
  totalCostsUsd: number;
}

export interface BacktestTrade {
  entryIndex: number;
  exitIndex: number;
  entryTimestamp: string;
  exitTimestamp: string;
  entryPrice: number;
  exitPrice: number;
  quantity: number;
  grossPnlUsd: number;
  costsUsd: number;
  netPnlUsd: number;
  returnPct: number;
}

export interface BacktestResult {
  id: string;
  name: string;
  assetClass: QuantAssetClass;
  symbol: string;
  strategyName: 'sma_crossover' | 'rsi_mean_reversion';
  params: Record<string, number>;
  dataSourceStatus: QuantDataSourceStatus;
  verifiedDataSummary: { barCount: number; startDate: string; endDate: string; startClose: number; endClose: number };
  statisticalEstimates: PerformanceMetrics;
  modelCaveats: string[];
  equityCurve: Array<{ timestamp: string; equity: number; drawdownPct: number }>;
  trades: BacktestTrade[];
  walkForward: {
    windows: Array<{
      windowIndex: number;
      trainRange: string;
      testRange: string;
      testReturnPct: number;
      testSharpe: number;
      testMaxDrawdownPct: number;
    }>;
    avgOutOfSampleReturnPct: number;
    avgOutOfSampleSharpe: number;
    overfittingWarning: boolean;
  };
  createdAt: string;
}

function round(val: number, decimals = 6): number {
  if (!Number.isFinite(val)) return 0;
  const f = 10 ** decimals;
  return Math.round(val * f) / f;
}

function mean(vals: number[]): number {
  if (vals.length === 0) return 0;
  return vals.reduce((a, b) => a + b, 0) / vals.length;
}

function stdDev(vals: number[]): number {
  if (vals.length < 2) return 0;
  const m = mean(vals);
  const variance = vals.reduce((acc, v) => acc + (v - m) ** 2, 0) / (vals.length - 1);
  return Math.sqrt(Math.max(0, variance));
}

export function validateBars(rawBars: OhlcvBar[]): OhlcvBar[] {
  if (!Array.isArray(rawBars) || rawBars.length < 5) {
    throw new Error('At least 5 verified OHLCV bars are required (no fabricated prices will be generated).');
  }
  if (rawBars.length > 5000) {
    throw new Error('Maximum 5000 bars per analysis request.');
  }
  return rawBars.map((b, i) => {
    const close = Number(b.close);
    const open = Number(b.open ?? close);
    const high = Number(b.high ?? Math.max(open, close));
    const low = Number(b.low ?? Math.min(open, close));
    const volume = Number(b.volume ?? 0);
    if (![open, high, low, close, volume].every((n) => Number.isFinite(n))) {
      throw new Error(`Invalid non-finite bar value at index ${i}.`);
    }
    if (close <= 0 || open <= 0 || high <= 0 || low <= 0) {
      throw new Error(`Prices must be strictly positive at bar index ${i}.`);
    }
    return {
      timestamp: String(b.timestamp || `bar-${i}`),
      open,
      high: Math.max(high, open, close),
      low: Math.min(low, open, close),
      close,
      volume: Math.max(0, volume),
    };
  });
}

export function computeSma(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function computeEma(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  const k = 2 / (period + 1);
  let ema = mean(values.slice(0, period));
  out[period - 1] = ema;
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

export function computeRsi(closes: number[], period = 14): Array<number | null> {
  const out: Array<number | null> = new Array(closes.length).fill(null);
  if (closes.length <= period) return out;
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) avgGain += diff;
    else avgLoss -= diff;
  }
  avgGain /= period;
  avgLoss /= period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

function computeAtr(bars: OhlcvBar[], period = 14): number | null {
  if (bars.length <= period) return null;
  const trs: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const prevClose = bars[i - 1].close;
    const tr = Math.max(
      bars[i].high - bars[i].low,
      Math.abs(bars[i].high - prevClose),
      Math.abs(bars[i].low - prevClose)
    );
    trs.push(tr);
  }
  let atr = mean(trs.slice(0, period));
  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
  }
  return round(atr, 4);
}

function computeReturns(series: number[]): number[] {
  const rets: number[] = [];
  for (let i = 1; i < series.length; i++) {
    rets.push(series[i - 1] > 0 ? (series[i] - series[i - 1]) / series[i - 1] : 0);
  }
  return rets;
}

export function computeDrawdownStats(series: number[]): { currentDrawdownPct: number; maxDrawdownPct: number } {
  let peak = series[0] || 0;
  let maxDd = 0;
  let currentDd = 0;
  for (const val of series) {
    if (val > peak) peak = val;
    currentDd = peak > 0 ? (peak - val) / peak : 0;
    if (currentDd > maxDd) maxDd = currentDd;
  }
  return { currentDrawdownPct: round(currentDd * 100, 3), maxDrawdownPct: round(maxDd * 100, 3) };
}

export function analyzeMarketSeries(input: {
  symbol: string;
  assetClass: QuantAssetClass;
  dataSourceStatus: QuantDataSourceStatus;
  bars: OhlcvBar[];
  annualizationFactor?: number;
}): {
  symbol: string;
  assetClass: QuantAssetClass;
  dataSourceStatus: QuantDataSourceStatus;
  verifiedData: { barCount: number; startDate: string; endDate: string; latestClose: number; totalReturnPct: number };
  indicators: TechnicalIndicatorSnapshot;
  regime: MarketRegimeAssessment;
  riskEstimates: { var95DailyPct: number; cvar95DailyPct: number; sharpeBuyAndHold: number; sortinoBuyAndHold: number };
  epistemicNote: string;
} {
  const bars = validateBars(input.bars);
  const closes = bars.map((b) => b.close);
  const annFactor = input.annualizationFactor || (input.assetClass === 'crypto' ? 365 : 252);
  const returns = computeReturns(closes);
  const volDaily = stdDev(returns);
  const annVol = volDaily * Math.sqrt(annFactor);

  const sma20Arr = computeSma(closes, 20);
  const sma50Arr = computeSma(closes, 50);
  const ema12Arr = computeEma(closes, 12);
  const ema26Arr = computeEma(closes, 26);
  const rsi14Arr = computeRsi(closes, 14);

  const macdLineArr: Array<number | null> = closes.map((_, i) =>
    ema12Arr[i] !== null && ema26Arr[i] !== null ? (ema12Arr[i] as number) - (ema26Arr[i] as number) : null
  );
  const validMacd = macdLineArr.filter((v): v is number => v !== null);
  const signalEma = validMacd.length >= 9 ? computeEma(validMacd, 9) : [];
  const lastMacd = validMacd.length ? validMacd[validMacd.length - 1] : null;
  const lastSignal = signalEma.length ? signalEma[signalEma.length - 1] : null;

  const last = closes.length - 1;
  const sma20 = sma20Arr[last];
  const sma50 = sma50Arr[last];
  let bollUpper: number | null = null;
  let bollLower: number | null = null;
  if (closes.length >= 20 && sma20 !== null) {
    const sd20 = stdDev(closes.slice(-20));
    bollUpper = round(sma20 + 2 * sd20, 4);
    bollLower = round(sma20 - 2 * sd20, 4);
  }

  const dd = computeDrawdownStats(closes);
  const sortedRets = [...returns].sort((a, b) => a - b);
  const varIdx = Math.max(0, Math.floor(sortedRets.length * 0.05) - 1);
  const var95 = sortedRets.length ? Math.abs(Math.min(0, sortedRets[varIdx])) : 0;
  const tail = sortedRets.slice(0, varIdx + 1);
  const cvar95 = tail.length ? Math.abs(Math.min(0, mean(tail))) : 0;

  const meanRet = mean(returns);
  const downside = returns.filter((r) => r < 0);
  const downsideDev = Math.sqrt(mean(downside.map((r) => r ** 2)));
  const sharpe = volDaily > 0 ? (meanRet / volDaily) * Math.sqrt(annFactor) : 0;
  const sortino = downsideDev > 0 ? (meanRet / downsideDev) * Math.sqrt(annFactor) : 0;

  // Regime detection with transparent heuristics
  let regime: MarketRegimeAssessment['regime'] = 'insufficient_data';
  let confidence = 0.5;
  const evidence: string[] = [];

  if (closes.length >= 20) {
    if (annVol > (input.assetClass === 'crypto' ? 0.9 : 0.45)) {
      regime = 'high_volatility';
      confidence = Math.min(0.92, 0.55 + annVol * 0.25);
      evidence.push(`Annualized volatility ${(annVol * 100).toFixed(1)}% exceeds elevated regime threshold.`);
    } else if (sma20 !== null && sma50 !== null) {
      const spreadPct = (sma20 - sma50) / sma50;
      if (spreadPct > 0.015 && closes[last] > sma20) {
        regime = 'trending_up';
        confidence = Math.min(0.9, 0.55 + Math.abs(spreadPct) * 3);
        evidence.push(`SMA20 is ${(spreadPct * 100).toFixed(2)}% above SMA50 and price trades above SMA20.`);
      } else if (spreadPct < -0.015 && closes[last] < sma20) {
        regime = 'trending_down';
        confidence = Math.min(0.9, 0.55 + Math.abs(spreadPct) * 3);
        evidence.push(`SMA20 is ${(spreadPct * 100).toFixed(2)}% below SMA50 and price trades below SMA20.`);
      } else {
        regime = 'ranging';
        confidence = 0.65;
        evidence.push(`SMA20/SMA50 spread (${(spreadPct * 100).toFixed(2)}%) indicates sideways consolidation.`);
      }
    } else {
      const recentRet = (closes[last] - closes[0]) / closes[0];
      regime = recentRet > 0.05 ? 'trending_up' : recentRet < -0.05 ? 'trending_down' : 'ranging';
      confidence = 0.58;
      evidence.push(`Fewer than 50 bars available; regime derived from ${(recentRet * 100).toFixed(2)}% total return.`);
    }
  } else {
    evidence.push('Fewer than 20 bars supplied; regime classification is inconclusive.');
  }

  return {
    symbol: input.symbol.toUpperCase().trim(),
    assetClass: input.assetClass,
    dataSourceStatus: input.dataSourceStatus,
    verifiedData: {
      barCount: bars.length,
      startDate: bars[0].timestamp,
      endDate: bars[last].timestamp,
      latestClose: round(closes[last], 4),
      totalReturnPct: round(((closes[last] - closes[0]) / closes[0]) * 100, 3),
    },
    indicators: {
      sma20: sma20 !== null ? round(sma20, 4) : null,
      sma50: sma50 !== null ? round(sma50, 4) : null,
      ema12: ema12Arr[last] !== null ? round(ema12Arr[last] as number, 4) : null,
      ema26: ema26Arr[last] !== null ? round(ema26Arr[last] as number, 4) : null,
      rsi14: rsi14Arr[last] !== null ? round(rsi14Arr[last] as number, 2) : null,
      macd: {
        line: lastMacd !== null ? round(lastMacd, 4) : null,
        signal: lastSignal !== null ? round(lastSignal, 4) : null,
        histogram: lastMacd !== null && lastSignal !== null ? round(lastMacd - lastSignal, 4) : null,
      },
      bollinger20: {
        upper: bollUpper,
        middle: sma20 !== null ? round(sma20, 4) : null,
        lower: bollLower,
      },
      atr14: computeAtr(bars, 14),
      annualizedVolatility: round(annVol, 4),
      currentDrawdownPct: dd.currentDrawdownPct,
      maxDrawdownPct: dd.maxDrawdownPct,
    },
    regime: {
      regime,
      confidenceProbability: round(confidence, 3),
      evidence,
      disclaimer: 'Statistical estimate based solely on supplied bars; not a guaranteed future outcome or investment advice.',
    },
    riskEstimates: {
      var95DailyPct: round(var95 * 100, 3),
      cvar95DailyPct: round(cvar95 * 100, 3),
      sharpeBuyAndHold: round(sharpe, 3),
      sortinoBuyAndHold: round(sortino, 3),
    },
    epistemicNote:
      input.dataSourceStatus === 'user_supplied'
        ? 'Calculated strictly from user-supplied OHLCV bars. No live market prices were fetched or fabricated.'
        : 'Calculated from verified live market data snapshot.',
  };
}

function runStrategySimulation(
  bars: OhlcvBar[],
  strategyName: 'sma_crossover' | 'rsi_mean_reversion',
  params: {
    fastPeriod: number;
    slowPeriod: number;
    rsiPeriod: number;
    rsiBuy: number;
    rsiSell: number;
    initialCapitalUsd: number;
    positionSizePct: number;
    commissionBps: number;
    slippageBps: number;
    annualizationFactor: number;
  }
): {
  metrics: PerformanceMetrics;
  equityCurve: Array<{ timestamp: string; equity: number; drawdownPct: number }>;
  trades: BacktestTrade[];
} {
  const closes = bars.map((b) => b.close);
  const fastSma = computeSma(closes, params.fastPeriod);
  const slowSma = computeSma(closes, params.slowPeriod);
  const rsiArr = computeRsi(closes, params.rsiPeriod);

  const costMult = (params.commissionBps + params.slippageBps) / 10000;
  let cash = params.initialCapitalUsd;
  let qty = 0;
  let entryIdx = -1;
  let entryPrice = 0;
  let entryCost = 0;
  let totalCosts = 0;
  const trades: BacktestTrade[] = [];
  const equityValues: number[] = [];
  const equityCurve: Array<{ timestamp: string; equity: number; drawdownPct: number }> = [];
  let peakEquity = params.initialCapitalUsd;

  for (let i = 0; i < bars.length; i++) {
    const price = closes[i];
    let wantLong = false;
    let wantExit = false;

    if (strategyName === 'sma_crossover') {
      if (fastSma[i] !== null && slowSma[i] !== null) {
        if ((fastSma[i] as number) > (slowSma[i] as number)) wantLong = true;
        else wantExit = true;
      }
    } else {
      const rsi = rsiArr[i];
      if (rsi !== null) {
        if (rsi <= params.rsiBuy) wantLong = true;
        else if (rsi >= params.rsiSell) wantExit = true;
      }
    }

    if (qty === 0 && wantLong) {
      const execPrice = price * (1 + params.slippageBps / 10000);
      const deployCapital = cash * params.positionSizePct;
      const comm = deployCapital * (params.commissionBps / 10000);
      const netCapital = Math.max(0, deployCapital - comm);
      if (netCapital > 0 && execPrice > 0) {
        qty = netCapital / execPrice;
        cash -= deployCapital;
        entryIdx = i;
        entryPrice = execPrice;
        entryCost = comm + (deployCapital - netCapital / (1 + params.slippageBps / 10000));
        totalCosts += comm + deployCapital * (params.slippageBps / 10000);
      }
    } else if (qty > 0 && wantExit) {
      const execPrice = price * (1 - params.slippageBps / 10000);
      const grossProceeds = qty * execPrice;
      const comm = grossProceeds * (params.commissionBps / 10000);
      const netProceeds = grossProceeds - comm;
      cash += netProceeds;
      const grossPnl = qty * (price - entryPrice);
      const exitSlipCost = qty * price * (params.slippageBps / 10000);
      const tradeCosts = entryCost + comm + exitSlipCost;
      const netPnl = netProceeds - qty * entryPrice - entryCost * 0;
      totalCosts += comm + exitSlipCost;
      trades.push({
        entryIndex: entryIdx,
        exitIndex: i,
        entryTimestamp: bars[entryIdx].timestamp,
        exitTimestamp: bars[i].timestamp,
        entryPrice: round(entryPrice, 4),
        exitPrice: round(execPrice, 4),
        quantity: round(qty, 6),
        grossPnlUsd: round(grossPnl, 2),
        costsUsd: round(tradeCosts, 2),
        netPnlUsd: round(netPnl, 2),
        returnPct: round((netPnl / (qty * entryPrice)) * 100, 3),
      });
      qty = 0;
      entryIdx = -1;
    }

    const markEquity = cash + qty * price;
    if (markEquity > peakEquity) peakEquity = markEquity;
    const ddPct = peakEquity > 0 ? ((peakEquity - markEquity) / peakEquity) * 100 : 0;
    equityValues.push(markEquity);
    equityCurve.push({ timestamp: bars[i].timestamp, equity: round(markEquity, 2), drawdownPct: round(ddPct, 3) });
  }

  // Silence unused costMult lint cleanly while recording effective one-way cost assumptions
  void costMult;

  const finalEquity = equityValues[equityValues.length - 1] || params.initialCapitalUsd;
  const totalReturn = (finalEquity - params.initialCapitalUsd) / params.initialCapitalUsd;
  const years = Math.max(1 / params.annualizationFactor, bars.length / params.annualizationFactor);
  const annReturn = (1 + Math.max(-0.9999, totalReturn)) ** (1 / years) - 1;

  const eqRets = computeReturns(equityValues);
  const dailyVol = stdDev(eqRets);
  const annVol = dailyVol * Math.sqrt(params.annualizationFactor);
  const meanEqRet = mean(eqRets);
  const downside = eqRets.filter((r) => r < 0);
  const downsideDev = Math.sqrt(mean(downside.map((r) => r ** 2)));

  const sharpe = dailyVol > 0 ? (meanEqRet / dailyVol) * Math.sqrt(params.annualizationFactor) : 0;
  const sortino = downsideDev > 0 ? (meanEqRet / downsideDev) * Math.sqrt(params.annualizationFactor) : 0;
  const { maxDrawdownPct } = computeDrawdownStats(equityValues);
  const calmar = maxDrawdownPct > 0 ? (annReturn * 100) / maxDrawdownPct : 0;

  const sorted = [...eqRets].sort((a, b) => a - b);
  const varIdx = Math.max(0, Math.floor(sorted.length * 0.05) - 1);
  const var95 = sorted.length ? Math.abs(Math.min(0, sorted[varIdx])) : 0;
  const tail = sorted.slice(0, varIdx + 1);
  const cvar95 = tail.length ? Math.abs(Math.min(0, mean(tail))) : 0;

  const wins = trades.filter((t) => t.netPnlUsd > 0);
  const losses = trades.filter((t) => t.netPnlUsd <= 0);
  const grossWins = wins.reduce((acc, t) => acc + t.netPnlUsd, 0);
  const grossLosses = Math.abs(losses.reduce((acc, t) => acc + t.netPnlUsd, 0));

  return {
    metrics: {
      totalReturnPct: round(totalReturn * 100, 3),
      annualizedReturnPct: round(annReturn * 100, 3),
      annualizedVolatilityPct: round(annVol * 100, 3),
      sharpeRatio: round(sharpe, 3),
      sortinoRatio: round(sortino, 3),
      calmarRatio: round(calmar, 3),
      maxDrawdownPct,
      var95DailyPct: round(var95 * 100, 3),
      cvar95DailyPct: round(cvar95 * 100, 3),
      winRatePct: trades.length ? round((wins.length / trades.length) * 100, 2) : 0,
      profitFactor: grossLosses > 0 ? round(grossWins / grossLosses, 3) : grossWins > 0 ? 999 : 0,
      totalTrades: trades.length,
      totalCostsUsd: round(totalCosts, 2),
    },
    equityCurve,
    trades,
  };
}

export function runAndPersistBacktest(
  userId: string,
  input: {
    name: string;
    symbol: string;
    assetClass: QuantAssetClass;
    strategyName: 'sma_crossover' | 'rsi_mean_reversion';
    dataSourceStatus: QuantDataSourceStatus;
    bars: OhlcvBar[];
    fastPeriod?: number;
    slowPeriod?: number;
    rsiPeriod?: number;
    rsiBuy?: number;
    rsiSell?: number;
    initialCapitalUsd?: number;
    positionSizePct?: number;
    commissionBps?: number;
    slippageBps?: number;
  }
): BacktestResult {
  const bars = validateBars(input.bars);
  const annFactor = input.assetClass === 'crypto' ? 365 : 252;
  const params = {
    fastPeriod: Math.max(2, Math.min(100, Math.floor(input.fastPeriod ?? 10))),
    slowPeriod: Math.max(4, Math.min(250, Math.floor(input.slowPeriod ?? 30))),
    rsiPeriod: Math.max(2, Math.min(50, Math.floor(input.rsiPeriod ?? 14))),
    rsiBuy: Math.max(5, Math.min(49, Number(input.rsiBuy ?? 30))),
    rsiSell: Math.max(51, Math.min(95, Number(input.rsiSell ?? 70))),
    initialCapitalUsd: Math.max(100, Math.min(100_000_000, Number(input.initialCapitalUsd ?? 100000))),
    positionSizePct: Math.max(0.05, Math.min(1.0, Number(input.positionSizePct ?? 0.5))),
    commissionBps: Math.max(0, Math.min(200, Number(input.commissionBps ?? 10))),
    slippageBps: Math.max(0, Math.min(200, Number(input.slippageBps ?? 5))),
    annualizationFactor: annFactor,
  };

  if (input.strategyName === 'sma_crossover' && params.fastPeriod >= params.slowPeriod) {
    throw new Error('fastPeriod must be smaller than slowPeriod for SMA crossover.');
  }

  const sim = runStrategySimulation(bars, input.strategyName, params);

  // Rolling walk-forward validation (3 windows when enough bars exist)
  const wfWindows: BacktestResult['walkForward']['windows'] = [];
  if (bars.length >= 40) {
    const windowCount = 3;
    const step = Math.floor(bars.length / (windowCount + 1));
    for (let w = 0; w < windowCount; w++) {
      const trainStart = 0;
      const trainEnd = Math.min(bars.length - 10, (w + 1) * step);
      const testEnd = Math.min(bars.length, trainEnd + step);
      if (testEnd - trainEnd < 10) continue;
      const oosBars = bars.slice(trainEnd, testEnd);
      const oosSim = runStrategySimulation(oosBars, input.strategyName, params);
      wfWindows.push({
        windowIndex: w + 1,
        trainRange: `${bars[trainStart].timestamp} → ${bars[trainEnd - 1].timestamp}`,
        testRange: `${oosBars[0].timestamp} → ${oosBars[oosBars.length - 1].timestamp}`,
        testReturnPct: oosSim.metrics.totalReturnPct,
        testSharpe: oosSim.metrics.sharpeRatio,
        testMaxDrawdownPct: oosSim.metrics.maxDrawdownPct,
      });
    }
  }

  const avgOosRet = wfWindows.length ? round(mean(wfWindows.map((w) => w.testReturnPct)), 3) : 0;
  const avgOosSharpe = wfWindows.length ? round(mean(wfWindows.map((w) => w.testSharpe)), 3) : 0;
  const overfittingWarning =
    wfWindows.length > 0 && sim.metrics.sharpeRatio > 0.5 && avgOosSharpe < sim.metrics.sharpeRatio * 0.4;

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const cleanSymbol = input.symbol.toUpperCase().trim();
  const result: BacktestResult = {
    id,
    name: String(input.name || `${cleanSymbol} ${input.strategyName}`).slice(0, 140),
    assetClass: input.assetClass,
    symbol: cleanSymbol,
    strategyName: input.strategyName,
    params,
    dataSourceStatus: input.dataSourceStatus,
    verifiedDataSummary: {
      barCount: bars.length,
      startDate: bars[0].timestamp,
      endDate: bars[bars.length - 1].timestamp,
      startClose: round(bars[0].close, 4),
      endClose: round(bars[bars.length - 1].close, 4),
    },
    statisticalEstimates: sim.metrics,
    modelCaveats: [
      'Historical simulation includes configured commission and slippage assumptions.',
      'Past backtest performance does not guarantee future live trading returns.',
      input.dataSourceStatus === 'user_supplied'
        ? 'Input series is user-supplied; verify market timestamps and corporate-action adjustments externally.'
        : 'Input series sourced from verified live snapshot.',
      ...(overfittingWarning ? ['Walk-forward out-of-sample Sharpe dropped significantly below in-sample Sharpe (overfitting risk).'] : []),
    ],
    equityCurve: sim.equityCurve.slice(-400),
    trades: sim.trades.slice(-200),
    walkForward: {
      windows: wfWindows,
      avgOutOfSampleReturnPct: avgOosRet,
      avgOutOfSampleSharpe: avgOosSharpe,
      overfittingWarning,
    },
    createdAt: now,
  };

  withSqliteBusyRetry(() => {
    db.prepare(`
      INSERT INTO quant_backtests (
        id, user_id, name, asset_class, symbols_json, strategy_name, params_json,
        data_source_status, metrics_json, equity_curve_json, trades_json, walk_forward_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      userId,
      result.name,
      result.assetClass,
      JSON.stringify([cleanSymbol]),
      result.strategyName,
      JSON.stringify(result.params),
      result.dataSourceStatus,
      JSON.stringify(result.statisticalEstimates),
      JSON.stringify(result.equityCurve),
      JSON.stringify(result.trades),
      JSON.stringify(result.walkForward),
      now
    );
  });

  return result;
}

export function listBacktests(userId: string, limit = 30): Array<Record<string, unknown>> {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const rows = db
    .prepare(`SELECT * FROM quant_backtests WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`)
    .all(userId, safeLimit) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    assetClass: r.asset_class,
    symbols: JSON.parse(String(r.symbols_json || '[]')),
    strategyName: r.strategy_name,
    params: JSON.parse(String(r.params_json || '{}')),
    dataSourceStatus: r.data_source_status,
    metrics: JSON.parse(String(r.metrics_json || '{}')),
    walkForward: JSON.parse(String(r.walk_forward_json || '{}')),
    createdAt: r.created_at,
  }));
}

export function optimizePortfolio(input: {
  assets: Array<{ symbol: string; closes: number[] }>;
  method: 'equal_weight' | 'inverse_volatility' | 'min_variance';
  maxWeight?: number;
  annualizationFactor?: number;
}): {
  method: string;
  weights: Array<{ symbol: string; weight: number; annualizedVolPct: number }>;
  expectedPortfolioVolPct: number;
  diversificationNote: string;
} {
  if (!Array.isArray(input.assets) || input.assets.length < 2) {
    throw new Error('Portfolio optimization requires at least 2 assets with price series.');
  }
  const maxW = Math.min(1, Math.max(1 / input.assets.length, Number(input.maxWeight ?? 0.6)));
  const annFactor = input.annualizationFactor ?? 252;
  const minLen = Math.min(...input.assets.map((a) => a.closes.length));
  if (minLen < 10) {
    throw new Error('Each asset requires at least 10 closing prices.');
  }

  const returnMatrix = input.assets.map((a) => computeReturns(a.closes.slice(-minLen).map(Number)));
  const n = input.assets.length;
  const vols = returnMatrix.map((rets) => stdDev(rets) * Math.sqrt(annFactor));

  // Sample covariance matrix (annualized)
  const cov: number[][] = Array.from({ length: n }, () => new Array(n).fill(0));
  const means = returnMatrix.map((r) => mean(r));
  const t = returnMatrix[0].length;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      let s = 0;
      for (let k = 0; k < t; k++) {
        s += (returnMatrix[i][k] - means[i]) * (returnMatrix[j][k] - means[j]);
      }
      cov[i][j] = (s / Math.max(1, t - 1)) * annFactor;
    }
  }

  const projectWeights = (raw: number[]): number[] => {
    const clipped = raw.map((w) => Math.max(0, Math.min(maxW, Number.isFinite(w) ? w : 0)));
    const total = clipped.reduce((a, b) => a + b, 0);
    if (total <= 0) return new Array(n).fill(1 / n);
    let norm = clipped.map((w) => w / total);
    // Iteratively redistribute excess above maxW
    for (let iter = 0; iter < 10; iter++) {
      let excess = 0;
      let freeCount = 0;
      norm = norm.map((w) => {
        if (w > maxW) {
          excess += w - maxW;
          return maxW;
        }
        if (w < maxW - 1e-9) freeCount++;
        return w;
      });
      if (excess <= 1e-9 || freeCount === 0) break;
      norm = norm.map((w) => (w < maxW - 1e-9 ? w + excess / freeCount : w));
    }
    const finalSum = norm.reduce((a, b) => a + b, 0);
    return norm.map((w) => w / finalSum);
  };

  let weights: number[];
  if (input.method === 'equal_weight') {
    weights = new Array(n).fill(1 / n);
  } else if (input.method === 'inverse_volatility') {
    weights = projectWeights(vols.map((v) => (v > 0 ? 1 / v : 0)));
  } else {
    // Projected gradient descent for long-only constrained minimum variance
    weights = projectWeights(vols.map((v) => (v > 0 ? 1 / v : 1)));
    const lr = 0.25;
    for (let step = 0; step < 250; step++) {
      const grad = new Array(n).fill(0);
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
          grad[i] += 2 * cov[i][j] * weights[j];
        }
      }
      const next = weights.map((w, i) => w - lr * grad[i]);
      weights = projectWeights(next);
    }
  }

  let portVar = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      portVar += weights[i] * weights[j] * cov[i][j];
    }
  }

  return {
    method: input.method,
    weights: input.assets.map((a, i) => ({
      symbol: a.symbol.toUpperCase().trim(),
      weight: round(weights[i], 4),
      annualizedVolPct: round(vols[i] * 100, 2),
    })),
    expectedPortfolioVolPct: round(Math.sqrt(Math.max(0, portVar)) * 100, 2),
    diversificationNote: 'Weights derived strictly from historical covariance of supplied series; subject to regime shifts.',
  };
}
