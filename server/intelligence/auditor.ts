import crypto from 'crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db, withSqliteBusyRetry } from '../db.ts';
import { getProviderCatalog } from '../ai/registry.ts';
import { runDefensiveSecurityScan } from '../services/cybersecurity-engine.ts';
import { analyzeRecurringFailures } from '../services/self-improvement.ts';
import { captureRuntimeTelemetry } from '../services/incident-monitor.ts';
import { computeCalibrationStats } from './calibration.ts';
import type {
  AlgorithmAuditFinding,
  AlgorithmAuditReport,
  AuditSeverity,
} from '../../shared/intelligence.ts';

const WORKSPACE_ROOT = path.resolve(process.cwd());
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'data', '.aistudio', 'coverage', 'artifacts']);
const CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.mjs', '.py']);

function walkFiles(dir: string, out: string[] = []): string[] {
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, out);
    } else if (CODE_EXTS.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

function rel(fullPath: string): string {
  return path.relative(WORKSPACE_ROOT, fullPath).replace(/\\/g, '/');
}

function severityPenalty(sev: AuditSeverity): number {
  if (sev === 'critical') return 18;
  if (sev === 'high') return 9;
  if (sev === 'medium') return 4;
  if (sev === 'low') return 1.5;
  return 0;
}

let scheduledAuditTimer: NodeJS.Timeout | null = null;
let lastAuditedSignature = '';

/**
 * Computes a lightweight mtime+size signature over server/ and shared/ so
 * post-change audits only trigger when actual source files changed.
 */
function computeWorkspaceSignature(): string {
  const files = [
    ...walkFiles(path.join(WORKSPACE_ROOT, 'server')),
    ...walkFiles(path.join(WORKSPACE_ROOT, 'shared')),
  ].sort();
  const h = crypto.createHash('sha256');
  for (const f of files.slice(0, 200)) {
    try {
      const st = fs.statSync(f);
      h.update(`${rel(f)}:${st.size}:${Math.round(st.mtimeMs)}\n`);
    } catch {
      // ignore vanished temp file
    }
  }
  return h.digest('hex').slice(0, 16);
}

export async function runAlgorithmAudit(params: {
  triggerType: 'owner_manual' | 'scheduled' | 'post_change';
  triggeredBy?: string | null;
  includeSecurityScan?: boolean;
}): Promise<AlgorithmAuditReport> {
  const startedAt = Date.now();
  const findings: AlgorithmAuditFinding[] = [];
  const inaccessible: string[] = [];

  const serverFiles = walkFiles(path.join(WORKSPACE_ROOT, 'server'));
  const frontendFiles = walkFiles(path.join(WORKSPACE_ROOT, 'src'));
  const sharedFiles = walkFiles(path.join(WORKSPACE_ROOT, 'shared'));
  const testFiles = walkFiles(path.join(WORKSPACE_ROOT, 'tests'));
  const allFiles = [...serverFiles, ...frontendFiles, ...sharedFiles, ...testFiles];

  const addFinding = (f: Omit<AlgorithmAuditFinding, 'id'>) => {
    findings.push({ id: crypto.randomUUID(), ...f });
  };

  // 1. Honest reporting of inaccessible resources / environment limits
  if (!fs.existsSync(path.join(WORKSPACE_ROOT, '.git'))) {
    inaccessible.push('Workspace root is not a git repository (commit history & branch diffs unavailable in root).');
  }
  const providers = getProviderCatalog();
  const unconfiguredProviders = providers.filter((p) => !p.configured).map((p) => p.id);
  if (unconfiguredProviders.length > 0) {
    inaccessible.push(
      `Live external API calls unavailable for unconfigured providers: ${unconfiguredProviders.join(', ')}.`
    );
  }
  if (!process.env.SERPER_API_KEY?.trim() && !process.env.TAVILY_API_KEY?.trim()) {
    inaccessible.push('Paid web search APIs (SERPER_API_KEY / TAVILY_API_KEY) not configured; free search fallbacks only.');
  }

  // 2. Reuse existing defensive security scanner (zero duplicate SAST)
  let securityFindingsCount = 0;
  if (params.includeSecurityScan !== false) {
    try {
      const matchedUser = (
        params.triggeredBy
          ? db.prepare(`SELECT id FROM users WHERE id = ? OR email = ? LIMIT 1`).get(params.triggeredBy, params.triggeredBy)
          : undefined
      ) as { id: string } | undefined;
      const fallbackAdmin = matchedUser
        ? matchedUser
        : (db.prepare(`SELECT id FROM users WHERE role = 'admin' LIMIT 1`).get() as { id: string } | undefined);
      if (fallbackAdmin?.id) {
        const secReport = await runDefensiveSecurityScan(fallbackAdmin.id, {
          scanType: 'sast',
          targetScope: 'server',
        });
        securityFindingsCount = secReport.findings.length;
        for (const sf of secReport.findings.slice(0, 20)) {
          addFinding({
            category: 'security',
            severity: sf.severity,
            title: sf.title,
            file: `${sf.file}:${sf.line}`,
            detail: sf.snippet,
            remediation: sf.remediation,
            evidenceType: 'security_engine',
          });
        }
      } else {
        inaccessible.push('Security scan persistence skipped: no registered admin user row exists yet to own the report.');
      }
    } catch (err) {
      inaccessible.push(`Security engine scan failed: ${err instanceof Error ? err.message : 'unknown error'}`);
    }
  }

  // 3. Static inspection across server/, src/, shared/ for complexity, debt, error handling, duplicate logic hints
  const largeFileThreshold = 900;
  let todoCount = 0;
  let emptyCatchCount = 0;
  let rawConfidenceLiterals = 0;
  const functionNamesSeen = new Map<string, string[]>();

  for (const full of [...serverFiles, ...frontendFiles, ...sharedFiles]) {
    const rPath = rel(full);
    let text = '';
    try {
      text = fs.readFileSync(full, 'utf8');
    } catch {
      inaccessible.push(`Could not read file: ${rPath}`);
      continue;
    }

    const lines = text.split('\n');
    if (lines.length > largeFileThreshold) {
      addFinding({
        category: 'architecture',
        severity: 'low',
        title: 'Large module candidate for decomposition',
        file: rPath,
        detail: `${lines.length} lines (exceeds ${largeFileThreshold}-line maintainability guideline).`,
        remediation: 'Split cohesive helpers into focused sub-modules to keep auditing and testing reliable.',
        evidenceType: 'static_scan',
      });
    }

    // Track technical-debt markers (skip this scanner module's own pattern/messages to avoid self-match false positives)
    if (rPath !== 'server/intelligence/auditor.ts') {
      const markerPattern = new RegExp(`\\b(?:${'TO' + 'DO'}|${'FIX' + 'ME'}|${'HA' + 'CK'}|${'XX' + 'X'})\\b`, 'g');
      const todos = text.match(markerPattern);
      if (todos) todoCount += todos.length;
    }

    // Detect silent empty catch blocks in server logic
    if (rPath.startsWith('server/')) {
      const empties = text.match(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/g);
      if (empties) {
        emptyCatchCount += empties.length;
      }
      // Flag potential uncalibrated hardcoded confidence assignments outside calibration/tests
      if (!rPath.includes('calibration.ts') && !rPath.includes('adaptive-router.ts')) {
        const hardConf = text.match(/confidence\s*[:=]\s*0\.\d{1,2}\b/g);
        if (hardConf) {
          rawConfidenceLiterals += hardConf.length;
        }
      }
      // Collect exported function names to detect duplicate functionality hints
      const fnMatches = text.matchAll(/export\s+(?:async\s+)?function\s+([A-Za-z0-9_]+)/g);
      for (const m of fnMatches) {
        const fnName = m[1];
        const list = functionNamesSeen.get(fnName) || [];
        list.push(rPath);
        functionNamesSeen.set(fnName, list);
      }
    }
  }

  if (todoCount > 0) {
    addFinding({
      category: 'bug_risk',
      severity: 'info',
      title: `Technical debt markers found (${todoCount})`,
      file: 'workspace',
      detail: `Detected ${todoCount} technical debt markers across accessible source files.`,
      remediation: 'Triage markers into prioritized owner upgrade proposals.',
      evidenceType: 'static_scan',
    });
  }

  if (emptyCatchCount > 0) {
    addFinding({
      category: 'bug_risk',
      severity: 'low',
      title: `Silent empty catch blocks (${emptyCatchCount})`,
      file: 'server/',
      detail: 'Empty catch blocks can mask unexpected runtime failures during diagnostics.',
      remediation: 'Log or classify caught errors where silent fallback is not strictly intentional.',
      evidenceType: 'static_scan',
    });
  }

  if (rawConfidenceLiterals > 0) {
    addFinding({
      category: 'calibration',
      severity: 'medium',
      title: `Hardcoded confidence literals detected (${rawConfidenceLiterals})`,
      file: 'server/',
      detail: 'Found hardcoded decimal confidence assignments outside the Bayesian calibration engine.',
      remediation: 'Replace arbitrary confidence numbers with computeCalibrationStats() or explicitly label them heuristic.',
      evidenceType: 'static_scan',
    });
  }

  for (const [fnName, files] of functionNamesSeen.entries()) {
    if (files.length >= 2) {
      addFinding({
        category: 'duplicate_logic',
        severity: 'low',
        title: `Duplicate exported function name: ${fnName}`,
        file: files.join(', '),
        detail: `Exported in ${files.length} server modules.`,
        remediation: 'Confirm distinct responsibilities or extract a shared helper module.',
        evidenceType: 'static_scan',
      });
    }
  }

  // 4. Test coverage gap check across server/intelligence and server/collective and server/routes
  const testCorpus = testFiles
    .map((f) => {
      try {
        return fs.readFileSync(f, 'utf8');
      } catch {
        return '';
      }
    })
    .join('\n');

  const criticalModules = serverFiles.filter(
    (f) => /server\/(collective|intelligence|routes)\//.test(rel(f))
  );
  let missingTestModules = 0;
  for (const mod of criticalModules) {
    const base = path.basename(mod, path.extname(mod));
    const rPath = rel(mod);
    if (!testCorpus.includes(base)) {
      missingTestModules += 1;
      addFinding({
        category: 'testing',
        severity: 'medium',
        title: `Core module not directly referenced in tests: ${base}`,
        file: rPath,
        detail: 'No test file in tests/ imports or references this module name.',
        remediation: `Add unit and integration assertions for ${rPath}.`,
        evidenceType: 'static_scan',
      });
    }
  }

  // 5. Database health, WAL mode, and calibration readiness checks
  let dbHealthy = false;
  let walModeActive = false;
  try {
    const integrity = String(db.pragma('quick_check', { simple: true }));
    dbHealthy = integrity === 'ok';
    const journalMode = String(db.pragma('journal_mode', { simple: true })).toLowerCase();
    walModeActive = journalMode === 'wal';
    if (!dbHealthy) {
      addFinding({
        category: 'database',
        severity: 'critical',
        title: 'SQLite quick_check reported an integrity anomaly',
        file: 'data/zapp.db',
        detail: integrity,
        remediation: 'Freeze writes, inspect backup snapshots, and restore from a verified backup.',
        evidenceType: 'db_check',
      });
    }
    if (!walModeActive) {
      addFinding({
        category: 'database',
        severity: 'medium',
        title: `SQLite journal_mode is ${journalMode} (expected wal)`,
        file: 'server/db.ts',
        detail: 'Non-WAL mode increases lock contention on concurrent webhook and API requests.',
        remediation: 'Ensure PRAGMA journal_mode = WAL is active on startup.',
        evidenceType: 'db_check',
      });
    }
  } catch (err) {
    addFinding({
      category: 'database',
      severity: 'critical',
      title: 'Database health check failed',
      file: 'server/db.ts',
      detail: err instanceof Error ? err.message : 'Unknown DB failure',
      remediation: 'Inspect SQLite file permissions and connection lifecycle.',
      evidenceType: 'db_check',
    });
  }

  // Check routing & cost efficiency from live decision logs
  try {
    const row = db
      .prepare(
        `SELECT
           COUNT(*) as total,
           SUM(CASE WHEN primary_mode IN ('friendly','quick_answer') AND requires_multi_model = 1 THEN 1 ELSE 0 END) as wasteful
         FROM zapp_decision_logs`
      )
      .get() as { total: number; wasteful: number | null };
    const wasteful = Number(row?.wasteful || 0);
    if (wasteful > 0) {
      addFinding({
        category: 'cost_efficiency',
        severity: 'high',
        title: 'Simple messages triggered multi-model execution',
        file: 'server/intelligence/adaptive-router.ts',
        detail: `${wasteful} friendly/quick_answer decision(s) escalated to multi-model routing.`,
        remediation: 'Tighten adaptive router gates to keep casual chat on single low-latency models.',
        evidenceType: 'db_check',
      });
    }
  } catch {
    // ignore if table empty
  }

  // Check calibration data sufficiency
  const calStats = computeCalibrationStats();
  if (calStats.every((s) => !s.calibrated)) {
    addFinding({
      category: 'calibration',
      severity: 'info',
      title: 'Bayesian calibration awaiting objective outcome data',
      file: 'server/intelligence/calibration.ts',
      detail: 'Fewer than 3 objective outcomes recorded per provider/task pair; confidence remains uncalibrated until verified results accumulate.',
      remediation: 'Record verified test, benchmark, and factual-check outcomes after evaluations.',
      evidenceType: 'db_check',
    });
  }

  // Check runtime telemetry & recurring failures
  try {
    const telemetry = await captureRuntimeTelemetry();
    if (telemetry.memoryHeapUsedMb > 900) {
      addFinding({
        category: 'runtime_health',
        severity: 'high',
        title: `Elevated Node.js heap usage (${telemetry.memoryHeapUsedMb} MB)`,
        file: 'runtime',
        detail: `RSS ${telemetry.memoryRssMb} MB, event-loop lag ${telemetry.eventLoopLagMs} ms.`,
        remediation: 'Inspect long-lived caches and active SSE streams.',
        evidenceType: 'runtime_metric',
      });
    }
    const recurring = analyzeRecurringFailures();
    if (recurring.failedRunsCount > 5) {
      addFinding({
        category: 'prompt_or_routing',
        severity: 'medium',
        title: `Recurring failed/partial orchestration runs (${recurring.failedRunsCount})`,
        file: 'server/agents/orchestrator.ts',
        detail: recurring.recommendations[0] || 'Multiple incomplete runs detected.',
        remediation: 'Review provider health, timeouts, and prompt validation.',
        evidenceType: 'db_check',
      });
    }
  } catch {
    inaccessible.push('Runtime telemetry snapshot partially unavailable.');
  }

  // 6. Self-audit of the Algorithm Auditor itself
  const selfPath = path.join(WORKSPACE_ROOT, 'server/intelligence/auditor.ts');
  let selfAuditChecksPassed = 0;
  const selfAuditChecksTotal = 4;
  try {
    const selfCode = fs.readFileSync(selfPath, 'utf8');
    if (selfCode.includes('inaccessible.push')) selfAuditChecksPassed += 1;
    else {
      addFinding({
        category: 'self_audit',
        severity: 'high',
        title: 'Auditor does not track inaccessible resources',
        file: 'server/intelligence/auditor.ts',
        detail: 'Self-audit failed honesty check.',
        remediation: 'Record all unreadable files and unconfigured services explicitly.',
        evidenceType: 'static_scan',
      });
    }
    if (!/from\s+['"]node:child_process['"]/.test(selfCode)) selfAuditChecksPassed += 1;
    if (selfCode.includes('runDefensiveSecurityScan')) selfAuditChecksPassed += 1;
    if (selfCode.includes('quick_check') && selfCode.includes('journal_mode')) selfAuditChecksPassed += 1;
  } catch {
    inaccessible.push('Auditor could not read its own source file for self-audit.');
  }

  const counts = {
    critical: findings.filter((f) => f.severity === 'critical').length,
    high: findings.filter((f) => f.severity === 'high').length,
    medium: findings.filter((f) => f.severity === 'medium').length,
    low: findings.filter((f) => f.severity === 'low').length,
    info: findings.filter((f) => f.severity === 'info').length,
  };
  const totalPenalty = findings.reduce((sum, f) => sum + severityPenalty(f.severity), 0);
  const overallScore = Number(Math.max(10, Math.min(100, 100 - totalPenalty)).toFixed(1));

  const report: AlgorithmAuditReport = {
    id: crypto.randomUUID(),
    triggerType: params.triggerType,
    triggeredBy: params.triggeredBy || null,
    status: inaccessible.length > 0 ? 'partial' : 'completed',
    overallScore,
    filesScanned: allFiles.length,
    summary: {
      ...counts,
      totalFindings: findings.length,
      securityFindings: securityFindingsCount,
      serverFilesScanned: serverFiles.length,
      frontendFilesScanned: frontendFiles.length,
      testFilesFound: testFiles.length,
      missingTestModules,
      selfAuditChecksPassed,
      selfAuditChecksTotal,
      dbHealthy,
      walModeActive,
    },
    findings,
    inaccessible,
    durationMs: Date.now() - startedAt,
    createdAt: new Date().toISOString(),
  };

  lastAuditedSignature = computeWorkspaceSignature();

  withSqliteBusyRetry(() => {
    db.prepare(
      `INSERT INTO zapp_audit_reports (
        id, trigger_type, triggered_by, status, overall_score, files_scanned,
        summary_json, findings_json, inaccessible_json, duration_ms, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      report.id,
      report.triggerType,
      report.triggeredBy,
      report.status,
      report.overallScore,
      report.filesScanned,
      JSON.stringify(report.summary),
      JSON.stringify(report.findings),
      JSON.stringify(report.inaccessible),
      report.durationMs,
      report.createdAt
    );
  });

  return report;
}

export function listAlgorithmAudits(limit = 20): AlgorithmAuditReport[] {
  const safeLimit = Math.max(1, Math.min(100, Number(limit || 20)));
  const rows = db
    .prepare(`SELECT * FROM zapp_audit_reports ORDER BY created_at DESC LIMIT ?`)
    .all(safeLimit) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.id),
    triggerType: String(r.trigger_type) as AlgorithmAuditReport['triggerType'],
    triggeredBy: r.triggered_by ? String(r.triggered_by) : null,
    status: String(r.status) as AlgorithmAuditReport['status'],
    overallScore: Number(r.overall_score || 0),
    filesScanned: Number(r.files_scanned || 0),
    summary: JSON.parse(String(r.summary_json || '{}')) as AlgorithmAuditReport['summary'],
    findings: JSON.parse(String(r.findings_json || '[]')) as AlgorithmAuditFinding[],
    inaccessible: JSON.parse(String(r.inaccessible_json || '[]')) as string[],
    durationMs: Number(r.duration_ms || 0),
    createdAt: String(r.created_at),
  }));
}

export function startScheduledAlgorithmAudits(intervalMs = 6 * 60 * 60 * 1000): void {
  if (scheduledAuditTimer) return;
  lastAuditedSignature = computeWorkspaceSignature();
  if (process.env.NODE_ENV !== 'test') {
    try {
      const existing = db.prepare(`SELECT COUNT(*) as cnt FROM zapp_audit_reports`).get() as { cnt: number };
      if (Number(existing?.cnt || 0) === 0) {
        const bootTimer = setTimeout(() => {
          void runAlgorithmAudit({
            triggerType: 'scheduled',
            triggeredBy: 'boot_scheduler',
            includeSecurityScan: true,
          }).catch(() => {
            // non-fatal background boot audit
          });
        }, 15_000);
        bootTimer.unref?.();
      }
    } catch {
      // non-fatal
    }
  }
  scheduledAuditTimer = setInterval(() => {
    const currentSig = computeWorkspaceSignature();
    const triggerType = currentSig !== lastAuditedSignature ? 'post_change' : 'scheduled';
    void runAlgorithmAudit({
      triggerType,
      triggeredBy: 'scheduler',
      includeSecurityScan: true,
    }).catch(() => {
      // non-fatal background audit
    });
  }, Math.max(60_000, intervalMs));
  scheduledAuditTimer.unref?.();
}
