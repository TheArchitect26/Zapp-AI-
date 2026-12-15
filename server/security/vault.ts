import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DEV_VAULT_KEY_PATH = path.resolve(DATA_DIR, '.vault_key');

let cachedMasterKey: Buffer | null = null;

function deriveKeyMaterial(rawKey: string): Buffer {
  const trimmed = rawKey.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  return crypto.createHash('sha256').update(trimmed, 'utf8').digest();
}

function resolveMasterKey(): Buffer {
  const envKey = process.env.INTEGRATION_ENCRYPTION_KEY?.trim();
  if (envKey) {
    return deriveKeyMaterial(envKey);
  }

  const sessionSecret = process.env.SESSION_SECRET?.trim();
  if (sessionSecret) {
    return Buffer.from(
      crypto.hkdfSync(
        'sha256',
        Buffer.from(sessionSecret, 'utf8'),
        Buffer.from('zapp-ai-vault-salt-v1'),
        Buffer.from('integrations-aes-256-gcm'),
        32
      )
    );
  }

  if (cachedMasterKey) return cachedMasterKey;

  // Dev fallback: persist a random 32-byte key in data/.vault_key (0600) so local encrypted connections survive restarts
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (fs.existsSync(DEV_VAULT_KEY_PATH)) {
    const rawHex = fs.readFileSync(DEV_VAULT_KEY_PATH, 'utf8').trim();
    if (/^[0-9a-fA-F]{64}$/.test(rawHex)) {
      cachedMasterKey = Buffer.from(rawHex, 'hex');
      return cachedMasterKey;
    }
  }
  const generated = crypto.randomBytes(32);
  fs.writeFileSync(DEV_VAULT_KEY_PATH, generated.toString('hex'), { mode: 0o600 });
  cachedMasterKey = generated;
  return cachedMasterKey;
}

function resolveDecryptionKeyRing(): Buffer[] {
  const keys: Buffer[] = [resolveMasterKey()];
  const prevRaw = process.env.INTEGRATION_ENCRYPTION_KEYS_PREVIOUS?.trim();
  if (prevRaw) {
    for (const part of prevRaw.split(',')) {
      const cleaned = part.trim();
      if (cleaned) {
        keys.push(deriveKeyMaterial(cleaned));
      }
    }
  }
  return keys;
}

export function encryptSecret(plaintext: string): string {
  const value = String(plaintext ?? '');
  if (!value) return '';
  const key = resolveMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptSecret(payload: string | null | undefined): string | null {
  if (!payload) return null;
  const raw = String(payload).trim();
  if (!raw.startsWith('enc:v1:')) return null;
  const parts = raw.split(':');
  if (parts.length !== 5) return null;

  let iv: Buffer;
  let tag: Buffer;
  let ciphertext: Buffer;
  try {
    iv = Buffer.from(parts[2], 'base64');
    tag = Buffer.from(parts[3], 'base64');
    ciphertext = Buffer.from(parts[4], 'base64');
  } catch {
    return null;
  }

  for (const key of resolveDecryptionKeyRing()) {
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      return decrypted.toString('utf8');
    } catch {
      // Try next key in rotation keyring
    }
  }
  return null;
}

export function rotateEncryptedSecret(payload: string | null | undefined): string | null {
  const plaintext = decryptSecret(payload);
  if (plaintext === null) return null;
  return encryptSecret(plaintext);
}

export function encryptJsonSecret(obj: Record<string, unknown>): string {
  return encryptSecret(JSON.stringify(obj));
}

export function decryptJsonSecret<T extends Record<string, unknown>>(payload: string | null | undefined): T | null {
  const raw = decryptSecret(payload);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function maskSecret(secret: string | null | undefined): string {
  const val = String(secret || '').trim();
  if (!val) return '';
  if (val.length <= 6) return '••••••';
  return `••••${val.slice(-4)}`;
}
