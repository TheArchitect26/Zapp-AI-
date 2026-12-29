import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getProviderCatalog } from '../ai/registry.ts';
import { redactSecretsInText } from '../tools/security.ts';
import type {
  CerebralArchitectureMap,
  CerebralArchitectureSubsystem,
  CerebralDefectFinding,
} from '../../shared/cerebral.ts';

const WORKSPACE_ROOT = path.resolve(process.cwd());

const ALLOWED_ROOT_TARGETS = [
  'server.ts',
  'server',
  'src',
  'shared',
  'quant_core',
  'sandbox-worker',
  'deploy',
  'tests',
  'scripts',
  'docs',
  '.github',
  'package.json',
  'tsconfig.json',
  'vite.config.ts',
  'eslint.config.mjs',
  'Dockerfile',
  'docker-compose.yml',
  'requirements.txt',
  'requirements-ml-cpu.txt',
  'requirements-dev.txt',
  'metadata.json',
];

const BLOCKED_PATH_RE =
  /(?:^|\/)(?:\.env(?:\..*)?|\.vault_key|.*\.pem|.*\.key|.*\.p12|.*\.pfx|id_rsa|id_ed25519|data|node_modules|\.git|dist|artifacts|coverage)(?:\/|$)/i;

const READABLE_EXTS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.mjs',
  '.cjs',
  '.py',
  '.json',
  '.yml',
  '.yaml',
  '.md',
  '.sh',
  '.txt',
  '.css',
  '.html',
]);

function normalizeRel(inputPath: string): string {
  const cleaned = String(inputPath || '').replace(/\\/g, '/').trim().replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('\0') || cleaned.split('/').some((seg) => seg === '..')) {
    throw new Error('Invalid or unsafe source path.');
  }
  if (BLOCKED_PATH_RE.test(cleaned)) {
    throw new Error('Access to sensitive or runtime directory is strictly blocked.');
  }
  return cleaned;
}

function resolveAuthorizedAbsolute(relPath: string): { rel: string; abs: string } {
  const rel = normalizeRel(relPath);
  const topSegment = rel.split('/')[0];
  if (!ALLOWED_ROOT_TARGETS.includes(topSegment)) {
    throw new Error(`Path '${topSegment}' is outside the authorized Cerebral code-intelligence scope.`);
  }
  const abs = path.resolve(WORKSPACE_ROOT, rel);
  if (!abs.startsWith(WORKSPACE_ROOT + path.sep) && abs !== WORKSPACE_ROOT) {
    throw new Error('Path traversal outside workspace root is blocked.');
  }
  if (fs.existsSync(abs)) {
    const real = fs.realpathSync(abs);
    if (!real.startsWith(WORKSPACE_ROOT + path.sep) && real !== WORKSPACE_ROOT) {
      throw new Error('Symlink escape outside workspace root is blocked.');
    }
  }
  return { rel, abs };
}

function walkAuthorized(absDir: string, out: string[]): void {
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(absDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.env') || entry.name === 'node_modules' || entry.name === 'data' || entry.name === '.git' || entry.name === 'dist') {
      continue;
    }
    const full = path.join(absDir, entry.name);
    const rel = path.relative(WORKSPACE_ROOT, full).replace(/\\/g, '/');
    if (BLOCKED_PATH_RE.test(rel)) continue;
    if (entry.isDirectory()) {
      walkAuthorized(full, out);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (READABLE_EXTS.has(ext) || entry.name === 'Dockerfile') {
        out.push(rel);
      }
    }
  }
}

