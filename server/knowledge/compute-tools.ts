import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { MathVerificationResult, ScientificToolCapability, ScientificToolId } from '../../shared/knowledge.ts';

function resolvePythonExecutable(): string {
  const venvCandidates = [
    path.join(process.cwd(), '.venv', 'bin', 'python'),
    path.join(process.cwd(), '.venv', 'Scripts', 'python.exe'),
  ];
  for (const candidate of venvCandidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'python3';
}

const TOOL_SPECS: Array<{
  id: ScientificToolId;
  pythonModule: string;
  displayName: string;
  purpose: string;
  fallbackAvailable: boolean;
}> = [
  { id: 'sympy', pythonModule: 'sympy', displayName: 'SymPy', purpose: 'Symbolic algebra, calculus, and exact proofs', fallbackAvailable: true },
  { id: 'numpy', pythonModule: 'numpy', displayName: 'NumPy', purpose: 'N-dimensional arrays and linear algebra', fallbackAvailable: true },
  { id: 'scipy', pythonModule: 'scipy', displayName: 'SciPy', purpose: 'Statistical tests, optimization, and integration', fallbackAvailable: true },
  { id: 'pandas', pythonModule: 'pandas', displayName: 'Pandas', purpose: 'Tabular data analysis and cleaning', fallbackAvailable: true },
  { id: 'scikit_learn', pythonModule: 'sklearn', displayName: 'scikit-learn', purpose: 'Classical ML, cross-validation, and metrics', fallbackAvailable: true },
  { id: 'pytorch', pythonModule: 'torch', displayName: 'PyTorch', purpose: 'Neural network training and tensor autograd', fallbackAvailable: false },
  { id: 'tensorflow', pythonModule: 'tensorflow', displayName: 'TensorFlow', purpose: 'Deep learning graphs and model serving', fallbackAvailable: false },
  { id: 'jax', pythonModule: 'jax', displayName: 'JAX', purpose: 'JIT-compiled autodiff scientific computing', fallbackAvailable: false },
];

const FORBIDDEN_PYTHON_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /\b(import|from)\s+(os|sys|subprocess|socket|urllib|http|requests|shutil|ctypes|pathlib|multiprocessing|threading|pickle|marshal|signal)\b/, reason: 'Disallowed system/network module import.' },
  { re: /\b(open|exec|eval|compile|__import__|input|breakpoint)\s*\(/, reason: 'Disallowed builtin function call.' },
  { re: /__subclasses__|__globals__|__builtins__/, reason: 'Disallowed Python introspection attribute.' },
];

let cachedProbe: { at: number; pythonVersion: string; tools: ScientificToolCapability[] } | null = null;

function runPythonProbeRaw(): Promise<{ pythonVersion: string; versions: Record<string, string | null> }> {
  const script = `
import importlib, json, sys
mods = ${JSON.stringify(TOOL_SPECS.map((t) => t.pythonModule))}
out = {}
for m in mods:
    try:
        mod = importlib.import_module(m)
        out[m] = str(getattr(mod, '__version__', 'installed'))
    except Exception:
        out[m] = None
print(json.dumps({'pythonVersion': sys.version.split()[0], 'versions': out}))
`;
  return new Promise((resolve) => {
    const child = spawn(resolvePythonExecutable(), ['-I', '-c', script], {
      env: { PATH: process.env.PATH || '/usr/bin:/bin', PYTHONDONTWRITEBYTECODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve({ pythonVersion: 'unavailable', versions: {} });
    }, 5000);
    child.stdout.on('data', (d) => {
      stdout += String(d);
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve({ pythonVersion: 'unavailable', versions: {} });
    });
    child.on('close', () => {
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(stdout.trim()) as {
          pythonVersion?: string;
          versions?: Record<string, string | null>;
        };
        resolve({
          pythonVersion: parsed.pythonVersion || 'unknown',
          versions: parsed.versions || {},
        });
      } catch {
        resolve({ pythonVersion: 'unavailable', versions: {} });
      }
    });
  });
}

