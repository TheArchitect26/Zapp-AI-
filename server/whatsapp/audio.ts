import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { GoogleGenAI } from '@google/genai';
import { getOrchestrationConfig } from '../ai/config.ts';
import { isProviderKeyConfigured } from '../ai/registry.ts';
import { db } from '../db.ts';
import {
  getVoiceServiceStatus,
  stripMarkdownForSpeech,
  synthesizeSpeechWithElevenLabs,
  type VoiceSynthesisOptions,
  type VoiceSynthesisResult,
} from '../services/voice-service.ts';
import { getWhatsAppConfig } from './config.ts';
import { redactWhatsAppSecrets } from './security.ts';

const execFileAsync = promisify(execFile);

export class WhatsAppAudioFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WhatsAppAudioFormatError';
  }
}

export class WhatsAppTranscriptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WhatsAppTranscriptionError';
  }
}

export interface TranscribeAudioResult {
  transcript: string;
  sttProvider: 'gemini' | 'groq' | 'elevenlabs' | 'openai';
  latencyMs: number;
}

const INBOUND_AUDIO_MIME_SET = new Set([
  'audio/ogg',
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/m4a',
  'audio/aac',
  'audio/amr',
  'audio/wav',
  'audio/x-wav',
  'audio/webm',
]);

const WHATSAPP_OUTBOUND_AUDIO_MIME_SET = new Set([
  'audio/mpeg',
  'audio/ogg',
  'audio/mp4',
  'audio/aac',
  'audio/amr',
]);

export function normalizeIncomingAudioMime(rawMime: string): string {
  const base = rawMime.split(';')[0].trim().toLowerCase();
  if (base === 'audio/mp3') return 'audio/mpeg';
  if (base === 'audio/m4a') return 'audio/mp4';
  if (base === 'audio/x-wav') return 'audio/wav';
  if (base === 'application/ogg') return 'audio/ogg';
  return base;
}

export function isSupportedIncomingAudioMime(rawMime: string): boolean {
  const norm = normalizeIncomingAudioMime(rawMime);
  return INBOUND_AUDIO_MIME_SET.has(norm);
}

export function verifyWhatsAppAudioMagicBytes(buffer: Buffer, mimeType: string): boolean {
  if (!buffer || buffer.length < 4) return false;
  const norm = mimeType.split(';')[0].trim().toLowerCase();

  if (norm === 'audio/mpeg') {
    const isId3 = buffer.subarray(0, 3).toString('ascii') === 'ID3';
    const isMpegFrame = buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0;
    return isId3 || isMpegFrame;
  }

  if (norm === 'audio/ogg') {
    const isOgg = buffer.subarray(0, 4).toString('ascii') === 'OggS';
    if (!isOgg) return false;
    // WhatsApp requires OPUS inside Ogg (not Vorbis/Speex)
    return buffer.includes(Buffer.from('OpusHead', 'ascii'));
  }

  if (norm === 'audio/mp4') {
    return buffer.length >= 8 && buffer.subarray(4, 8).toString('ascii') === 'ftyp';
  }

  if (norm === 'audio/amr') {
    return buffer.subarray(0, 5).toString('ascii') === '#!AMR';
  }

  if (norm === 'audio/aac') {
    const isAdts = buffer[0] === 0xff && (buffer[1] & 0xf0) === 0xf0;
    const isAdif = buffer.subarray(0, 4).toString('ascii') === 'ADIF';
    return isAdts || isAdif;
  }

  return false;
}

/**
 * Ensures an outbound audio buffer is natively accepted by Meta WhatsApp Cloud API.
 * Validates magic bytes for supported formats and optionally transcodes WAV/WebM via ffmpeg if installed.
 */
