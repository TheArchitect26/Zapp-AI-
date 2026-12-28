import { Router } from 'express';
import { requireAdmin, requireAuth, type AuthenticatedRequest } from '../auth.ts';
import { redactSecretsInText } from '../tools/security.ts';
import { decideDevLoopRun } from '../services/autonomous-dev-loop.ts';
import { decideImprovementProposal } from '../services/self-improvement.ts';
import { decideZciExperiment } from '../collective/evolution.ts';
import { classifyAdaptiveIntent, listAdaptiveDecisions } from '../intelligence/adaptive-router.ts';
import { listAlgorithmAudits, runAlgorithmAudit } from '../intelligence/auditor.ts';
import {
  challengeProposalWithModels,
  computeCalibrationStats,
  recordCalibrationOutcome,
} from '../intelligence/calibration.ts';
import {
  buildOwnerCommandOverview,
  handleOwnerChatMessage,
  listOwnerMessages,
  listOwnerUpgradeReports,
} from '../intelligence/owner-assistant.ts';
import {
  runTargetedTechnicalResearch,
  searchResearchIndex,
  upsertResearchEntry,
} from '../intelligence/research-index.ts';
import {
  decideReproducibleExperiment,
  getContradictions,
  getFreshnessReport,
  getKnowledgeNetworkOverview,
  getLicensingRegistryReport,
  listEvidence,
  listKnowledgeConnectors,
  listKnowledgeDocuments,
  listReproducibleExperiments,
  probeScientificTools,
  recordEvidence,
  refreshAllDocumentFreshness,
  retrieveTechnicalKnowledge,
  revisitEvidence,
  runMathematicalVerification,
  runReproducibleExperiment,
  runScheduledKnowledgeSync,
  syncKnowledgeConnector,
} from '../knowledge/index.ts';
import {
  getDeploymentStatusPayload,
  recordDeploymentEvent,
  runDeepHealthCheck,
} from '../services/deployment.ts';
import type { CalibrationEvidenceType, IntelligenceMode } from '../../shared/intelligence.ts';
import type {
  KnowledgeConnectorId,
  KnowledgeDomain,
  KnowledgeEvidenceClass,
  ScientificToolId,
} from '../../shared/knowledge.ts';

const VALID_EVIDENCE = new Set<CalibrationEvidenceType>([
  'verified_test',
  'verified_fact',
  'independent_judge',
  'benchmark',
  'user_feedback',
]);

function httpStatus(err: unknown, fallback = 400): number {
  const s = (err as { statusCode?: number } | null)?.statusCode;
  return typeof s === 'number' && s >= 400 && s < 600 ? s : fallback;
}

