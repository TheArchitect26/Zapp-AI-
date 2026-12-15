import {
  stripMarkdownForSpeech,
  synthesizeSpeechWithElevenLabs,
  VoiceNotConfiguredError,
  type VoiceSynthesisOptions,
  type VoiceSynthesisResult,
} from '../services/voice-service.ts';

export interface VoiceChunkEvent {
  seq: number;
  textSegment: string;
  audioBase64: string;
  mimeType: string;
  latencyMs: number;
}

export interface VoiceChunkErrorEvent {
  seq: number;
  textSegment: string;
  code: 'VOICE_NOT_CONFIGURED' | 'VOICE_SYNTHESIS_FAILED';
  error: string;
}

/**
 * Splits streamed LLM tokens into natural clause/sentence chunks for low-latency incremental TTS
 * while skipping fenced code blocks and empty markdown formatting.
 */
export class SpeechSentenceBuffer {
  private buffer = '';
  private inCodeFence = false;
  private readonly minClauseChars: number;
  private readonly maxSegmentChars: number;

  constructor(options?: { minClauseChars?: number; maxSegmentChars?: number }) {
    this.minClauseChars = options?.minClauseChars ?? 48;
    this.maxSegmentChars = options?.maxSegmentChars ?? 280;
  }

  push(delta: string): string[] {
    if (!delta) return [];
    const segments: string[] = [];

    // Split on triple-backtick code fence boundaries to avoid reading raw code aloud
    const parts = delta.split('```');
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) {
        if (!this.inCodeFence && this.buffer.trim().length > 0) {
          segments.push(...this.flushSegment());
        }
        this.inCodeFence = !this.inCodeFence;
      }
      if (!this.inCodeFence && parts[i]) {
        this.buffer += parts[i];
        segments.push(...this.extractReadySegments());
      }
    }

    return segments;
  }

  finish(): string[] {
    const out = this.flushSegment();
    this.inCodeFence = false;
    return out;
  }

  private extractReadySegments(): string[] {
    const emitted: string[] = [];

    while (this.buffer.length >= this.minClauseChars) {
      // Strong sentence boundary first (. ! ? newline)
      const sentenceRe = /[.!?](?:\s+|\n|$)|\n{2,}/;
      const match = sentenceRe.exec(this.buffer);
      if (match && match.index + match[0].length >= 16) {
        const cutIdx = match.index + match[0].length;
        const rawSeg = this.buffer.slice(0, cutIdx);
        this.buffer = this.buffer.slice(cutIdx);
        const clean = stripMarkdownForSpeech(rawSeg);
        if (clean.length >= 4) emitted.push(clean);
        continue;
      }

      // Clause boundary fallback if segment is getting long for low latency
      if (this.buffer.length >= this.maxSegmentChars) {
        const window = this.buffer.slice(0, this.maxSegmentChars);
        const clauseIdx = Math.max(window.lastIndexOf(', '), window.lastIndexOf('; '), window.lastIndexOf(': '));
        const spaceIdx = window.lastIndexOf(' ');
        const splitAt = clauseIdx >= 80 ? clauseIdx + 2 : spaceIdx >= 60 ? spaceIdx + 1 : this.maxSegmentChars;
        const rawSeg = this.buffer.slice(0, splitAt);
        this.buffer = this.buffer.slice(splitAt);
        const clean = stripMarkdownForSpeech(rawSeg);
        if (clean.length >= 4) emitted.push(clean);
        continue;
      }

      break;
    }

    return emitted;
  }

  private flushSegment(): string[] {
    const clean = stripMarkdownForSpeech(this.buffer);
    this.buffer = '';
    if (clean.length >= 2) {
      return [clean];
    }
    return [];
  }
}

export type SynthesizeVoiceFn = (options: VoiceSynthesisOptions) => Promise<VoiceSynthesisResult>;

/**
 * Coordinates ordered incremental REST chunked TTS synthesis concurrently alongside text deltas.
 * Uses a deterministic queue chain so audio segments emit in exact text order, isolates TTS failures
 * as non-fatal `audio_error` events, and cancels pending TTS work cleanly on abort/disconnect.
 */
export class OrderedVoiceStreamCoordinator {
  private readonly splitter = new SpeechSentenceBuffer();
  private readonly synthesize: SynthesizeVoiceFn;
  private readonly voiceId?: string;
  private readonly modelId?: string;
  private readonly signal?: AbortSignal;
  private readonly onAudioChunk: (event: VoiceChunkEvent) => void;
  private readonly onAudioError: (event: VoiceChunkErrorEvent) => void;
  private queueChain: Promise<void> = Promise.resolve();
  private seqCounter = 0;
  private voiceDisabledForStream = false;

  constructor(options: {
    voiceId?: string;
    modelId?: string;
    signal?: AbortSignal;
    synthesizeFn?: SynthesizeVoiceFn;
    onAudioChunk: (event: VoiceChunkEvent) => void;
    onAudioError: (event: VoiceChunkErrorEvent) => void;
  }) {
    this.voiceId = options.voiceId;
    this.modelId = options.modelId;
    this.signal = options.signal;
    this.synthesize = options.synthesizeFn || synthesizeSpeechWithElevenLabs;
    this.onAudioChunk = options.onAudioChunk;
    this.onAudioError = options.onAudioError;
  }

  pushTextDelta(delta: string): void {
    if (this.voiceDisabledForStream || this.signal?.aborted) return;
    const segments = this.splitter.push(delta);
    for (const seg of segments) {
      this.enqueueSegment(seg);
    }
  }

  async finish(): Promise<void> {
    if (!this.voiceDisabledForStream && !this.signal?.aborted) {
      const remaining = this.splitter.finish();
      for (const seg of remaining) {
        this.enqueueSegment(seg);
      }
    }
    await this.queueChain;
  }

  private enqueueSegment(textSegment: string): void {
    const seq = this.seqCounter++;
    this.queueChain = this.queueChain.then(async () => {
      if (this.voiceDisabledForStream || this.signal?.aborted) return;
      try {
        const result = await this.synthesize({
          text: textSegment,
          voiceId: this.voiceId,
          modelId: this.modelId,
          optimizeStreamingLatency: 3,
          stream: true,
          signal: this.signal,
        });
        if (this.signal?.aborted) return;
        this.onAudioChunk({
          seq,
          textSegment,
          audioBase64: result.audioBuffer.toString('base64'),
          mimeType: result.mimeType,
          latencyMs: result.latencyMs,
        });
      } catch (err) {
        if (this.signal?.aborted) return;
        if (err instanceof VoiceNotConfiguredError) {
          this.voiceDisabledForStream = true;
          this.onAudioError({
            seq,
            textSegment,
            code: 'VOICE_NOT_CONFIGURED',
            error: err.message,
          });
          return;
        }
        this.onAudioError({
          seq,
          textSegment,
          code: 'VOICE_SYNTHESIS_FAILED',
          error: err instanceof Error ? err.message : 'Unable to synthesize audio segment.',
        });
      }
    });
  }
}
