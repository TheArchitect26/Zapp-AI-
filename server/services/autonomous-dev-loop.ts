import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { db, withSqliteBusyRetry } from '../db.ts';
import { resolveUserIntegrationCredential } from './connections.ts';
import { safeFetchHttps, redactSecretsInText } from '../tools/security.ts';
import { recordAuditLog } from './audit-service.ts';
import { recordSecurityEvent } from './security-events.ts';
import { recordQcEvaluation } from './quality-control.ts';
import { createTechnicalMemory } from './technical-memory.ts';
import { recordIncident, updateIncidentStatus } from './incident-monitor.ts';

export interface FilePatchOperation {
  filePath: string;
  action: 'create' | 'modify';
  content: string;
}

export interface DevLoopTestResult {
  typecheckExecuted: boolean;
  typecheckPassed: boolean;
  typecheckDurationMs: number;
  typecheckOutput: string;
  testsExecuted: boolean;
  testFiles: string[];
  testsPassedCount: number;
  testsFailedCount: number;
  testDurationMs: number;
  testOutput: string;
  securityScanPassed: boolean;
  securityFindings: string[];
}

export interface QaVerificationResult {
  verdict: 'pass' | 'revise' | 'fail';
  qcEvaluationId: string;
  checkedAt: string;
  checks: Record<string, boolean>;
  reasons: string[];
}

export interface DevLoopRun {
  id: string;
  userId: string;
  incidentId: string | null;
  title: string;
  status:
    | 'queued'
    | 'planning'
    | 'patching'
    | 'testing'
    | 'qa_review'
    | 'pr_ready'
    | 'approved'
    | 'rejected'
    | 'rolled_back'
    | 'failed';
  sandboxPath: string;
  gitBranch: string;
  gitBaseCommit: string;
  gitCommitSha: string;
  versionTag: string;
  parentVersionTag: string;
  changedFiles: string[];
  diffPatch: string;
  implementationPlan: string;
  testResults: DevLoopTestResult | Record<string, never>;
  qaVerification: QaVerificationResult | Record<string, never>;
  benchmark: Record<string, unknown>;
  prUrl: string;
  prNumber: number | null;
  prStatus: string;
  retryCount: number;
  maxRetries: number;
  errorSummary: string;
  approvedBy: string | null;
  approvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DevCapabilitiesReport {
  gitAvailable: boolean;
  gitVersion: string;
  workspaceIsGitRepo: boolean;
  nodeVersion: string;
  tscAvailable: boolean;
  tsxAvailable: boolean;
  eslintAvailable: boolean;
  githubTokenConfigured: boolean;
  isolatedSandboxRoot: string;
  liveAutoDeployEnabled: false;
}

const WORKSPACE_ROOT = path.resolve(process.cwd());
const SANDBOX_BASE_DIR = path.resolve(WORKSPACE_ROOT, 'data', 'dev-sandbox');
const COPY_TARGETS = [
  'server.ts',
  'server',
  'src',
  'shared',
  'quant_core',
  'sandbox-worker',
  'tests',
  'scripts',
  'docs',
  'package.json',
  'tsconfig.json',
  'vite.config.ts',
  'eslint.config.mjs',
  'capacitor.config.ts',
  'index.html',
  'metadata.json',
];

const PROTECTED_PATH_PATTERNS: RegExp[] = [
  /^quant_core\/risk_execution_engine\.py$/,
  /^server\/services\/risk-engine\.ts$/,
  /^server\/tools\/risk-policy\.ts$/,
  /^server\/services\/autonomous-dev-loop\.ts$/,
  /^server\/auth\.ts$/,
  /^server\/security\//,
  /^\.env/i,
  /^data\//,
  /^node_modules\//,
];

const SECRET_PATTERN =
  /(?:AIza[0-9A-Za-z_-]{20,}|sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)/;

const RISKY_PATCH_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'Hardcoded credential pattern', regex: SECRET_PATTERN },
  { label: 'Shell execution enabled', regex: /\bshell\s*:\s*true\b/ },
  { label: 'Disabled TLS verification', regex: /rejectUnauthorized\s*:\s*false/ },
  { label: 'Dynamic eval/Function', regex: /\b(?:eval|new\s+Function)\s*\(/ },
  { label: 'Raw HTML injection sink', regex: /\b(?:dangerouslySetInnerHTML|innerHTML\s*=)\b/ },
];

interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
}

