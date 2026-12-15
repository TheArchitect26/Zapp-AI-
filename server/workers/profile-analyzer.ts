import { db } from '../db.ts';
import { learnFromInteraction } from '../memory-engine.ts';
import { getOrchestrationConfig } from '../ai/config.ts';
import { getStructuredProfile, saveStructuredProfile, type InferredTrait } from '../services/profile-service.ts';

function extractGoalFromText(text: string): string | null {
  const match = text.match(
    /\b(?:i\s+am\s+building|i'm\s+building|we\s+are\s+building|my\s+goal\s+is\s+to|i\s+want\s+to\s+learn|i\s+am\s+studying|i'm\s+preparing\s+for)\s+([^.!?\n]{6,120})/i
  );
  return match?.[1] ? match[1].replace(/\s+/g, ' ').trim() : null;
}

function inferExplanationStyle(userText: string): string | null {
  const lower = userText.toLowerCase();
  if (/\b(eli5|like i'?m 5|simple terms|plain language|beginner)\b/i.test(lower)) {
    return 'plain_language_analogies';
  }
  if (/\b(step[\s-]by[\s-]step|walk me through)\b/i.test(lower)) {
    return 'step_by_step_structured';
  }
  if (/\b(example|show me code|code example|practical)\b/i.test(lower)) {
    return 'example_driven';
  }
  if (/\b(brief|tldr|short|quick answer|concise)\b/i.test(lower)) {
    return 'concise_direct';
  }
  return null;
}

function inferKnowledgeLevel(userText: string): 'beginner' | 'intermediate' | 'advanced' | 'executive' | null {
  const lower = userText.toLowerCase();
  if (/\b(beginner|new to this|just starting|explain from scratch|eli5)\b/i.test(lower)) {
    return 'beginner';
  }
  if (/\b(kubernetes|microservices|oauth2|hmac|ssrf|typescript|ast|idempotency|postgres)\b/i.test(lower)) {
    return 'advanced';
  }
  if (/\b(ebitda|governance|pppfa|compliance|margin|unit economics|board pack)\b/i.test(lower)) {
    return 'executive';
  }
  return null;
}

function mergeTrait(traits: InferredTrait[], nextTrait: InferredTrait): InferredTrait[] {
  const idx = traits.findIndex((t) => t.key.toLowerCase() === nextTrait.key.toLowerCase());
  if (idx >= 0) {
    if (traits[idx].source === 'explicit') {
      return traits;
    }
    const copy = [...traits];
    copy[idx] = {
      ...nextTrait,
      confidence: Math.min(1, Number(((traits[idx].confidence + nextTrait.confidence) / 2 + 0.08).toFixed(2))),
    };
    return copy;
  }
  return [...traits, nextTrait].slice(-20);
}

/**
 * Synchronously updates durable memories, persona counters, and structured profile JSON.
 * Respects explicit preferences and never overwrites them with weak inferred assumptions.
 */
export function analyzeInteractionProfileNow(params: {
  userId: string;
  conversationId: string | null;
  userMessage: string;
  assistantMessage: string;
  presetId: string;
  voiceUsed?: boolean;
}): { memoriesUpdated: boolean; personaUpdated: boolean; profileUpdated: boolean } {
  const config = getOrchestrationConfig();
  if (!config.profileAnalysisEnabled) {
    return { memoriesUpdated: false, personaUpdated: false, profileUpdated: false };
  }

  const userRow = db
    .prepare(`SELECT memory_enabled, preferred_language FROM users WHERE id = ?`)
    .get(params.userId) as { memory_enabled?: number; preferred_language?: string } | undefined;

  if (!userRow || !userRow.memory_enabled) {
    return { memoriesUpdated: false, personaUpdated: false, profileUpdated: false };
  }

  const learningResult = learnFromInteraction({
    userId: params.userId,
    conversationId: params.conversationId,
    userMessage: params.userMessage,
    assistantMessage: params.assistantMessage,
    presetId: params.presetId,
  });

  const current = getStructuredProfile(params.userId);
  const now = new Date().toISOString();
  let traits = [...current.inferred_traits];

  const goal = extractGoalFromText(params.userMessage);
  const goals = [...current.goals];
  if (goal && !goals.some((g) => g.toLowerCase() === goal.toLowerCase())) {
    goals.unshift(goal);
  }

  const inferredStyle = inferExplanationStyle(params.userMessage);
  let preferredStyle = current.preferred_explanation_style;
  if (inferredStyle && !current.explicit_preferences.explanation_style) {
    preferredStyle = inferredStyle;
    traits = mergeTrait(traits, {
      key: 'explanation_style',
      value: inferredStyle,
      confidence: 0.72,
      source: 'inferred',
      updated_at: now,
    });
  }

  const inferredLevel = inferKnowledgeLevel(params.userMessage);
  let knowledgeLevel = current.knowledge_level;
  if (inferredLevel && !current.explicit_preferences.knowledge_level) {
    // Be conservative: only promote/set when general or high-confidence signal
    if (current.knowledge_level === 'general' || inferredLevel === 'beginner') {
      knowledgeLevel = inferredLevel;
    }
    traits = mergeTrait(traits, {
      key: 'knowledge_level',
      value: inferredLevel,
      confidence: 0.74,
      source: 'inferred',
      updated_at: now,
    });
  }

  const nextProfile = saveStructuredProfile(params.userId, {
    ...current,
    preferred_explanation_style: preferredStyle,
    knowledge_level: knowledgeLevel,
    communication_preferences: {
      ...current.communication_preferences,
      voice_enabled: params.voiceUsed ? true : current.communication_preferences.voice_enabled,
      avoid_emojis:
        /\b(no emojis|don'?t use emojis|avoid emojis)\b/i.test(params.userMessage)
          ? true
          : current.communication_preferences.avoid_emojis,
      language: userRow.preferred_language || current.communication_preferences.language || 'en',
    },
    goals: goals.slice(0, 8),
    inferred_traits: traits,
    updated_at: now,
  });

  return {
    memoriesUpdated: learningResult.memoriesUpdated,
    personaUpdated: learningResult.personaUpdated,
    profileUpdated: Boolean(nextProfile.updated_at),
  };
}

/**
 * Schedules post-interaction profiling on the next event-loop tick so AI responses and TTS streams
 * are never delayed waiting on profile writes or analysis.
 */
export function scheduleProfileAnalysis(params: {
  userId: string;
  conversationId: string | null;
  userMessage: string;
  assistantMessage: string;
  presetId: string;
  voiceUsed?: boolean;
}): void {
  const config = getOrchestrationConfig();
  if (!config.profileAnalysisEnabled) return;

  setImmediate(() => {
    try {
      analyzeInteractionProfileNow(params);
    } catch {
      // Non-fatal asynchronous profiling guard
    }
  });
}
