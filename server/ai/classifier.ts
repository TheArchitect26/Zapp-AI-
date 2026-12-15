import type { PresetId } from '../types.ts';
import { estimateTokens } from './registry.ts';
import type { AttachedDocumentRow, ChatTurnInput, ComplexityTier, RequestClassification, TaskCategory } from './types.ts';

const CODE_SYNTAX_RE = /```[\s\S]*?```|\b(function|const|let|interface|class|def|async|await|SELECT\s+.+\s+FROM|CREATE\s+TABLE|import\s+.+\s+from)\b|[{};]=>|TypeError:|SyntaxError:|ReferenceError:|stack trace/gi;
const CODING_CONCEPT_RE = /\b(code|bug|debug|refactor|typescript|javascript|python|sql|postgres|postgresql|api|endpoint|schema|algorithm|regex|docker|react|express|css|html|component|query|compile|lint|unit test|architecture|microservice)\b/gi;
const REASONING_SIGNALS_RE = /\b(analy[sz]e|compare|evaluate|trade[- ]?off|strategy|step[- ]by[- ]step|audit|calculate|financial model|break[- ]even|compliance|contract|legal|legislation|popia|pppfa|sars|taxation|bbbee|root cause|architecture|prove|derive|verify|equation|math(?:ematics)?|probability|calculus)\b/gi;
const EDUCATION_SIGNALS_RE = /\b(study|textbook|homework|assignment|exam|syllabus|curriculum|saqa|nqf|matric|explain how|teach me|concept|flashcard|quiz me|summarise chapter|summarize chapter|essay)\b/gi;
const RESEARCH_SIGNALS_RE = /\b(latest|current|today|2025|2026|recent|news|price|exchange rate|fuel price|interest rate|repo rate|etender|deadline|closing date|live|lookup|search the web)\b/gi;

export function classifyRequest(params: {
  presetId: PresetId;
  userMessage: string;
  history: ChatTurnInput[];
  systemInstruction: string;
  attachments: AttachedDocumentRow[];
  webResearchRequested: boolean;
  toolId?: string | null;
}): RequestClassification {
  const text = params.userMessage.trim();
  const signals: string[] = [];

  const hasImages = params.attachments.some((a) => a.mime_type.startsWith('image/'));
  const hasBinaryDocs = params.attachments.some((a) => a.mime_type === 'application/pdf');
  const hasTextDocs = params.attachments.some((a) => Boolean(a.extracted_text && a.extracted_text.trim().length > 0));

  const docTokens = params.attachments.reduce((sum, a) => sum + estimateTokens(a.extracted_text || ''), 0);
  const historyTokens = params.history.reduce((sum, h) => sum + estimateTokens(h.content), 0);
  const promptTokens = estimateTokens(text) + estimateTokens(params.systemInstruction);
  const estimatedInputTokens = promptTokens + Math.min(historyTokens, 16000) + Math.min(docTokens, 40000);

  const codeSyntaxHits = (text.match(CODE_SYNTAX_RE) || []).length;
  const codingConceptHits = (text.match(CODING_CONCEPT_RE) || []).length;
  const codingSignalScore = codeSyntaxHits * 3 + codingConceptHits * 2 + (params.toolId === 'coding-assistant' ? 4 : 0);

  const reasoningHits = (text.match(REASONING_SIGNALS_RE) || []).length;
  const educationHits = (text.match(EDUCATION_SIGNALS_RE) || []).length;
  const researchHits = (text.match(RESEARCH_SIGNALS_RE) || []).length;

  const isMultiPartPrompt =
    text.length > 420 ||
    (text.match(/\n/g) || []).length >= 3 ||
    (text.match(/\b(and|also|then|plus|moreover|however|step)\b/gi) || []).length >= 3;

  let taskType: TaskCategory = 'conversational';
  if (hasImages || hasBinaryDocs || params.presetId === 'zapp-vision') {
    taskType = 'vision';
    if (hasImages) signals.push('image-input');
    if (hasBinaryDocs) signals.push('pdf-binary-input');
  } else if (params.webResearchRequested) {
    taskType = 'research';
    signals.push('web-research');
  } else if (codingSignalScore >= 4) {
    taskType = 'coding';
    signals.push(`coding-score:${codingSignalScore}`);
  } else if (hasTextDocs && docTokens > 400) {
    taskType = 'document_analysis';
    signals.push(`doc-tokens:${docTokens}`);
  } else if (
    params.presetId === 'zapp-reason' ||
    reasoningHits >= 2 ||
    (isMultiPartPrompt && (reasoningHits >= 1 || historyTokens > 2500))
  ) {
    taskType = 'reasoning';
    signals.push(`reasoning-hits:${reasoningHits}`);
  } else {
    signals.push('general-conversational');
  }
  if (educationHits >= 1) {
    signals.push('educational-study');
  }
  if (researchHits >= 2 && taskType === 'conversational') {
    signals.push('timely-info');
  }

  let complexity: ComplexityTier = 'low';
  if (
    taskType === 'reasoning' ||
    (taskType === 'coding' && (codingSignalScore >= 7 || text.length > 500 || isMultiPartPrompt)) ||
    (taskType === 'document_analysis' && docTokens > 4000) ||
    estimatedInputTokens > 6000 ||
    params.presetId === 'zapp-reason'
  ) {
    complexity = 'high';
  } else if (
    taskType === 'coding' ||
    taskType === 'research' ||
    taskType === 'document_analysis' ||
    hasImages ||
    hasBinaryDocs ||
    isMultiPartPrompt ||
    text.length > 160
  ) {
    complexity = 'medium';
  }

  const latencySensitivity: 'low' | 'normal' | 'relaxed' =
    params.presetId === 'zapp-fast' && complexity === 'low'
      ? 'low'
      : complexity === 'high'
      ? 'relaxed'
      : 'normal';

  const expectedOutputTokens =
    complexity === 'high' ? 1400 : complexity === 'medium' ? 750 : 320;

  return {
    taskType,
    complexity,
    latencySensitivity,
    requiresVision: hasImages,
    requiresBinaryDocuments: hasBinaryDocs,
    requiresTextDocuments: hasTextDocs,
    requiresWebSearch: params.webResearchRequested,
    estimatedInputTokens,
    expectedOutputTokens,
    signals,
  };
}

/**
 * Cost optimization: trims overly long conversation history while preserving recent turns
 * and staying comfortably inside the chosen model's context window.
 */
export function optimizeConversationHistory(
  history: ChatTurnInput[],
  contextWindow: number,
  reservedTokens = 6000
): ChatTurnInput[] {
  const maxHistoryTokens = Math.max(2000, Math.min(24000, Math.floor((contextWindow - reservedTokens) * 0.45)));
  const maxTurns = 16;
  const recent = history.slice(-maxTurns);

  const selected: ChatTurnInput[] = [];
  let runningTokens = 0;
  for (let i = recent.length - 1; i >= 0; i--) {
    const turn = recent[i];
    const cost = estimateTokens(turn.content);
    if (runningTokens + cost > maxHistoryTokens && selected.length >= 2) {
      break;
    }
    selected.unshift(turn);
    runningTokens += cost;
  }
  return selected;
}
