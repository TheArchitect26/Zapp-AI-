import {
  buildResponseUIHintPrompt,
  classifyResponseIntent,
  normalizeProviderResponseToUI,
  type ResponseIntentPlan,
  type ResponseUIEnvelope,
} from '../../shared/response-ui.ts';

export type { ResponseIntentPlan, ResponseUIEnvelope };

export interface ResponseUIAnalysisOptions {
  hasWebSearch?: boolean;
  isCodingTool?: boolean;
}

/**
 * Central Response UI Engine entrypoint used by all chat turns, Zapp Central Algorithm,
 * and every AI provider adapter. Ensures identical UI decisioning and normalization regardless
 * of which underlying provider generated the response.
 */
export function analyzeResponseUIPlan(
  userMessage: string,
  options?: ResponseUIAnalysisOptions
): ResponseIntentPlan {
  return classifyResponseIntent(userMessage, options);
}

export function buildCentralResponseUIPromptSection(
  userMessage: string,
  options?: ResponseUIAnalysisOptions & { voiceMode?: boolean }
): { plan: ResponseIntentPlan; promptSection: string } {
  const plan = analyzeResponseUIPlan(userMessage, options);
  if (options?.voiceMode) {
    return { plan, promptSection: '' };
  }
  return {
    plan,
    promptSection: buildResponseUIHintPrompt(plan),
  };
}

export function buildCentralResponseUIEnvelope(params: {
  userMessage: string;
  rawText: string;
  attachments?: Array<{ id: string; filename: string; mime_type: string; previewUrl?: string }>;
  hasWebSearch?: boolean;
  isCodingTool?: boolean;
  isStreaming?: boolean;
}): ResponseUIEnvelope {
  return normalizeProviderResponseToUI({
    userMessage: params.userMessage,
    rawText: params.rawText,
    attachments: params.attachments,
    hasWebSearch: params.hasWebSearch,
    isCodingTool: params.isCodingTool,
    isStreaming: params.isStreaming,
  });
}

export function safeParseResponseUIEnvelope(rawJson: string | null | undefined): ResponseUIEnvelope | null {
  if (!rawJson || typeof rawJson !== 'string') return null;
  try {
    const parsed = JSON.parse(rawJson) as ResponseUIEnvelope;
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) return null;
    if (!Array.isArray(parsed.blocks)) return null;
    return parsed;
  } catch {
    return null;
  }
}
