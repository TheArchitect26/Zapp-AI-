#!/usr/bin/env node
/**
 * Zapp AI — Environment Configuration Validator
 * Validates required vs optional secrets and config without ever printing secret values.
 * Modes: --mode=development | --mode=ci | --mode=production
 */
import fs from 'node:fs';
import path from 'node:path';

const modeArg = process.argv.find((a) => a.startsWith('--mode='));
const mode = modeArg ? modeArg.split('=')[1] : process.env.NODE_ENV || 'development';
const envFileArg = process.argv.find((a) => a.startsWith('--env-file='));
const envFilePath = envFileArg ? path.resolve(envFileArg.split('=')[1]) : null;

const fileVars = {};
if (envFilePath && fs.existsSync(envFilePath)) {
  const lines = fs.readFileSync(envFilePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim();
    fileVars[k] = v;
  }
}

const getVal = (name) => {
  const v = process.env[name] ?? fileVars[name] ?? '';
  const t = String(v).trim();
  return t && !t.startsWith('MY_') ? t : '';
};

const REQUIRED_PROD = [
  { name: 'GEMINI_API_KEY', desc: 'Primary AI provider key' },
  { name: 'SESSION_SECRET', desc: 'Session signing secret (recommend 64-char hex)' },
  { name: 'APP_URL', desc: 'Canonical public HTTPS URL' },
];

const OPTIONAL = [
  'DEEPSEEK_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'OPENROUTER_API_KEY',
  'GROQ_API_KEY',
  'GROK_API_KEY',
  'GITHUB_TOKEN',
  'NVD_API_KEY',
  'SEMANTIC_SCHOLAR_API_KEY',
  'OPENALEX_EMAIL',
  'HF_TOKEN',
  'STACKEXCHANGE_KEY',
  'PAYSTACK_SECRET_KEY',
  'WHATSAPP_ACCESS_TOKEN',
  'RESEND_API_KEY',
  'SANDBOX_WORKER_TOKEN',
  'INTEGRATION_ENCRYPTION_KEY',
];

const missingRequired = REQUIRED_PROD.filter((r) => !getVal(r.name));
const configuredOptional = OPTIONAL.filter((name) => Boolean(getVal(name)));
const missingOptional = OPTIONAL.filter((name) => !getVal(name));

const warnings = [];
const sessionSecret = getVal('SESSION_SECRET');
if (sessionSecret && sessionSecret.length < 32) {
  warnings.push('SESSION_SECRET is shorter than 32 characters; generate with: openssl rand -hex 32');
}
const appUrl = getVal('APP_URL');
if (mode === 'production' && appUrl && !appUrl.startsWith('https://')) {
  warnings.push('APP_URL should use https:// in production.');
}

console.log(
  JSON.stringify(
    {
      mode,
      requiredChecked: REQUIRED_PROD.length,
      missingRequired: missingRequired.map((m) => m.name),
      configuredOptionalCount: configuredOptional.length,
      missingOptionalCount: missingOptional.length,
      warnings,
      ok: mode !== 'production' || missingRequired.length === 0,
    },
    null,
    2
  )
);

if (mode === 'production' && missingRequired.length > 0) {
  console.error(
    `[verify-env] FAILED: Missing required production variables: ${missingRequired.map((m) => m.name).join(', ')}`
  );
  process.exit(1);
}