export async function probeScientificTools(forceRefresh = false): Promise<{
  pythonVersion: string;
  tools: ScientificToolCapability[];
}> {
  if (!forceRefresh && cachedProbe && Date.now() - cachedProbe.at < 300_000) {
    return { pythonVersion: cachedProbe.pythonVersion, tools: cachedProbe.tools };
  }
  const raw = await runPythonProbeRaw();
  const tools: ScientificToolCapability[] = TOOL_SPECS.map((spec) => {
    const version = raw.versions[spec.pythonModule] ?? null;
    return {
      id: spec.id,
      pythonModule: spec.pythonModule,
      displayName: spec.displayName,
      installed: Boolean(version),
      version,
      purpose: spec.purpose,
      fallbackAvailable: spec.fallbackAvailable,
    };
  });
  cachedProbe = { at: Date.now(), pythonVersion: raw.pythonVersion, tools };
  return { pythonVersion: raw.pythonVersion, tools };
}

export function validateSandboxedPythonCode(code: string): { safe: boolean; reason: string } {
  const trimmed = String(code || '').trim();
  if (!trimmed) return { safe: false, reason: 'Empty Python snippet.' };
  if (trimmed.length > 8000) return { safe: false, reason: 'Code exceeds 8,000-character limit.' };
  for (const rule of FORBIDDEN_PYTHON_PATTERNS) {
    if (rule.re.test(trimmed)) {
      return { safe: false, reason: rule.reason };
    }
  }
  return { safe: true, reason: '' };
}

