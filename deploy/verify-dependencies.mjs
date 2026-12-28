#!/usr/bin/env node
/**
 * Zapp AI — Dependency & Scientific Runtime Verification Script
 * Verifies Node.js version, lockfile presence, critical npm packages, and actual Python imports.
 * Never claims uninstalled scientific libraries are available.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const STRICT_NODE = process.argv.includes('--strict-node');
const STRICT_PYTHON_CORE = process.argv.includes('--strict-python-core');
const JSON_OUT = process.argv.includes('--json');

const CORE_NODE_PACKAGES = [
  'express',
  'better-sqlite3',
  '@google/genai',
  'react',
  'react-dom',
  'vite',
  'bcryptjs',
  'dotenv',
  'multer',
  'mammoth',
  'pdfkit',
  'nodemailer',
];

const CORE_PYTHON_MODULES = ['sympy', 'numpy', 'scipy', 'pandas', 'sklearn'];
const OPTIONAL_ML_MODULES = ['torch', 'tensorflow', 'jax'];

function resolvePythonBin() {
  const candidates = [
    path.join(ROOT, '.venv', 'bin', 'python'),
    path.join(ROOT, '.venv', 'Scripts', 'python.exe'),
    'python3',
  ];
  for (const bin of candidates) {
    if (bin === 'python3' || fs.existsSync(bin)) {
      const check = spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 3000 });
      if (check.status === 0) {
        return { bin, version: (check.stdout || check.stderr).trim() };
      }
    }
  }
  return { bin: null, version: 'unavailable' };
}

function checkNodePackages() {
  const missing = [];
  const installed = {};
  for (const pkg of CORE_NODE_PACKAGES) {
    const pkgPath = path.join(ROOT, 'node_modules', pkg, 'package.json');
    if (!fs.existsSync(pkgPath)) {
      missing.push(pkg);
      continue;
    }
    try {
      const data = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      installed[pkg] = data.version || 'installed';
    } catch {
      installed[pkg] = 'unknown';
    }
  }
  return { installed, missing };
}

function probePython(bin) {
  if (!bin) {
    return {
      available: false,
      modules: Object.fromEntries(
        [...CORE_PYTHON_MODULES, ...OPTIONAL_ML_MODULES].map((m) => [
          m,
          { installed: false, version: null, reason: 'python3 unavailable' },
        ])
      ),
    };
  }
  const mods = [...CORE_PYTHON_MODULES, ...OPTIONAL_ML_MODULES];
  const script = `
import importlib, json
out = {}
for m in ${JSON.stringify(mods)}:
    try:
        mod = importlib.import_module(m)
        out[m] = {'installed': True, 'version': str(getattr(mod, '__version__', 'installed')), 'reason': None}
    except Exception as e:
        out[m] = {'installed': False, 'version': None, 'reason': str(e)[:120]}
print(json.dumps(out))
`;
  const res = spawnSync(bin, ['-I', '-c', script], {
    encoding: 'utf8',
    timeout: 8000,
    env: { PATH: process.env.PATH || '/usr/bin:/bin', PYTHONDONTWRITEBYTECODE: '1' },
  });
  if (res.status !== 0) {
    return {
      available: false,
      modules: Object.fromEntries(
        mods.map((m) => [m, { installed: false, version: null, reason: 'probe_failed' }])
      ),
    };
  }
  try {
    return { available: true, modules: JSON.parse(res.stdout.trim()) };
  } catch {
    return { available: false, modules: {} };
  }
}

const nodeMajor = Number(process.versions.node.split('.')[0]);
const hasBunLock = fs.existsSync(path.join(ROOT, 'bun.lock'));
const hasNpmLock = fs.existsSync(path.join(ROOT, 'package-lock.json'));
const nodeCheck = checkNodePackages();
const pyInfo = resolvePythonBin();
const pyProbe = probePython(pyInfo.bin);

const missingCorePython = CORE_PYTHON_MODULES.filter((m) => !pyProbe.modules[m]?.installed);
const missingOptionalMl = OPTIONAL_ML_MODULES.filter((m) => !pyProbe.modules[m]?.installed);

const report = {
  checkedAt: new Date().toISOString(),
  node: {
    version: process.version,
    majorSupported: nodeMajor >= 22,
    lockfile: hasBunLock ? 'bun.lock' : hasNpmLock ? 'package-lock.json' : 'missing',
    installedCoreCount: Object.keys(nodeCheck.installed).length,
    missingCorePackages: nodeCheck.missing,
    installed: nodeCheck.installed,
  },
  python: {
    binary: pyInfo.bin,
    version: pyInfo.version,
    usingVirtualEnv: Boolean(pyInfo.bin && pyInfo.bin.includes('.venv')),
    manifestsPresent: {
      requirements: fs.existsSync(path.join(ROOT, 'requirements.txt')),
      requirementsMlCpu: fs.existsSync(path.join(ROOT, 'requirements-ml-cpu.txt')),
      requirementsDev: fs.existsSync(path.join(ROOT, 'requirements-dev.txt')),
    },
    missingCoreScientific: missingCorePython,
    missingOptionalMl,
    modules: pyProbe.modules,
  },
  ok: nodeMajor >= 22 && nodeCheck.missing.length === 0 && (hasBunLock || hasNpmLock),
};

if (JSON_OUT) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(
    `[verify-deps] Node ${report.node.version} (lockfile: ${report.node.lockfile}) — ${report.node.installedCoreCount}/${CORE_NODE_PACKAGES.length} core packages present`
  );
  if (report.node.missingCorePackages.length > 0) {
    console.log(`[verify-deps] Missing Node packages: ${report.node.missingCorePackages.join(', ')}`);
  }
  console.log(
    `[verify-deps] Python: ${report.python.version} (venv: ${report.python.usingVirtualEnv})`
  );
  if (missingCorePython.length > 0) {
    console.log(
      `[verify-deps] Missing core scientific Python packages: ${missingCorePython.join(', ')} (Zapp will NOT claim these ran)`
    );
  }
  if (missingOptionalMl.length > 0) {
    console.log(
      `[verify-deps] Missing optional ML Python packages: ${missingOptionalMl.join(', ')}`
    );
  }
}

if (STRICT_NODE && !report.ok) {
  console.error('[verify-deps] FAILED: Node.js runtime, lockfile, or core packages missing.');
  process.exit(1);
}
if (STRICT_PYTHON_CORE && missingCorePython.length > 0) {
  console.error(
    `[verify-deps] FAILED: Missing required core Python scientific packages: ${missingCorePython.join(', ')}`
  );
  process.exit(1);
}
