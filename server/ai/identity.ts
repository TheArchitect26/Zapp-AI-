import { getSetting } from '../db.ts';
import { buildCentralResponseUIPromptSection } from '../intelligence/response-ui-engine.ts';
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
 * model providers (Gemini, DeepSeek, Grok, OpenRouter, Groq, OpenAI, Anthropic, Mistral, Cohere, etc.).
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
    const isCodingTool = Boolean(
      options.toolPrompt && /\b(code|debug|refactor|typescript|javascript|python|sql|developer|software)\b/i.test(options.toolPrompt)
    );
    const { promptSection } = buildCentralResponseUIPromptSection(options.userQuery, {
      hasWebSearch: options.hasWebSearch,
      isCodingTool,
      voiceMode: false,
    });
    if (promptSection) {
      extraSections.push(promptSection);
    }
  }

  if (options.trackerPromptBlock && options.trackerPromptBlock.trim()) {
    extraSections.push(options.trackerPromptBlock.trim());
  }

  return {
    systemInstruction: extraSections.join('\n\n'),
    saDomainsUsed: base.saDomainsUsed,
  };
}