export function createOwnerRouter(
  checkRateLimit: (key: string, maxRequests: number, windowMs: number) => boolean
): Router {
  const router = Router();

  // Adaptive intent classification endpoint (available to authenticated users; RBAC strictly gates owner_mode)
  router.post('/intelligence/classify', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const body = (req.body || {}) as {
      message?: string;
      conversationId?: string | null;
      hasAttachments?: boolean;
      webResearchRequested?: boolean;
      historyLength?: number;
    };
    const message = String(body.message || '').trim();
    if (!message || message.length > 8000) {
      res.status(400).json({ error: 'Message must be between 1 and 8,000 characters.' });
      return;
    }
    const decision = classifyAdaptiveIntent({
      message,
      userRole: user.role,
      userId: user.id,
      conversationId: body.conversationId || null,
      hasAttachments: Boolean(body.hasAttachments),
      webResearchRequested: Boolean(body.webResearchRequested),
      historyLength: typeof body.historyLength === 'number' ? body.historyLength : 0,
      persist: true,
    });
    res.json({ decision });
  });

  // ==================== STRICT OWNER-ONLY (ADMIN RBAC) ROUTES ====================

  router.get('/owner/overview', requireAuth, requireAdmin, (_req: AuthenticatedRequest, res) => {
    res.json(buildOwnerCommandOverview());
  });

  router.get('/owner/messages', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const limit = Number(req.query.limit || 40);
    res.json({ messages: listOwnerMessages(user.id, limit) });
  });

  router.post('/owner/chat', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (!checkRateLimit(`owner-chat:${user.id}`, 30, 60_000)) {
      res.status(429).json({ error: 'Too many MCY assistant requests. Please pause briefly.' });
      return;
    }
    const body = (req.body || {}) as { message?: string };
    const message = String(body.message || '').trim();
    if (!message || message.length > 8000) {
      res.status(400).json({ error: 'Message must be between 1 and 8,000 characters.' });
      return;
    }
    try {
      const result = await handleOwnerChatMessage({
        ownerUserId: user.id,
        message,
      });
      res.json(result);
    } catch (err) {
      res.status(httpStatus(err, 500)).json({
        error: redactSecretsInText(err instanceof Error ? err.message : 'MCY chat failed.'),
      });
    }
  });

  router.get('/owner/audits', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const limit = Number(req.query.limit || 20);
    res.json({ audits: listAlgorithmAudits(limit) });
  });

  router.post('/owner/audits/run', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (!checkRateLimit(`owner-audit:${user.id}`, 6, 60_000)) {
      res.status(429).json({ error: 'Audit rate limit reached. Wait a minute before running another full scan.' });
      return;
    }
    try {
      const report = await runAlgorithmAudit({
        triggerType: 'owner_manual',
        triggeredBy: user.id,
        includeSecurityScan: true,
      });
      res.json({ audit: report });
    } catch (err) {
      res.status(httpStatus(err, 500)).json({
        error: redactSecretsInText(err instanceof Error ? err.message : 'Audit execution failed.'),
      });
    }
  });

  router.get('/owner/decisions', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const mode = req.query.mode ? (String(req.query.mode) as IntelligenceMode) : undefined;
    const limit = Number(req.query.limit || 50);
    res.json({ decisions: listAdaptiveDecisions({ mode, limit }) });
  });

  router.get('/owner/calibration', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const providerId = req.query.providerId ? String(req.query.providerId) : undefined;
    const taskType = req.query.taskType ? String(req.query.taskType) : undefined;
    res.json({ stats: computeCalibrationStats({ providerId, taskType }) });
  });

  router.post('/owner/calibration/outcome', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const body = (req.body || {}) as {
      providerId?: string;
      taskType?: string;
      evidenceType?: string;
      predictedProbability?: number;
      actualOutcome?: number;
      sourceRef?: string;
      notes?: string;
    };
    const ev = String(body.evidenceType || '') as CalibrationEvidenceType;
    if (!VALID_EVIDENCE.has(ev)) {
      res.status(400).json({ error: 'Invalid evidenceType.' });
      return;
    }
    if (body.actualOutcome !== 0 && body.actualOutcome !== 1) {
      res.status(400).json({ error: 'actualOutcome must be 0 or 1.' });
      return;
    }
    try {
      const recorded = recordCalibrationOutcome({
        providerId: String(body.providerId || ''),
        taskType: String(body.taskType || 'general'),
        evidenceType: ev,
        predictedProbability: Number(body.predictedProbability),
        actualOutcome: body.actualOutcome,
        sourceRef: body.sourceRef,
        notes: body.notes,
        recordedBy: user.email || user.id,
      });
      res.status(201).json({ recorded });
    } catch (err) {
      res.status(httpStatus(err, 400)).json({
        error: redactSecretsInText(err instanceof Error ? err.message : 'Failed to record outcome.'),
      });
    }
  });

  router.post('/owner/proposals/challenge', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const body = (req.body || {}) as {
      title?: string;
      weakness?: string;
      proposedSolution?: string;
      affectedFiles?: string[];
      researchContext?: string;
    };
    if (!body.title?.trim() || !body.weakness?.trim() || !body.proposedSolution?.trim()) {
      res.status(400).json({ error: 'title, weakness, and proposedSolution are required.' });
      return;
    }
    try {
      const result = await challengeProposalWithModels({
        userId: user.id,
        title: body.title.trim(),
        weakness: body.weakness.trim(),
        proposedSolution: body.proposedSolution.trim(),
        affectedFiles: Array.isArray(body.affectedFiles) ? body.affectedFiles.slice(0, 20) : undefined,
        researchContext: body.researchContext,
      });
      res.json(result);
    } catch (err) {
      res.status(httpStatus(err, 500)).json({
        error: redactSecretsInText(err instanceof Error ? err.message : 'Multi-API challenge failed.'),
      });
    }
  });

  router.get('/owner/research', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const query = req.query.q ? String(req.query.q) : undefined;
    const category = req.query.category ? String(req.query.category) : undefined;
    const limit = Number(req.query.limit || 30);
    res.json({ entries: searchResearchIndex({ query, category, limit }) });
  });

  router.post('/owner/research/search', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
    const body = (req.body || {}) as { topic?: string; category?: string };
    if (!body.topic?.trim()) {
      res.status(400).json({ error: 'topic is required.' });
      return;
    }
    try {
      const result = await runTargetedTechnicalResearch({
        topic: body.topic.trim(),
        category: body.category,
      });
      res.json(result);
    } catch (err) {
      res.status(httpStatus(err, 500)).json({
        error: redactSecretsInText(err instanceof Error ? err.message : 'Technical research failed.'),
      });
    }
  });

  router.post('/owner/research/entry', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const body = (req.body || {}) as {
      topic?: string;
      category?: string;
      title?: string;
      sourceUrl?: string;
      publishedAt?: string;
      versionTag?: string;
      summary?: string;
    };
    try {
      const entry = upsertResearchEntry({
        topic: String(body.topic || ''),
        category: body.category,
        title: String(body.title || ''),
        sourceUrl: String(body.sourceUrl || ''),
        publishedAt: body.publishedAt,
        versionTag: body.versionTag,
        summary: String(body.summary || ''),
        verifiedBy: 'owner_curated',
      });
      res.status(201).json({ entry });
    } catch (err) {
      res.status(httpStatus(err, 400)).json({
        error: redactSecretsInText(err instanceof Error ? err.message : 'Could not save research entry.'),
      });
    }
  });

  router.get('/owner/upgrades', requireAuth, requireAdmin, (_req: AuthenticatedRequest, res) => {
    res.json({ upgrades: listOwnerUpgradeReports() });
  });

  router.post(
    '/owner/upgrades/:source/:id/decision',
    requireAuth,
    requireAdmin,
    async (req: AuthenticatedRequest, res) => {
      const user = req.user!;
      const source = String(req.params.source);
      const id = String(req.params.id);
      const body = (req.body || {}) as { decision?: string; actorAgentId?: string };
      const actorAgentId =
        body.actorAgentId || (req.headers['x-zapp-agent-id'] ? String(req.headers['x-zapp-agent-id']) : null);

      if (actorAgentId) {
        res.status(403).json({ error: 'Autonomous agents cannot approve, reject, or roll back upgrades.' });
        return;
      }

      const decision = String(body.decision || '').trim();
      if (!['approved', 'rejected', 'rolled_back'].includes(decision)) {
        res.status(400).json({ error: 'Decision must be approved, rejected, or rolled_back.' });
        return;
      }

      const verb: 'approve' | 'reject' | 'rollback' =
        decision === 'approved' ? 'approve' : decision === 'rejected' ? 'reject' : 'rollback';

      try {
        if (source === 'zci_experiment') {
          if (decision === 'rolled_back') {
            res.status(400).json({ error: 'Rollback applies to dev_loop or improvement_proposal upgrades.' });
            return;
          }
          const result = decideZciExperiment({
            id,
            decision: decision as 'approved' | 'rejected',
            actorUserId: user.id,
            actorEmail: user.email,
            actorRole: user.role,
            actorAgentId: null,
          });
          res.json({ ok: true, source, result });
          return;
        }
        if (source === 'improvement_proposal') {
          const result = decideImprovementProposal({
            id,
            decision: verb,
            actorUserId: user.id,
            actorEmail: user.email,
            actorRole: user.role,
            actorAgentId: null,
          });
          res.json({ ok: true, source, result });
          return;
        }
        if (source === 'dev_loop') {
          const result = await decideDevLoopRun({
            runId: id,
            decision: verb,
            actorUserId: user.id,
            actorEmail: user.email,
            actorRole: user.role,
            actorAgentId: null,
          });
          res.json({ ok: true, source, result });
          return;
        }
        res.status(400).json({ error: 'Unknown upgrade source.' });
      } catch (err) {
        res.status(httpStatus(err, 400)).json({
          error: redactSecretsInText(err instanceof Error ? err.message : 'Upgrade decision failed.'),
        });
      }
    }
  );

  // ==================== ZAPP TECHNICAL KNOWLEDGE & INTELLIGENCE NETWORK (ADMIN ONLY) ====================

  router.get('/owner/knowledge/overview', requireAuth, requireAdmin, async (_req: AuthenticatedRequest, res) => {
    try {
      res.json(await getKnowledgeNetworkOverview());
    } catch (err) {
      res.status(httpStatus(err, 500)).json({
        error: redactSecretsInText(err instanceof Error ? err.message : 'Failed to load knowledge overview.'),
      });
    }
  });

  router.get('/owner/knowledge/connectors', requireAuth, requireAdmin, (_req: AuthenticatedRequest, res) => {
    res.json({ connectors: listKnowledgeConnectors() });
  });

  router.post('/owner/knowledge/connectors/:id/sync', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (!checkRateLimit(`zkn-sync:${user.id}`, 12, 60_000)) {
      res.status(429).json({ error: 'Connector sync rate limit reached.' });
      return;
    }
    const body = (req.body || {}) as { query?: string; limit?: number };
    try {
      const result = await syncKnowledgeConnector({
        connectorId: String(req.params.id) as KnowledgeConnectorId,
        query: body.query,
        limit: body.limit,
      });
      res.json({ result });
    } catch (err) {
      res.status(httpStatus(err, 400)).json({
        error: redactSecretsInText(err instanceof Error ? err.message : 'Connector sync failed.'),
      });
    }
  });

  router.post('/owner/knowledge/sync', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (!checkRateLimit(`zkn-sync-all:${user.id}`, 4, 60_000)) {
      res.status(429).json({ error: 'Full sync rate limit reached. Please pause briefly.' });
      return;
    }
    const body = (req.body || {}) as { force?: boolean; connectorIds?: KnowledgeConnectorId[]; limitPerConnector?: number };
    try {
      const out = await runScheduledKnowledgeSync({
        force: Boolean(body.force),
        connectorIds: Array.isArray(body.connectorIds) ? body.connectorIds : undefined,
        limitPerConnector: body.limitPerConnector,
      });
      res.json(out);
    } catch (err) {
      res.status(httpStatus(err, 500)).json({
        error: redactSecretsInText(err instanceof Error ? err.message : 'Scheduled sync failed.'),
      });
    }
  });

  router.get('/owner/knowledge/documents', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const domain = req.query.domain ? (String(req.query.domain) as KnowledgeDomain) : undefined;
    const connectorId = req.query.connectorId ? (String(req.query.connectorId) as KnowledgeConnectorId) : undefined;
    const limit = Number(req.query.limit || 50);
    res.json({ documents: listKnowledgeDocuments({ domain, connectorId, limit }) });
  });

  router.post('/owner/knowledge/retrieve', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const body = (req.body || {}) as { query?: string; domains?: KnowledgeDomain[]; limit?: number; bypassCache?: boolean };
    if (!body.query?.trim()) {
      res.status(400).json({ error: 'query is required.' });
      return;
    }
    const result = retrieveTechnicalKnowledge({
      query: body.query.trim(),
      domains: Array.isArray(body.domains) ? body.domains : undefined,
      limit: body.limit,
      bypassCache: Boolean(body.bypassCache),
    });
    res.json(result);
  });

  router.get('/owner/knowledge/freshness', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const limit = Number(req.query.limit || 30);
    res.json(getFreshnessReport(limit));
  });

  router.post('/owner/knowledge/freshness/refresh', requireAuth, requireAdmin, (_req: AuthenticatedRequest, res) => {
    res.json({ refreshed: refreshAllDocumentFreshness() });
  });

  router.get('/owner/knowledge/licenses', requireAuth, requireAdmin, (_req: AuthenticatedRequest, res) => {
    res.json(getLicensingRegistryReport());
  });

  router.get('/owner/knowledge/evidence', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const domain = req.query.domain ? (String(req.query.domain) as KnowledgeDomain) : undefined;
    const evidenceClass = req.query.evidenceClass ? (String(req.query.evidenceClass) as KnowledgeEvidenceClass) : undefined;
    const topicKey = req.query.topicKey ? String(req.query.topicKey) : undefined;
    res.json({
      records: listEvidence({ domain, evidenceClass, topicKey, limit: Number(req.query.limit || 60) }),
      contradictions: getContradictions(20),
    });
  });

  router.post('/owner/knowledge/evidence', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const body = (req.body || {}) as {
      topicKey?: string;
      domain?: KnowledgeDomain;
      evidenceClass?: KnowledgeEvidenceClass;
      claimSummary?: string;
      detail?: string;
      sourceType?: string;
      sourceUrl?: string;
      confidence?: number;
      confidenceBasis?: 'empirical_test' | 'primary_source' | 'multi_source_verified' | 'heuristic' | 'unverified';
      isUserCorrection?: boolean;
      isAiConsensusOnly?: boolean;
    };
    try {
      const saved = recordEvidence({
        topicKey: String(body.topicKey || ''),
        domain: (body.domain || 'software_engineering') as KnowledgeDomain,
        evidenceClass: (body.evidenceClass || 'raw_info') as KnowledgeEvidenceClass,
        claimSummary: String(body.claimSummary || ''),
        detail: body.detail,
        sourceType: body.sourceType as Parameters<typeof recordEvidence>[0]['sourceType'],
        sourceUrl: body.sourceUrl,
        confidence: body.confidence,
        confidenceBasis: body.confidenceBasis,
        submittedBy: user.email || user.id,
        isUserCorrection: Boolean(body.isUserCorrection),
        isAiConsensusOnly: Boolean(body.isAiConsensusOnly),
      });
      res.status(201).json(saved);
    } catch (err) {
      res.status(httpStatus(err, 400)).json({
        error: redactSecretsInText(err instanceof Error ? err.message : 'Failed to record evidence.'),
      });
    }
  });

  router.post('/owner/knowledge/evidence/:id/revisit', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const body = (req.body || {}) as {
      newClass?: KnowledgeEvidenceClass;
      revisitNote?: string;
      sourceUrl?: string;
      confidenceBasis?: 'empirical_test' | 'primary_source' | 'multi_source_verified' | 'heuristic' | 'unverified';
      isAiConsensusOnly?: boolean;
    };
    try {
      const updated = revisitEvidence({
        id: String(req.params.id),
        newClass: (body.newClass || 'raw_info') as KnowledgeEvidenceClass,
        revisitNote: String(body.revisitNote || ''),
        sourceUrl: body.sourceUrl,
        confidenceBasis: body.confidenceBasis,
        isAiConsensusOnly: Boolean(body.isAiConsensusOnly),
      });
      res.json({ record: updated });
    } catch (err) {
      res.status(httpStatus(err, 400)).json({
        error: redactSecretsInText(err instanceof Error ? err.message : 'Failed to revisit evidence.'),
      });
    }
  });

  router.get('/owner/knowledge/compute/capabilities', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
    const force = req.query.refresh === '1';
    res.json(await probeScientificTools(force));
  });

  router.post('/owner/knowledge/compute/verify', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
    const body = (req.body || {}) as {
      operation?: 'descriptive_stats' | 'linear_regression' | 'quadratic' | 'ml_heldout_check' | 'brier_score' | 'python_sandbox';
      toolRequested?: ScientificToolId;
      payload?: Record<string, unknown>;
    };
    if (!body.operation) {
      res.status(400).json({ error: 'operation is required.' });
      return;
    }
    const result = await runMathematicalVerification({
      operation: body.operation,
      toolRequested: body.toolRequested,
      payload: body.payload || {},
    });
    res.json({ verification: result });
  });

  router.get('/owner/knowledge/experiments', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    res.json({ experiments: listReproducibleExperiments(Number(req.query.limit || 40)) });
  });

  router.post('/owner/knowledge/experiments', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const body = (req.body || {}) as Omit<Parameters<typeof runReproducibleExperiment>[0], 'actorUserId'>;
    try {
      const experiment = await runReproducibleExperiment({
        ...body,
        actorUserId: user.id,
      });
      res.status(201).json({ experiment });
    } catch (err) {
      res.status(httpStatus(err, 400)).json({
        error: redactSecretsInText(err instanceof Error ? err.message : 'Experiment failed.'),
      });
    }
  });

  router.post('/owner/knowledge/experiments/:id/decision', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const body = (req.body || {}) as { decision?: 'approve' | 'reject' | 'rollback'; actorAgentId?: string };
    const actorAgentId =
      body.actorAgentId || (req.headers['x-zapp-agent-id'] ? String(req.headers['x-zapp-agent-id']) : null);
    if (actorAgentId) {
      res.status(403).json({ error: 'Autonomous agents cannot approve, reject, or roll back experiments.' });
      return;
    }
    if (!body.decision || !['approve', 'reject', 'rollback'].includes(body.decision)) {
      res.status(400).json({ error: 'decision must be approve, reject, or rollback.' });
      return;
    }
    try {
      const experiment = decideReproducibleExperiment({
        id: String(req.params.id),
        decision: body.decision,
        actorUserId: user.id,
        actorEmail: user.email,
        actorRole: user.role,
        actorAgentId: null,
      });
      res.json({ experiment });
    } catch (err) {
      res.status(httpStatus(err, 400)).json({
        error: redactSecretsInText(err instanceof Error ? err.message : 'Decision failed.'),
      });
    }
  });

  // ==================== DEPLOYMENT & CI/CD STATUS (ADMIN ONLY) ====================

  router.get('/owner/deployment/status', requireAuth, requireAdmin, async (_req: AuthenticatedRequest, res) => {
    try {
      res.json(await getDeploymentStatusPayload());
    } catch (err) {
      res.status(httpStatus(err, 500)).json({
        error: redactSecretsInText(err instanceof Error ? err.message : 'Failed to load deployment status.'),
      });
    }
  });

  router.get('/owner/deployment/health', requireAuth, requireAdmin, (_req: AuthenticatedRequest, res) => {
    const report = runDeepHealthCheck();
    res.status(report.ok ? 200 : 503).json(report);
  });

  router.post('/owner/deployment/record', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const body = (req.body || {}) as {
      commitSha?: string;
      versionTag?: string;
      environment?: string;
      targetService?: string;
      action?: 'deploy' | 'rollback' | 'validation';
      status?: 'pending' | 'healthy' | 'failed' | 'rolled_back';
      previousCommitSha?: string | null;
      buildStatus?: string;
      testSummary?: string;
      securitySummary?: string;
      healthSummary?: Record<string, unknown>;
      pythonStatus?: Record<string, unknown>;
      notes?: string;
    };
    if (!body.commitSha?.trim() || !body.versionTag?.trim()) {
      res.status(400).json({ error: 'commitSha and versionTag are required.' });
      return;
    }
    const action = body.action && ['deploy', 'rollback', 'validation'].includes(body.action)
      ? body.action
      : 'deploy';
    const status = body.status && ['pending', 'healthy', 'failed', 'rolled_back'].includes(body.status)
      ? body.status
      : 'pending';
    try {
      const record = recordDeploymentEvent({
        commitSha: body.commitSha.trim(),
        versionTag: body.versionTag.trim(),
        environment: body.environment,
        targetService: body.targetService,
        action,
        status,
        previousCommitSha: body.previousCommitSha ?? null,
        buildStatus: body.buildStatus,
        testSummary: body.testSummary,
        securitySummary: body.securitySummary,
        healthSummary: body.healthSummary,
        pythonStatus: body.pythonStatus,
        notes: body.notes,
        deployedBy: user.email || user.id,
      });
      res.status(201).json({ record });
    } catch (err) {
      res.status(httpStatus(err, 400)).json({
        error: redactSecretsInText(err instanceof Error ? err.message : 'Failed to record deployment event.'),
      });
    }
  });

  return router;
}
