import { GoogleGenAI } from '@google/genai';
import { db } from '../../db.ts';
import { readStoredDocumentBuffer } from '../../documents.ts';
import { synthesizeSpeechWithElevenLabs } from '../../services/voice-service.ts';
import { safeFetchHttps } from '../security.ts';
import type { ToolDefinitionSpec } from '../types.ts';

function getGeminiKey(): string | null {
  const key = process.env.GEMINI_API_KEY?.trim();
  return key && !key.startsWith('MY_') ? key : null;
}

function getOpenAiKey(): string | null {
  const key = process.env.OPENAI_API_KEY?.trim();
  return key && !key.startsWith('MY_') ? key : null;
}

function resolveDocumentInlineData(
  userId: string,
  documentId?: string,
  base64Data?: string,
  mimeType?: string
): { mimeType: string; data: string } | null {
  if (documentId) {
    const row = db
      .prepare(`SELECT mime_type, storage_path FROM documents WHERE id = ? AND user_id = ?`)
      .get(documentId, userId) as { mime_type: string; storage_path: string } | undefined;
    if (!row || !row.storage_path) return null;
    const buf = readStoredDocumentBuffer(userId, row.storage_path);
    if (!buf) return null;
    return { mimeType: row.mime_type, data: buf.toString('base64') };
  }
  if (base64Data) {
    const match = base64Data.match(/^data:([^;]+);base64,(.+)$/);
    if (match) {
      return { mimeType: mimeType || match[1], data: match[2] };
    }
    return { mimeType: mimeType || 'image/png', data: base64Data.trim() };
  }
  return null;
}

