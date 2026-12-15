import { getSetting } from '../db.ts';
import { getAdaptivePromptContext } from '../memory-engine.ts';
import { buildZappSystemPrompt } from '../sa-knowledge.ts';
import { formatCompactProfilePrompt, getStructuredProfile } from '../services/profile-service.ts';
import type { LanguageCode } from '../types.ts';

export interface UnifiedIdentityOptions {
  userId: string;
  preferredLanguage: LanguageCode;
  userRole?: 'admin' | 'user';
  memoryEnabled: boolean;
  conversationId?: string | null;
  userQuery: string;
  toolPrompt?: string;
  projectInstructions?: string;
  conversationSummary?: string | null;
  trackerPromptBlock?: string;
  hasWebSearch: boolean;
  voiceMode?: boolean;
}

/**
 * Centralized unified AI identity & prompt layer injected identically across all text & voice
 * model providers (Gemini, DeepSeek, Grok, OpenRouter, Groq, OpenAI, Anthropic).
 */
export function buildUnifiedIdentityPrompt(options: UnifiedIdentityOptions): {
  systemInstruction: string;
  saDomainsUsed: string[];
} {
  const memoryFeatureEnabled = getSetting('feature_memory', 'true') === 'true';
  const saEnabled = getSetting('feature_sa_intelligence', 'true') === 'true';

  const adaptive =
    options.memoryEnabled && memoryFeatureEnabled
      ? getAdaptivePromptContext({
          userId: options.userId,
          currentConversationId: options.conversationId || null,
          currentQuery: options.userQuery,
        })
      : { rankedMemories: [], personaGuidance: '', crossThreadContext: [] };

  let combinedPersonaGuidance = adaptive.personaGuidance || '';
  if (options.memoryEnabled && memoryFeatureEnabled) {
    const profile = getStructuredProfile(options.userId);
    const compactProfile = formatCompactProfilePrompt(profile);
    if (compactProfile) {
      combinedPersonaGuidance = combinedPersonaGuidance
        ? `${combinedPersonaGuidance}\n- ${compactProfile}`
        : compactProfile;
    }
  }

  const base = buildZappSystemPrompt({
    preferredLanguage: options.preferredLanguage,
    userRole: options.userRole,
    toolPrompt: options.toolPrompt,
    projectInstructions: options.projectInstructions,
    rankedMemories: adaptive.rankedMemories,
    personaGuidance: combinedPersonaGuidance,
    crossThreadContext: adaptive.crossThreadContext,
    saEnabled,
    userQuery: options.userQuery,
    hasWebSearch: options.hasWebSearch,
  });

  const extraSections: string[] = [base.systemInstruction];

  if (options.conversationSummary && options.conversationSummary.trim()) {
    extraSections.push(
      `--- EARLIER CONVERSATION SUMMARY ---\nEarlier turns in this conversation were summarized to keep context sharp:\n${options.conversationSummary.trim()}`
    );
  }

  if (options.voiceMode) {
    extraSections.push(
      `--- VOICE RESPONSE MODE ---\nThis reply will be read aloud using Zapp AI speech synthesis alongside on-screen text. Keep sentences clear, natural to speak aloud, free of raw ASCII tables, JSON visual blocks, or long bare URLs, and stay under the same unified Zapp AI identity.`
    );
  } else {
    extraSections.push(
      `--- MIXED VISUAL & INTERACTIVE RESPONSE FORMAT ---
Make substantive answers engaging, scannable, and effortless to grasp by blending crisp prose with native visual blocks whenever data, comparisons, timelines, budgets, metrics, or study concepts benefit from visuals.
Rules:
- NEVER add visual JSON blocks for simple 1–2 sentence casual replies or greetings.
- When helpful (budgets, forecasts, metrics, option comparisons, step-by-step plans, learning/exam prep), embed up to 2 \`\`\`zapp-visual\`\`\` fenced JSON blocks containing ONE valid JSON object (strict JSON: double quotes, no comments, no trailing commas):
  1. KPI Metrics strip: {"kind":"metrics","title":"Key Figures","items":[{"label":"VAT Threshold","value":"R1,000,000","delta":"12-month taxable supplies","tone":"neutral"}]} (tone: "neutral"|"positive"|"warning")
  2. Data Chart: {"kind":"chart","chartType":"bar","title":"Monthly Breakdown","unit":"ZAR","series":[{"label":"Rent","value":12000},{"label":"Ops","value":6500}]} (chartType: "bar"|"line"|"donut")
  3. Comparison Cards: {"kind":"comparison","title":"Options Compared","options":[{"name":"Sole Proprietor","badge":"Fastest Start","verdict":"Best for solo testing","pros":["Zero CIPC registration fee"],"cons":["Personal liability"]}]}
  4. Action Roadmap / Timeline: {"kind":"steps","title":"Execution Roadmap","steps":[{"step":1,"title":"Register Entity","detail":"Reserve name and register via CIPC BizPortal","owner":"Founder","timeframe":"Day 1-2","status":"next"}]} (status: "done"|"next"|"pending")
  5. Interactive Study Flashcards: {"kind":"flashcards","title":"Quick Revision Deck","cards":[{"front":"What is the standard SA VAT rate?","back":"15% standard rate under the Value-Added Tax Act.","hint":"Applies to standard-rated taxable supplies"}]}
  6. Interactive Quiz: {"kind":"quiz","title":"Knowledge Check","questions":[{"question":"Within how many days must an unfair dismissal dispute go to the CCMA?","options":["7 days","30 days","90 days"],"correctIndex":1,"explanation":"Under the LRA, unfair dismissal referrals are due within 30 days."}]}
- At the end of helpful work, research, or study responses, optionally add ONE \`\`\`zapp-actions\`\`\` fenced JSON array of 2–3 short clickable next-step prompts:
  ["Turn this into a project checklist", "Export a client-ready summary", "Quiz me on the key points"]
- Never apologise for or narrate the JSON syntax in prose; the interface renders these blocks natively as interactive cards and charts.`
    );
  }

  if (options.trackerPromptBlock && options.trackerPromptBlock.trim()) {
    extraSections.push(options.trackerPromptBlock.trim());
  }

  return {
    systemInstruction: extraSections.join('\n\n'),
    saDomainsUsed: base.saDomainsUsed,
  };
}
