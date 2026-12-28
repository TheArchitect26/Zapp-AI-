import { Router } from 'express';
import { db } from '../db.ts';
import { requireAdmin, requireAuth, type AuthenticatedRequest } from '../auth.ts';
import {
  analyzeMarketSeries,
  listBacktests,
  optimizePortfolio,
  runAndPersistBacktest,
  type OhlcvBar,
  type QuantAssetClass,
  type QuantDataSourceStatus,
} from '../services/quant-engine.ts';
import {
  ensureRiskAccount,
  evaluateAndSubmitPaperOrder,
  getRiskEngineState,
  listRiskAuditLog,
  listRiskOrders,
  listRiskPositions,
  reconcileBrokerSnapshot,
  runPythonRiskEngine,
  setRiskKillSwitch,
  updateRiskPolicy,
  type RiskAssetClass,
  type RiskOrderSide,
  type RiskOrderType,
} from '../services/risk-engine.ts';
import {
  getSecurityScanReportById,
  listSecurityScanReports,
  runDefensiveSecurityScan,
} from '../services/cybersecurity-engine.ts';
import {
  createTechnicalMemory,
  deleteTechnicalMemory,
  listTechnicalMemory,
  retrieveRelevantTechnicalMemory,
  type TechnicalMemoryCategory,
} from '../services/technical-memory.ts';
import {
  analyzeRecurringFailures,
  createImprovementProposal,
  decideImprovementProposal,
  getImprovementHistory,
  listImprovementProposals,
} from '../services/self-improvement.ts';
import { listQcEvaluations, recordQcEvaluation } from '../services/quality-control.ts';
import {
  captureRuntimeTelemetry,
  getRollbackPolicy,
  listHealingActions,
  listIncidents,
  listTelemetrySamples,
  recordIncident,
  runContinuousImprovementEvaluation,
  runSelfHealingCycle,
  updateIncidentStatus,
  updateRollbackPolicy,
  type IncidentSeverity,
  type IncidentSourceType,
  type IncidentStatus,
} from '../services/incident-monitor.ts';
import {
  createGithubPullRequestForRun,
  decideDevLoopRun,
  executeAutonomousDevLoop,
  getDevLoopRunById,
  listDevLoopRuns,
  probeDevCapabilities,
  retryDevLoopRun,
  type FilePatchOperation,
} from '../services/autonomous-dev-loop.ts';

function safeAssetClass(raw: unknown): QuantAssetClass {
  const v = String(raw || 'stock').toLowerCase();
  if (v === 'crypto' || v === 'etf' || v === 'other') return v;
  return 'stock';
}

function safeDataSource(raw: unknown): QuantDataSourceStatus {
  return String(raw || '').toLowerCase() === 'verified_live' ? 'verified_live' : 'user_supplied';
}

