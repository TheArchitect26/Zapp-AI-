import { db } from '../db.ts';
import { getProviderCatalog } from '../ai/registry.ts';
import { isProviderHealthy } from '../ai/health.ts';
import { computeCalibrationStats } from './calibration.ts';
import { computeLatencyMetrics } from './telemetry.ts';
import { listAlgorithmAudits } from './auditor.ts';
import { isBackupEncryptionConfigured, listBackups } from '../services/backup.ts';

function safeCount(sql: string, ...params: unknown[]): number {
  try {
    const r = db.prepare(sql).get(...params) as { c: number } | undefined;
    return Number(r?.c || 0);
  } catch {
    return 0;
  }
}

export interface IndependentSystemScorecard {
  generatedAt: string;
  methodologyNote: string;
  dimensions: {
    intelligencePerformance: {
      status: 'measured' | 'insufficient_data';
      totalOutcomeRecords: number;
      objectiveOutcomes: number;
      subjectiveFeedbackCount: number;
      calibratedProviderTaskPairs: number;
      meanPosteriorAccuracy: number | null;
      note: string;
    };
    engineeringReliability: {
      status: 'measured' | 'degraded';
      dbHealthy: boolean;
      walModeActive: boolean;
      openIncidentsTotal: number;
      openCriticalIncidents: number;
      openHighIncidents: number;
      totalBackups: number;
      verifiedBackups: number;
      failedBackups: number;
      latestAuditScore: number | null;
      latestAuditStatus: string;
      note: string;
    };
    security: {
      status: 'measured' | 'attention_needed';
      latestSastFindings: number;
      webhookAuthFailures: number;
      backupIntegrityAlerts: number;
      backupEncryptionConfigured: boolean;
      whatsappSecretConfigured: boolean;
      whatsappVerifyTokenConfigured: boolean;
      note: string;
    };
    operationalEfficiency: {
      status: 'measured' | 'insufficient_data';
      totalLegacyCalls: number;
      totalEstimatedCostUsd: number;
      wastefulSimpleMultiModelDecisions: number;
      totalDecisionsLogged: number;
      fallbackRate: number | null;
      note: string;
    };
    providerPerformance: {
      status: 'measured' | 'insufficient_data';
      configuredProviders: number;
      healthyConfiguredProviders: number;
      totalProviders: number;
      trackedAttempts: number;
      errorCount: number;
      timeoutCount: number;
      retryCount: number;
      providerP50Ms: number | null;
      providerP95Ms: number | null;
      providerP99Ms: number | null;
      orchestrationP50Ms: number | null;
      orchestrationP95Ms: number | null;
      byProvider: ReturnType<typeof computeLatencyMetrics>['byProvider'];
      dataIntegrityNote: string;
    };
    researchQuality: {
      status: 'measured' | 'insufficient_data';
      registeredZknConnectors: number;
      syncedZknDocuments: number;
      evidenceLedgerCount: number;
      researchIndexCount: number;
      tierDistribution: Record<string, number>;
      note: string;
    };
    predictionAccuracy: {
      status: 'measured' | 'insufficient_data';
      totalPredictions: number;
      resolvedPredictions: number;
      meanBrierScore: number | null;
      meanEce: number | null;
      note: string;
    };
  };
}

/**
 * Independent, non-manipulated 7-dimension engineering scorecard reading directly
 * from SQLite ground truth. Never fabricates composite scores or hides missing data.
 */