function runCommandSafe(
  bin: string,
  args: string[],
  cwd: string,
  timeoutMs = 30_000
): Promise<ExecResult> {
  const started = Date.now();
  return new Promise<ExecResult>((resolve) => {
    const child = spawn(bin, args, {
      cwd,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH || '/usr/bin:/bin',
        NODE_ENV: 'test',
        CI: '1',
      },
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      timedOut = true;
      child.kill('SIGKILL');
      resolve({
        code: 124,
        stdout: redactSecretsInText(stdout).slice(0, 12_000),
        stderr: `Command timed out after ${timeoutMs}ms`,
        durationMs: Date.now() - started,
        timedOut: true,
      });
    }, timeoutMs);

    child.stdout.on('data', (c) => {
      if (stdout.length < 40_000) stdout += c.toString('utf8');
    });
    child.stderr.on('data', (c) => {
      if (stderr.length < 20_000) stderr += c.toString('utf8');
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        code: 127,
        stdout: '',
        stderr: err.message,
        durationMs: Date.now() - started,
        timedOut: false,
      });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        code: code ?? 1,
        stdout: redactSecretsInText(stdout).slice(0, 12_000),
        stderr: redactSecretsInText(stderr).slice(0, 8_000),
        durationMs: Date.now() - started,
        timedOut: false,
      });
    });
  });
}

function rowToRun(r: Record<string, unknown>): DevLoopRun {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    incidentId: r.incident_id ? String(r.incident_id) : null,
    title: String(r.title),
    status: r.status as DevLoopRun['status'],
    sandboxPath: String(r.sandbox_path || ''),
    gitBranch: String(r.git_branch || ''),
    gitBaseCommit: String(r.git_base_commit || ''),
    gitCommitSha: String(r.git_commit_sha || ''),
    versionTag: String(r.version_tag || ''),
    parentVersionTag: String(r.parent_version_tag || ''),
    changedFiles: JSON.parse(String(r.changed_files_json || '[]')),
    diffPatch: String(r.diff_patch || ''),
    implementationPlan: String(r.implementation_plan || ''),
    testResults: JSON.parse(String(r.test_results_json || '{}')),
    qaVerification: JSON.parse(String(r.qa_verification_json || '{}')),
    benchmark: JSON.parse(String(r.benchmark_json || '{}')),
    prUrl: String(r.pr_url || ''),
    prNumber: r.pr_number !== null && r.pr_number !== undefined ? Number(r.pr_number) : null,
    prStatus: String(r.pr_status || 'local_only'),
    retryCount: Number(r.retry_count || 0),
    maxRetries: Number(r.max_retries || 2),
    errorSummary: String(r.error_summary || ''),
    approvedBy: r.approved_by ? String(r.approved_by) : null,
    approvedAt: r.approved_at ? String(r.approved_at) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

export async function probeDevCapabilities(userId: string): Promise<DevCapabilitiesReport> {
  const gitVer = await runCommandSafe('git', ['--version'], WORKSPACE_ROOT, 5000);
  const gitRepo = await runCommandSafe('git', ['rev-parse', '--is-inside-work-tree'], WORKSPACE_ROOT, 5000);
  const ghCred = resolveUserIntegrationCredential(userId, 'github', ['GITHUB_TOKEN']);
  const tscBin = path.join(WORKSPACE_ROOT, 'node_modules', '.bin', 'tsc');
  const tsxBin = path.join(WORKSPACE_ROOT, 'node_modules', '.bin', 'tsx');
  const eslintBin = path.join(WORKSPACE_ROOT, 'node_modules', '.bin', 'eslint');

  return {
    gitAvailable: gitVer.code === 0,
    gitVersion: gitVer.stdout.trim() || 'unavailable',
    workspaceIsGitRepo: gitRepo.code === 0 && gitRepo.stdout.trim() === 'true',
    nodeVersion: process.version,
    tscAvailable: fs.existsSync(tscBin),
    tsxAvailable: fs.existsSync(tsxBin),
    eslintAvailable: fs.existsSync(eslintBin),
    githubTokenConfigured: Boolean(ghCred.credentials.accessToken),
    isolatedSandboxRoot: 'data/dev-sandbox',
    liveAutoDeployEnabled: false,
  };
}

function validateRelativePatchPath(sandboxRoot: string, relPath: string): { abs: string; normalized: string } {
  const normalized = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!normalized || normalized.includes('..') || normalized.includes('\0')) {
    throw new Error(`Invalid patch path: ${relPath}`);
  }
  const abs = path.resolve(sandboxRoot, normalized);
  if (abs !== sandboxRoot && !abs.startsWith(sandboxRoot + path.sep)) {
    throw new Error(`Patch path escapes isolated sandbox: ${relPath}`);
  }
  for (const re of PROTECTED_PATH_PATTERNS) {
    if (re.test(normalized)) {
      throw new Error(`Autonomous modification of protected security/risk/auth path is blocked: ${normalized}`);
    }
  }
  return { abs, normalized };
}

