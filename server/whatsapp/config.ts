import { getSetting } from '../db.ts';
import { getOrchestrationConfig } from '../ai/config.ts';

export interface WhatsAppConfig {
  enabled: boolean;
  accessToken: string;
  phoneNumberId: string;
  businessAccountId: string;
  verifyToken: string;
  appSecret: string;
  apiVersion: string;
  graphBaseUrl: string;
  voiceRepliesEnabled: boolean;
  maxDailyVoiceReplies: number;
  voiceMaxChars: number;
  maxAudioBytes: number;
  sttProvider: 'auto' | 'gemini' | 'groq' | 'elevenlabs' | 'openai';
  requestTimeoutMs: number;
}

export interface WhatsAppPublicStatus {
  enabled: boolean;
  messagingConfigured: boolean;
  webhookVerifyConfigured: boolean;
  appSecretConfigured: boolean;
  businessAccountConfigured: boolean;
  voiceRepliesEnabled: boolean;
  voiceSynthesizerReady: boolean;
  sttReady: boolean;
  apiVersion: string;
  missingEnvVars: string[];
}

function parseBool(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === '') return fallback;
  const v = raw.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(v)) return true;
  if (['0', 'false', 'no', 'off'].includes(v)) return false;
  return fallback;
}

function isRealSecret(raw: string | undefined): boolean {
  const val = (raw || '').trim();
  return Boolean(val.length > 0 && !val.startsWith('MY_'));
}

export function normalizeWaId(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const digits = String(raw).replace(/[^\d]/g, '');
  if (digits.length < 7 || digits.length > 15) return null;
  return digits;
}

export function isWithin24HourWindow(lastInboundAt: string | null | undefined, nowMs = Date.now()): boolean {
  if (!lastInboundAt) return false;
  const ts = Date.parse(lastInboundAt);
  if (!Number.isFinite(ts)) return false;
  const ageMs = nowMs - ts;
  return ageMs >= 0 && ageMs < 24 * 60 * 60 * 1000;
}

export function getWhatsAppConfig(): WhatsAppConfig {
  const orch = getOrchestrationConfig();
  const envEnabled = parseBool(process.env.WHATSAPP_ENABLED, true);
  const settingEnabled = getSetting('whatsapp_enabled', 'true') === 'true';

  const voiceEnv = parseBool(process.env.WHATSAPP_VOICE_REPLIES_ENABLED, false);
  const voiceSetting = getSetting('whatsapp_voice_replies_enabled', 'false') === 'true';
  const maxDailyVoiceRaw = Number(getSetting('whatsapp_max_daily_voice_replies', '5'));
  const maxDailyVoiceReplies = Number.isFinite(maxDailyVoiceRaw) && maxDailyVoiceRaw >= 0 ? Math.floor(maxDailyVoiceRaw) : 5;

  const voiceMaxCharsRaw = Number(process.env.WHATSAPP_VOICE_MAX_CHARS);
  const voiceMaxChars =
    Number.isFinite(voiceMaxCharsRaw) && voiceMaxCharsRaw >= 100 && voiceMaxCharsRaw <= 4000
      ? Math.floor(voiceMaxCharsRaw)
      : 900;

  const maxAudioBytesRaw = Number(process.env.WHATSAPP_MAX_AUDIO_BYTES);
  const maxAudioBytes =
    Number.isFinite(maxAudioBytesRaw) && maxAudioBytesRaw >= 65536 && maxAudioBytesRaw <= 16 * 1024 * 1024
      ? Math.floor(maxAudioBytesRaw)
      : 16 * 1024 * 1024;

  const rawVersion = (process.env.WHATSAPP_API_VERSION || 'v21.0').trim();
  const apiVersion = /^v\d{2}\.\d$/.test(rawVersion) ? rawVersion : 'v21.0';

  const rawStt = (process.env.WHATSAPP_STT_PROVIDER || 'auto').trim().toLowerCase();
  const sttProvider = (
    rawStt === 'gemini' || rawStt === 'groq' || rawStt === 'elevenlabs' || rawStt === 'openai'
      ? rawStt
      : 'auto'
  ) as WhatsAppConfig['sttProvider'];

  return {
    enabled: envEnabled && settingEnabled,
    accessToken: (process.env.WHATSAPP_ACCESS_TOKEN || '').trim(),
    phoneNumberId: (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim(),
    businessAccountId: (process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || '').trim(),
    verifyToken: (process.env.WHATSAPP_VERIFY_TOKEN || '').trim(),
    appSecret: (process.env.WHATSAPP_APP_SECRET || '').trim(),
    apiVersion,
    graphBaseUrl: 'https://graph.facebook.com',
    voiceRepliesEnabled: voiceEnv || voiceSetting,
    maxDailyVoiceReplies,
    voiceMaxChars,
    maxAudioBytes,
    sttProvider,
    requestTimeoutMs: Math.min(20000, Math.max(8000, orch.requestTimeoutMs)),
  };
}

export function getWhatsAppPublicStatus(): WhatsAppPublicStatus {
  const cfg = getWhatsAppConfig();
  const missingEnvVars: string[] = [];

  const messagingConfigured = isRealSecret(cfg.accessToken) && isRealSecret(cfg.phoneNumberId);
  const webhookVerifyConfigured = isRealSecret(cfg.verifyToken);
  const appSecretConfigured = isRealSecret(cfg.appSecret);
  const businessAccountConfigured = isRealSecret(cfg.businessAccountId);

  if (!isRealSecret(cfg.accessToken)) missingEnvVars.push('WHATSAPP_ACCESS_TOKEN');
  if (!isRealSecret(cfg.phoneNumberId)) missingEnvVars.push('WHATSAPP_PHONE_NUMBER_ID');
  if (!webhookVerifyConfigured) missingEnvVars.push('WHATSAPP_VERIFY_TOKEN');
  if (!appSecretConfigured) missingEnvVars.push('WHATSAPP_APP_SECRET');

  const voiceSynthesizerReady =
    isRealSecret(process.env.ELEVENLABS_API_KEY) && isRealSecret(process.env.ELEVENLABS_VOICE_ID);
  const sttReady =
    isRealSecret(process.env.GEMINI_API_KEY) ||
    isRealSecret(process.env.GROQ_API_KEY) ||
    isRealSecret(process.env.ELEVENLABS_API_KEY) ||
    isRealSecret(process.env.OPENAI_API_KEY);

  return {
    enabled: cfg.enabled,
    messagingConfigured,
    webhookVerifyConfigured,
    appSecretConfigured,
    businessAccountConfigured,
    voiceRepliesEnabled: cfg.voiceRepliesEnabled,
    voiceSynthesizerReady,
    sttReady,
    apiVersion: cfg.apiVersion,
    missingEnvVars,
  };
}
