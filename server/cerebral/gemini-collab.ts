import crypto from 'node:crypto';
import { getProviderCatalog } from '../ai/registry.ts';
import { getProviderAdapter } from '../ai/router.ts';
import { markModelUnavailable, selectBestGeminiModel } from '../ai/model-discovery.ts';
import { redactSecretsInText } from '../tools/security.ts';
import { callCerebralApi, getCerebralApiStatus, type CerebralFetchFn } from './client.ts';
import { getFullArchitectureMap, scanCodeForDefects } from './code-intelligence.ts';
import { recordCerebralMemory } from './memory.ts';
import type { GeminiCerebralCollabResult, McyTaskTier } from '../../shared/mcy.ts';
import type { safeFetchHttps } from '../tools/security.ts';

export interface GeminiCollabOptions {
  topic: string;
  taskTier?: McyTaskTier;
  codeContext?: string;
  /** Optional injection for deterministic tests */
  geminiInvoker?: (args: { model: string; systemInstruction: string; prompt: string }) => Promise<string>;
  cerebralFetchFn?: CerebralFetchFn;
  discoveryFetchFn?: typeof safeFetchHttps;
}

function extractBullets(text: string, maxItems = 6): string[] {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^[\s>*\-•\d.)]+/, '').trim())
    .filter((l) => l.length >= 16 && l.length <= 260);
  return Array.from(new Set(lines)).slice(0, maxItems);
}

/**
 * Coordinates close technical collaboration between Google Gemini (using the dynamically
 * discovered highest-capability available Gemini model) and Cerebral AI for major audits,
 * architectural design, security reviews, and algorithm improvement investigations.
 */