function copyFilteredRecursive(src: string, dest: string): void {
  const stat = fs.statSync(src);
  if (stat.isFile()) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    return;
  }
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'data' || entry.name === 'dist') {
      continue;
    }
    copyFilteredRecursive(path.join(src, entry.name), path.join(dest, entry.name));
  }
}

async function createIsolatedGitSandbox(runId: string): Promise<{
  sandboxPath: string;
  baseCommit: string;
  branchName: string;
}> {
  fs.mkdirSync(SANDBOX_BASE_DIR, { recursive: true });
  const sandboxPath = path.resolve(SANDBOX_BASE_DIR, runId);
  fs.mkdirSync(sandboxPath, { recursive: true });

  for (const target of COPY_TARGETS) {
    const src = path.join(WORKSPACE_ROOT, target);
    if (fs.existsSync(src)) {
      copyFilteredRecursive(src, path.join(sandboxPath, target));
    }
  }

  // Share node_modules read-only via symlink for fast real typecheck & tests
  const liveNodeModules = path.join(WORKSPACE_ROOT, 'node_modules');
  const sandboxNodeModules = path.join(sandboxPath, 'node_modules');
  if (fs.existsSync(liveNodeModules) && !fs.existsSync(sandboxNodeModules)) {
    fs.symlinkSync(liveNodeModules, sandboxNodeModules, 'dir');
  }

  // Symlink client firebase config for tsc resolution without committing it to sandbox git history
  const liveFbConfig = path.join(WORKSPACE_ROOT, 'firebase-applet-config.json');
  const sandboxFbConfig = path.join(sandboxPath, 'firebase-applet-config.json');
  if (fs.existsSync(liveFbConfig) && !fs.existsSync(sandboxFbConfig)) {
    fs.symlinkSync(liveFbConfig, sandboxFbConfig, 'file');
  }

  // Write .gitignore inside sandbox so symlinks and secrets are never committed
  fs.writeFileSync(
    path.join(sandboxPath, '.gitignore'),
    'node_modules\ndata\ndist\n.env*\nfirebase-applet-config.json\n',
    'utf8'
  );

  const branchName = `auto-fix/${runId.slice(0, 8)}`;
  const gitInit = await runCommandSafe('git', ['init', '-b', 'main'], sandboxPath, 10_000);
  if (gitInit.code !== 0) {
    await runCommandSafe('git', ['init'], sandboxPath, 10_000);
  }
  await runCommandSafe('git', ['config', 'user.email', 'autonomy-bot@zapp-ai.local'], sandboxPath, 5000);
  await runCommandSafe('git', ['config', 'user.name', 'Zapp Autonomy Engineer'], sandboxPath, 5000);
  await runCommandSafe('git', ['add', '.'], sandboxPath, 20_000);
  await runCommandSafe('git', ['commit', '-m', 'chore: baseline stable snapshot'], sandboxPath, 20_000);
  await runCommandSafe('git', ['tag', 'stable-base'], sandboxPath, 5000);
  const baseSha = (await runCommandSafe('git', ['rev-parse', 'HEAD'], sandboxPath, 5000)).stdout.trim();
  await runCommandSafe('git', ['checkout', '-b', branchName], sandboxPath, 5000);

  return { sandboxPath, baseCommit: baseSha, branchName };
}