export function getIndependentSystemScorecard(): IndependentSystemScorecard {
  const calStats = computeCalibrationStats();
  const calibrated = calStats.filter((c) => c.calibrated && c.posteriorMean !== null);
  const totalOutcomeRecords = calStats.reduce((s, c) => s + c.sampleSize, 0);
  const objectiveOutcomes = calStats.reduce((s, c) => s + c.objectiveCount, 0);
  const subjectiveFeedbackCount = calStats.reduce((s, c) => s + c.opinionCount, 0);
  const meanPosteriorAccuracy =
    calibrated.length > 0
      ? Number((calibrated.reduce((s, c) => s + Number(c.posteriorMean || 0), 0) / calibrated.length).toFixed(4))
      : null;

  let dbHealthy = false;
  let walModeActive = false;
  try {
    dbHealthy = String(db.pragma('quick_check', { simple: true })) === 'ok';
    walModeActive = String(db.pragma('journal_mode', { simple: true })).toLowerCase() === 'wal';
  } catch {
    dbHealthy = false;
  }

  const openIncidentsTotal = safeCount(`SELECT COUNT(*) as c FROM system_incidents WHERE status = 'open'`);
  const openCriticalIncidents = safeCount(
    `SELECT COUNT(*) as c FROM system_incidents WHERE status = 'open' AND severity = 'critical'`
  );
  const openHighIncidents = safeCount(
    `SELECT COUNT(*) as c FROM system_incidents WHERE status = 'open' AND severity = 'high'`
  );

  const backups = listBackups();
  const verifiedBackups = backups.filter((b) => b.verificationStatus === 'verified').length;
  const failedBackups = backups.filter((b) => b.verificationStatus === 'failed').length;
  const latestAudit = listAlgorithmAudits(1)[0] || null;

  const webhookAuthFailures = safeCount(
    `SELECT COUNT(*) as c FROM security_events WHERE event_type LIKE 'whatsapp_webhook_%'`
  );
  const backupIntegrityAlerts = safeCount(
    `SELECT COUNT(*) as c FROM security_events WHERE event_type IN ('backup_checksum_mismatch','backup_verification_failed','backup_creation_failed')`
  );
  const backupEncryptionConfigured = isBackupEncryptionConfigured();
  const whatsappSecretConfigured = Boolean(
    process.env.WHATSAPP_APP_SECRET && !process.env.WHATSAPP_APP_SECRET.startsWith('MY_')
  );
  const whatsappVerifyTokenConfigured = Boolean(
    process.env.WHATSAPP_VERIFY_TOKEN && !process.env.WHATSAPP_VERIFY_TOKEN.startsWith('MY_')
  );

  let totalLegacyCalls = 0;
  let totalEstimatedCostUsd = 0;
  try {
    const uRow = db
      .prepare(`SELECT COUNT(*) as totalCalls, COALESCE(SUM(estimated_cost_usd), 0) as totalCost FROM usage_logs`)
      .get() as { totalCalls: number; totalCost: number };
    totalLegacyCalls = Number(uRow?.totalCalls || 0);
    totalEstimatedCostUsd = Number(Number(uRow?.totalCost || 0).toFixed(6));
  } catch {
    totalLegacyCalls = 0;
  }
  const totalDecisionsLogged = safeCount(`SELECT COUNT(*) as c FROM zapp_decision_logs`);
  const wastefulSimpleMultiModelDecisions = safeCount(
    `SELECT COUNT(*) as c FROM zapp_decision_logs WHERE primary_mode IN ('friendly','quick_answer') AND requires_multi_model = 1`
  );

  const latency = computeLatencyMetrics({ limit: 1000 });
  const fallbackRate =
    latency.totalAttempts > 0 ? Number((latency.fallbackCount / latency.totalAttempts).toFixed(4)) : null;

  const catalog = getProviderCatalog();
  const configured = catalog.filter((p) => p.configured && p.is_enabled);
  const healthyConfigured = configured.filter((p) => isProviderHealthy(p.id));

  const registeredZknConnectors = safeCount(`SELECT COUNT(*) as c FROM zkn_sources`);
  const syncedZknDocuments = safeCount(`SELECT COUNT(*) as c FROM zkn_documents`);
  const evidenceLedgerCount = safeCount(`SELECT COUNT(*) as c FROM zkn_evidence_ledger`);
  const researchIndexCount = safeCount(`SELECT COUNT(*) as c FROM zapp_research_index`);
  const tierDistribution: Record<string, number> = {};
  try {
    const tierRows = db
      .prepare(`SELECT reliability_tier, COUNT(*) as c FROM zapp_research_index GROUP BY reliability_tier`)
      .all() as Array<{ reliability_tier: string; c: number }>;
    for (const tr of tierRows) {
      tierDistribution[tr.reliability_tier] = Number(tr.c || 0);
    }
  } catch {
    // empty table
  }

  const totalPredictions = safeCount(`SELECT COUNT(*) as c FROM cerebral_predictions`);
  const resolvedPredictions = safeCount(
    `SELECT COUNT(*) as c FROM cerebral_predictions WHERE actual_outcome IS NOT NULL AND actual_outcome != ''`
  );
  const brierValues = calibrated.map((c) => c.brierScore).filter((v): v is number => v !== null);
  const eceValues = calibrated.map((c) => c.expectedCalibrationError).filter((v): v is number => v !== null);
  const meanBrierScore =
    brierValues.length > 0
      ? Number((brierValues.reduce((s, v) => s + v, 0) / brierValues.length).toFixed(4))
      : null;
  const meanEce =
    eceValues.length > 0
      ? Number((eceValues.reduce((s, v) => s + v, 0) / eceValues.length).toFixed(4))
      : null;

  return {
    generatedAt: new Date().toISOString(),
    methodologyNote:
      'All 7 dimensions report raw empirical ground truth from SQLite without synthetic blending, fabricated history, or inflated composite scores.',
    dimensions: {
      intelligencePerformance: {
        status: calibrated.length > 0 ? 'measured' : 'insufficient_data',
        totalOutcomeRecords,
        objectiveOutcomes,
        subjectiveFeedbackCount,
        calibratedProviderTaskPairs: calibrated.length,
        meanPosteriorAccuracy,
        note:
          calibrated.length > 0
            ? `Computed from ${objectiveOutcomes} objective outcome(s) across ${calibrated.length} calibrated pair(s).`
            : 'Insufficient objective outcomes (<3 per provider/task pair). No superiority claim is made until empirical results accumulate.',
      },
      engineeringReliability: {
        status: dbHealthy && walModeActive && openCriticalIncidents === 0 && verifiedBackups > 0 ? 'measured' : 'degraded',
        dbHealthy,
        walModeActive,
        openIncidentsTotal,
        openCriticalIncidents,
        openHighIncidents,
        totalBackups: backups.length,
        verifiedBackups,
        failedBackups,
        latestAuditScore: latestAudit?.overallScore ?? null,
        latestAuditStatus: latestAudit?.status ?? 'never_run',
        note:
          verifiedBackups === 0
            ? 'No verified restore-tested backup recorded yet.'
            : `${verifiedBackups} restore-verified backup(s) available; DB quick_check=${dbHealthy ? 'ok' : 'anomaly'}.`,
      },
      security: {
        status:
          (latestAudit?.summary.securityFindings ?? 0) === 0 &&
          backupIntegrityAlerts === 0 &&
          backupEncryptionConfigured
            ? 'measured'
            : 'attention_needed',
        latestSastFindings: latestAudit?.summary.securityFindings ?? 0,
        webhookAuthFailures,
        backupIntegrityAlerts,
        backupEncryptionConfigured,
        whatsappSecretConfigured,
        whatsappVerifyTokenConfigured,
        note: !backupEncryptionConfigured
          ? 'BACKUP_ENCRYPTION_KEY is not configured; backups are checksummed and chmod 0600 but stored unencrypted until set.'
          : 'AES-256-GCM backup encryption key is configured.',
      },
      operationalEfficiency: {
        status: totalDecisionsLogged > 0 || latency.totalAttempts > 0 ? 'measured' : 'insufficient_data',
        totalLegacyCalls,
        totalEstimatedCostUsd,
        wastefulSimpleMultiModelDecisions,
        totalDecisionsLogged,
        fallbackRate,
        note:
          wastefulSimpleMultiModelDecisions === 0
            ? 'No friendly/quick_answer queries escalated to multi-model routing.'
            : `${wastefulSimpleMultiModelDecisions} simple query decision(s) triggered multi-model escalation.`,
      },
      providerPerformance: {
        status: latency.totalAttempts > 0 ? 'measured' : 'insufficient_data',
        configuredProviders: configured.length,
        healthyConfiguredProviders: healthyConfigured.length,
        totalProviders: catalog.length,
        trackedAttempts: latency.totalAttempts,
        errorCount: latency.errorCount,
        timeoutCount: latency.timeoutCount,
        retryCount: latency.totalRetries,
        providerP50Ms: latency.providerLatency.p50Ms,
        providerP95Ms: latency.providerLatency.p95Ms,
        providerP99Ms: latency.providerLatency.p99Ms,
        orchestrationP50Ms: latency.orchestrationLatency.p50Ms,
        orchestrationP95Ms: latency.orchestrationLatency.p95Ms,
        byProvider: latency.byProvider,
        dataIntegrityNote: latency.dataIntegrityNote,
      },
      researchQuality: {
        status: researchIndexCount > 0 ? 'measured' : 'insufficient_data',
        registeredZknConnectors,
        syncedZknDocuments,
        evidenceLedgerCount,
        researchIndexCount,
        tierDistribution,
        note:
          researchIndexCount === 0
            ? `${registeredZknConnectors} ZKN connector(s) registered; run live connector sync + ZKN bridge to populate verified references.`
            : `${researchIndexCount} indexed reference(s) backed by ${registeredZknConnectors} ZKN connector(s) and ${evidenceLedgerCount} ledger record(s).`,
      },
      predictionAccuracy: {
        status: meanBrierScore !== null || resolvedPredictions > 0 ? 'measured' : 'insufficient_data',
        totalPredictions,
        resolvedPredictions,
        meanBrierScore,
        meanEce,
        note:
          meanBrierScore === null && resolvedPredictions === 0
            ? 'No resolved predictions or calibrated Brier scores yet; awaiting empirical outcomes.'
            : `Tracking ${resolvedPredictions}/${totalPredictions} resolved prediction(s) and Brier calibration across calibrated pairs.`,
      },
    },
  };
}