export const CREATIVE_TOOLS: ToolDefinitionSpec[] = [
  {
    id: 'image_understand',
    name: 'Vision Image Understanding',
    version: '1.0.0',
    provider: 'gemini-vision',
    category: 'creative',
    riskLevel: 'read_only',
    description: 'Analyze uploaded images or screenshots for layout, entities, defects, or structured descriptions.',
    authRequirement: 'server_env',
    requiredPermissions: ['project_documents'],
    supportedAgentTypes: ['agent-researcher', 'agent-developer', 'agent-writer', 'agent-analyst'],
    defaultRequiresApproval: false,
    defaultRateLimitPerMin: 20,
    timeoutMs: 20000,
    inputSchema: {
      documentId: 'optional uploaded image document ID',
      imageBase64: 'optional base64 data string',
      mimeType: 'optional MIME type (default image/png)',
      prompt: 'what to analyze in the image',
    },
    validateArgs: (args) => {
      if (!args.documentId && !args.imageBase64) {
        return { ok: false, error: 'Either documentId or imageBase64 is required.' };
      }
      return { ok: true };
    },
    execute: async (ctx, args) => {
      const apiKey = getGeminiKey();
      if (!apiKey) {
        return {
          status: 'requires_credentials',
          code: 'GEMINI_API_KEY_MISSING',
          summary: 'GEMINI_API_KEY is required on the server for image understanding.',
          error: 'GEMINI_API_KEY not configured.',
        };
      }
      const inline = resolveDocumentInlineData(
        ctx.userId,
        args.documentId ? String(args.documentId) : undefined,
        args.imageBase64 ? String(args.imageBase64) : undefined,
        args.mimeType ? String(args.mimeType) : undefined
      );
      if (!inline) {
        return { status: 'failed', summary: 'Referenced image document was not found.', error: 'Image missing.' };
      }

      const ai = new GoogleGenAI({ apiKey, httpOptions: { headers: { 'User-Agent': 'aistudio-build' } } });
      const res = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: [
          {
            role: 'user',
            parts: [
              { inlineData: inline },
              { text: String(args.prompt || 'Describe and analyze every important visual detail accurately.') },
            ],
          },
        ],
      });
      const text = res.text || '';
      return {
        status: 'executed',
        summary: `Analyzed image via Gemini Vision (${text.length} chars).`,
        data: { analysis: text, model: 'gemini-4-hydrogen' },
      };
    },
  },
  {
    id: 'ocr_extract',
    name: 'Document & Image OCR Extractor',
    version: '1.0.0',
    provider: 'gemini-ocr',
    category: 'creative',
    riskLevel: 'read_only',
    description: 'Extract verbatim text, tables, and form fields from scanned PDFs, receipts, IDs, or photos.',
    authRequirement: 'server_env',
    requiredPermissions: ['project_documents'],
    supportedAgentTypes: ['agent-analyst', 'agent-business', 'agent-researcher'],
    defaultRequiresApproval: false,
    defaultRateLimitPerMin: 20,
    timeoutMs: 22000,
    inputSchema: {
      documentId: 'optional uploaded image/PDF document ID',
      fileBase64: 'optional base64 string',
      mimeType: 'optional MIME type (image/png, application/pdf)',
    },
    validateArgs: (args) =>
      args.documentId || args.fileBase64
        ? { ok: true }
        : { ok: false, error: 'Either documentId or fileBase64 is required.' },
    execute: async (ctx, args) => {
      const apiKey = getGeminiKey();
      if (!apiKey) {
        return {
          status: 'requires_credentials',
          code: 'GEMINI_API_KEY_MISSING',
          summary: 'GEMINI_API_KEY is required on the server for OCR extraction.',
          error: 'GEMINI_API_KEY not configured.',
        };
      }
      const inline = resolveDocumentInlineData(
        ctx.userId,
        args.documentId ? String(args.documentId) : undefined,
        args.fileBase64 ? String(args.fileBase64) : undefined,
        args.mimeType ? String(args.mimeType) : undefined
      );
      if (!inline) return { status: 'failed', summary: 'Document not found.', error: 'Missing file.' };

      const ai = new GoogleGenAI({ apiKey, httpOptions: { headers: { 'User-Agent': 'aistudio-build' } } });
      const res = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: [
          {
            role: 'user',
            parts: [
              { inlineData: inline },
              {
                text: 'Perform faithful OCR. Transcribe all visible text, tables (as markdown tables), amounts, dates, and reference numbers without inventing missing values.',
              },
            ],
          },
        ],
      });
      const text = res.text || '';
      return {
        status: 'executed',
        summary: `Extracted ${text.length} OCR character(s).`,
        data: { text, mimeType: inline.mimeType },
      };
    },
  },
  {
    id: 'audio_tts',
    name: 'Text-to-Speech Generator',
    version: '1.0.0',
    provider: 'gemini-tts',
    category: 'creative',
    riskLevel: 'low_risk_reversible',
    description: 'Synthesize spoken audio using ElevenLabs (when configured) or Gemini 3.8 Flash Lite TTS.',
    authRequirement: 'server_env',
    supportedAgentTypes: ['agent-writer', 'agent-business'],
    defaultRequiresApproval: false,
    defaultRateLimitPerMin: 15,
    timeoutMs: 20000,
    inputSchema: {
      text: 'string (1-3000 chars)',
      voiceName: 'optional voice name (e.g. Kore or ElevenLabs voiceId)',
    },
    validateArgs: (args) => {
      const t = String(args.text || '').trim();
      return t.length >= 1 && t.length <= 3000 ? { ok: true } : { ok: false, error: 'text must be 1 to 3000 characters.' };
    },
    execute: async (_ctx, args) => {
      const text = String(args.text || '').trim();
      // Prefer ElevenLabs if explicitly configured, otherwise Gemini TTS
      try {
        const elRes = await synthesizeSpeechWithElevenLabs({ text, voiceId: args.voiceName ? String(args.voiceName) : undefined });
        return {
          status: 'executed',
          summary: `Synthesized speech via ElevenLabs (${elRes.audioBuffer.length} bytes).`,
          data: {
            provider: 'elevenlabs',
            mimeType: elRes.mimeType,
            audioBase64: elRes.audioBuffer.toString('base64'),
          },
        };
      } catch {
        // Fallback to Gemini TTS
      }

      const apiKey = getGeminiKey();
      if (!apiKey) {
        return {
          status: 'requires_credentials',
          code: 'TTS_NOT_CONFIGURED',
          summary: 'Configure ELEVENLABS_API_KEY or GEMINI_API_KEY for speech synthesis.',
          error: 'No TTS key configured.',
        };
      }

      const ttsAi = new GoogleGenAI({
        apiKey,
        apiVersion: 'v1beta',
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });
      const response = await ttsAi.models.generateContent({
        model: 'gemini-3.8-flash-lite-tts',
        contents: [{ role: 'user', parts: [{ text }] }],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: String(args.voiceName || 'Kore') },
            },
          },
        },
      });
      const inline = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
      if (!inline?.data) {
        return { status: 'failed', summary: 'TTS model returned no audio.', error: 'Empty audio output.' };
      }
      return {
        status: 'executed',
        summary: `Synthesized Gemini speech audio (${inline.mimeType || 'audio/wav'}).`,
        data: {
          provider: 'gemini-3.8-flash-lite-tts',
          mimeType: inline.mimeType || 'audio/wav',
          audioBase64: inline.data,
        },
      };
    },
  },
  {
    id: 'audio_stt',
    name: 'Speech-to-Text Transcription',
    version: '1.0.0',
    provider: 'gemini-transcribe',
    category: 'creative',
    riskLevel: 'read_only',
    description: 'Transcribe speech from uploaded audio files or base64 audio recordings using Gemini Transcribe.',
    authRequirement: 'server_env',
    supportedAgentTypes: ['agent-researcher', 'agent-writer', 'agent-business'],
    defaultRequiresApproval: false,
    defaultRateLimitPerMin: 15,
    timeoutMs: 25000,
    inputSchema: {
      audioBase64: 'base64 audio string (or documentId)',
      mimeType: 'audio/mp3 | audio/wav | audio/webm',
      documentId: 'optional uploaded audio document ID',
    },
    validateArgs: (args) =>
      args.audioBase64 || args.documentId ? { ok: true } : { ok: false, error: 'audioBase64 or documentId required.' },
    execute: async (ctx, args) => {
      const apiKey = getGeminiKey();
      if (!apiKey) {
        return {
          status: 'requires_credentials',
          code: 'GEMINI_API_KEY_MISSING',
          summary: 'GEMINI_API_KEY is required for speech transcription.',
          error: 'GEMINI_API_KEY missing.',
        };
      }
      const inline = resolveDocumentInlineData(
        ctx.userId,
        args.documentId ? String(args.documentId) : undefined,
        args.audioBase64 ? String(args.audioBase64) : undefined,
        args.mimeType ? String(args.mimeType) : 'audio/webm'
      );
      if (!inline) return { status: 'failed', summary: 'Audio payload missing.', error: 'Missing audio.' };
      const ai = new GoogleGenAI({ apiKey, httpOptions: { headers: { 'User-Agent': 'aistudio-build' } } });
      const res = await ai.models.generateContent({
        model: 'gemini-3.5-transcribe',
        contents: [
          {
            role: 'user',
            parts: [{ inlineData: inline }, { text: 'Transcribe this audio accurately with speaker breaks where clear.' }],
          },
        ],
      });
      const transcript = res.text || '';
      return {
        status: 'executed',
        summary: `Transcribed ${transcript.length} characters of audio.`,
        data: { transcript },
      };
    },
  },
  {
    id: 'image_generate',
    name: 'AI Image Generation',
    version: '1.0.0',
    provider: 'gemini-image',
    category: 'creative',
    riskLevel: 'low_risk_reversible',
    description: 'Generate high-resolution images via paid-tier Gemini Image or OpenAI DALL-E when billed key is available.',
    authRequirement: 'server_env',
    supportedAgentTypes: ['agent-writer', 'agent-business'],
    defaultRequiresApproval: false,
    defaultRateLimitPerMin: 10,
    timeoutMs: 30000,
    inputSchema: {
      prompt: 'descriptive image prompt',
      aspectRatio: 'optional "1:1" | "16:9" | "9:16" | "4:3"',
    },
    validateArgs: (args) =>
      String(args.prompt || '').trim().length >= 3
        ? { ok: true }
        : { ok: false, error: 'prompt must be at least 3 characters.' },
    execute: async (ctx, args) => {
      const prompt = String(args.prompt).trim();
      const geminiKey = getGeminiKey();
      const openaiKey = getOpenAiKey();

      if (!geminiKey && !openaiKey) {
        return {
          status: 'requires_credentials',
          code: 'IMAGE_GEN_KEY_MISSING',
          summary: 'Configure a billed GEMINI_API_KEY or OPENAI_API_KEY on the server for image generation.',
          error: 'No image generation API key configured.',
        };
      }

      if (geminiKey) {
        try {
          const ai = new GoogleGenAI({ apiKey: geminiKey, httpOptions: { headers: { 'User-Agent': 'aistudio-build' } } });
          const res = await ai.models.generateContent({
            model: 'gemini-3.1-flash-lite-image',
            contents: prompt,
            config: {
              responseModalities: ['IMAGE'],
              imageConfig: { aspectRatio: String(args.aspectRatio || '1:1') },
            },
          });
          const parts = res.candidates?.[0]?.content?.parts || [];
          const imgPart = parts.find((p) => p.inlineData?.data);
          if (imgPart?.inlineData?.data) {
            return {
              status: 'executed',
              summary: 'Generated image via Gemini Image.',
              data: {
                provider: 'gemini-3.1-flash-lite-image',
                mimeType: imgPart.inlineData.mimeType || 'image/png',
                imageBase64: imgPart.inlineData.data,
              },
            };
          }
        } catch (err) {
          if (!openaiKey) {
            const msg = err instanceof Error ? err.message : 'Gemini image generation requires a paid API key.';
            return {
              status: /billing|paid|permission|quota/i.test(msg) ? 'requires_credentials' : 'failed',
              code: 'IMAGE_GEN_BILLING_OR_QUOTA',
              summary: msg,
              error: msg,
            };
          }
        }
      }

      if (openaiKey) {
        const res = await safeFetchHttps(
          'https://api.openai.com/v1/images/generations',
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${openaiKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: 'gpt-image-1', prompt, size: '1024x1024' }),
          },
          ctx.signal,
          28000
        );
        const data = (await res.json()) as { data?: Array<{ b64_json?: string; url?: string }>; error?: { message?: string } };
        if (res.ok && data.data?.[0]) {
          return {
            status: 'executed',
            summary: 'Generated image via OpenAI.',
            data: {
              provider: 'openai',
              mimeType: 'image/png',
              imageBase64: data.data[0].b64_json || null,
              imageUrl: data.data[0].url || null,
            },
          };
        }
        return { status: 'failed', summary: data.error?.message || `OpenAI image HTTP ${res.status}`, error: data.error?.message };
      }

      return { status: 'failed', summary: 'Image model returned no visual asset.', error: 'Empty output.' };
    },
  },
  {
    id: 'image_edit',
    name: 'AI Image Editing',
    version: '1.0.0',
    provider: 'gemini-image-edit',
    category: 'creative',
    riskLevel: 'low_risk_reversible',
    description: 'Edit an uploaded image using natural-language instructions (requires paid Gemini Image key).',
    authRequirement: 'server_env',
    supportedAgentTypes: ['agent-writer'],
    defaultRequiresApproval: false,
    defaultRateLimitPerMin: 10,
    timeoutMs: 30000,
    inputSchema: {
      prompt: 'editing instruction',
      documentId: 'optional uploaded image ID',
      imageBase64: 'optional base64 image string',
    },
    validateArgs: (args) =>
      String(args.prompt || '').trim() && (args.documentId || args.imageBase64)
        ? { ok: true }
        : { ok: false, error: 'prompt and either documentId or imageBase64 are required.' },
    execute: async (ctx, args) => {
      const apiKey = getGeminiKey();
      if (!apiKey) {
        return {
          status: 'requires_credentials',
          summary: 'Billed GEMINI_API_KEY is required on the server for image editing.',
          error: 'GEMINI_API_KEY missing.',
        };
      }
      const inline = resolveDocumentInlineData(
        ctx.userId,
        args.documentId ? String(args.documentId) : undefined,
        args.imageBase64 ? String(args.imageBase64) : undefined,
        'image/png'
      );
      if (!inline) return { status: 'failed', summary: 'Source image missing.', error: 'Missing image.' };
      try {
        const ai = new GoogleGenAI({ apiKey, httpOptions: { headers: { 'User-Agent': 'aistudio-build' } } });
        const res = await ai.models.generateContent({
          model: 'gemini-nano-banana-3',
          contents: [{ role: 'user', parts: [{ inlineData: inline }, { text: String(args.prompt) }] }],
          config: { responseModalities: ['IMAGE'] },
        });
        const imgPart = res.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
        if (!imgPart?.inlineData?.data) {
          return { status: 'failed', summary: 'Image edit returned no image.', error: 'Empty output.' };
        }
        return {
          status: 'executed',
          summary: 'Edited image successfully.',
          data: { mimeType: imgPart.inlineData.mimeType || 'image/png', imageBase64: imgPart.inlineData.data },
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Image editing requires paid API tier.';
        return {
          status: /billing|paid|permission|quota/i.test(msg) ? 'requires_credentials' : 'failed',
          summary: msg,
          error: msg,
        };
      }
    },
  },
  {
    id: 'video_generate',
    name: 'AI Video Generation',
    version: '1.0.0',
    provider: 'gemini-omni',
    category: 'creative',
    riskLevel: 'financial_sensitive',
    description: 'Generate short clips via paid Gemini Omni 1.2 Flash Interactions API (approval + paid key required).',
    authRequirement: 'server_env',
    supportedAgentTypes: ['agent-writer'],
    defaultRequiresApproval: true,
    defaultRateLimitPerMin: 5,
    timeoutMs: 35000,
    inputSchema: { prompt: 'video prompt description' },
    validateArgs: (args) =>
      String(args.prompt || '').trim().length >= 5
        ? { ok: true }
        : { ok: false, error: 'prompt must be at least 5 characters.' },
    execute: async (_ctx, args) => {
      const apiKey = getGeminiKey();
      if (!apiKey) {
        return {
          status: 'requires_credentials',
          code: 'PAID_MEDIA_KEY_REQUIRED',
          summary: 'Video generation requires a paid-tier GEMINI_API_KEY configured on the server.',
          error: 'GEMINI_API_KEY missing.',
        };
      }
      try {
        const ai = new GoogleGenAI({ apiKey, httpOptions: { headers: { 'User-Agent': 'aistudio-build' } } });
        const interaction = await (ai as unknown as {
          interactions: { create: (opts: Record<string, unknown>) => Promise<Record<string, unknown>> };
        }).interactions.create({
          model: 'gemini-omni-1.2-flash',
          input: String(args.prompt),
          response_modalities: ['VIDEO'],
        });
        return {
          status: 'executed',
          summary: 'Submitted video generation interaction.',
          data: interaction,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Video generation requires paid Gemini Omni access.';
        return {
          status: /billing|paid|permission|quota/i.test(msg) ? 'requires_credentials' : 'failed',
          summary: msg,
          error: msg,
        };
      }
    },
  },
];