function parseTapCounts(output: string): { passed: number; failed: number } {
  const passMatch = output.match(/#\s*pass\s+(\d+)/i);
  const failMatch = output.match(/#\s*fail\s+(\d+)/i);
  return {
    passed: passMatch ? Number(passMatch[1]) : 0,
    failed: failMatch ? Number(failMatch[1]) : 0,
  };
}

function applyValidatedPatches(sandboxPath: string, patches: FilePatchOperation[]): string[] {
  if (!Array.isArray(patches) || patches.length === 0) {
    throw new Error('At least one file patch operation is required.');
  }
  const changedFiles: string[] = [];
  for (const op of patches) {
    const { abs, normalized } = validateRelativePatchPath(sandboxPath, op.filePath);
    const exists = fs.existsSync(abs);

    // Non-negotiable QA rule: never modify or overwrite existing test files to force a green suite
    if (normalized.startsWith('tests/') && exists) {
      throw new Error(
        `QA policy violation: modifying existing test file '${normalized}' is blocked. Only new test files may be added.`
      );
    }

    if (op.action === 'modify' && !exists) {
      throw new Error(`Cannot modify missing file in sandbox: ${normalized}`);
    }
    if (op.action === 'create' && exists) {
      throw new Error(`Cannot create file that already exists: ${normalized}`);
    }

    const content = String(op.content ?? '');
    if (content.length > 200_000) {
      throw new Error(`Patch content exceeds 200KB safety cap: ${normalized}`);
    }
    if (SECRET_PATTERN.test(content)) {
      throw new Error(`Patch rejected: potential hardcoded secret detected in ${normalized}`);
    }

    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
    changedFiles.push(normalized);
  }
  return changedFiles;
}

function scanPatchesForRisks(sandboxPath: string, changedFiles: string[]): string[] {
  const findings: string[] = [];
  for (const rel of changedFiles) {
    const abs = path.resolve(sandboxPath, rel);
    if (!fs.existsSync(abs)) continue;
    const text = fs.readFileSync(abs, 'utf8');
    for (const rule of RISKY_PATCH_PATTERNS) {
      if (rule.regex.test(text)) {
        findings.push(`${rel}: ${rule.label}`);
      }
    }
  }
  return findings;
}

async function runVerificationInSandbox(
  sandboxPath: string,
  changedFiles: string[],
  requestedTestFiles: string[]
): Promise<DevLoopTestResult> {
  const tscBin = path.join(WORKSPACE_ROOT, 'node_modules', '.bin', 'tsc');
  const tsxBin = path.join(WORKSPACE_ROOT, 'node_modules', '.bin', 'tsx');

  let typecheckExecuted = false;
  let typecheckPassed = false;
  let typecheckDurationMs = 0;
  let typecheckOutput = 'tsc binary unavailable';

  if (fs.existsSync(tscBin)) {
    typecheckExecuted = true;
    const tc = await runCommandSafe(tscBin, ['--noEmit'], sandboxPath, 60_000);
    typecheckPassed = tc.code === 0;
    typecheckDurationMs = tc.durationMs;
    typecheckOutput = (tc.stdout + '\n' + tc.stderr).trim().slice(0, 4000);
  }

  // Filter test files safely within sandbox
  const safeTests = requestedTestFiles
    .map((f) => String(f || '').replace(/\\/g, '/').replace(/^\/+/, '').trim())
    .filter((f) => f.startsWith('tests/') && f.endsWith('.test.ts') && !f.includes('..'))
    .filter((f) => fs.existsSync(path.resolve(sandboxPath, f)));

  let testsExecuted = false;
  let testsPassedCount = 0;
  let testsFailedCount = 0;
  let testDurationMs = 0;
  let testOutput = 'No matching test files executed.';

  if (safeTests.length > 0 && fs.existsSync(tsxBin)) {
    testsExecuted = true;
    const tr = await runCommandSafe(tsxBin, ['--test', ...safeTests], sandboxPath, 90_000);
    const counts = parseTapCounts(tr.stdout + '\n' + tr.stderr);
    testsPassedCount = counts.passed;
    testsFailedCount = tr.code === 0 ? counts.failed : Math.max(1, counts.failed);
    testDurationMs = tr.durationMs;
    testOutput = (tr.stdout + '\n' + tr.stderr).trim().slice(0, 6000);
  }

  const securityFindings = scanPatchesForRisks(sandboxPath, changedFiles);
  return {
    typecheckExecuted,
    typecheckPassed,
    typecheckDurationMs,
    typecheckOutput,
    testsExecuted,
    testFiles: safeTests,
    testsPassedCount,
    testsFailedCount,
    testDurationMs,
    testOutput,
    securityScanPassed: securityFindings.length === 0,
    securityFindings,
  };
}

export async function executeAutonomousDevLoop(
  userId: string,
  input: {
    incidentId?: string | null;
    title: string;
    implementationPlan: string;
    patches: FilePatchOperation[];
    testFiles?: string[];
    maxRetries?: number;
  }
): Promise<DevLoopRun> {
  const title = String(input.title || '').trim().slice(0, 160);
  if (!title) throw new Error('Run title is required.');

  const runId = crypto.randomUUID();
  const now = new Date().toISOString();
  const maxRetries = Math.max(0, Math.min(3, Math.floor(input.maxRetries ?? 2)));

  withSqliteBusyRetry(() => {
    db.prepare(`
      INSERT INTO dev_loop_runs (
        id, user_id, incident_id, title, status, implementation_plan, max_retries, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'planning', ?, ?, ?, ?)
    `).run(runId, userId, input.incidentId || null, title, String(input.implementationPlan || '').slice(0, 4000), maxRetries, now, now);
  });

  try {
    const { sandboxPath, baseCommit, branchName } = await createIsolatedGitSandbox(runId);

    db.prepare(`
      UPDATE dev_loop_runs
      SET status = 'patching', sandbox_path = ?, git_branch = ?, git_base_commit = ?, parent_version_tag = 'stable-base', updated_at = ?
      WHERE id = ?
    `).run(sandboxPath, branchName, baseCommit, new Date().toISOString(), runId);

    const changedFiles = applyValidatedPatches(sandboxPath, input.patches);
    const addedTests = changedFiles.filter((f) => f.startsWith('tests/') && f.endsWith('.test.ts'));
    const testTargets = Array.from(new Set([...(input.testFiles || []), ...addedTests]));

    await runCommandSafe('git', ['add', '--', ...changedFiles], sandboxPath, 15_000);
    await runCommandSafe('git', ['commit', '-m', `fix(auto): ${title}`], sandboxPath, 15_000);
    const commitSha = (await runCommandSafe('git', ['rev-parse', 'HEAD'], sandboxPath, 5000)).stdout.trim();
    const diffPatch = (await runCommandSafe('git', ['diff', 'stable-base', 'HEAD'], sandboxPath, 15_000)).stdout.slice(
      0,
      30_000
    );

    db.prepare(`
      UPDATE dev_loop_runs
      SET status = 'testing', git_commit_sha = ?, changed_files_json = ?, diff_patch = ?, updated_at = ?
      WHERE id = ?
    `).run(commitSha, JSON.stringify(changedFiles), diffPatch, new Date().toISOString(), runId);

    const testResults = await runVerificationInSandbox(sandboxPath, changedFiles, testTargets);

    // Independent QA Agent evaluation (never trusts Engineering Agent claims)
    const qaChecks = {
      typecheck_passed: testResults.typecheckExecuted && testResults.typecheckPassed,
      tests_executed: testResults.testsExecuted && testResults.testsPassedCount > 0,
      zero_test_failures: testResults.testsFailedCount === 0,
      security_scan_clean: testResults.securityScanPassed,
      existing_tests_unmodified: true,
    };
    const reasons: string[] = [];
    if (!qaChecks.typecheck_passed) reasons.push('TypeScript verification failed or did not run.');
    if (!qaChecks.tests_executed) reasons.push('No automated tests executed with passing assertions.');
    if (!qaChecks.zero_test_failures) reasons.push(`${testResults.testsFailedCount} automated test(s) failed.`);
    if (!qaChecks.security_scan_clean) reasons.push(`Security scan flagged: ${testResults.securityFindings.join('; ')}`);

    const qaVerdict: 'pass' | 'revise' | 'fail' =
      qaChecks.typecheck_passed && qaChecks.tests_executed && qaChecks.zero_test_failures && qaChecks.security_scan_clean
        ? 'pass'
        : !qaChecks.zero_test_failures || !qaChecks.security_scan_clean
          ? 'fail'
          : 'revise';

    const qcEval = recordQcEvaluation(userId, {
      targetType: 'dev_loop_run',
      targetId: runId,
      scores: {
        correctness: qaChecks.tests_executed && qaChecks.zero_test_failures ? 92 : 45,
        security: qaChecks.security_scan_clean ? 95 : 40,
        performance: 85,
        reliability: qaChecks.typecheck_passed ? 90 : 50,
        maintainability: 85,
        resourceConsumption: 85,
        requirementsCompliance: qaVerdict === 'pass' ? 92 : 55,
      },
      testsExecuted: testResults.testsPassedCount + testResults.testsFailedCount,
      testsPassed: testResults.testsPassedCount,
      testsFailed: testResults.testsFailedCount,
      findings: reasons,
      reviewerAgent: 'independent-qa-agent',
    });

    const qaVerification: QaVerificationResult = {
      verdict: qaVerdict,
      qcEvaluationId: qcEval.id,
      checkedAt: new Date().toISOString(),
      checks: qaChecks,
      reasons,
    };

    let versionTag = '';
    const finalStatus: DevLoopRun['status'] = qaVerdict === 'pass' ? 'pr_ready' : 'failed';
    if (qaVerdict === 'pass') {
      versionTag = `candidate-${runId.slice(0, 8)}`;
      await runCommandSafe('git', ['tag', versionTag], sandboxPath, 5000);
      if (input.incidentId) {
        updateIncidentStatus(input.incidentId, 'pr_ready');
      }
      createTechnicalMemory(userId, {
        category: 'solution',
        title: `Verified isolated fix: ${title}`,
        content: `Branch ${branchName} (${commitSha.slice(0, 8)}) passed typecheck and ${testResults.testsPassedCount} test(s).`,
        tags: ['self-coding', 'qa-verified', ...changedFiles.slice(0, 4)],
        sourceRef: `dev-loop:${runId}`,
        confidence: 0.9,
      });
    } else if (reasons.length > 0) {
      recordIncident({
        sourceType: 'test_failure',
        severity: 'medium',
        component: `dev-loop:${runId.slice(0, 8)}`,
        errorMessage: `Autonomous fix verification failed: ${reasons.join(' | ')}`,
        metadata: { runId, changedFiles },
      });
    }

    const benchmark = {
      typecheckDurationMs: testResults.typecheckDurationMs,
      testDurationMs: testResults.testDurationMs,
      changedFilesCount: changedFiles.length,
      diffLines: diffPatch.split(/\r?\n/).length,
    };

    db.prepare(`
      UPDATE dev_loop_runs
      SET status = ?, version_tag = ?, test_results_json = ?, qa_verification_json = ?,
          benchmark_json = ?, error_summary = ?, updated_at = ?
      WHERE id = ?
    `).run(
      finalStatus,
      versionTag,
      JSON.stringify(testResults),
      JSON.stringify(qaVerification),
      JSON.stringify(benchmark),
      reasons.join(' | '),
      new Date().toISOString(),
      runId
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    db.prepare(`
      UPDATE dev_loop_runs SET status = 'failed', error_summary = ?, updated_at = ? WHERE id = ?
    `).run(redactSecretsInText(msg).slice(0, 1000), new Date().toISOString(), runId);
  }

  return getDevLoopRunById(runId, userId, true)!;
}

export async function retryDevLoopRun(
  runId: string,
  userId: string,
  patches: FilePatchOperation[],
  testFiles?: string[]
): Promise<DevLoopRun> {
  const existing = getDevLoopRunById(runId, userId, false);
  if (!existing) throw new Error('Dev-loop run not found or access denied.');
  if (existing.retryCount >= existing.maxRetries) {
    throw new Error(`Retry limit (${existing.maxRetries}) reached for run ${runId}.`);
  }
  if (!existing.sandboxPath || !fs.existsSync(existing.sandboxPath)) {
    throw new Error('Isolated sandbox directory no longer exists.');
  }

  const nextRetry = existing.retryCount + 1;
  const changedFiles = applyValidatedPatches(existing.sandboxPath, patches);
  const allChanged = Array.from(new Set([...existing.changedFiles, ...changedFiles]));
  const testTargets = Array.from(
    new Set([...(testFiles || []), ...allChanged.filter((f) => f.startsWith('tests/') && f.endsWith('.test.ts'))])
  );

  await runCommandSafe('git', ['add', '--', ...changedFiles], existing.sandboxPath, 15_000);
  await runCommandSafe('git', ['commit', '-m', `fix(auto-retry-${nextRetry}): ${existing.title}`], existing.sandboxPath, 15_000);
  const commitSha = (await runCommandSafe('git', ['rev-parse', 'HEAD'], existing.sandboxPath, 5000)).stdout.trim();
  const diffPatch = (
    await runCommandSafe('git', ['diff', 'stable-base', 'HEAD'], existing.sandboxPath, 15_000)
  ).stdout.slice(0, 30_000);

  const testResults = await runVerificationInSandbox(existing.sandboxPath, allChanged, testTargets);
  const passed =
    testResults.typecheckExecuted &&
    testResults.typecheckPassed &&
    testResults.testsExecuted &&
    testResults.testsPassedCount > 0 &&
    testResults.testsFailedCount === 0 &&
    testResults.securityScanPassed;

  const reasons: string[] = [];
  if (!testResults.typecheckPassed) reasons.push('TypeScript check failed.');
  if (!testResults.testsExecuted || testResults.testsPassedCount === 0) reasons.push('No passing tests executed.');
  if (testResults.testsFailedCount > 0) reasons.push(`${testResults.testsFailedCount} test(s) failed.`);
  if (!testResults.securityScanPassed) reasons.push(`Security findings: ${testResults.securityFindings.join('; ')}`);

  const qcEval = recordQcEvaluation(userId, {
    targetType: 'dev_loop_run',
    targetId: runId,
    scores: {
      correctness: passed ? 92 : 45,
      security: testResults.securityScanPassed ? 95 : 40,
      performance: 85,
      reliability: testResults.typecheckPassed ? 90 : 50,
      maintainability: 85,
      resourceConsumption: 85,
      requirementsCompliance: passed ? 92 : 55,
    },
    testsExecuted: testResults.testsPassedCount + testResults.testsFailedCount,
    testsPassed: testResults.testsPassedCount,
    testsFailed: testResults.testsFailedCount,
    findings: reasons,
    reviewerAgent: 'independent-qa-agent',
  });

  let versionTag = existing.versionTag;
  if (passed) {
    versionTag = `candidate-${runId.slice(0, 8)}-r${nextRetry}`;
    await runCommandSafe('git', ['tag', versionTag], existing.sandboxPath, 5000);
  }

  db.prepare(`
    UPDATE dev_loop_runs
    SET status = ?, git_commit_sha = ?, version_tag = ?, changed_files_json = ?, diff_patch = ?,
        test_results_json = ?, qa_verification_json = ?, retry_count = ?, error_summary = ?, updated_at = ?
    WHERE id = ?
  `).run(
    passed ? 'pr_ready' : 'failed',
    commitSha,
    versionTag,
    JSON.stringify(allChanged),
    diffPatch,
    JSON.stringify(testResults),
    JSON.stringify({
      verdict: passed ? 'pass' : 'fail',
      qcEvaluationId: qcEval.id,
      checkedAt: new Date().toISOString(),
      checks: {
        typecheck_passed: testResults.typecheckPassed,
        tests_executed: testResults.testsExecuted,
        zero_test_failures: testResults.testsFailedCount === 0,
        security_scan_clean: testResults.securityScanPassed,
      },
      reasons,
    }),
    nextRetry,
    reasons.join(' | '),
    new Date().toISOString(),
    runId
  );

  return getDevLoopRunById(runId, userId, true)!;
}

export async function createGithubPullRequestForRun(
  runId: string,
  userId: string,
  isAdmin: boolean,
  params: { owner: string; repo: string; baseBranch?: string }
): Promise<{ status: string; prUrl?: string; prNumber?: number; message: string }> {
  const run = getDevLoopRunById(runId, userId, isAdmin);
  if (!run) throw new Error('Dev-loop run not found or access denied.');
  if (run.status !== 'pr_ready' && run.status !== 'approved') {
    throw new Error('Only QA-verified runs (pr_ready or approved) can open a pull request.');
  }

  const ghCred = resolveUserIntegrationCredential(userId, 'github', ['GITHUB_TOKEN']);
  const token = ghCred.credentials.accessToken;
  if (!token) {
    return {
      status: 'requires_credentials',
      message:
        'No GitHub token configured. Connect GitHub in Integrations or set GITHUB_TOKEN. Verified local branch and diff patch remain stored safely.',
    };
  }

  const owner = String(params.owner || '').trim();
  const repo = String(params.repo || '').trim();
  if (!/^[a-zA-Z0-9._-]+$/.test(owner) || !/^[a-zA-Z0-9._-]+$/.test(repo)) {
    throw new Error('Valid GitHub owner and repo identifiers are required.');
  }

  const res = await safeFetchHttps(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`, {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'ZappAI-AutonomyPR/1.0',
    },
    body: JSON.stringify({
      title: `[Auto-Fix] ${run.title}`,
      head: run.gitBranch,
      base: params.baseBranch || 'main',
      body: `## Automated Verified Fix\n\n- Run ID: \`${run.id}\`\n- Branch: \`${run.gitBranch}\`\n- Commit: \`${run.gitCommitSha}\`\n- Changed files: ${run.changedFiles.map((f) => `\`${f}\``).join(', ')}\n\n*Push branch \`${run.gitBranch}\` from isolated sandbox before merge.*`,
    }),
  });

  const data = (await res.json().catch(() => ({}))) as { html_url?: string; number?: number; message?: string };
  if (!res.ok) {
    return {
      status: 'github_api_error',
      message: data.message || `GitHub API returned HTTP ${res.status}. Ensure branch '${run.gitBranch}' exists on remote.`,
    };
  }

  db.prepare(`UPDATE dev_loop_runs SET pr_url = ?, pr_number = ?, pr_status = 'open', updated_at = ? WHERE id = ?`).run(
    data.html_url || '',
    data.number ?? null,
    new Date().toISOString(),
    run.id
  );
  return { status: 'created', prUrl: data.html_url, prNumber: data.number, message: 'GitHub pull request opened.' };
}