export async function ensureWhatsAppCompatibleAudio(params: {
  buffer: Buffer;
  mimeType: string;
}): Promise<{ buffer: Buffer; mimeType: string; filename: string; converted: boolean }> {
  const norm = normalizeIncomingAudioMime(params.mimeType);

  if (WHATSAPP_OUTBOUND_AUDIO_MIME_SET.has(norm)) {
    if (!verifyWhatsAppAudioMagicBytes(params.buffer, norm)) {
      throw new WhatsAppAudioFormatError(`Audio bytes do not match WhatsApp-compatible ${norm} container.`);
    }
    const ext =
      norm === 'audio/mpeg'
        ? 'mp3'
        : norm === 'audio/ogg'
          ? 'ogg'
          : norm === 'audio/mp4'
            ? 'm4a'
            : norm === 'audio/amr'
              ? 'amr'
              : 'aac';
    return {
      buffer: params.buffer,
      mimeType: norm,
      filename: `zapp-reply.${ext}`,
      converted: false,
    };
  }

  // Attempt safe sandboxed ffmpeg transcoding (e.g. WAV -> OGG Opus) when available on host
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zapp-wa-audio-'));
  const inputPath = path.join(tmpDir, 'input.audio');
  const outputPath = path.join(tmpDir, 'output.ogg');

  try {
    fs.writeFileSync(inputPath, params.buffer);
    await execFileAsync(
      'ffmpeg',
      ['-y', '-i', inputPath, '-vn', '-c:a', 'libopus', '-b:a', '48k', '-ac', '1', outputPath],
      { timeout: 15000 }
    );
    const converted = fs.readFileSync(outputPath);
    if (!verifyWhatsAppAudioMagicBytes(converted, 'audio/ogg')) {
      throw new WhatsAppAudioFormatError('Converted audio did not produce valid OGG/Opus bytes.');
    }
    return {
      buffer: converted,
      mimeType: 'audio/ogg',
      filename: 'zapp-reply.ogg',
      converted: true,
    };
  } catch (err) {
    throw new WhatsAppAudioFormatError(
      `Audio format ${norm} is not accepted by WhatsApp Cloud API and transcoding is unavailable: ${redactWhatsAppSecrets(err)}`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function transcribeWithGemini(params: {
  buffer: Buffer;
  mimeType: string;
  preferredLanguage?: string;
}): Promise<string> {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const langHint = params.preferredLanguage ? ` Expected user language hint: ${params.preferredLanguage}.` : '';
  const response = await ai.models.generateContent({
    model: 'gemini-3.5-transcribe',
    contents: {
      parts: [
        {
          inlineData: {
            mimeType: params.mimeType,
            data: params.buffer.toString('base64'),
          },
        },
        {
          text: `Transcribe this voice message accurately into plain text only, without commentary.${langHint}`,
        },
      ],
    },
  });
  return (response.text || '').trim();
}

async function transcribeWithWhisperEndpoint(params: {
  url: string;
  apiKey: string;
  model: string;
  buffer: Buffer;
  mimeType: string;
  fetchImpl: typeof fetch;
  timeoutMs: number;
}): Promise<string> {
  const ext = params.mimeType.includes('ogg')
    ? 'ogg'
    : params.mimeType.includes('mpeg')
      ? 'mp3'
      : params.mimeType.includes('mp4')
        ? 'm4a'
        : 'wav';

  const form = new FormData();
  form.append('model', params.model);
  form.append('file', new Blob([new Uint8Array(params.buffer)], { type: params.mimeType }), `voice.${ext}`);

  const res = await params.fetchImpl(params.url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.apiKey}`,
    },
    body: form,
    redirect: 'error',
    signal: AbortSignal.timeout(params.timeoutMs),
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${redactWhatsAppSecrets(await res.text())}`);
  }
  const data = (await res.json()) as { text?: string };
  return (data.text || '').trim();
}

async function transcribeWithElevenLabsScribe(params: {
  apiKey: string;
  buffer: Buffer;
  mimeType: string;
  fetchImpl: typeof fetch;
  timeoutMs: number;
}): Promise<string> {
  const orch = getOrchestrationConfig();
  const form = new FormData();
  form.append('model_id', 'scribe_v1');
  form.append('file', new Blob([new Uint8Array(params.buffer)], { type: params.mimeType }), 'voice.ogg');

  const res = await params.fetchImpl(`${orch.elevenLabsBaseUrl}/speech-to-text`, {
    method: 'POST',
    headers: {
      'xi-api-key': params.apiKey,
    },
    body: form,
    redirect: 'error',
    signal: AbortSignal.timeout(params.timeoutMs),
  });

  if (!res.ok) {
    throw new Error(`ElevenLabs STT HTTP ${res.status}: ${redactWhatsAppSecrets(await res.text())}`);
  }
  const data = (await res.json()) as { text?: string };
  return (data.text || '').trim();
}

export async function transcribeWhatsAppAudio(params: {
  buffer: Buffer;
  mimeType: string;
  preferredLanguage?: string;
  fetchImpl?: typeof fetch;
  geminiTranscribeFn?: typeof transcribeWithGemini;
}): Promise<TranscribeAudioResult> {
  const cfg = getWhatsAppConfig();
  const normMime = normalizeIncomingAudioMime(params.mimeType);
  if (!params.buffer || params.buffer.length === 0) {
    throw new WhatsAppTranscriptionError('Received an empty audio clip.');
  }
  if (!isSupportedIncomingAudioMime(normMime)) {
    throw new WhatsAppTranscriptionError(`Unsupported WhatsApp audio format: ${normMime}`);
  }

  const fetchImpl = params.fetchImpl || fetch;
  const geminiFn = params.geminiTranscribeFn || transcribeWithGemini;
  const startedAt = Date.now();

  const order: Array<'gemini' | 'groq' | 'elevenlabs' | 'openai'> =
    cfg.sttProvider === 'auto'
      ? ['gemini', 'groq', 'elevenlabs', 'openai']
      : [cfg.sttProvider];

  const errors: string[] = [];
  for (const provider of order) {
    try {
      if (provider === 'gemini' && isProviderKeyConfigured('GEMINI_API_KEY')) {
        const transcript = await geminiFn({
          buffer: params.buffer,
          mimeType: normMime,
          preferredLanguage: params.preferredLanguage,
        });
        if (transcript) {
          return { transcript, sttProvider: 'gemini', latencyMs: Date.now() - startedAt };
        }
      } else if (provider === 'groq' && isProviderKeyConfigured('GROQ_API_KEY')) {
        const transcript = await transcribeWithWhisperEndpoint({
          url: 'https://api.groq.com/openai/v1/audio/transcriptions',
          apiKey: (process.env.GROQ_API_KEY || '').trim(),
          model: 'whisper-large-v3-turbo',
          buffer: params.buffer,
          mimeType: normMime,
          fetchImpl,
          timeoutMs: cfg.requestTimeoutMs,
        });
        if (transcript) {
          return { transcript, sttProvider: 'groq', latencyMs: Date.now() - startedAt };
        }
      } else if (provider === 'elevenlabs' && isProviderKeyConfigured('ELEVENLABS_API_KEY')) {
        const transcript = await transcribeWithElevenLabsScribe({
          apiKey: (process.env.ELEVENLABS_API_KEY || '').trim(),
          buffer: params.buffer,
          mimeType: normMime,
          fetchImpl,
          timeoutMs: cfg.requestTimeoutMs,
        });
        if (transcript) {
          return { transcript, sttProvider: 'elevenlabs', latencyMs: Date.now() - startedAt };
        }
      } else if (provider === 'openai' && isProviderKeyConfigured('OPENAI_API_KEY')) {
        const transcript = await transcribeWithWhisperEndpoint({
          url: 'https://api.openai.com/v1/audio/transcriptions',
          apiKey: (process.env.OPENAI_API_KEY || '').trim(),
          model: 'whisper-1',
          buffer: params.buffer,
          mimeType: normMime,
          fetchImpl,
          timeoutMs: cfg.requestTimeoutMs,
        });
        if (transcript) {
          return { transcript, sttProvider: 'openai', latencyMs: Date.now() - startedAt };
        }
      }
    } catch (err) {
      errors.push(`${provider}: ${redactWhatsAppSecrets(err)}`);
    }
  }

  throw new WhatsAppTranscriptionError(
    errors.length > 0
      ? `Voice transcription unavailable (${errors.join(' | ')})`
      : 'No speech-to-text service is currently configured on the server.'
  );
}

export function countTodayVoiceRepliesForWaUser(waId: string): number {
  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);
  const row = db
    .prepare(
      `SELECT COUNT(*) as count FROM whatsapp_messages WHERE wa_id = ? AND direction = 'outbound' AND voice_used = 1 AND created_at >= ?`
    )
    .get(waId, startOfDay.toISOString()) as { count: number };
  return row.count || 0;
}

