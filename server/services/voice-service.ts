import { getOrchestrationConfig } from '../ai/config.ts';
import { sanitizeErrorMessage, validateExternalProviderUrl } from '../ai/registry.ts';

export class VoiceNotConfiguredError extends Error {
  missingEnvVars: string[];
  constructor(message: string, missingEnvVars: string[] = ['ELEVENLABS_API_KEY', 'ELEVENLABS_VOICE_ID']) {
    super(message);
    this.name = 'VoiceNotConfiguredError';
    this.missingEnvVars = missingEnvVars;
  }
}

export class VoiceSynthesisError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 502) {
    super(message);
    this.name = 'VoiceSynthesisError';
    this.statusCode = statusCode;
  }
}

export interface VoiceSynthesisOptions {
  text: string;
  voiceId?: string;
  modelId?: string;
  outputFormat?: string;
  optimizeStreamingLatency?: number;
  stability?: number;
  similarityBoost?: number;
  stream?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface VoiceSynthesisResult {
  audioBuffer: Buffer;
  mimeType: string;
  voiceId: string;
  modelId: string;
  latencyMs: number;
}

const SAFE_VOICE_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;
const SAFE_MODEL_ID_RE = /^[a-zA-Z0-9_.-]{3,64}$/;

export function stripMarkdownForSpeech(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' (code snippet provided on screen) ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/[*_~]+/g, '')
    .replace(/\|+/g, ', ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function getVoiceServiceStatus(): {
  configured: boolean;
  apiKeyConfigured: boolean;
  voiceIdConfigured: boolean;
  modelId: string;
} {
  const cfg = getOrchestrationConfig();
  const apiKeyConfigured = Boolean(cfg.elevenLabsApiKey && !cfg.elevenLabsApiKey.startsWith('MY_'));
  const voiceIdConfigured = Boolean(cfg.elevenLabsVoiceId && SAFE_VOICE_ID_RE.test(cfg.elevenLabsVoiceId));
  return {
    configured: apiKeyConfigured && voiceIdConfigured,
    apiKeyConfigured,
    voiceIdConfigured,
    modelId: cfg.elevenLabsModelId,
  };
}

export async function synthesizeSpeechWithElevenLabs(
  options: VoiceSynthesisOptions
): Promise<VoiceSynthesisResult> {
  const cfg = getOrchestrationConfig();
  const apiKey = cfg.elevenLabsApiKey;
  if (!apiKey || apiKey.startsWith('MY_')) {
    throw new VoiceNotConfiguredError(
      'ElevenLabs voice synthesis is not configured on the server.',
      ['ELEVENLABS_API_KEY']
    );
  }

  const resolvedVoiceId = (options.voiceId || cfg.elevenLabsVoiceId || '').trim();
  if (!resolvedVoiceId) {
    throw new VoiceNotConfiguredError(
      'Default ElevenLabs voice ID is not configured on the server.',
      ['ELEVENLABS_VOICE_ID']
    );
  }
  if (!SAFE_VOICE_ID_RE.test(resolvedVoiceId)) {
    throw new VoiceSynthesisError('Invalid ElevenLabs voice identifier.', 400);
  }

  const resolvedModelId = (options.modelId || cfg.elevenLabsModelId || 'eleven_flash_v2_5').trim();
  if (!SAFE_MODEL_ID_RE.test(resolvedModelId)) {
    throw new VoiceSynthesisError('Invalid ElevenLabs model identifier.', 400);
  }

  const spokenText = stripMarkdownForSpeech(options.text).slice(0, 4500);
  if (!spokenText) {
    throw new VoiceSynthesisError('No speakable text remained after sanitization.', 400);
  }

  const safeBaseUrl = validateExternalProviderUrl(cfg.elevenLabsBaseUrl);
  const outputFormat = options.outputFormat || 'mp3_44100_128';
  const useStreamEndpoint = options.stream !== false;
  const endpoint = useStreamEndpoint
    ? `${safeBaseUrl}/text-to-speech/${encodeURIComponent(resolvedVoiceId)}/stream`
    : `${safeBaseUrl}/text-to-speech/${encodeURIComponent(resolvedVoiceId)}`;

  const query = new URLSearchParams({
    output_format: outputFormat,
    ...(useStreamEndpoint && options.optimizeStreamingLatency !== undefined
      ? { optimize_streaming_latency: String(Math.max(0, Math.min(4, Math.round(options.optimizeStreamingLatency)))) }
      : {}),
  });

  const startedAt = Date.now();
  const timeoutMs = options.timeoutMs ?? Math.max(15000, cfg.requestTimeoutMs);

  let lastError: unknown;
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (options.signal?.aborted) {
      throw new VoiceSynthesisError('Voice synthesis cancelled by client.', 499);
    }

    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const combinedSignal = options.signal
      ? AbortSignal.any([options.signal, timeoutSignal])
      : timeoutSignal;

    try {
      const res = await fetch(`${endpoint}?${query.toString()}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'audio/mpeg',
          'xi-api-key': apiKey,
        },
        body: JSON.stringify({
          text: spokenText,
          model_id: resolvedModelId,
          voice_settings: {
            stability: options.stability ?? 0.5,
            similarity_boost: options.similarityBoost ?? 0.75,
          },
        }),
        redirect: 'error',
        signal: combinedSignal,
      });

      if (!res.ok) {
        const errBody = sanitizeErrorMessage(await res.text());
        const isTransient = res.status === 429 || res.status >= 500;
        if (!isTransient || attempt === 2) {
          throw new VoiceSynthesisError(
            `Voice synthesis failed (HTTP ${res.status}): ${errBody}`,
            res.status
          );
        }
        await new Promise((resolve) => setTimeout(resolve, 500 * Math.pow(2, attempt - 1)));
        continue;
      }

      const arrayBuf = await res.arrayBuffer();
      const audioBuffer = Buffer.from(arrayBuf);
      if (audioBuffer.length === 0) {
        throw new VoiceSynthesisError('ElevenLabs returned an empty audio stream.', 502);
      }

      const mimeType = res.headers.get('content-type')?.split(';')[0]?.trim() || 'audio/mpeg';
      return {
        audioBuffer,
        mimeType,
        voiceId: resolvedVoiceId,
        modelId: resolvedModelId,
        latencyMs: Date.now() - startedAt,
      };
    } catch (err) {
      lastError = err;
      if (options.signal?.aborted || err instanceof VoiceSynthesisError) {
        throw err;
      }
      if (attempt === 2) {
        throw new VoiceSynthesisError(sanitizeErrorMessage(err), 502);
      }
      await new Promise((resolve) => setTimeout(resolve, 500 * Math.pow(2, attempt - 1)));
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new VoiceSynthesisError('Voice synthesis failed.', 502);
}