export async function decideDevLoopRun(params: {
  runId: string;
  decision: 'approve' | 'reject' | 'rollback';
  actorUserId: string;
  actorEmail: string;
  actorRole: string;
  actorAgentId?: string | null;
}): Promise<DevLoopRun> {
  if (params.actorAgentId) {
    recordSecurityEvent({
      severity: 'critical',
      eventType: 'dev_loop_agent_approval_blocked',
      userId: params.actorUserId,
      resourceType: 'dev_loop_run',
      resourceId: params.runId,
      details: { actorAgentId: params.actorAgentId, decision: params.decision },
    });
    throw new Error('AI agents cannot approve or roll back production promotion requests.');
  }
  if (params.actorRole !== 'admin') {
    throw new Error('Administrator approval is required for production promotion or rollback.');
  }

  const run = getDevLoopRunById(params.runId, params.actorUserId, true);
  if (!run) throw new Error('Dev-loop run not found.');

  if (params.decision === 'approve') {
    const qa = run.qaVerification as Partial<QaVerificationResult>;
    if (qa.verdict !== 'pass') {
      throw new Error('Cannot approve a run that has not passed independent QA verification.');
    }
    if (run.sandboxPath && fs.existsSync(run.sandboxPath)) {
      await runCommandSafe('git', ['tag', `approved-${run.id.slice(0, 8)}`], run.sandboxPath, 5000);
    }
  } else if (params.decision === 'rollback') {
    if (run.sandboxPath && fs.existsSync(run.sandboxPath)) {
      await runCommandSafe('git', ['checkout', 'stable-base'], run.sandboxPath, 5000);
    }
  }

  const nextStatus: DevLoopRun['status'] =
    params.decision === 'approve' ? 'approved' : params.decision === 'reject' ? 'rejected' : 'rolled_back';
  const now = new Date().toISOString();

  db.prepare(`
    UPDATE dev_loop_runs
    SET status = ?, approved_by = ?, approved_at = ?, updated_at = ?
    WHERE id = ?
  `).run(nextStatus, params.actorUserId, params.decision === 'approve' ? now : run.approvedAt, now, run.id);

  recordAuditLog({
    actorUserId: params.actorUserId,
    actorEmail: params.actorEmail,
    actorRole: params.actorRole,
    action: `dev_loop.${params.decision}`,
    resourceType: 'dev_loop_run',
    resourceId: run.id,
    status: 'success',
    details: { gitBranch: run.gitBranch, versionTag: run.versionTag, nextStatus },
  });

  return getDevLoopRunById(run.id, params.actorUserId, true)!;
}

export function listDevLoopRuns(userId: string, isAdmin: boolean, limit = 30): DevLoopRun[] {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const rows = isAdmin
    ? (db.prepare(`SELECT * FROM dev_loop_runs ORDER BY created_at DESC LIMIT ?`).all(safeLimit) as Array<Record<string, unknown>>)
    : (db
        .prepare(`SELECT * FROM dev_loop_runs WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`)
        .all(userId, safeLimit) as Array<Record<string, unknown>>);
  return rows.map(rowToRun);
}

export function getDevLoopRunById(id: string, userId: string, isAdmin: boolean): DevLoopRun | null {
  const row = isAdmin
    ? (db.prepare(`SELECT * FROM dev_loop_runs WHERE id = ?`).get(id) as Record<string, unknown> | undefined)
    : (db
        .prepare(`SELECT * FROM dev_loop_runs WHERE id = ? AND user_id = ?`)
        .get(id, userId) as Record<string, unknown> | undefined);
  return row ? rowToRun(row) : null;
}
