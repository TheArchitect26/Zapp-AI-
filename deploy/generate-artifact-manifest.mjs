#!/usr/bin/env node
/**
 * Zapp AI — Build Artifact Integrity Manifest Generator
 * Computes SHA-256 digests of dist/ production assets and key server entry files
 * so deployments can detect tampered or incomplete build artifacts.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, 'artifacts');
const MANIFEST_PATH = path.join(OUT_DIR, 'build-manifest.json');
const TARGETS = ['dist', 'server.ts', 'package.json', 'bun.lock', 'requirements.txt'];

function collectFiles(rel) {
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full)) return [];
  const stat = fs.statSync(full);
  if (stat.isFile()) return [rel];
  const out = [];
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    const childRel = path.join(rel, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(childRel));
    else if (entry.isFile()) out.push(childRel);
  }
  return out;
}

const files = [];
for (const target of TARGETS) {
  for (const rel of collectFiles(target).sort()) {
    const abs = path.join(ROOT, rel);
    const bytes = fs.readFileSync(abs);
    files.push({
      path: rel.replace(/\\/g, '/'),
      sizeBytes: bytes.length,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    });
  }
}

const distFiles = files.filter((f) => f.path.startsWith('dist/'));
if (distFiles.length === 0) {
  console.error('[artifact-manifest] FAILED: dist/ directory is missing or empty. Run npm run build first.');
  process.exit(1);
}

const combinedHash = crypto
  .createHash('sha256')
  .update(files.map((f) => `${f.path}:${f.sha256}`).join('\n'))
  .digest('hex');

const manifest = {
  generatedAt: new Date().toISOString(),
  commitSha: process.env.GITHUB_SHA || process.env.DEPLOY_COMMIT_SHA || 'local-dev',
  version: process.env.DEPLOY_VERSION || '0.0.0',
  nodeVersion: process.version,
  fileCount: files.length,
  distFileCount: distFiles.length,
  combinedSha256: combinedHash,
  files,
};

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2));
console.log(
  `[artifact-manifest] Wrote ${path.relative(ROOT, MANIFEST_PATH)} (${files.length} files, ${distFiles.length} dist assets, combinedSha256=${combinedHash.slice(0, 16)}...)`
);
