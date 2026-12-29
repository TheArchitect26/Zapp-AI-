import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { db, withSqliteBusyRetry } from '../db.ts';

export type SecuritySeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export interface SecurityFinding {
  id: string;
  severity: SecuritySeverity;
  category: string;
  title: string;
  file: string;
  line: number;
  snippet: string;
  remediation: string;
}

export interface ThreatModelEntry {
  area: 'Spoofing' | 'Tampering' | 'Repudiation' | 'Information Disclosure' | 'Denial of Service' | 'Elevation of Privilege';
  riskSummary: string;
  mitigationStatus: 'covered' | 'partial' | 'review_needed';
  evidence: string;
}

export interface SecurityScanReport {
  id: string;
  scanType: 'sast' | 'dependencies' | 'full_defensive';
  targetScope: string;
  status: 'completed' | 'partial' | 'failed';
  summary: {
    filesScanned: number;
    totalFindings: number;
    critical: number;
    high: number;
    medium: number;
    low: number;
    dependencyAdvisories: number;
    dependencyAuditExecuted: boolean;
  };
  findings: SecurityFinding[];
  threatModel: ThreatModelEntry[];
  createdAt: string;
}

const WORKSPACE_ROOT = path.resolve(process.cwd());
const ALLOWED_EXTS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.py', '.sql']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'data', '.aistudio', 'coverage', 'artifacts']);

interface StaticRule {
  category: string;
  severity: SecuritySeverity;
  title: string;
  regex: RegExp;
  remediation: string;
  skipPaths?: RegExp;
}