async function runIsolatedPython(code: string, timeoutMs = 4000): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  const check = validateSandboxedPythonCode(code);
  if (!check.safe) {
    return { ok: false, stdout: '', stderr: check.reason };
  }
  return new Promise((resolve) => {
    const child = spawn(resolvePythonExecutable(), ['-I', '-c', code], {
      env: { PATH: process.env.PATH || '/usr/bin:/bin', PYTHONDONTWRITEBYTECODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve({ ok: false, stdout: stdout.slice(0, 4000), stderr: 'Execution timed out.' });
    }, Math.min(8000, Math.max(500, timeoutMs)));
    child.stdout.on('data', (d) => {
      if (stdout.length < 16_000) stdout += String(d);
    });
    child.stderr.on('data', (d) => {
      if (stderr.length < 4000) stderr += String(d);
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: false, stdout: '', stderr: err.message });
    });
    child.on('close', (exitCode) => {
      clearTimeout(timer);
      resolve({ ok: exitCode === 0, stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });
}

// ==================== BUILT-IN MATHEMATICAL & ML VERIFICATION FALLBACK ====================

function mean(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

function variance(xs: number[], ddof = 1): number {
  const m = mean(xs);
  const denom = Math.max(1, xs.length - ddof);
  return xs.reduce((s, x) => s + (x - m) ** 2, 0) / denom;
}

export function computeDescriptiveStats(values: number[]) {
  const clean = values.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (clean.length === 0) throw new Error('At least one finite numeric value is required.');
  const m = mean(clean);
  const v = variance(clean, clean.length > 1 ? 1 : 0);
  const mid = Math.floor(clean.length / 2);
  const median = clean.length % 2 === 1 ? clean[mid] : (clean[mid - 1] + clean[mid]) / 2;
  return {
    n: clean.length,
    mean: Number(m.toFixed(6)),
    median: Number(median.toFixed(6)),
    variance: Number(v.toFixed(6)),
    stdDev: Number(Math.sqrt(v).toFixed(6)),
    min: clean[0],
    max: clean[clean.length - 1],
  };
}

export function computeLinearRegression(xs: number[], ys: number[]) {
  if (xs.length !== ys.length || xs.length < 2) {
    throw new Error('Linear regression requires at least 2 paired (x, y) observations.');
  }
  const mx = mean(xs);
  const my = mean(ys);
  let num = 0;
  let den = 0;
  for (let i = 0; i < xs.length; i++) {
    num += (xs[i] - mx) * (ys[i] - my);
    den += (xs[i] - mx) ** 2;
  }
  const slope = den === 0 ? 0 : num / den;
  const intercept = my - slope * mx;
  let ssRes = 0;
  let ssTot = 0;
  for (let i = 0; i < xs.length; i++) {
    const pred = slope * xs[i] + intercept;
    ssRes += (ys[i] - pred) ** 2;
    ssTot += (ys[i] - my) ** 2;
  }
  const rSquared = ssTot === 0 ? 1 : 1 - ssRes / ssTot;
  return {
    slope: Number(slope.toFixed(6)),
    intercept: Number(intercept.toFixed(6)),
    rSquared: Number(rSquared.toFixed(6)),
    rmse: Number(Math.sqrt(ssRes / xs.length).toFixed(6)),
  };
}

export function solveQuadratic(a: number, b: number, c: number) {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c) || a === 0) {
    throw new Error('Quadratic equation requires finite coefficients with a != 0.');
  }
  const discriminant = b * b - 4 * a * c;
  if (discriminant > 0) {
    const s = Math.sqrt(discriminant);
    return { discriminant, type: 'two_real', roots: [Number(((-b + s) / (2 * a)).toFixed(6)), Number(((-b - s) / (2 * a)).toFixed(6))] };
  }
  if (discriminant === 0) {
    return { discriminant, type: 'one_real', roots: [Number((-b / (2 * a)).toFixed(6))] };
  }
  const real = Number((-b / (2 * a)).toFixed(6));
  const imag = Number((Math.sqrt(-discriminant) / (2 * a)).toFixed(6));
  return { discriminant, type: 'complex_conjugate', roots: [`${real} + ${imag}i`, `${real} - ${imag}i`] };
}

/**
 * Checks held-out ML evaluation sanity: detects train/test ID overlap (data leakage)
 * and large train-vs-test generalization gaps (overfitting).
 */
export function validateMlHeldOutEvaluation(params: {
  trainIds: string[];
  testIds: string[];
  trainScore: number;
  testScore: number;
  maxOverfitGap?: number;
}) {
  const trainSet = new Set(params.trainIds);
  const overlappingIds = params.testIds.filter((id) => trainSet.has(id));
  const gap = Number((params.trainScore - params.testScore).toFixed(4));
  const maxGap = params.maxOverfitGap ?? 0.12;
  const dataLeakageDetected = overlappingIds.length > 0;
  const overfittingWarning = gap > maxGap;
  return {
    dataLeakageDetected,
    overlappingCount: overlappingIds.length,
    trainScore: params.trainScore,
    testScore: params.testScore,
    generalizationGap: gap,
    overfittingWarning,
    passed: !dataLeakageDetected && !overfittingWarning,
  };
}

export async function runMathematicalVerification(params: {
  operation: 'descriptive_stats' | 'linear_regression' | 'quadratic' | 'ml_heldout_check' | 'brier_score' | 'python_sandbox';
  toolRequested?: ScientificToolId;
  payload: Record<string, unknown>;
}): Promise<MathVerificationResult> {
  const startedAt = Date.now();
  const probe = await probeScientificTools();
  const requestedTool = params.toolRequested || 'builtin_math';
  const cap =
    requestedTool === 'builtin_math'
      ? null
      : probe.tools.find((t) => t.id === requestedTool) || null;
  const warnings: string[] = [];

  if (params.operation === 'python_sandbox') {
    const code = String(params.payload.code || '');
    if (cap && !cap.installed) {
      return {
        executed: false,
        engine: 'unavailable',
        toolRequested: requestedTool,
        packageInstalled: false,
        operation: params.operation,
        passed: null,
        summary: `${cap.displayName} is NOT installed in this container. No execution was claimed.`,
        result: { missingPackage: cap.pythonModule, pythonVersion: probe.pythonVersion },
        warnings: [`Install ${cap.pythonModule} in the Python environment to run ${cap.displayName} code directly.`],
        durationMs: Date.now() - startedAt,
      };
    }
    const execRes = await runIsolatedPython(code, 4000);
    return {
      executed: true,
      engine: 'python_sandbox',
      toolRequested: requestedTool,
      packageInstalled: cap ? cap.installed : true,
      operation: params.operation,
      passed: execRes.ok,
      summary: execRes.ok
        ? 'Sandboxed Python script completed cleanly.'
        : `Sandboxed Python execution failed: ${execRes.stderr.slice(0, 200)}`,
      result: { stdout: execRes.stdout, stderr: execRes.stderr },
      warnings,
      durationMs: Date.now() - startedAt,
    };
  }

  // Explicitly report if user asked for an uninstalled Python library while running honest built-in fallback
  if (cap && !cap.installed) {
    warnings.push(
      `${cap.displayName} (${cap.pythonModule}) is NOT installed in this environment (Python ${probe.pythonVersion}). Computed using Zapp's verified built-in numeric fallback instead.`
    );
  }

  try {
    if (params.operation === 'descriptive_stats') {
      const values = Array.isArray(params.payload.values) ? params.payload.values.map(Number) : [];
      const stats = computeDescriptiveStats(values);
      return {
        executed: true,
        engine: 'builtin_fallback',
        toolRequested: requestedTool,
        packageInstalled: Boolean(cap?.installed),
        operation: params.operation,
        passed: true,
        summary: `n=${stats.n}, mean=${stats.mean}, stdDev=${stats.stdDev}, median=${stats.median}`,
        result: stats,
        warnings,
        durationMs: Date.now() - startedAt,
      };
    }

    if (params.operation === 'linear_regression') {
      const xs = Array.isArray(params.payload.xs) ? params.payload.xs.map(Number) : [];
      const ys = Array.isArray(params.payload.ys) ? params.payload.ys.map(Number) : [];
      const reg = computeLinearRegression(xs, ys);
      return {
        executed: true,
        engine: 'builtin_fallback',
        toolRequested: requestedTool,
        packageInstalled: Boolean(cap?.installed),
        operation: params.operation,
        passed: true,
        summary: `y = ${reg.slope}x + ${reg.intercept} (R²=${reg.rSquared}, RMSE=${reg.rmse})`,
        result: reg,
        warnings,
        durationMs: Date.now() - startedAt,
      };
    }

    if (params.operation === 'quadratic') {
      const q = solveQuadratic(
        Number(params.payload.a),
        Number(params.payload.b),
        Number(params.payload.c)
      );
      return {
        executed: true,
        engine: 'builtin_fallback',
        toolRequested: requestedTool,
        packageInstalled: Boolean(cap?.installed),
        operation: params.operation,
        passed: true,
        summary: `Quadratic (${q.type}): roots=${JSON.stringify(q.roots)}`,
        result: q,
        warnings,
        durationMs: Date.now() - startedAt,
      };
    }

    if (params.operation === 'ml_heldout_check') {
      const check = validateMlHeldOutEvaluation({
        trainIds: Array.isArray(params.payload.trainIds) ? params.payload.trainIds.map(String) : [],
        testIds: Array.isArray(params.payload.testIds) ? params.payload.testIds.map(String) : [],
        trainScore: Number(params.payload.trainScore ?? 0),
        testScore: Number(params.payload.testScore ?? 0),
        maxOverfitGap:
          params.payload.maxOverfitGap !== undefined ? Number(params.payload.maxOverfitGap) : undefined,
      });
      if (check.dataLeakageDetected) {
        warnings.push(`Data leakage detected: ${check.overlappingCount} shared ID(s) across train and test sets.`);
      }
      if (check.overfittingWarning) {
        warnings.push(`Generalization gap ${check.generalizationGap} exceeds threshold.`);
      }
      return {
        executed: true,
        engine: 'builtin_fallback',
        toolRequested: requestedTool,
        packageInstalled: Boolean(cap?.installed),
        operation: params.operation,
        passed: check.passed,
        summary: check.passed
          ? `Held-out ML evaluation passed (gap=${check.generalizationGap}, zero leakage).`
          : `Held-out ML evaluation flagged issues (leakage=${check.dataLeakageDetected}, gap=${check.generalizationGap}).`,
        result: check,
        warnings,
        durationMs: Date.now() - startedAt,
      };
    }

    // brier_score
    const preds = Array.isArray(params.payload.predictions) ? params.payload.predictions.map(Number) : [];
    const outcomes = Array.isArray(params.payload.outcomes) ? params.payload.outcomes.map(Number) : [];
    if (preds.length !== outcomes.length || preds.length === 0) {
      throw new Error('predictions and outcomes arrays must have equal non-zero length.');
    }
    const brier = preds.reduce((s, p, i) => s + (p - outcomes[i]) ** 2, 0) / preds.length;
    return {
      executed: true,
      engine: 'builtin_fallback',
      toolRequested: requestedTool,
      packageInstalled: Boolean(cap?.installed),
      operation: 'brier_score',
      passed: brier <= 0.25,
      summary: `Brier score=${brier.toFixed(6)} over n=${preds.length} forecast(s).`,
      result: { brierScore: Number(brier.toFixed(6)), n: preds.length },
      warnings,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    return {
      executed: false,
      engine: 'builtin_fallback',
      toolRequested: requestedTool,
      packageInstalled: Boolean(cap?.installed),
      operation: params.operation,
      passed: false,
      summary: err instanceof Error ? err.message : 'Mathematical verification error.',
      result: {},
      warnings,
      durationMs: Date.now() - startedAt,
    };
  }
}