export function listAuthorizedSourceFiles(subdir?: string): string[] {
  const files: string[] = [];
  if (subdir && subdir.trim()) {
    const { abs, rel } = resolveAuthorizedAbsolute(subdir);
    if (!fs.existsSync(abs)) return [];
    const st = fs.statSync(abs);
    if (st.isFile()) return [rel];
    walkAuthorized(abs, files);
    return files.sort();
  }
  for (const target of ALLOWED_ROOT_TARGETS) {
    const abs = path.resolve(WORKSPACE_ROOT, target);
    if (!fs.existsSync(abs)) continue;
    const st = fs.statSync(abs);
    if (st.isFile()) {
      files.push(target);
    } else if (st.isDirectory()) {
      walkAuthorized(abs, files);
    }
  }
  return Array.from(new Set(files)).sort();
}

export function readAuthorizedSourceFile(
  relPath: string,
  maxChars = 16000
): {
  filePath: string;
  sizeBytes: number;
  lineCount: number;
  sha256: string;
  truncated: boolean;
  content: string;
  redacted: boolean;
} {
  const { rel, abs } = resolveAuthorizedAbsolute(relPath);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    throw new Error(`Authorized source file not found: ${rel}`);
  }
  const raw = fs.readFileSync(abs, 'utf8');
  const redactedText = redactSecretsInText(raw);
  const safeMax = Math.max(500, Math.min(48000, Math.floor(maxChars)));
  const truncated = redactedText.length > safeMax;
  return {
    filePath: rel,
    sizeBytes: Buffer.byteLength(raw, 'utf8'),
    lineCount: raw.split(/\r?\n/).length,
    sha256: crypto.createHash('sha256').update(raw).digest('hex'),
    truncated,
    content: truncated ? `${redactedText.slice(0, safeMax)}\n/* ... truncated by code-intelligence interface ... */` : redactedText,
    redacted: redactedText !== raw,
  };
}

export function searchAuthorizedCode(
  query: string,
  maxResults = 40
): Array<{ filePath: string; line: number; preview: string }> {
  const q = String(query || '').trim().toLowerCase();
  if (q.length < 2) return [];
  const cap = Math.max(1, Math.min(100, maxResults));
  const files = listAuthorizedSourceFiles();
  const matches: Array<{ filePath: string; line: number; preview: string }> = [];

  for (const rel of files) {
    if (matches.length >= cap) break;
    try {
      const abs = path.resolve(WORKSPACE_ROOT, rel);
      const st = fs.statSync(abs);
      if (st.size > 450_000) continue;
      const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        if (lines[i].toLowerCase().includes(q)) {
          matches.push({
            filePath: rel,
            line: i + 1,
            preview: redactSecretsInText(lines[i].trim()).slice(0, 220),
          });
          if (matches.length >= cap) break;
        }
      }
    } catch {
      // skip unreadable file
    }
  }
  return matches;
}

const DEFECT_RULES: Array<{
  severity: CerebralDefectFinding['severity'];
  category: CerebralDefectFinding['category'];
  summary: string;
  regex: RegExp;
  recommendation: string;
}> = [
  {
    severity: 'critical',
    category: 'security',
    summary: 'Possible hardcoded API key or private key literal',
    regex: /(?:AIza[0-9A-Za-z_-]{20,}|sk-[A-Za-z0-9]{24,}|ghp_[A-Za-z0-9]{24,}|AKIA[0-9A-Z]{16}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)/,
    recommendation: 'Move secret into server-side environment variables and reference via process.env.',
  },
  {
    severity: 'high',
    category: 'security',
    summary: 'Disabled TLS certificate verification detected',
    regex: /rejectUnauthorized\s*:\s*false/,
    recommendation: 'Remove rejectUnauthorized: false and enforce valid HTTPS certificates.',
  },
  {
    severity: 'high',
    category: 'security',
    summary: 'Dynamic code execution sink (eval / new Function)',
    regex: /\b(?:eval|new\s+Function)\s*\(/,
    recommendation: 'Replace dynamic evaluation with safe structured parsing or explicit dispatch.',
  },
  {
    severity: 'high',
    category: 'security',
    summary: 'Shell interpolation enabled via shell: true',
    regex: /\bshell\s*:\s*true\b/,
    recommendation: 'Use execFile/spawn with an argument array and shell: false.',
  },
  {
    severity: 'medium',
    category: 'security',
    summary: 'Potential raw HTML injection sink',
    regex: /\b(?:dangerouslySetInnerHTML|innerHTML\s*=)\b/,
    recommendation: 'Render escaped text or safe Markdown components instead of raw HTML.',
  },
  {
    severity: 'medium',
    category: 'security',
    summary: 'Potential secret or credential logged directly',
    regex: /console\.(?:log|warn|error)\([^)]*(?:API_KEY|SESSION_SECRET|PASSWORD|PRIVATE_KEY)/,
    recommendation: 'Redact sensitive fields via redactSecretsInText() and never log credential values.',
  },
  {
    severity: 'low',
    category: 'error_handling',
    summary: 'Empty catch block swallows errors silently',
    regex: /catch\s*(?:\([^)]*\))?\s*\{\s*\}/,
    recommendation: 'Log structured diagnostics or handle expected error codes explicitly.',
  },
];