export interface WhatsAppVoiceSynthesisOutcome {
  ok: boolean;
  audioBuffer?: Buffer;
  mimeType?: string;
  filename?: string;
  reason?: string;
}

/**
 * Generates an ElevenLabs voice reply strictly within server cost controls.
 * Never throws; returns `{ ok: false, reason }` so WhatsApp always degrades safely to text.
 */
export async function generateWhatsAppVoiceReply(params: {
  waId: string;
  text: string;
  userVoiceOptIn: boolean;
  synthesizeFn?: (opts: VoiceSynthesisOptions) => Promise<VoiceSynthesisResult>;
}): Promise<WhatsAppVoiceSynthesisOutcome> {
  const cfg = getWhatsAppConfig();
  if (!cfg.voiceRepliesEnabled) {
    return { ok: false, reason: 'WhatsApp voice replies are disabled by server policy.' };
  }
  if (!params.userVoiceOptIn) {
    return { ok: false, reason: 'User has not opted in to voice replies.' };
  }
  const voiceStatus = getVoiceServiceStatus();
  if (!voiceStatus.configured && !params.synthesizeFn) {
    return { ok: false, reason: 'ElevenLabs credentials are not configured.' };
  }

  const dailyUsed = countTodayVoiceRepliesForWaUser(params.waId);
  if (dailyUsed >= cfg.maxDailyVoiceReplies) {
    return {
      ok: false,
      reason: `Daily WhatsApp voice reply quota reached (${cfg.maxDailyVoiceReplies}/day).`,
    };
  }

  const speakable = stripMarkdownForSpeech(params.text);
  if (!speakable) {
    return { ok: false, reason: 'Reply had no speakable text.' };
  }
  const truncated =
    speakable.length > cfg.voiceMaxChars
      ? `${speakable.slice(0, cfg.voiceMaxChars - 3).trim()}...`
      : speakable;

  try {
    const synth = params.synthesizeFn || synthesizeSpeechWithElevenLabs;
    const rawResult = await synth({
      text: truncated,
      outputFormat: 'mp3_44100_128',
      stream: false,
      timeoutMs: cfg.requestTimeoutMs,
    });

    const compatible = await ensureWhatsAppCompatibleAudio({
      buffer: rawResult.audioBuffer,
      mimeType: rawResult.mimeType,
    });

    return {
      ok: true,
      audioBuffer: compatible.buffer,
      mimeType: compatible.mimeType,
      filename: compatible.filename,
    };
  } catch (err) {
    return {
      ok: false,
      reason: redactWhatsAppSecrets(err),
    };
  }
}
