import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { db, withSqliteBusyRetry } from '../db.ts';
import { redactSecretsInText } from '../tools/security.ts';
import { recordAuditLog } from '../services/audit-service.ts';
import { recordSecurityEvent } from '../services/security-events.ts';
import { scanRawTextForDefects } from './code-intelligence.ts';
import { findPriorFailedAttempt, recordCerebralMemory, recordCerebralNotification } from './memory.ts';
import type {
  CerebralImprovementRecord,
  CerebralLifecycleStatus,
  CerebralPatchOperation,
  CerebralPatchSnapshot,
  CerebralPatchTestSummary,
  CerebralRiskTier,
} from '../../shared/cerebral.ts';

const execFileAsync = promisify(execFile);
const WORKSPACE_ROOT = path.resolve(process.cwd());

const HIGH_RISK_PATTERNS: RegExp[] = [
  /^server\/auth\.ts$/,
  /^server\/db\.ts$/,
  /^server\/security\//,
  /^server\/billing\//,
  /^server\/services\/risk-engine\.ts$/,
  /^server\/tools\/risk-policy\.ts$/,
  /^quant_core\/risk_execution_engine\.py$/,
  /^\.github\/workflows\//,
  /^deploy\//,
  /^Dockerfile$/,
  /^docker-compose\.yml$/,
  /^\.env/i,
];

const LOW_RISK_PATTERNS: RegExp[] = [
  /^docs\//,
  /^tests\//,
  /\.md$/i,
];

const HIGH_RISK_CATEGORIES = new Set([
  'deployment',
  'migration',
  'database_migration',
  'security_policy',
  'financial_controls',
  'credentials',
  'destructive',
]);

export function classifyChangeRisk(targetFiles: string[], category = ''): CerebralRiskTier {
  const cat = String(category || '').toLowerCase();
  if (HIGH_RISK_CATEGORIES.has(cat)) return 'high';
  const normalized = targetFiles.map((f) => f.replace(/\\/g, '/').replace(/^\/+/, ''));
  if (normalized.some((f) => HIGH_RISK_PATTERNS.some((re) => re.test(f)))) return 'high';
  if (normalized.length === 0 || normalized.every((f) => LOW_RISK_PATTERNS.some((re) => re.test(f)))) {
    return 'low';
  }
  return 'medium';
}

