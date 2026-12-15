import { db } from '../db.ts';
import { getUserPersonaProfile, resetUserPersonaProfile } from '../memory-engine.ts';

export interface CommunicationPreferences {
  tone: 'balanced' | 'formal' | 'casual' | 'direct';
  detail: 'concise' | 'balanced' | 'detailed';
  format: 'structured' | 'bullet_points' | 'step_by_step' | 'code_first' | 'prose';
  voice_enabled: boolean;
  avoid_emojis: boolean;
  language: string;
}

export interface InferredTrait {
  key: string;
  value: string;
  confidence: number;
  source: 'explicit' | 'inferred';
  updated_at: string;
}

export interface StructuredUserProfile {
  learning_topics: string[];
  preferred_explanation_style: string;
  knowledge_level: 'beginner' | 'intermediate' | 'advanced' | 'executive' | 'general';
  communication_preferences: CommunicationPreferences;
  goals: string[];
  explicit_preferences: Record<string, string>;
  inferred_traits: InferredTrait[];
  updated_at: string;
}

const SENSITIVE_KEY_RE = /(password|secret|token|pin|otp|cvv|card|bank|id_number|ssn|tax_pin|credit)/i;

function sanitizeShortString(value: unknown, maxLen = 120): string {
  return String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function sanitizeStringArray(arr: unknown, maxItems = 12, maxLen = 80): string[] {
  if (!Array.isArray(arr)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of arr) {
    const clean = sanitizeShortString(item, maxLen);
    if (!clean || SENSITIVE_KEY_RE.test(clean)) continue;
    const lower = clean.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

function buildDefaultProfile(userId: string): StructuredUserProfile {
  const persona = getUserPersonaProfile(userId);
  const userRow = db
    .prepare(`SELECT preferred_language FROM users WHERE id = ?`)
    .get(userId) as { preferred_language?: string } | undefined;

  const mappedLevel: StructuredUserProfile['knowledge_level'] =
    persona.expertise_level === 'technical'
      ? 'advanced'
      : persona.expertise_level === 'executive'
      ? 'executive'
      : persona.expertise_level === 'intermediate'
      ? 'intermediate'
      : 'general';

  return {
    learning_topics: persona.primary_topics.map((t) => t.topic).slice(0, 8),
    preferred_explanation_style:
      persona.preferred_detail === 'concise'
        ? 'concise_direct'
        : persona.preferred_detail === 'detailed'
        ? 'thorough_examples'
        : 'clear_structured',
    knowledge_level: mappedLevel,
    communication_preferences: {
      tone: persona.preferred_tone,
      detail: persona.preferred_detail,
      format: persona.preferred_format,
      voice_enabled: false,
      avoid_emojis: false,
      language: userRow?.preferred_language || 'en',
    },
    goals: [],
    explicit_preferences: {},
    inferred_traits: [],
    updated_at: persona.updated_at || new Date().toISOString(),
  };
}

export function getStructuredProfile(userId: string): StructuredUserProfile {
  const row = db
    .prepare(`SELECT structured_profile_json FROM user_persona_profiles WHERE user_id = ?`)
    .get(userId) as { structured_profile_json?: string | null } | undefined;

  const base = buildDefaultProfile(userId);
  if (!row?.structured_profile_json) {
    return base;
  }

  try {
    const parsed = JSON.parse(row.structured_profile_json) as Partial<StructuredUserProfile>;
    return {
      learning_topics: Array.isArray(parsed.learning_topics)
        ? sanitizeStringArray(parsed.learning_topics, 12, 80)
        : base.learning_topics,
      preferred_explanation_style:
        sanitizeShortString(parsed.preferred_explanation_style, 80) || base.preferred_explanation_style,
      knowledge_level:
        parsed.knowledge_level &&
        ['beginner', 'intermediate', 'advanced', 'executive', 'general'].includes(parsed.knowledge_level)
          ? parsed.knowledge_level
          : base.knowledge_level,
      communication_preferences: {
        tone:
          parsed.communication_preferences?.tone &&
          ['balanced', 'formal', 'casual', 'direct'].includes(parsed.communication_preferences.tone)
            ? parsed.communication_preferences.tone
            : base.communication_preferences.tone,
        detail:
          parsed.communication_preferences?.detail &&
          ['concise', 'balanced', 'detailed'].includes(parsed.communication_preferences.detail)
            ? parsed.communication_preferences.detail
            : base.communication_preferences.detail,
        format:
          parsed.communication_preferences?.format &&
          ['structured', 'bullet_points', 'step_by_step', 'code_first', 'prose'].includes(
            parsed.communication_preferences.format
          )
            ? parsed.communication_preferences.format
            : base.communication_preferences.format,
        voice_enabled: Boolean(parsed.communication_preferences?.voice_enabled),
        avoid_emojis: Boolean(parsed.communication_preferences?.avoid_emojis),
        language: sanitizeShortString(
          parsed.communication_preferences?.language || base.communication_preferences.language,
          12
        ) || 'en',
      },
      goals: sanitizeStringArray(parsed.goals, 10, 140),
      explicit_preferences:
        parsed.explicit_preferences && typeof parsed.explicit_preferences === 'object'
          ? Object.fromEntries(
              Object.entries(parsed.explicit_preferences)
                .filter(([k, v]) => !SENSITIVE_KEY_RE.test(k) && !SENSITIVE_KEY_RE.test(String(v)))
                .slice(0, 16)
                .map(([k, v]) => [sanitizeShortString(k, 40), sanitizeShortString(v, 140)])
            )
          : {},
      inferred_traits: Array.isArray(parsed.inferred_traits)
        ? parsed.inferred_traits
            .filter(
              (t) =>
                t &&
                typeof t.key === 'string' &&
                typeof t.value === 'string' &&
                !SENSITIVE_KEY_RE.test(t.key) &&
                !SENSITIVE_KEY_RE.test(t.value)
            )
            .slice(0, 20)
        : [],
      updated_at: parsed.updated_at || base.updated_at,
    };
  } catch {
    return base;
  }
}

export function saveStructuredProfile(userId: string, profile: StructuredUserProfile): StructuredUserProfile {
  const now = new Date().toISOString();
  const nextProfile: StructuredUserProfile = {
    ...profile,
    updated_at: now,
  };
  const existing = db
    .prepare(`SELECT user_id FROM user_persona_profiles WHERE user_id = ?`)
    .get(userId) as { user_id: string } | undefined;

  if (!existing) {
    db.prepare(`
      INSERT INTO user_persona_profiles (
        user_id, interaction_count, preferred_tone, preferred_detail, preferred_format,
        expertise_level, avg_user_msg_chars, primary_topics_json, persona_notes, structured_profile_json, created_at, updated_at
      ) VALUES (?, 0, ?, ?, ?, ?, 0, '{}', '', ?, ?, ?)
    `).run(
      userId,
      nextProfile.communication_preferences.tone,
      nextProfile.communication_preferences.detail,
      nextProfile.communication_preferences.format,
      nextProfile.knowledge_level === 'advanced'
        ? 'technical'
        : nextProfile.knowledge_level === 'executive'
        ? 'executive'
        : nextProfile.knowledge_level === 'intermediate'
        ? 'intermediate'
        : 'general',
      JSON.stringify(nextProfile),
      now,
      now
    );
  } else {
    db.prepare(`
      UPDATE user_persona_profiles
      SET preferred_tone = ?, preferred_detail = ?, preferred_format = ?,
          structured_profile_json = ?, updated_at = ?
      WHERE user_id = ?
    `).run(
      nextProfile.communication_preferences.tone,
      nextProfile.communication_preferences.detail,
      nextProfile.communication_preferences.format,
      JSON.stringify(nextProfile),
      now,
      userId
    );
  }

  return nextProfile;
}

export function patchStructuredProfile(
  userId: string,
  patch: {
    learning_topics?: string[];
    preferred_explanation_style?: string;
    knowledge_level?: StructuredUserProfile['knowledge_level'];
    communication_preferences?: Partial<CommunicationPreferences>;
    goals?: string[];
    explicit_preferences?: Record<string, string>;
  }
): StructuredUserProfile {
  const current = getStructuredProfile(userId);
  const now = new Date().toISOString();

  const updated: StructuredUserProfile = {
    ...current,
    learning_topics:
      patch.learning_topics !== undefined
        ? sanitizeStringArray(patch.learning_topics, 12, 80)
        : current.learning_topics,
    preferred_explanation_style:
      patch.preferred_explanation_style !== undefined
        ? sanitizeShortString(patch.preferred_explanation_style, 80) || current.preferred_explanation_style
        : current.preferred_explanation_style,
    knowledge_level:
      patch.knowledge_level &&
      ['beginner', 'intermediate', 'advanced', 'executive', 'general'].includes(patch.knowledge_level)
        ? patch.knowledge_level
        : current.knowledge_level,
    communication_preferences: {
      ...current.communication_preferences,
      ...(patch.communication_preferences?.tone &&
      ['balanced', 'formal', 'casual', 'direct'].includes(patch.communication_preferences.tone)
        ? { tone: patch.communication_preferences.tone }
        : {}),
      ...(patch.communication_preferences?.detail &&
      ['concise', 'balanced', 'detailed'].includes(patch.communication_preferences.detail)
        ? { detail: patch.communication_preferences.detail }
        : {}),
      ...(patch.communication_preferences?.format &&
      ['structured', 'bullet_points', 'step_by_step', 'code_first', 'prose'].includes(
        patch.communication_preferences.format
      )
        ? { format: patch.communication_preferences.format }
        : {}),
      ...(patch.communication_preferences?.voice_enabled !== undefined
        ? { voice_enabled: Boolean(patch.communication_preferences.voice_enabled) }
        : {}),
      ...(patch.communication_preferences?.avoid_emojis !== undefined
        ? { avoid_emojis: Boolean(patch.communication_preferences.avoid_emojis) }
        : {}),
      ...(patch.communication_preferences?.language
        ? { language: sanitizeShortString(patch.communication_preferences.language, 12) || 'en' }
        : {}),
    },
    goals: patch.goals !== undefined ? sanitizeStringArray(patch.goals, 10, 140) : current.goals,
    explicit_preferences: {
      ...current.explicit_preferences,
      ...(patch.explicit_preferences
        ? Object.fromEntries(
            Object.entries(patch.explicit_preferences)
              .filter(([k, v]) => !SENSITIVE_KEY_RE.test(k) && !SENSITIVE_KEY_RE.test(String(v)))
              .slice(0, 16)
              .map(([k, v]) => [sanitizeShortString(k, 40), sanitizeShortString(v, 140)])
          )
        : {}),
    },
    updated_at: now,
  };

  // Mark user-edited fields in explicit_preferences so background inference respects them
  if (patch.preferred_explanation_style !== undefined) {
    updated.explicit_preferences.explanation_style = updated.preferred_explanation_style;
  }
  if (patch.knowledge_level !== undefined) {
    updated.explicit_preferences.knowledge_level = updated.knowledge_level;
  }
  if (patch.communication_preferences?.tone) {
    updated.explicit_preferences.tone = updated.communication_preferences.tone;
  }
  if (patch.communication_preferences?.detail) {
    updated.explicit_preferences.detail = updated.communication_preferences.detail;
  }

  return saveStructuredProfile(userId, updated);
}

export function deleteStructuredProfile(userId: string): StructuredUserProfile {
  resetUserPersonaProfile(userId);
  return getStructuredProfile(userId);
}

export function formatCompactProfilePrompt(profile: StructuredUserProfile): string {
  const lines: string[] = [];
  lines.push(`Knowledge level: ${profile.knowledge_level}`);
  lines.push(`Explanation style: ${profile.preferred_explanation_style.replace(/_/g, ' ')}`);
  lines.push(
    `Communication style: tone=${profile.communication_preferences.tone}, detail=${profile.communication_preferences.detail}, format=${profile.communication_preferences.format}`
  );
  if (profile.communication_preferences.avoid_emojis) {
    lines.push('Emoji rule: avoid emojis in responses.');
  }
  if (profile.learning_topics.length > 0) {
    lines.push(`Active topics: ${profile.learning_topics.slice(0, 6).join(', ')}`);
  }
  if (profile.goals.length > 0) {
    lines.push(`Current goals: ${profile.goals.slice(0, 4).join('; ')}`);
  }
  const explicitEntries = Object.entries(profile.explicit_preferences).slice(0, 6);
  if (explicitEntries.length > 0) {
    lines.push(
      `Explicit user preferences: ${explicitEntries.map(([k, v]) => `${k}=${v}`).join('; ')}`
    );
  }
  return lines.join('\n- ');
}