/**
 * Real static defect & risk scanner over live workspace source files (or an explicit list).
 * Skips test files by default so intentional test vectors are not misreported as production bugs.
 */
export function scanCodeForDefects(options?: {
  filePaths?: string[];
  includeTests?: boolean;
}): CerebralDefectFinding[] {
  const targets = options?.filePaths && options.filePaths.length > 0
    ? options.filePaths.map((p) => normalizeRel(p))
    : listAuthorizedSourceFiles('server').concat(listAuthorizedSourceFiles('shared'));

  const findings: CerebralDefectFinding[] = [];
  for (const rel of targets) {
    if (!options?.includeTests && rel.startsWith('tests/')) continue;
    // Skip the rule definition files themselves so rule regexes do not self-match
    if (
      rel === 'server/cerebral/code-intelligence.ts' ||
      rel === 'server/cerebral/lifecycle.ts' ||
      rel === 'server/services/autonomous-dev-loop.ts' ||
      rel === 'server/services/cybersecurity-engine.ts'
    ) {
      continue;
    }
    const ext = path.extname(rel).toLowerCase();
    if (!['.ts', '.tsx', '.js', '.mjs', '.py'].includes(ext)) continue;

    let raw = '';
    try {
      const { abs } = resolveAuthorizedAbsolute(rel);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
      raw = fs.readFileSync(abs, 'utf8');
    } catch {
      continue;
    }

    const lines = raw.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('#')) continue;
      for (const rule of DEFECT_RULES) {
        if (rule.regex.test(line)) {
          findings.push({
            id: crypto.createHash('sha256').update(`${rel}:${i + 1}:${rule.summary}`).digest('hex').slice(0, 12),
            filePath: rel,
            line: i + 1,
            severity: rule.severity,
            category: rule.category,
            summary: rule.summary,
            evidence: redactSecretsInText(trimmed).slice(0, 180),
            recommendation: rule.recommendation,
          });
        }
      }
    }
    if (findings.length >= 120) break;
  }

  return findings;
}

export function scanRawTextForDefects(filePath: string, content: string): CerebralDefectFinding[] {
  const safePath = filePath.replace(/\\/g, '/').slice(0, 200);
  const findings: CerebralDefectFinding[] = [];
  const lines = String(content || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('#')) continue;
    for (const rule of DEFECT_RULES) {
      if (rule.regex.test(line)) {
        findings.push({
          id: crypto.createHash('sha256').update(`${safePath}:${i + 1}:${rule.summary}`).digest('hex').slice(0, 12),
          filePath: safePath,
          line: i + 1,
          severity: rule.severity,
          category: rule.category,
          summary: rule.summary,
          evidence: redactSecretsInText(trimmed).slice(0, 180),
          recommendation: rule.recommendation,
        });
      }
    }
  }
  return findings;
}