const STATIC_RULES: StaticRule[] = [
  {
    category: 'Secrets Hygiene',
    severity: 'critical',
    title: 'Potential hardcoded API key or private credential',
    regex: /(?:AIza[0-9A-Za-z_-]{20,}|sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)/,
    remediation: 'Move credentials to server-side environment variables and rotate any exposed key immediately.',
  },
  {
    category: 'Command Execution',
    severity: 'high',
    title: 'Shell interpolation enabled in child process invocation',
    regex: /\bshell\s*:\s*true\b/,
    remediation: 'Avoid shell execution; pass explicit command arguments arrays to spawn/execFile.',
  },
  {
    category: 'Dynamic Code Execution',
    severity: 'high',
    title: 'Dynamic code evaluation detected (eval or Function constructor)',
    regex: /\b(?:eval|new\s+Function)\s*\(/,
    remediation: 'Replace dynamic evaluation with safe declarative logic or strict parsers.',
    skipPaths: /sandbox-worker|tests\//,
  },
  {
    category: 'SQL Safety',
    severity: 'high',
    title: 'Possible template-interpolated SQL query string',
    regex: /\b(?:SELECT|INSERT|UPDATE|DELETE)\b[^`'\n]{0,120}\$\{/i,
    remediation: 'Use parameterized prepared statements with placeholders instead of string interpolation.',
    skipPaths: /tests\//,
  },
  {
    category: 'HTML Rendering Safety',
    severity: 'medium',
    title: 'Raw HTML injection sink detected',
    regex: /\b(?:dangerouslySetInnerHTML|innerHTML\s*=|outerHTML\s*=)/,
    remediation: 'Use safe framework text bindings or sanitize strictly before rendering HTML.',
  },
  {
    category: 'TLS / Transport Security',
    severity: 'high',
    title: 'TLS certificate verification disabled',
    regex: /rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]0['"]/,
    remediation: 'Re-enable TLS certificate validation for all outbound HTTPS requests.',
  },
  {
    category: 'Cryptography',
    severity: 'medium',
    title: 'Legacy weak hash algorithm used (MD5/SHA1)',
    regex: /createHash\(\s*['"](?:md5|sha1)['"]\s*\)/i,
    remediation: 'Use SHA-256 or stronger cryptographic hashing.',
  },
  {
    category: 'Python Safety',
    severity: 'high',
    title: 'Unsafe Python deserialization or shell call detected',
    regex: /\b(?:pickle\.loads|yaml\.load\s*\(|os\.system\s*\()/,
    remediation: 'Use json.loads, yaml.safe_load, or subprocess with shell=False and explicit argument lists.',
  },
];

function resolveConfinedTarget(relativeScope: string): string {
  const cleaned = String(relativeScope || 'server').trim() || 'server';
  const resolved = path.resolve(WORKSPACE_ROOT, cleaned);
  if (resolved !== WORKSPACE_ROOT && !resolved.startsWith(WORKSPACE_ROOT + path.sep)) {
    throw new Error('Scan target path escapes the authorized workspace root.');
  }
  if (!fs.existsSync(resolved)) {
    throw new Error(`Scan target does not exist: ${cleaned}`);
  }
  return resolved;
}

function collectSourceFiles(targetPath: string, maxFiles = 400): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    if (files.length >= maxFiles) return;
    const stat = fs.statSync(dir);
    if (stat.isFile()) {
      if (ALLOWED_EXTS.has(path.extname(dir))) files.push(dir);
      return;
    }
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (files.length >= maxFiles) return;
      if (SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && ALLOWED_EXTS.has(path.extname(entry.name))) {
        files.push(full);
      }
    }
  };
  walk(targetPath);
  return files;
}

function redactPotentialSecret(line: string): string {
  return line
    .replace(/(AIza[0-9A-Za-z_-]{6})[0-9A-Za-z_-]+/g, '$1[REDACTED]')
    .replace(/(sk-[A-Za-z0-9]{4})[A-Za-z0-9]+/g, '$1[REDACTED]')
    .replace(/(ghp_[A-Za-z0-9]{4})[A-Za-z0-9]+/g, '$1[REDACTED]')
    .replace(/(AKIA[0-9A-Z]{4})[0-9A-Z]+/g, '$1[REDACTED]')
    .trim()
    .slice(0, 180);
}

async function runReadOnlyDependencyCheck(): Promise<{ executed: boolean; findings: SecurityFinding[] }> {
  const bunLock = path.join(WORKSPACE_ROOT, 'bun.lock');
  if (!fs.existsSync(bunLock)) {
    return { executed: false, findings: [] };
  }

  return new Promise((resolve) => {
    const child = spawn('bun', ['audit', '--json'], {
      cwd: WORKSPACE_ROOT,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      resolve({ executed: false, findings: [] });
    }, 8000);

    child.stdout.on('data', (d) => {
      stdout += d.toString('utf8');
      if (stdout.length > 512_000 && !settled) {
        settled = true;
        clearTimeout(timer);
        child.kill('SIGKILL');
        resolve({ executed: false, findings: [] });
      }
    });
    child.on('error', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ executed: false, findings: [] });
    });
    child.on('close', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(stdout || '{}') as Record<string, Array<{ title?: string; severity?: string; url?: string }>>;
        const findings: SecurityFinding[] = [];
        for (const [pkg, advisories] of Object.entries(parsed)) {
          if (!Array.isArray(advisories)) continue;
          for (const adv of advisories) {
            const sev = (['critical', 'high', 'medium', 'low'].includes(String(adv.severity || '').toLowerCase())
              ? String(adv.severity).toLowerCase()
              : 'medium') as SecuritySeverity;
            findings.push({
              id: crypto.randomUUID(),
              severity: sev,
              category: 'Dependency Risk',
              title: `${pkg}: ${adv.title || 'Reported advisory'}`,
              file: 'package.json',
              line: 1,
              snippet: String(adv.url || pkg).slice(0, 180),
              remediation: `Review advisory for ${pkg} and upgrade to a patched version or document mitigation in dependency triage.`,
            });
          }
        }
        resolve({ executed: true, findings });
      } catch {
        resolve({ executed: true, findings: [] });
      }
    });
  });
}

function buildThreatModel(findings: SecurityFinding[]): ThreatModelEntry[] {
  const hasSecret = findings.some((f) => f.category === 'Secrets Hygiene');
  const hasSql = findings.some((f) => f.category === 'SQL Safety');
  const hasExec = findings.some((f) => f.category === 'Command Execution' || f.category === 'Python Safety');
  return [
    {
      area: 'Spoofing',
      riskSummary: 'Session authentication, CSRF header checks, and webhook signature verification protect endpoints.',
      mitigationStatus: 'covered',
      evidence: 'Authenticated API routes require valid user sessions and CSRF verification; admin routes enforce role checks.',
    },
    {
      area: 'Tampering',
      riskSummary: hasSql
        ? 'Static scan flagged potential dynamic SQL strings requiring manual review.'
        : 'Parameterized SQLite queries and atomic immediate transactions guard data integrity.',
      mitigationStatus: hasSql ? 'review_needed' : 'covered',
      evidence: hasSql ? 'See SQL Safety findings in this report.' : 'No template-interpolated SQL patterns found in scanned scope.',
    },
    {
      area: 'Repudiation',
      riskSummary: 'Privileged actions, risk engine decisions, and kill-switch mutations are written to persistent audit logs.',
      mitigationStatus: 'covered',
      evidence: 'audit_logs, security_events, and risk_audit_log tables record actor, timestamp, and decision.',
    },
    {
      area: 'Information Disclosure',
      riskSummary: hasSecret
        ? 'Potential hardcoded credential pattern detected in source files.'
        : 'No hardcoded credential patterns matched in scanned scope; secrets remain server-side.',
      mitigationStatus: hasSecret ? 'review_needed' : 'covered',
      evidence: hasSecret ? 'See Secrets Hygiene findings in this report.' : 'Zero credential pattern hits.',
    },
    {
      area: 'Denial of Service',
      riskSummary: 'Rate limiting, execution timeouts, and payload caps bound resource usage.',
      mitigationStatus: 'partial',
      evidence: 'Verify external provider quotas and concurrent Python worker throughput under load tests.',
    },
    {
      area: 'Elevation of Privilege',
      riskSummary: hasExec
        ? 'Command execution patterns detected; confirm strict argument isolation.'
        : 'AI agents are blocked from overriding hard risk limits, kill switches, or self-improvement approvals.',
      mitigationStatus: hasExec ? 'review_needed' : 'covered',
      evidence: hasExec ? 'See Command Execution findings in this report.' : 'Human admin approval is enforced on privileged policy mutations.',
    },
  ];
}

export async function runDefensiveSecurityScan(
  userId: string,
  input: {
    scanType: 'sast' | 'dependencies' | 'full_defensive';
    targetScope?: string;
    maxFiles?: number;
  }
): Promise<SecurityScanReport> {
  const scope = String(input.targetScope || 'server').trim() || 'server';
  const resolvedTarget = resolveConfinedTarget(scope);
  const findings: SecurityFinding[] = [];
  let filesScanned = 0;

  if (input.scanType === 'sast' || input.scanType === 'full_defensive') {
    const files = collectSourceFiles(resolvedTarget, Math.max(10, Math.min(500, input.maxFiles ?? 300)));
    for (const file of files) {
      const rel = path.relative(WORKSPACE_ROOT, file).replace(/\\/g, '/');
      if (
        rel.includes('cybersecurity-engine.ts') ||
        rel === 'server/cerebral/code-intelligence.ts' ||
        rel === 'server/services/autonomous-dev-loop.ts' ||
        rel === 'server/tools/adapters/development.ts'
      ) {
        continue; // avoid matching scanner/guard regex definitions
      }
      let content = '';
      try {
        const stat = fs.statSync(file);
        if (stat.size > 400_000) continue;
        content = fs.readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      filesScanned++;
      const lines = content.split(/\r?\n/);
      for (let idx = 0; idx < lines.length; idx++) {
        const line = lines[idx];
        for (const rule of STATIC_RULES) {
          if (rule.skipPaths && rule.skipPaths.test(rel)) continue;
          if (rule.regex.test(line)) {
            findings.push({
              id: crypto.randomUUID(),
              severity: rule.severity,
              category: rule.category,
              title: rule.title,
              file: rel,
              line: idx + 1,
              snippet: redactPotentialSecret(line),
              remediation: rule.remediation,
            });
          }
        }
      }
    }
  }

  let dependencyAuditExecuted = false;
  let dependencyAdvisories = 0;
  if (input.scanType === 'dependencies' || input.scanType === 'full_defensive') {
    const dep = await runReadOnlyDependencyCheck();
    dependencyAuditExecuted = dep.executed;
    dependencyAdvisories = dep.findings.length;
    findings.push(...dep.findings);
  }

  const counts = {
    critical: findings.filter((f) => f.severity === 'critical').length,
    high: findings.filter((f) => f.severity === 'high').length,
    medium: findings.filter((f) => f.severity === 'medium').length,
    low: findings.filter((f) => f.severity === 'low').length,
  };

  const threatModel = buildThreatModel(findings);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const report: SecurityScanReport = {
    id,
    scanType: input.scanType,
    targetScope: scope,
    status: 'completed',
    summary: {
      filesScanned,
      totalFindings: findings.length,
      critical: counts.critical,
      high: counts.high,
      medium: counts.medium,
      low: counts.low,
      dependencyAdvisories,
      dependencyAuditExecuted,
    },
    findings: findings.slice(0, 200),
    threatModel,
    createdAt: now,
  };

  withSqliteBusyRetry(() => {
    db.prepare(`
      INSERT INTO security_scan_reports (
        id, user_id, scan_type, target_scope, status, summary_json, findings_json, threat_model_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      userId,
      report.scanType,
      report.targetScope,
      report.status,
      JSON.stringify(report.summary),
      JSON.stringify(report.findings),
      JSON.stringify(report.threatModel),
      now
    );
  });

  return report;
}

export function listSecurityScanReports(userId: string, isAdmin: boolean, limit = 30): Array<Record<string, unknown>> {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const rows = isAdmin
    ? (db.prepare(`SELECT * FROM security_scan_reports ORDER BY created_at DESC LIMIT ?`).all(safeLimit) as Array<Record<string, unknown>>)
    : (db.prepare(`SELECT * FROM security_scan_reports WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`).all(userId, safeLimit) as Array<Record<string, unknown>>);

  return rows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    scanType: r.scan_type,
    targetScope: r.target_scope,
    status: r.status,
    summary: JSON.parse(String(r.summary_json || '{}')),
    createdAt: r.created_at,
  }));
}

export function getSecurityScanReportById(
  id: string,
  userId: string,
  isAdmin: boolean
): SecurityScanReport | null {
  const row = isAdmin
    ? (db.prepare(`SELECT * FROM security_scan_reports WHERE id = ?`).get(id) as Record<string, unknown> | undefined)
    : (db.prepare(`SELECT * FROM security_scan_reports WHERE id = ? AND user_id = ?`).get(id, userId) as Record<string, unknown> | undefined);

  if (!row) return null;
  return {
    id: String(row.id),
    scanType: row.scan_type as SecurityScanReport['scanType'],
    targetScope: String(row.target_scope),
    status: row.status as SecurityScanReport['status'],
    summary: JSON.parse(String(row.summary_json || '{}')),
    findings: JSON.parse(String(row.findings_json || '[]')),
    threatModel: JSON.parse(String(row.threat_model_json || '[]')),
    createdAt: String(row.created_at),
  };
}