export async function runGeminiCerebralCollaboration(
  options: GeminiCollabOptions
): Promise<GeminiCerebralCollabResult> {
  const startedAt = Date.now();
  const topic = redactSecretsInText(String(options.topic || '').trim()).slice(0, 1200);
  if (!topic) {
    throw new Error('Collaboration topic is required.');
  }
  const taskTier: McyTaskTier = options.taskTier || 'deep_reasoning';

  // 1. Dynamically discover the strongest suitable available Gemini model (never hardcoded blindly)
  const geminiPick = await selectBestGeminiModel(taskTier, { fetchFn: options.discoveryFetchFn });
  const arch = getFullArchitectureMap();
  const defects = scanCodeForDefects();
  const contextSnippet = redactSecretsInText(
    [
      `Authorized source files: ${arch.totalAuthorizedFiles} across ${arch.subsystems.filter((s) => s.present).length} subsystems.`,
      `Static scan findings: ${defects.length} (high/critical: ${defects.filter((d) => d.severity === 'high' || d.severity === 'critical').length}).`,
      defects.slice(0, 5).map((d) => `- [${d.severity}] ${d.filePath}:${d.line} ${d.summary}`).join('\n'),
      options.codeContext ? `\nFocused technical context:\n${options.codeContext.slice(0, 3500)}` : '',
    ]
      .filter(Boolean)
      .join('\n')
  );

  // 2. Run Google Gemini technical investigation
  const geminiSystem = [
    'You are Google Gemini acting as first-class Principal Reasoning & Security Architect collaborating with Cerebral AI to improve MCY Algorithm.',
    'Identify root causes, concrete engineering improvements, security risks, and measurable verification steps.',
    'Be honest about uncertainty. Never claim tests ran if you only reviewed context.',
  ].join('\n');

  let geminiFindings = '';
  let geminiIsLiveApi = false;
  let geminiModelUsed = geminiPick.modelId;
  let geminiError: string | null = null;

  if (options.geminiInvoker) {
    try {
      const text = await options.geminiInvoker({
        model: geminiPick.modelId,
        systemInstruction: geminiSystem,
        prompt: `Topic: ${topic}\n\nMCY Algorithm Context:\n${contextSnippet}`,
      });
      geminiFindings = redactSecretsInText(text.trim());
      geminiIsLiveApi = geminiFindings.length > 0;
    } catch (err) {
      geminiError = redactSecretsInText(err instanceof Error ? err.message : String(err));
      markModelUnavailable('gemini', geminiPick.modelId, geminiError);
    }
  } else {
    const geminiProv = getProviderCatalog().find((p) => p.id === 'gemini');
    const adapter = geminiProv ? getProviderAdapter('gemini') : null;
    if (geminiProv && geminiProv.configured && geminiProv.is_enabled && adapter) {
      try {
        const res = await adapter.generateStream(
          {
            provider: geminiProv,
            model: geminiPick.modelId,
            thinkingLevel: taskTier === 'fast' ? 'LOW' : 'HIGH',
            enableSearch: false,
            systemInstruction: geminiSystem,
            history: [],
            userMessage: `Topic: ${topic}\n\nMCY Algorithm Context:\n${contextSnippet}`,
            userId: 'mcy-owner-collab',
            attachments: [],
            timeoutMs: 30000,
          },
          () => {}
        );
        geminiFindings = redactSecretsInText((res.fullText || '').trim());
        geminiIsLiveApi = geminiFindings.length > 0;
      } catch (err) {
        geminiError = redactSecretsInText(err instanceof Error ? err.message : String(err));
        markModelUnavailable('gemini', geminiPick.modelId, geminiError);
      }
    } else {
      geminiError = 'GEMINI_API_KEY is not configured or provider is disabled.';
    }
  }

  if (!geminiFindings) {
    geminiModelUsed = `${geminiPick.modelId}:grounded-snapshot`;
    geminiFindings = `Gemini live call unavailable (${geminiError || 'no output'}). Grounded static context: ${arch.totalAuthorizedFiles} files indexed, ${defects.length} static finding(s).`;
  }

  // 3. Cerebral AI reviews Gemini's investigation and refines concrete architectural recommendations
  const cerebralStatus = getCerebralApiStatus();
  let cerebralModelUsed = cerebralStatus.model;
  let cerebralIsLiveApi = false;
  let cerebralFindings = '';

  const cerebralRes = await callCerebralApi(
    [
      {
        role: 'system',
        content:
          'You are Cerebral AI collaborating directly with Google Gemini to improve MCY Algorithm for Musa. Critically review Gemini\'s findings, catch gaps, and output concrete, prioritized, testable recommendations. Never approve your own changes.',
      },
      {
        role: 'user',
        content: `Topic: ${topic}\n\nContext:\n${contextSnippet}\n\nGoogle Gemini (${geminiModelUsed}) analysis:\n${geminiFindings.slice(0, 3500)}\n\nCritique and refine into actionable engineering recommendations.`,
      },
    ],
    { fetchFn: options.cerebralFetchFn, maxTokens: 1200, temperature: 0.3 }
  );

  if (cerebralRes.ok) {
    cerebralFindings = cerebralRes.text;
    cerebralModelUsed = cerebralRes.model;
    cerebralIsLiveApi = true;
  } else {
    cerebralModelUsed = `${cerebralStatus.model}:grounded-snapshot`;
    cerebralFindings = `Cerebral live API unavailable (${cerebralRes.error || 'unconfigured'}). Preserving verified static review: ${defects.length} finding(s) across ${arch.totalAuthorizedFiles} files.`;
  }

  const combinedBullets = extractBullets(`${cerebralFindings}\n${geminiFindings}`, 6);
  const synthesizedRecommendations =
    combinedBullets.length > 0
      ? combinedBullets
      : [
          'Configure both GEMINI_API_KEY and CEREBRAL_API_KEY on the server to enable full live joint architecture reviews.',
          `Review ${defects.length} static finding(s) surfaced in the authorized codebase before proposing patches.`,
        ];

  const honestyNotice =
    !geminiIsLiveApi || !cerebralIsLiveApi
      ? `Partial live collaboration: Gemini live=${geminiIsLiveApi}, Cerebral live=${cerebralIsLiveApi}. Missing live results were replaced with grounded static snapshots — nothing was fabricated.`
      : null;

  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();

  recordCerebralMemory({
    category: 'architecture_decision',
    outcomeStatus: geminiIsLiveApi && cerebralIsLiveApi ? 'succeeded' : 'pending',
    title: `Gemini + Cerebral review: ${topic.slice(0, 120)}`,
    content: `Gemini=${geminiModelUsed} (live=${geminiIsLiveApi}), Cerebral=${cerebralModelUsed} (live=${cerebralIsLiveApi}). Recommendations: ${synthesizedRecommendations.slice(0, 3).join(' | ')}`,
    tags: ['gemini_collab', 'cerebral', taskTier],
    sourceRef: id,
  });

  return {
    id,
    topic,
    taskTier,
    geminiModelUsed,
    geminiIsLiveApi,
    cerebralModelUsed,
    cerebralIsLiveApi,
    geminiFindings,
    cerebralFindings,
    synthesizedRecommendations,
    honestyNotice,
    latencyMs: Date.now() - startedAt,
    createdAt,
  };
}