const SUBSYSTEM_SPECS: Array<{ id: string; label: string; paths: string[]; summary: string }> = [
  { id: 'central_algorithm', label: 'Central Zapp Algorithm', paths: ['server/intelligence/central-algorithm.ts', 'shared/zapp-profiles.ts'], summary: 'Single operational intelligence & routing core (zapp-central-v1)' },
  { id: 'ai_providers', label: 'AI Provider Integrations', paths: ['server/ai'], summary: 'Gemini, DeepSeek, Grok, OpenAI, Mistral, Cohere, Cloudflare, OpenRouter, Groq' },
  { id: 'collective', label: 'Zapp Collective Intelligence', paths: ['server/collective'], summary: 'Multi-model collaboration, critique, consensus, and evolution' },
  { id: 'agents_orchestration', label: 'Agents & Orchestration', paths: ['server/agents', 'server/routes/orchestration.ts'], summary: 'Specialist agents, DAG orchestration, shared context' },
  { id: 'knowledge_network', label: 'Technical Knowledge Network (ZKN)', paths: ['server/knowledge', 'shared/zkn-connectors.ts'], summary: '16 verifiable technical/security/academic connectors & hybrid search' },
  { id: 'memory_prediction', label: 'Memory & Calibration', paths: ['server/memory-engine.ts', 'server/services/memory-service.ts', 'server/services/technical-memory.ts', 'server/intelligence/calibration.ts'], summary: 'User/technical memory and Bayesian calibration' },
  { id: 'evaluation_judge', label: 'Evaluation, Audit & Judge', paths: ['server/services/quality-control.ts', 'server/intelligence/auditor.ts'], summary: 'Fail-closed Judge scorecards and Algorithm Auditor' },
  { id: 'execution_runtime', label: 'Python & JS Execution', paths: ['quant_core', 'sandbox-worker', 'server/security/sandbox-runner.ts'], summary: 'Isolated sandbox worker and Python quantitative/scientific engine' },
  { id: 'database', label: 'Database & Persistence', paths: ['server/db.ts', 'server/services/backup.ts'], summary: 'SQLite WAL, migrations, atomic transactions, online backups' },
  { id: 'security', label: 'Security & RBAC', paths: ['server/auth.ts', 'server/security', 'server/services/cybersecurity-engine.ts', 'server/tools/security.ts'], summary: 'Auth, CSRF, RBAC, SSRF guard, secret redaction, audit logging' },
  { id: 'billing', label: 'Credits & Billing', paths: ['server/billing'], summary: 'ZAR plans, wallets, reservations, ledger, payment verification' },
  { id: 'frontend_ux', label: 'Frontend UX & Command Centre', paths: ['src'], summary: 'Public Zapp chat UX and private MCY Owner Command Centre' },
  { id: 'deployment_cicd', label: 'Deployment, CI/CD & Tests', paths: ['deploy', '.github', 'tests', 'Dockerfile', 'docker-compose.yml'], summary: 'Automated checks, Docker Compose, WAL backups, rollback, test suites' },
];

export function getFullArchitectureMap(): CerebralArchitectureMap {
  const allFiles = listAuthorizedSourceFiles();
  const subsystems: CerebralArchitectureSubsystem[] = SUBSYSTEM_SPECS.map((spec) => {
    const matched = allFiles.filter((f) => spec.paths.some((p) => f === p || f.startsWith(`${p}/`)));
    return {
      id: spec.id,
      label: spec.label,
      paths: spec.paths,
      fileCount: matched.length,
      present: matched.length > 0,
      summary: spec.summary,
    };
  });

  const providersIntegrated = getProviderCatalog().map((p) => ({
    id: p.id,
    displayName: p.display_name,
    configured: p.configured,
    enabled: Boolean(p.is_enabled),
  }));

  const defects = scanCodeForDefects();

  return {
    scannedAt: new Date().toISOString(),
    workspaceRootName: path.basename(WORKSPACE_ROOT),
    totalAuthorizedFiles: allFiles.length,
    subsystems,
    providersIntegrated,
    defectsSampleCount: defects.length,
  };
}
