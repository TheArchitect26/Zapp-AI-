#!/usr/bin/env node
import { execSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const ARTIFACTS_DIR = path.join(ROOT, 'artifacts');
const SBOM_PATH = path.join(ARTIFACTS_DIR, 'sbom.cdx.json');

const SCAN_DIRS = ['src', 'server', 'sandbox-worker', 'shared'];
const SKIP_FILES = new Set(['package-lock.json', 'bun.lock']);

const SECRET_PATTERNS = [
  { name: 'AWS Access Key', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: 'Private Key Header', re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
  { name: 'Live Secret Key (sk_live)', re: /\bsk_live_[0-9a-zA-Z]{16,}\b/g },
  { name: 'GitHub PAT', re: /\bghp_[0-9a-zA-Z]{24,}\b/g },
  { name: 'Slack Bot Token', re: /\bxoxb-[0-9A-Za-z-]{20,}\b/g },
  { name: 'Hardcoded Google API Key', re: /\bAIzaSy[0-9A-Za-z_-]{30,}\b/g },
];

// Explicit security-reviewed triage allowlist (see docs/DEPENDENCY_TRIAGE.md)
const APPROVED_TRANSITIVE_ALLOWLIST = new Map([
  ['GHSA-m9gg-hp2v-232j', 'firebase@13.4.0 > @firebase/firestore (~1.9.0); gRPC server auth unused'],
  ['GHSA-f596-whhp-79r4', 'firebase@13.4.0 > @firebase/firestore (~1.9.0); gRPC server status unused'],
  ['GHSA-ghv9-86vm-4v8m', 'build/CLI-only (eslint, @capacitor/cli, workbox-build) + Windows-only'],
  ['GHSA-m6qr-m48x-3xhh', 'build/CLI-only (eslint, @capacitor/cli, workbox-build) + Windows-only'],
  ['GHSA-w3gc-668g-rf8f', 'build/CLI-only (eslint, @capacitor/cli, workbox-build) + Windows-only'],
  ['GHSA-3g3m-2fjr-6pw4', 'build/CLI-only (@capacitor/cli rimraf, vite-plugin-pwa workbox-build)'],
  ['GHSA-c6wh-w8c3-cv3g', 'build/CLI-only (@capacitor/cli rimraf, vite-plugin-pwa workbox-build)'],
  ['GHSA-g3hv-75wg-m249', 'build/CLI-only (vite-plugin-pwa workbox-build)'],
  ['GHSA-c859-jr93-m5j4', 'build/CLI-only (vite-plugin-pwa workbox-build)'],
  // @capacitor/cli@8.6.3 > tar@7.5.24 (build-time CLI only, never bundled or invoked in runtime)
  ['GHSA-25mm-r35j-6hgm', 'build/CLI-only (@capacitor/cli tar)'],
  ['GHSA-wpwg-r92p-fjjh', 'build/CLI-only (@capacitor/cli tar)'],
  ['GHSA-rgjp-p5j7-w36x', 'build/CLI-only (@capacitor/cli tar)'],
  ['GHSA-qv2w-fc3h-pm27', 'build/CLI-only (@capacitor/cli tar)'],
  ['GHSA-p96f-8xj2-g85p', 'build/CLI-only (@capacitor/cli tar)'],
  ['GHSA-mpg7-vg3p-wc3m', 'build/CLI-only (@capacitor/cli tar)'],
  ['GHSA-mhqm-9wj8-w7r4', 'build/CLI-only (@capacitor/cli tar)'],
  ['GHSA-jmj2-9c5q-vw73', 'build/CLI-only (@capacitor/cli tar)'],
  ['GHSA-hqgx-p3r3-2cfg', 'build/CLI-only (@capacitor/cli tar)'],
  ['GHSA-gvrf-jx37-rjv5', 'build/CLI-only (@capacitor/cli tar)'],
  ['GHSA-6wwr-g865-f46r', 'build/CLI-only (@capacitor/cli tar)'],
  ['GHSA-4pf9-5fpx-xmr6', 'build/CLI-only (@capacitor/cli tar)'],
  ['GHSA-3wwj-8j6r-q339', 'build/CLI-only (@capacitor/cli tar)'],
  ['GHSA-98v3-7xjr-fg83', 'build/CLI-only (@capacitor/cli tar)'],
  ['GHSA-ffhw-4r4q-5cwv', 'build/CLI-only (@capacitor/cli tar)'],
  ['GHSA-7c32-79xj-j3jp', 'build/CLI-only (@capacitor/cli tar)'],
  ['GHSA-72fp-85cc-g945', 'build/CLI-only (@capacitor/cli tar)'],
  ['GHSA-xm6h-2993-3ch9', 'build/CLI-only (@capacitor/cli tar)'],
  ['GHSA-9hmx-4f52-v64x', 'build/CLI-only (@capacitor/cli tar)'],
  ['GHSA-9239-v992-p74f', 'build/CLI-only (@capacitor/cli tar)'],
  ['GHSA-5qxq-cgm8-6j7r', 'build/CLI-only (@capacitor/cli tar)'],
  ['GHSA-343g-5v7x-x325', 'build/CLI-only (@capacitor/cli tar)'],
]);

function walkFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (entry.isFile() && !SKIP_FILES.has(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function runSecretScan() {
  const findings = [];
  const targetDirs = [...SCAN_DIRS];
  if (fs.existsSync(path.join(ROOT, 'dist'))) targetDirs.push('dist');

  let publicFirebaseClientKey = '';
  const firebaseCfgPath = path.join(ROOT, 'firebase-applet-config.json');
  if (fs.existsSync(firebaseCfgPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(firebaseCfgPath, 'utf8'));
      if (typeof cfg?.apiKey === 'string' && cfg.apiKey.startsWith('AIzaSy')) {
        publicFirebaseClientKey = cfg.apiKey;
      }
    } catch {
      // ignore malformed config
    }
  }

  for (const rel of targetDirs) {
    for (const file of walkFiles(path.join(ROOT, rel))) {
      if (!/\.(?:ts|tsx|js|mjs|cjs|json|env)$/i.test(file)) continue;
      const content = fs.readFileSync(file, 'utf8');
      for (const pat of SECRET_PATTERNS) {
        let matches = content.match(pat.re) || [];
        if (
          rel === 'dist' &&
          pat.name === 'Hardcoded Google API Key' &&
          publicFirebaseClientKey
        ) {
          matches = matches.filter((m) => m !== publicFirebaseClientKey);
        }
        if (matches.length > 0) {
          findings.push({
            file: path.relative(ROOT, file),
            rule: pat.name,
            count: matches.length,
          });
        }
      }
    }
  }
  return findings;
}

function generateCycloneDxSbom() {
  const pkgJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const components = [];
  const seen = new Set();

  const addPkg = (name, version, scope) => {
    const key = `${name}@${version}`;
    if (seen.has(key)) return;
    seen.add(key);
    components.push({
      type: 'library',
      'bom-ref': key,
      name,
      version: String(version || '0.0.0').replace(/^[~^]/, ''),
      scope,
      purl: `pkg:npm/${encodeURIComponent(name)}@${encodeURIComponent(String(version || '0.0.0').replace(/^[~^]/, ''))}`,
    });
  };

  for (const [name, ver] of Object.entries(pkgJson.dependencies || {})) {
    addPkg(name, ver, 'required');
  }
  for (const [name, ver] of Object.entries(pkgJson.devDependencies || {})) {
    addPkg(name, ver, 'optional');
  }

  // Enrich with resolved versions from installed node_modules
  const nmDir = path.join(ROOT, 'node_modules');
  if (fs.existsSync(nmDir)) {
    for (const comp of components) {
      const pJson = path.join(nmDir, comp.name, 'package.json');
      if (fs.existsSync(pJson)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(pJson, 'utf8'));
          if (parsed.version) {
            comp.version = parsed.version;
            comp.purl = `pkg:npm/${encodeURIComponent(comp.name)}@${encodeURIComponent(parsed.version)}`;
          }
        } catch {
          // ignore
        }
      }
    }
  }

  const sbom = {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    serialNumber: `urn:uuid:${crypto.randomUUID()}`,
    version: 1,
    metadata: {
      timestamp: new Date().toISOString(),
      component: {
        type: 'application',
        name: 'zapp-ai',
        version: pkgJson.version || '1.0.0',
      },
    },
    components,
  };

  fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
  fs.writeFileSync(SBOM_PATH, JSON.stringify(sbom, null, 2));
  return { count: components.length, path: path.relative(ROOT, SBOM_PATH) };
}

function runDependencyAuditGate() {
  let rawJson = '';
  let scanner = 'none';

  if (fs.existsSync(path.join(ROOT, 'bun.lock'))) {
    try {
      rawJson = execSync('bun audit --json', { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      scanner = 'bun audit';
    } catch (err) {
      if (err && typeof err === 'object' && 'stdout' in err && err.stdout) {
        rawJson = String(err.stdout);
        scanner = 'bun audit';
      }
    }
  }

  if (!rawJson) {
    return { scanner, total: 0, untriaged: [], triagedCount: 0 };
  }

  const parsed = JSON.parse(rawJson);
  let total = 0;
  let triagedCount = 0;
  const untriaged = [];

  for (const [pkg, list] of Object.entries(parsed)) {
    if (!Array.isArray(list)) continue;
    for (const adv of list) {
      total += 1;
      const ghsa = String(adv.url || '').split('/').pop() || String(adv.id || '');
      if (APPROVED_TRANSITIVE_ALLOWLIST.has(ghsa)) {
        triagedCount += 1;
      } else {
        untriaged.push({ pkg, ghsa, severity: adv.severity, title: adv.title });
      }
    }
  }

  return { scanner, total, untriaged, triagedCount };
}

const secretFindings = runSecretScan();
const sbomInfo = generateCycloneDxSbom();
const auditInfo = runDependencyAuditGate();

console.log(
  JSON.stringify(
    {
      secretScan: { findingsCount: secretFindings.length, findings: secretFindings },
      sbom: sbomInfo,
      dependencyAudit: auditInfo,
    },
    null,
    2
  )
);

if (secretFindings.length > 0) {
  console.error('SECURITY CI FAILED: Embedded secret patterns detected.');
  process.exit(1);
}
if (auditInfo.untriaged.length > 0) {
  console.error('SECURITY CI FAILED: Untriaged dependency advisories found:', auditInfo.untriaged);
  process.exit(1);
}