export function createAutonomyRouter(
  checkRateLimit: (key: string, maxRequests: number, windowMs: number) => boolean
): Router {
  const router = Router();

  // ==================== OVERVIEW ====================
  router.get('/autonomy/overview', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const isAdmin = user.role === 'admin';
    const riskState = getRiskEngineState();
    const account = ensureRiskAccount(user.id);
    const positions = listRiskPositions(user.id);

    let pythonHealth: Record<string, unknown> = { ok: false };
    try {
      pythonHealth = await runPythonRiskEngine<Record<string, unknown>>({ action: 'health' });
    } catch (err) {
      pythonHealth = { ok: false, error: err instanceof Error ? err.message : 'Unavailable' };
    }

    const backtestsCount = (
      db.prepare(`SELECT COUNT(*) as cnt FROM quant_backtests WHERE user_id = ?`).get(user.id) as { cnt: number }
    ).cnt;
    const reportsCount = isAdmin
      ? (db.prepare(`SELECT COUNT(*) as cnt FROM security_scan_reports`).get() as { cnt: number }).cnt
      : (db.prepare(`SELECT COUNT(*) as cnt FROM security_scan_reports WHERE user_id = ?`).get(user.id) as { cnt: number }).cnt;
    const memoryCount = (
      db.prepare(`SELECT COUNT(*) as cnt FROM technical_memory WHERE user_id = ? OR user_id IS NULL`).get(user.id) as { cnt: number }
    ).cnt;
    const proposalsCount = isAdmin
      ? (db.prepare(`SELECT COUNT(*) as cnt FROM improvement_proposals`).get() as { cnt: number }).cnt
      : (db.prepare(`SELECT COUNT(*) as cnt FROM improvement_proposals WHERE user_id = ?`).get(user.id) as { cnt: number }).cnt;
    const qcCount = isAdmin
      ? (db.prepare(`SELECT COUNT(*) as cnt FROM qc_evaluations`).get() as { cnt: number }).cnt
      : (db.prepare(`SELECT COUNT(*) as cnt FROM qc_evaluations WHERE user_id = ?`).get(user.id) as { cnt: number }).cnt;
    const agents = db
      .prepare(`SELECT id, slug, name, role, is_enabled FROM agent_definitions WHERE is_system = 1 ORDER BY name ASC`)
      .all() as Array<{ id: string; slug: string; name: string; role: string; is_enabled: number }>;

    res.json({
      executionMode: 'paper_only',
      pythonRiskEngine: pythonHealth,
      riskState,
      account,
      openPositions: positions.length,
      counts: {
        backtests: backtestsCount,
        securityReports: reportsCount,
        technicalMemory: memoryCount,
        improvementProposals: proposalsCount,
        qcEvaluations: qcCount,
        systemAgents: agents.length,
      },
      agents,
    });
  });

  // ==================== RISK ENGINE ====================
  router.get('/autonomy/risk/state', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    res.json({
      state: getRiskEngineState(),
      account: ensureRiskAccount(user.id),
      positions: listRiskPositions(user.id),
      executionMode: 'paper_only',
    });
  });

  router.patch('/autonomy/risk/limits', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const user = req.user!;
      const body = req.body || {};
      const state = updateRiskPolicy({
        updates: body.policy || body,
        actorUserId: user.id,
        actorEmail: user.email,
        actorRole: user.role,
        actorAgentId: body.actorAgentId ? String(body.actorAgentId) : null,
      });
      res.json({ state });
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : 'Unable to update risk policy.' });
    }
  });

  router.post('/autonomy/risk/kill-switch', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const user = req.user!;
      const body = req.body || {};
      const state = setRiskKillSwitch({
        active: Boolean(body.active),
        reason: String(body.reason || ''),
        actorUserId: user.id,
        actorEmail: user.email,
        actorRole: user.role,
        actorAgentId: body.actorAgentId ? String(body.actorAgentId) : null,
      });
      res.json({ state });
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : 'Unable to change kill switch state.' });
    }
  });

  router.post('/autonomy/risk/orders', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (!checkRateLimit(`risk-order:${user.id}`, 40, 60_000)) {
      res.status(429).json({ error: 'Rate limit exceeded for paper order evaluation.' });
      return;
    }
    try {
      const body = req.body || {};
      const side: RiskOrderSide = String(body.side || 'buy').toLowerCase() === 'sell' ? 'sell' : 'buy';
      const orderType: RiskOrderType = String(body.orderType || 'market').toLowerCase() === 'limit' ? 'limit' : 'market';
      const assetClass: RiskAssetClass = safeAssetClass(body.assetClass);
      const result = await evaluateAndSubmitPaperOrder(user.id, {
        idempotencyKey: String(body.idempotencyKey || '').trim(),
        symbol: String(body.symbol || '').trim(),
        assetClass,
        side,
        orderType,
        quantity: Number(body.quantity),
        limitPrice: body.limitPrice !== undefined && body.limitPrice !== null && body.limitPrice !== '' ? Number(body.limitPrice) : null,
        marketPrice: Number(body.marketPrice),
        marketDataTimestamp: String(body.marketDataTimestamp || new Date().toISOString()),
        avgDailyVolumeUsd: Number(body.avgDailyVolumeUsd ?? 0),
        estimatedSlippageBps: Number(body.estimatedSlippageBps ?? 0),
        elapsedMs: Number(body.elapsedMs ?? 0),
        availableFillRatio: body.availableFillRatio !== undefined ? Number(body.availableFillRatio) : 1,
        actorType: body.actorAgentId ? 'agent' : user.role === 'admin' ? 'admin' : 'user',
        actorId: body.actorAgentId ? String(body.actorAgentId) : user.id,
        overrideRiskLimits: Boolean(body.overrideRiskLimits),
        bypassKillSwitch: Boolean(body.bypassKillSwitch),
      });
      res.status(result.approved ? 200 : 422).json({
        result,
        account: ensureRiskAccount(user.id),
        positions: listRiskPositions(user.id),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Paper order evaluation failed.' });
    }
  });

  router.get('/autonomy/risk/orders', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    res.json({ orders: listRiskOrders(user.id, Number(req.query.limit || 50)) });
  });

  router.get('/autonomy/risk/positions', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    res.json({
      account: ensureRiskAccount(user.id),
      positions: listRiskPositions(user.id),
    });
  });

  router.post('/autonomy/risk/reconcile', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    try {
      const body = req.body || {};
      const result = await reconcileBrokerSnapshot(user.id, {
        brokerCashUsd: Number(body.brokerCashUsd),
        brokerPositions: Array.isArray(body.brokerPositions) ? body.brokerPositions : [],
        toleranceQty: body.toleranceQty !== undefined ? Number(body.toleranceQty) : undefined,
      });
      res.json({ reconciliation: result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Reconciliation failed.' });
    }
  });

  router.get('/autonomy/risk/audit', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    res.json({ audit: listRiskAuditLog(user.id, user.role === 'admin', Number(req.query.limit || 100)) });
  });

  // ==================== QUANTITATIVE ENGINE ====================
  router.post('/autonomy/quant/analyze', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const body = req.body || {};
      const analysis = analyzeMarketSeries({
        symbol: String(body.symbol || 'UNKNOWN'),
        assetClass: safeAssetClass(body.assetClass),
        dataSourceStatus: safeDataSource(body.dataSourceStatus),
        bars: (body.bars || []) as OhlcvBar[],
      });
      res.json({ analysis });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Quantitative analysis failed.' });
    }
  });

  router.post('/autonomy/quant/backtest', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (!checkRateLimit(`quant-bt:${user.id}`, 30, 60_000)) {
      res.status(429).json({ error: 'Rate limit exceeded for backtesting.' });
      return;
    }
    try {
      const body = req.body || {};
      const strategyName = body.strategyName === 'rsi_mean_reversion' ? 'rsi_mean_reversion' : 'sma_crossover';
      const backtest = runAndPersistBacktest(user.id, {
        name: String(body.name || ''),
        symbol: String(body.symbol || 'UNKNOWN'),
        assetClass: safeAssetClass(body.assetClass),
        strategyName,
        dataSourceStatus: safeDataSource(body.dataSourceStatus),
        bars: (body.bars || []) as OhlcvBar[],
        fastPeriod: body.fastPeriod !== undefined ? Number(body.fastPeriod) : undefined,
        slowPeriod: body.slowPeriod !== undefined ? Number(body.slowPeriod) : undefined,
        rsiPeriod: body.rsiPeriod !== undefined ? Number(body.rsiPeriod) : undefined,
        rsiBuy: body.rsiBuy !== undefined ? Number(body.rsiBuy) : undefined,
        rsiSell: body.rsiSell !== undefined ? Number(body.rsiSell) : undefined,
        initialCapitalUsd: body.initialCapitalUsd !== undefined ? Number(body.initialCapitalUsd) : undefined,
        positionSizePct: body.positionSizePct !== undefined ? Number(body.positionSizePct) : undefined,
        commissionBps: body.commissionBps !== undefined ? Number(body.commissionBps) : undefined,
        slippageBps: body.slippageBps !== undefined ? Number(body.slippageBps) : undefined,
      });
      res.json({ backtest });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Backtest failed.' });
    }
  });

  router.post('/autonomy/quant/optimize', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const body = req.body || {};
      const method =
        body.method === 'equal_weight' || body.method === 'inverse_volatility' ? body.method : 'min_variance';
      const optimization = optimizePortfolio({
        assets: Array.isArray(body.assets) ? body.assets : [],
        method,
        maxWeight: body.maxWeight !== undefined ? Number(body.maxWeight) : undefined,
        annualizationFactor: body.annualizationFactor !== undefined ? Number(body.annualizationFactor) : undefined,
      });
      res.json({ optimization });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Portfolio optimization failed.' });
    }
  });

  router.get('/autonomy/quant/backtests', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    res.json({ backtests: listBacktests(user.id, Number(req.query.limit || 30)) });
  });

  // ==================== CYBERSECURITY ENGINE ====================
  router.post('/autonomy/security/scan', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (!checkRateLimit(`sec-scan:${user.id}`, 10, 60_000)) {
      res.status(429).json({ error: 'Rate limit exceeded for security scans.' });
      return;
    }
    try {
      const body = req.body || {};
      const scanType =
        body.scanType === 'dependencies' || body.scanType === 'full_defensive' ? body.scanType : 'sast';
      const report = await runDefensiveSecurityScan(user.id, {
        scanType,
        targetScope: String(body.targetScope || 'server'),
      });
      res.json({ report });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Security scan failed.' });
    }
  });

  router.get('/autonomy/security/reports', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    res.json({ reports: listSecurityScanReports(user.id, user.role === 'admin', Number(req.query.limit || 30)) });
  });

  router.get('/autonomy/security/reports/:id', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const report = getSecurityScanReportById(String(req.params.id), user.id, user.role === 'admin');
    if (!report) {
      res.status(404).json({ error: 'Security scan report not found.' });
      return;
    }
    res.json({ report });
  });

  // ==================== TECHNICAL MEMORY ====================
  router.get('/autonomy/memory', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const category = req.query.category ? (String(req.query.category) as TechnicalMemoryCategory) : undefined;
    res.json({ items: listTechnicalMemory(user.id, { category, limit: Number(req.query.limit || 50) }) });
  });

  router.post('/autonomy/memory', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    try {
      const body = req.body || {};
      const scopeUserId = body.shared === true && user.role === 'admin' ? null : user.id;
      const item = createTechnicalMemory(scopeUserId, {
        category: body.category as TechnicalMemoryCategory,
        title: String(body.title || ''),
        content: String(body.content || ''),
        tags: Array.isArray(body.tags) ? body.tags : [],
        sourceRef: body.sourceRef ? String(body.sourceRef) : '',
        confidence: body.confidence !== undefined ? Number(body.confidence) : 0.8,
      });
      res.status(201).json({ item });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to save technical memory.' });
    }
  });

  router.post('/autonomy/memory/retrieve', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const body = req.body || {};
    const items = retrieveRelevantTechnicalMemory(user.id, String(body.query || ''), {
      categories: Array.isArray(body.categories) ? body.categories : undefined,
      limit: body.limit !== undefined ? Number(body.limit) : 8,
    });
    res.json({ items });
  });

  router.delete('/autonomy/memory/:id', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const ok = deleteTechnicalMemory(String(req.params.id), user.id, user.role === 'admin');
    if (!ok) {
      res.status(404).json({ error: 'Technical memory item not found or access denied.' });
      return;
    }
    res.json({ deleted: true });
  });

  // ==================== SELF-IMPROVEMENT ENGINE ====================
  router.get('/autonomy/improvements', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    res.json({ proposals: listImprovementProposals(user.id, user.role === 'admin') });
  });

  router.post('/autonomy/improvements/analyze', requireAuth, requireAdmin, (_req: AuthenticatedRequest, res) => {
    res.json({ analysis: analyzeRecurringFailures() });
  });

  router.post('/autonomy/improvements', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    try {
      const body = req.body || {};
      const proposal = createImprovementProposal(user.id, {
        category: String(body.category || 'reliability'),
        title: String(body.title || ''),
        rootCause: String(body.rootCause || ''),
        evidence: Array.isArray(body.evidence) ? body.evidence : [],
        proposedDiff: body.proposedDiff ? String(body.proposedDiff) : '',
        branchName: body.branchName ? String(body.branchName) : undefined,
        benchmarkBefore: body.benchmarkBefore || {},
        benchmarkAfter: body.benchmarkAfter || {},
        testResults: body.testResults,
        versionTag: body.versionTag ? String(body.versionTag) : undefined,
        parentVersionTag: body.parentVersionTag ? String(body.parentVersionTag) : undefined,
      });
      res.status(201).json({ proposal });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create proposal.' });
    }
  });

  router.post('/autonomy/improvements/:id/decision', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    try {
      const body = req.body || {};
      const decision =
        body.decision === 'approve' || body.decision === 'reject' || body.decision === 'rollback'
          ? body.decision
          : 'reject';
      const proposal = decideImprovementProposal({
        id: String(req.params.id),
        decision,
        actorUserId: user.id,
        actorEmail: user.email,
        actorRole: user.role,
        actorAgentId: body.actorAgentId ? String(body.actorAgentId) : null,
      });
      res.json({ proposal });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Proposal decision failed.' });
    }
  });

  router.get('/autonomy/improvements/history', requireAuth, requireAdmin, (_req: AuthenticatedRequest, res) => {
    res.json({ history: getImprovementHistory() });
  });

  // ==================== QUALITY CONTROL ====================
  router.get('/autonomy/qc', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    res.json({ evaluations: listQcEvaluations(user.id, user.role === 'admin') });
  });

  router.post('/autonomy/qc/evaluate', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    try {
      const body = req.body || {};
      const evaluation = recordQcEvaluation(user.id, {
        targetType: String(body.targetType || 'module'),
        targetId: String(body.targetId || ''),
        scores: body.scores || {},
        testsExecuted: Number(body.testsExecuted ?? 0),
        testsPassed: Number(body.testsPassed ?? 0),
        testsFailed: Number(body.testsFailed ?? 0),
        findings: Array.isArray(body.findings) ? body.findings : [],
        reviewerAgent: body.reviewerAgent ? String(body.reviewerAgent) : 'independent-qc',
      });
      res.status(201).json({ evaluation });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Quality evaluation failed.' });
    }
  });

  // ==================== INCIDENTS, TELEMETRY & SELF-HEALING ====================
  router.get('/autonomy/incidents', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const status = req.query.status ? String(req.query.status) : 'all';
    res.json({ incidents: listIncidents({ status, limit: Number(req.query.limit || 60) }) });
  });

  router.post('/autonomy/incidents', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const body = req.body || {};
      const incident = recordIncident({
        sourceType: (body.sourceType || 'backend_exception') as IncidentSourceType,
        severity: (body.severity || 'medium') as IncidentSeverity,
        component: String(body.component || 'manual'),
        errorMessage: String(body.errorMessage || ''),
        stackTrace: body.stackTrace ? String(body.stackTrace) : '',
        metadata: body.metadata && typeof body.metadata === 'object' ? body.metadata : {},
      });
      res.status(201).json({ incident });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to record incident.' });
    }
  });

  // Safe rate-limited frontend ErrorBoundary / window error intake
  router.post('/autonomy/incidents/client-error', (req, res) => {
    const ipKey = `client-err:${req.ip || 'unknown'}`;
    if (!checkRateLimit(ipKey, 15, 60_000)) {
      res.status(429).json({ error: 'Too many error reports.' });
      return;
    }
    try {
      const body = req.body || {};
      const message = String(body.message || '').trim().slice(0, 600);
      if (!message) {
        res.status(400).json({ error: 'Error message is required.' });
        return;
      }
      const incident = recordIncident({
        sourceType: 'frontend_error',
        severity: 'medium',
        component: String(body.component || 'react-error-boundary').slice(0, 120),
        errorMessage: message,
        stackTrace: String(body.stack || '').slice(0, 3000),
        metadata: { route: String(body.route || '').slice(0, 180) },
      });
      res.status(201).json({ incidentId: incident.id, status: incident.resolutionStatus });
    } catch {
      res.status(400).json({ error: 'Unable to record client error.' });
    }
  });

  router.post('/autonomy/incidents/:id/resolve', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const allowed: IncidentStatus[] = ['open', 'investigating', 'self_healed', 'pr_ready', 'resolved', 'dismissed'];
    const rawStatus = String(req.body?.status || 'resolved') as IncidentStatus;
    const status: IncidentStatus = allowed.includes(rawStatus) ? rawStatus : 'resolved';
    const updated = updateIncidentStatus(String(req.params.id), status);
    if (!updated) {
      res.status(404).json({ error: 'Incident not found.' });
      return;
    }
    res.json({ incident: updated });
  });

  router.get('/autonomy/telemetry', requireAuth, requireAdmin, (_req: AuthenticatedRequest, res) => {
    res.json({ samples: listTelemetrySamples(30) });
  });

  router.post('/autonomy/telemetry/sample', requireAuth, requireAdmin, async (_req: AuthenticatedRequest, res) => {
    try {
      const sample = await captureRuntimeTelemetry();
      res.json({ sample });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Telemetry capture failed.' });
    }
  });

  router.post('/autonomy/self-heal/run', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
    if (!checkRateLimit(`self-heal:${req.user!.id}`, 10, 60_000)) {
      res.status(429).json({ error: 'Rate limit exceeded for self-healing cycles.' });
      return;
    }
    try {
      const result = await runSelfHealingCycle();
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Self-healing cycle failed.' });
    }
  });

  router.get('/autonomy/self-heal/actions', requireAuth, requireAdmin, (_req: AuthenticatedRequest, res) => {
    res.json({ actions: listHealingActions(50) });
  });

  router.post('/autonomy/evaluate/continuous', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      const report = await runContinuousImprovementEvaluation(req.user!.id);
      res.json({ report });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Continuous evaluation failed.' });
    }
  });

  router.get('/autonomy/rollback-policy', requireAuth, requireAdmin, (_req: AuthenticatedRequest, res) => {
    res.json({ policy: getRollbackPolicy() });
  });

  router.patch('/autonomy/rollback-policy', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const body = req.body || {};
      const policy = updateRollbackPolicy({
        autoRollbackEnabled: body.autoRollbackEnabled,
        maxErrorRatePct: body.maxErrorRatePct,
        maxAvgLatencyMs: body.maxAvgLatencyMs,
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        actorAgentId: body.actorAgentId ? String(body.actorAgentId) : null,
      });
      res.json({ policy });
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : 'Policy update failed.' });
    }
  });

  // ==================== AUTONOMOUS SELF-CODING & QA DEV LOOP ====================
  router.get('/autonomy/dev/capabilities', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
    const capabilities = await probeDevCapabilities(req.user!.id);
    res.json({ capabilities });
  });

  router.get('/autonomy/dev/runs', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    res.json({ runs: listDevLoopRuns(user.id, user.role === 'admin') });
  });

  router.get('/autonomy/dev/runs/:id', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const run = getDevLoopRunById(String(req.params.id), user.id, user.role === 'admin');
    if (!run) {
      res.status(404).json({ error: 'Dev-loop run not found.' });
      return;
    }
    res.json({ run });
  });

  router.post('/autonomy/dev/runs', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (!checkRateLimit(`dev-loop:${user.id}`, 6, 60_000)) {
      res.status(429).json({ error: 'Rate limit exceeded for isolated self-coding runs.' });
      return;
    }
    try {
      const body = req.body || {};
      const run = await executeAutonomousDevLoop(user.id, {
        incidentId: body.incidentId ? String(body.incidentId) : null,
        title: String(body.title || ''),
        implementationPlan: String(body.implementationPlan || ''),
        patches: (body.patches || []) as FilePatchOperation[],
        testFiles: Array.isArray(body.testFiles) ? body.testFiles : [],
        maxRetries: body.maxRetries !== undefined ? Number(body.maxRetries) : 2,
      });
      res.status(run.status === 'pr_ready' ? 201 : 422).json({ run });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Self-coding run failed.' });
    }
  });

  router.post('/autonomy/dev/runs/:id/retry', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    try {
      const body = req.body || {};
      const run = await retryDevLoopRun(
        String(req.params.id),
        user.id,
        (body.patches || []) as FilePatchOperation[],
        Array.isArray(body.testFiles) ? body.testFiles : []
      );
      res.status(run.status === 'pr_ready' ? 200 : 422).json({ run });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Retry failed.' });
    }
  });

  router.post('/autonomy/dev/runs/:id/pr', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    try {
      const body = req.body || {};
      const result = await createGithubPullRequestForRun(String(req.params.id), user.id, true, {
        owner: String(body.owner || ''),
        repo: String(body.repo || ''),
        baseBranch: body.baseBranch ? String(body.baseBranch) : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Pull request creation failed.' });
    }
  });

  router.post('/autonomy/dev/runs/:id/decision', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    try {
      const body = req.body || {};
      const decision =
        body.decision === 'approve' || body.decision === 'reject' || body.decision === 'rollback'
          ? body.decision
          : 'reject';
      const run = await decideDevLoopRun({
        runId: String(req.params.id),
        decision,
        actorUserId: user.id,
        actorEmail: user.email,
        actorRole: user.role,
        actorAgentId: body.actorAgentId ? String(body.actorAgentId) : null,
      });
      res.json({ run });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Decision failed.' });
    }
  });

  return router;
}