function mapImprovementRow(r: Record<string, unknown>): CerebralImprovementRecord {
  return {
    id: String(r.id),
    title: String(r.title),
    category: String(r.category || 'optimization'),
    findingRef: String(r.finding_ref || ''),
    rootCause: String(r.root_cause),
    rationale: String(r.rationale || ''),
    riskTier: String(r.risk_tier) as CerebralRiskTier,
    requiresOwnerApproval: Boolean(r.requires_owner_approval),
    status: String(r.status) as CerebralLifecycleStatus,
    targetFiles: JSON.parse(String(r.target_files_json || '[]')),
    patches: JSON.parse(String(r.patches_json || '[]')),
    diffSummary: String(r.diff_summary || ''),
    snapshots: JSON.parse(String(r.snapshots_json || '[]')),
    testResults: r.test_results_json ? JSON.parse(String(r.test_results_json)) : null,
    benchmarkBefore: JSON.parse(String(r.benchmark_before_json || '{}')),
    benchmarkAfter: JSON.parse(String(r.benchmark_after_json || '{}')),
    priorFailureWarning: r.prior_failure_warning ? String(r.prior_failure_warning) : null,
    versionTag: String(r.version_tag || ''),
    proposedBy: String(r.proposed_by || 'cerebral'),
    approvedBy: r.approved_by ? String(r.approved_by) : null,
    approvedAt: r.approved_at ? String(r.approved_at) : null,
    decisionNote: String(r.decision_note || ''),
    deployedAt: r.deployed_at ? String(r.deployed_at) : null,
    rolledBackAt: r.rolled_back_at ? String(r.rolled_back_at) : null,
    rollbackReason: String(r.rollback_reason || ''),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

function safeNormalizePatchPath(filePath: string): string {
  const cleaned = String(filePath || '').replace(/\\/g, '/').trim().replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('\0') || cleaned.split('/').some((seg) => seg === '..')) {
    throw new Error(`Unsafe patch file path: ${filePath}`);
  }
  if (/^\.env/i.test(cleaned) || cleaned.startsWith('data/') || cleaned.startsWith('node_modules/') || cleaned.startsWith('.git/')) {
    throw new Error(`Patching sensitive/runtime path is forbidden: ${cleaned}`);
  }
  return cleaned;
}

function captureSnapshots(filePaths: string[]): CerebralPatchSnapshot[] {
  const now = new Date().toISOString();
  return filePaths.map((fp) => {
    const abs = path.resolve(WORKSPACE_ROOT, fp);
    if (abs.startsWith(WORKSPACE_ROOT + path.sep) && fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      const content = fs.readFileSync(abs, 'utf8');
      return {
        filePath: fp,
        existed: true,
        previousContentHash: crypto.createHash('sha256').update(content).digest('hex'),
        previousContent: redactSecretsInText(content).slice(0, 24000),
        capturedAt: now,
      };
    }
    return {
      filePath: fp,
      existed: false,
      previousContentHash: null,
      previousContent: null,
      capturedAt: now,
    };
  });
}

export function proposeCerebralImprovement(input: {
  title: string;
  category?: string;
  findingRef?: string;
  rootCause: string;
  rationale?: string;
  targetFiles?: string[];
  patches?: CerebralPatchOperation[];
  diffSummary?: string;
  benchmarkBefore?: Record<string, number>;
  proposedBy?: string;
  actorUserId?: string | null;
  actorEmail?: string;
}): CerebralImprovementRecord {
  const title = redactSecretsInText(String(input.title || '').trim()).slice(0, 200);
  const rootCause = redactSecretsInText(String(input.rootCause || '').trim()).slice(0, 2000);
  if (!title || !rootCause) {
    throw new Error('title and rootCause are required.');
  }
  const category = String(input.category || 'optimization').trim().slice(0, 60);

  const sanitizedPatches: CerebralPatchOperation[] = (Array.isArray(input.patches) ? input.patches : [])
    .slice(0, 20)
    .map((op) => ({
      filePath: safeNormalizePatchPath(op.filePath),
      action: op.action === 'create' ? 'create' : 'modify',
      content: String(op.content || ''),
    }));

  const targetFiles = Array.from(
    new Set([
      ...(Array.isArray(input.targetFiles) ? input.targetFiles.map(safeNormalizePatchPath) : []),
      ...sanitizedPatches.map((p) => p.filePath),
    ])
  ).slice(0, 30);

  const riskTier = classifyChangeRisk(targetFiles, category);
  // Medium and high risk ALWAYS require explicit human owner approval.
  const requiresOwnerApproval = riskTier !== 'low' || sanitizedPatches.length > 0;
  const snapshots = captureSnapshots(targetFiles);

  // Check persistent memory so failed approaches are flagged immediately
  const priorFailure = findPriorFailedAttempt(`${title} ${rootCause}`);
  const priorFailureWarning = priorFailure
    ? `Prior similar attempt failed/rolled back (${priorFailure.id.slice(0, 8)}): ${priorFailure.title}`
    : null;

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const versionTag = `cerebral-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${id.slice(0, 6)}`;
  const status: CerebralLifecycleStatus = sanitizedPatches.length > 0 ? 'patched' : 'proposed';

  withSqliteBusyRetry(() => {
    db.prepare(`
      INSERT INTO cerebral_improvements (
        id, title, category, finding_ref, root_cause, rationale, risk_tier,
        requires_owner_approval, status, target_files_json, patches_json, diff_summary,
        snapshots_json, benchmark_before_json, prior_failure_warning, version_tag,
        proposed_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      title,
      category,
      redactSecretsInText(String(input.findingRef || '')).slice(0, 160),
      rootCause,
      redactSecretsInText(String(input.rationale || '')).slice(0, 2000),
      riskTier,
      requiresOwnerApproval ? 1 : 0,
      status,
      JSON.stringify(targetFiles),
      JSON.stringify(sanitizedPatches),
      redactSecretsInText(String(input.diffSummary || '')).slice(0, 4000),
      JSON.stringify(snapshots),
      JSON.stringify(input.benchmarkBefore || {}),
      priorFailureWarning,
      versionTag,
      String(input.proposedBy || 'cerebral').slice(0, 80),
      now,
      now
    );
  });

  recordAuditLog({
    actorUserId: input.actorUserId || null,
    actorEmail: input.actorEmail || 'cerebral',
    actorRole: 'admin',
    action: 'cerebral.improvement.propose',
    resourceType: 'cerebral_improvement',
    resourceId: id,
    status: 'success',
    details: { title, riskTier, targetFilesCount: targetFiles.length, hasPriorFailureWarning: Boolean(priorFailureWarning) },
  });

  if (riskTier === 'high' || priorFailureWarning) {
    recordCerebralNotification({
      severity: riskTier === 'high' ? 'high' : 'warning',
      category: 'improvement',
      title: `Proposal queued (${riskTier.toUpperCase()} risk): ${title}`,
      detail: priorFailureWarning || `Requires explicit owner approval before any production application.`,
      sourceRef: id,
    });
  }

  return getCerebralImprovementById(id)!;
}

export function getCerebralImprovementById(id: string): CerebralImprovementRecord | null {
  const row = db.prepare('SELECT * FROM cerebral_improvements WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? mapImprovementRow(row) : null;
}

export function listCerebralImprovements(options?: {
  status?: CerebralLifecycleStatus;
  limit?: number;
}): CerebralImprovementRecord[] {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(options?.limit ?? 50)));
  const rows = options?.status
    ? (db.prepare('SELECT * FROM cerebral_improvements WHERE status = ? ORDER BY updated_at DESC LIMIT ?').all(options.status, safeLimit) as Array<Record<string, unknown>>)
    : (db.prepare('SELECT * FROM cerebral_improvements ORDER BY updated_at DESC LIMIT ?').all(safeLimit) as Array<Record<string, unknown>>);
  return rows.map(mapImprovementRow);
}

/**
 * Tests candidate patches strictly inside an isolated temporary directory — NEVER modifies
 * live workspace source files. Scans candidate code for security/defect regressions and
 * optionally runs an automated verification hook / Node syntax check.
 */
export async function testImprovementInIsolation(
  id: string,
  options?: {
    customValidator?: (sandboxDir: string, record: CerebralImprovementRecord) => Promise<{
      passed: number;
      failed: number;
      output: string;
    }>;
    benchmarkAfter?: Record<string, number>;
    actorUserId?: string | null;
    actorEmail?: string;
  }
): Promise<CerebralImprovementRecord> {
  const record = getCerebralImprovementById(id);
  if (!record) {
    throw new Error('Improvement proposal not found.');
  }

  const startedAt = Date.now();
  const sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cerebral-iso-'));
  const securityFindings: string[] = [];
  let syntaxPassed = true;
  let outputLines: string[] = [];
  let testsPassed = 0;
  let testsFailed = 0;

  try {
    withSqliteBusyRetry(() => {
      db.prepare(`UPDATE cerebral_improvements SET status = 'testing', updated_at = ? WHERE id = ?`).run(
        new Date().toISOString(),
        id
      );
    });

    // Apply patches strictly inside isolated sandboxDir
    for (const patch of record.patches) {
      const targetAbs = path.resolve(sandboxDir, patch.filePath);
      if (!targetAbs.startsWith(sandboxDir + path.sep)) {
        throw new Error(`Isolated sandbox path escape blocked: ${patch.filePath}`);
      }
      fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
      fs.writeFileSync(targetAbs, patch.content, 'utf8');

      // Security & defect regression scan on candidate code
      const found = scanRawTextForDefects(patch.filePath, patch.content);
      for (const f of found) {
        if (f.severity === 'critical' || f.severity === 'high' || f.severity === 'medium') {
          securityFindings.push(`[${f.severity.toUpperCase()}] ${f.filePath}:${f.line} ${f.summary}`);
        }
      }

      // Syntax check JS/MJS/CJS/JSON files safely in isolation
      if (/\.(?:mjs|cjs|js)$/.test(patch.filePath)) {
        try {
          await execFileAsync(process.execPath, ['--check', targetAbs], { timeout: 10000 });
          testsPassed += 1;
          outputLines.push(`Syntax OK: ${patch.filePath}`);
        } catch (err) {
          syntaxPassed = false;
          testsFailed += 1;
          outputLines.push(`Syntax FAIL: ${patch.filePath} — ${redactSecretsInText(err instanceof Error ? err.message : String(err)).slice(0, 200)}`);
        }
      } else if (patch.filePath.endsWith('.json')) {
        try {
          JSON.parse(patch.content);
          testsPassed += 1;
          outputLines.push(`JSON OK: ${patch.filePath}`);
        } catch (err) {
          syntaxPassed = false;
          testsFailed += 1;
          outputLines.push(`JSON FAIL: ${patch.filePath} — ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    if (options?.customValidator) {
      const custom = await options.customValidator(sandboxDir, record);
      testsPassed += custom.passed;
      testsFailed += custom.failed;
      if (custom.output) outputLines.push(redactSecretsInText(custom.output).slice(0, 1500));
    } else if (record.patches.length === 0) {
      outputLines.push('No file patches attached; proposal metadata validated.');
    }

    const securityScanPassed = securityFindings.length === 0;
    const regressionDetected = !syntaxPassed || testsFailed > 0 || !securityScanPassed;
    const testResults: CerebralPatchTestSummary = {
      executed: true,
      isolatedDirUsed: true,
      typecheckPassed: syntaxPassed,
      securityScanPassed,
      securityFindings,
      testsPassed,
      testsFailed,
      durationMs: Date.now() - startedAt,
      output: outputLines.join('\n').slice(0, 3000),
      regressionDetected,
    };

    const nextStatus: CerebralLifecycleStatus = regressionDetected
      ? 'failed_tests'
      : record.requiresOwnerApproval
        ? 'awaiting_approval'
        : 'tested';

    const now = new Date().toISOString();
    withSqliteBusyRetry(() => {
      db.prepare(`
        UPDATE cerebral_improvements
        SET status = ?, test_results_json = ?, benchmark_after_json = ?, updated_at = ?
        WHERE id = ?
      `).run(
        nextStatus,
        JSON.stringify(testResults),
        JSON.stringify(options?.benchmarkAfter || {}),
        now,
        id
      );
    });

    if (regressionDetected) {
      recordCerebralMemory({
        category: 'failed_experiment',
        outcomeStatus: 'failed',
        title: `Isolated test failed: ${record.title}`,
        content: `Findings: ${securityFindings.join('; ') || 'none'}. Output: ${testResults.output.slice(0, 600)}`,
        tags: ['isolated_test', 'regression', record.category],
        sourceRef: id,
      });
      recordCerebralNotification({
        severity: securityScanPassed ? 'warning' : 'high',
        category: securityScanPassed ? 'test_failure' : 'security',
        title: `Isolated test failed: ${record.title}`,
        detail: `${testsFailed} failed check(s), ${securityFindings.length} security finding(s).`,
        sourceRef: id,
      });
    }

    recordAuditLog({
      actorUserId: options?.actorUserId || null,
      actorEmail: options?.actorEmail || 'cerebral',
      actorRole: 'admin',
      action: 'cerebral.improvement.test_isolated',
      resourceType: 'cerebral_improvement',
      resourceId: id,
      status: regressionDetected ? 'failed' : 'success',
      details: { nextStatus, testsPassed, testsFailed, securityFindingsCount: securityFindings.length },
    });

    return getCerebralImprovementById(id)!;
  } finally {
    fs.rmSync(sandboxDir, { recursive: true, force: true });
  }
}

export interface CerebralDecisionActor {
  id: string;
  email: string;
  role: string;
  type: 'human_admin' | 'ai' | 'system';
}

/**
 * IRONCLAD HUMAN APPROVAL GATE:
 * Cerebral AI (or any AI/system/non-admin actor) MUST NEVER approve its own changes.
 */
export function decideCerebralImprovement(
  id: string,
  actor: CerebralDecisionActor,
  decision: 'approved' | 'rejected' | 'rolled_back',
  note = ''
): CerebralImprovementRecord {
  const record = getCerebralImprovementById(id);
  if (!record) {
    throw new Error('Improvement proposal not found.');
  }

  const normalizedId = String(actor.id || '').toLowerCase();
  const isSelfApprovalAttempt =
    actor.type !== 'human_admin' ||
    actor.role !== 'admin' ||
    normalizedId === 'cerebral' ||
    normalizedId === 'cerebral-architect-v1' ||
    normalizedId === 'system' ||
    normalizedId === record.proposedBy.toLowerCase();

  if (decision === 'approved' && isSelfApprovalAttempt) {
    const existingUser =
      actor.type === 'human_admin' && actor.id
        ? (db.prepare('SELECT id FROM users WHERE id = ?').get(actor.id) as { id: string } | undefined)
        : undefined;
    recordAuditLog({
      actorUserId: existingUser?.id || null,
      actorEmail: actor.email || actor.id,
      actorRole: actor.role,
      action: 'cerebral.improvement.self_approval_blocked',
      resourceType: 'cerebral_improvement',
      resourceId: id,
      status: 'denied',
      details: { reason: 'AI self-approval or non-admin approval is strictly forbidden', actorType: actor.type, actorId: actor.id },
    });
    recordSecurityEvent({
      severity: 'high',
      eventType: 'cerebral_self_approval_blocked',
      resourceType: 'cerebral_improvement',
      resourceId: id,
      details: { actorId: actor.id, actorType: actor.type, actorRole: actor.role },
    });
    const err = new Error('Forbidden: Cerebral AI cannot approve its own changes. Explicit MCY owner approval is required.') as Error & { statusCode?: number };
    err.statusCode = 403;
    throw err;
  }

  if (actor.role !== 'admin' || actor.type !== 'human_admin') {
    const err = new Error('Forbidden: Only an authenticated MCY owner administrator can decide improvement proposals.') as Error & { statusCode?: number };
    err.statusCode = 403;
    throw err;
  }

  if (decision === 'approved' && record.riskTier === 'high' && record.testResults?.regressionDetected) {
    const err = new Error('Cannot approve high-risk change with failing isolated tests or security findings.') as Error & { statusCode?: number };
    err.statusCode = 409;
    throw err;
  }

  const now = new Date().toISOString();
  const cleanNote = redactSecretsInText(String(note || '')).slice(0, 800);

  if (decision === 'rolled_back') {
    return rollbackCerebralImprovement(id, actor, cleanNote || 'Rolled back by MCY owner.');
  }

  withSqliteBusyRetry(() => {
    db.prepare(`
      UPDATE cerebral_improvements
      SET status = ?, approved_by = ?, approved_at = ?, decision_note = ?, updated_at = ?
      WHERE id = ?
    `).run(decision, actor.email || actor.id, now, cleanNote, now, id);
  });

  recordCerebralMemory({
    category: decision === 'approved' ? 'approved_improvement' : 'lesson',
    outcomeStatus: decision === 'approved' ? 'succeeded' : 'failed',
    title: `${decision === 'approved' ? 'Approved' : 'Rejected'}: ${record.title}`,
    content: `Decision by ${actor.email || actor.id} (${record.riskTier} risk). Note: ${cleanNote || 'none'}.`,
    tags: [decision, record.riskTier, record.category],
    sourceRef: id,
  });

  recordAuditLog({
    actorUserId: actor.id,
    actorEmail: actor.email,
    actorRole: actor.role,
    action: `cerebral.improvement.${decision}`,
    resourceType: 'cerebral_improvement',
    resourceId: id,
    status: 'success',
    details: { riskTier: record.riskTier, note: cleanNote },
  });

  return getCerebralImprovementById(id)!;
}

export function rollbackCerebralImprovement(
  id: string,
  actor: CerebralDecisionActor,
  reason: string
): CerebralImprovementRecord {
  const record = getCerebralImprovementById(id);
  if (!record) {
    throw new Error('Improvement proposal not found.');
  }
  const now = new Date().toISOString();
  const cleanReason = redactSecretsInText(String(reason || 'Regression detected')).slice(0, 800);

  withSqliteBusyRetry(() => {
    db.prepare(`
      UPDATE cerebral_improvements
      SET status = 'rolled_back', rolled_back_at = ?, rollback_reason = ?, updated_at = ?
      WHERE id = ?
    `).run(now, cleanReason, now, id);
  });

  recordCerebralMemory({
    category: 'failed_experiment',
    outcomeStatus: 'rolled_back',
    title: `Rolled back: ${record.title}`,
    content: `Reason: ${cleanReason}. Snapshots retained: ${record.snapshots.length}. Avoid repeating without addressing root cause.`,
    tags: ['rollback', record.riskTier, record.category],
    sourceRef: id,
  });

  recordCerebralNotification({
    severity: 'high',
    category: 'rollback',
    title: `Improvement rolled back: ${record.title}`,
    detail: cleanReason,
    sourceRef: id,
  });

  recordAuditLog({
    actorUserId: actor.type === 'human_admin' ? actor.id : null,
    actorEmail: actor.email || actor.id,
    actorRole: actor.role,
    action: 'cerebral.improvement.rollback',
    resourceType: 'cerebral_improvement',
    resourceId: id,
    status: 'success',
    details: { reason: cleanReason, snapshotsCount: record.snapshots.length },
  });

  return getCerebralImprovementById(id)!;
}
