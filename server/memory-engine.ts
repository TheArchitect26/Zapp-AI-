import crypto from 'crypto';
import { db } from './db.ts';

export type MemoryCategory = 'profile' | 'preference' | 'goal' | 'style' | 'context' | 'saved-insight';

export interface StoredMemoryRow {
  id: string;
  user_id: string;
  category: string;
  content: string;
  source_conversation_id: string | null;
  mention_count?: number;
  confidence?: number;
  last_seen_at?: string | null;
  updated_at?: string | null;
  created_at: string;
}

export interface UserPersonaProfile {
  user_id: string;
  interaction_count: number;
  preferred_tone: 'balanced' | 'formal' | 'casual' | 'direct';
  preferred_detail: 'concise' | 'balanced' | 'detailed';
  preferred_format: 'structured' | 'bullet_points' | 'step_by_step' | 'code_first' | 'prose';
  expertise_level: 'general' | 'intermediate' | 'technical' | 'executive';
  avg_user_msg_chars: number;
  primary_topics: Array<{ topic: string; score: number }>;
  persona_notes: string;
  maturity_stage: 'initial' | 'adapting' | 'personalized';
  updated_at: string;
}

interface ExtractedCandidate {
  category: MemoryCategory;
  content: string;
  slotKey?: string;
  confidence: number;
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'has', 'are', 'was', 'were',
  'will', 'would', 'could', 'should', 'about', 'into', 'your', 'you', 'they', 'their', 'what',
  'when', 'where', 'which', 'how', 'please', 'can', 'need', 'want', 'make', 'help', 'just',
  'more', 'very', 'also', 'some', 'here', 'there', 'then', 'than', 'only', 'like', 'know',
]);

const TOPIC_KEYWORDS: Array<{ topic: string; keywords: string[] }> = [
  { topic: 'Software & Coding', keywords: ['code', 'typescript', 'javascript', 'react', 'python', 'api', 'sql', 'bug', 'function', 'server', 'database', 'css', 'html', 'node', 'git'] },
  { topic: 'SA Business & CIPC', keywords: ['cipc', 'pty', 'company', 'business', 'smme', 'startup', 'enterprise', 'director', 'beneficial ownership', 'annual return'] },
  { topic: 'Tenders & Procurement', keywords: ['tender', 'csd', 'etender', 'bbbee', 'b-bbee', 'cidb', 'sbd', 'rfq', 'proposal', 'procurement', 'pppfa'] },
  { topic: 'Finance & SARS Tax', keywords: ['sars', 'vat', 'tax', 'efiling', 'invoice', 'budget', 'zar', 'cashflow', 'profit', 'accounting', 'paye', 'uif'] },
  { topic: 'Legal & Compliance', keywords: ['popia', 'paia', 'contract', 'agreement', 'bcea', 'lra', 'ccma', 'labour', 'policy', 'compliance'] },
  { topic: 'Writing & Comms', keywords: ['email', 'letter', 'draft', 'rewrite', 'CV', 'resume', 'cover letter', 'pitch', 'presentation', 'report'] },
  { topic: 'Research & Strategy', keywords: ['research', 'strategy', 'market', 'analysis', 'plan', 'roadmap', 'compare', 'competitor'] },
  { topic: 'Education & Study', keywords: ['study', 'exam', 'assignment', 'nqf', 'saqa', 'nsfas', 'university', 'learn', 'explain'] },
];

const BLOCKED_BRAND_PATTERN = /\b(gemini|deepseek|openrouter|groq|grok|openai|gpt-?\d*|claude|anthropic|qwen|llama|zapp auto)\b/i;

function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function tokenize(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w));
  return new Set(words);
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function clampMemoryContent(raw: string): string {
  const clean = normalizeText(raw).replace(/^[-•*\s]+/, '');
  if (clean.length <= 490) return clean;
  return `${clean.slice(0, 487).trim()}...`;
}

function cleanClause(raw: string): string {
  return normalizeText(
    raw
      .replace(/^(that|to|i|we|my|our)\s+/i, (m) => m)
      .replace(/[.!?\s]+$/, '')
  );
}

function extractRetractedSlotKeys(userMessage: string): string[] {
  const lower = normalizeText(userMessage).toLowerCase();
  const slots: string[] = [];
  if (/\b(stop\s+calling\s+me|forget\s+my\s+name|don'?t\s+call\s+me)\b/i.test(lower)) {
    slots.push('Preferred name:');
  }
  if (/\b(forget\s+my\s+(?:previous\s+)?(?:role|job|background|profession)|i\s+no\s+longer\s+work\s+as)\b/i.test(lower)) {
    slots.push('User background/role:');
  }
  if (/\b(forget\s+my\s+(?:location|city|address)|i\s+no\s+longer\s+(?:live|stay)\s+in)\b/i.test(lower)) {
    slots.push('User location:');
  }
  if (/\b(forget\s+my\s+(?:tech\s+)?stack)\b/i.test(lower)) {
    slots.push('Primary tech stack:');
  }
  return slots;
}

function extractMemoriesFromUserTurn(userMessage: string): ExtractedCandidate[] {
  const text = normalizeText(userMessage);
  if (text.length < 8) {
    return [];
  }

  const candidates: ExtractedCandidate[] = [];
  const lower = text.toLowerCase();

  // 1. Explicit memory instruction ("remember that...", "please remember...", "don't forget...")
  const explicitMatch = text.match(
    /(?:please\s+)?(?:remember(?:\s+that)?|don'?t\s+forget(?:\s+that)?|keep\s+in\s+mind(?:\s+that)?|note\s+that)\s+([^.!?\n]{6,220})/i
  );
  if (explicitMatch?.[1]) {
    const fact = cleanClause(explicitMatch[1]);
    if (fact.length >= 6 && !/\b(password|pin|otp|cvv|card number|secret key)\b/i.test(fact) && !BLOCKED_BRAND_PATTERN.test(fact)) {
      candidates.push({
        category: 'preference',
        content: `User asked to remember: ${fact}`,
        confidence: 0.95,
      });
    }
  }

  // 2. Name / Preferred address (never match "stop calling me ...")
  if (!/\bstop\s+calling\s+me\b/i.test(lower)) {
    const nameMatch = text.match(/\b(?:[Mm]y\s+name\s+is|[Cc]all\s+me|[Ii]'?m\s+called)\s+([A-Z][a-zA-Z'-]{1,30}(?:\s+[A-Z][a-zA-Z'-]{1,30})?)\b/);
    if (nameMatch?.[1]) {
      const candidateName = nameMatch[1].trim();
      if (!/^(a|an|the|not|here|looking|trying|building|working|using)$/i.test(candidateName)) {
        candidates.push({
          category: 'profile',
          slotKey: 'Preferred name:',
          content: `Preferred name: ${candidateName}`,
          confidence: 0.94,
        });
      }
    }
  }

  // 3. Location / City / Province (including relocations "moved to ...", "relocated to ...")
  const locMatch = text.match(
    /\b(?:(?:actually\s+)?(?:i|we)\s+(?:moved|relocated)\s+to|(?:i\s+(?:live|am based|'m based|reside|stay)\s+(?:now\s+)?in)|our\s+(?:company|business|office)\s+is\s+(?:now\s+)?(?:in|based in))\s+([A-Z][A-Za-z-]+(?:\s+[A-Z][A-Za-z-]+){0,2})/i
  );
  if (locMatch?.[1]) {
    const place = cleanClause(
      locMatch[1].replace(/\s+(?:last|this|next|and|so|for|with|on|today|now)\b.*$/i, '')
    );
    if (place.length >= 3 && place.length <= 60 && !/\b(trouble|pain|debt|charge|need)\b/i.test(place)) {
      candidates.push({
        category: 'profile',
        slotKey: 'User location:',
        content: `User location: ${place}`,
        confidence: 0.9,
      });
    }
  }

  // 4. Role / Profession / Business
  const roleMatch = text.match(
    /\b(?:i\s+work\s+as\s+(?:a|an)\s+|i\s+am\s+(?:a|an)\s+|i'm\s+(?:a|an)\s+|i\s+run\s+(?:a|an)\s+|my\s+(?:business|company|startup)\s+is\s+)([^.,!?\n]{4,100})/i
  );
  if (roleMatch?.[1]) {
    const rolePhrase = cleanClause(roleMatch[1]);
    if (
      rolePhrase.length >= 4 &&
      rolePhrase.length <= 110 &&
      !/\b(confused|stuck|looking|trying|asking|curious|tired|happy|sad|new here|bot|human|testing)\b/i.test(rolePhrase) &&
      !BLOCKED_BRAND_PATTERN.test(rolePhrase)
    ) {
      candidates.push({
        category: 'profile',
        slotKey: 'User background/role:',
        content: `User background/role: ${rolePhrase}`,
        confidence: 0.84,
      });
    }
  }

  // 5. Ongoing project / goal
  const goalMatch = text.match(
    /\b(?:i\s+am\s+building|i'm\s+building|we\s+are\s+building|i\s+am\s+working\s+on|i'm\s+working\s+on|my\s+goal\s+is\s+to|i\s+am\s+preparing\s+for|i'm\s+preparing\s+for)\s+([^.!?\n]{6,160})/i
  );
  if (goalMatch?.[1]) {
    const goalPhrase = cleanClause(goalMatch[1]);
    if (goalPhrase.length >= 6 && goalPhrase.length <= 170 && !BLOCKED_BRAND_PATTERN.test(goalPhrase)) {
      candidates.push({
        category: 'goal',
        content: `Active project/goal: ${goalPhrase}`,
        confidence: 0.82,
      });
    }
  }

  // 6. Response length / detail preference
  if (/\b(keep(?:\s+it|\s+answers?|\s+responses?)?\s+(?:short|brief|concise)|be\s+concise|tldr|short\s+answers?\s+only)\b/i.test(lower)) {
    candidates.push({
      category: 'style',
      slotKey: 'Preferred response depth:',
      content: 'Preferred response depth: concise, direct, and to the point without unnecessary padding.',
      confidence: 0.9,
    });
  } else if (/\b(detailed\s+explanation|in-?depth|be\s+thorough|explain\s+in\s+detail|comprehensive\s+breakdown|deep\s+dive)\b/i.test(lower)) {
    candidates.push({
      category: 'style',
      slotKey: 'Preferred response depth:',
      content: 'Preferred response depth: thorough, in-depth explanations with clear reasoning and examples.',
      confidence: 0.86,
    });
  }

  // 7. Formatting preferences
  if (/\b(bullet\s+points?|use\s+bullets|numbered\s+list|checklist\s+format)\b/i.test(lower)) {
    candidates.push({
      category: 'style',
      slotKey: 'Preferred formatting:',
      content: 'Preferred formatting: scannable bullet points, numbered lists, or structured checklists.',
      confidence: 0.84,
    });
  } else if (/\b(step[\s-]by[\s-]step|walk\s+me\s+through)\b/i.test(lower)) {
    candidates.push({
      category: 'style',
      slotKey: 'Preferred formatting:',
      content: 'Preferred formatting: clear step-by-step instructions.',
      confidence: 0.82,
    });
  }

  // 8. Tone preferences
  if (/\b(formal\s+tone|professional\s+tone|executive\s+tone|business\s+formal)\b/i.test(lower)) {
    candidates.push({
      category: 'style',
      slotKey: 'Preferred tone:',
      content: 'Preferred tone: formal, polished, executive communication style.',
      confidence: 0.85,
    });
  } else if (/\b(casual\s+tone|friendly\s+tone|keep\s+it\s+casual|explain\s+simply|plain\s+language)\b/i.test(lower)) {
    candidates.push({
      category: 'style',
      slotKey: 'Preferred tone:',
      content: 'Preferred tone: warm, approachable, plain-language style without jargon.',
      confidence: 0.84,
    });
  }

  // 9. Explicit tech stack / currency / language defaults
  const stackMatch = text.match(
    /\b(?:i\s+(?:usually\s+)?use|our\s+stack\s+is|we\s+use|i\s+prefer\s+coding\s+in|switched\s+(?:to|our\s+stack\s+to)|to)\s+((?:typescript|javascript|react|next\.?js|python|node\.?js|tailwind|sqlite|postgres(?:ql)?|flutter|kotlin|java|c#|php|laravel|django)(?:[\s,/&and]+(?:typescript|javascript|react|next\.?js|python|node\.?js|tailwind|sqlite|postgres(?:ql)?|flutter|kotlin|java|c#|php|laravel|django))*)/i
  );
  if (stackMatch?.[1]) {
    candidates.push({
      category: 'context',
      slotKey: 'Primary tech stack:',
      content: `Primary tech stack: ${normalizeText(stackMatch[1])}`,
      confidence: 0.86,
    });
  }

  if (/\b(always\s+use\s+zar|prices?\s+in\s+rands?|quote\s+in\s+zar|use\s+south\s+african\s+rands?|prefer\s+zar)\b/i.test(lower)) {
    candidates.push({
      category: 'preference',
      slotKey: 'Preferred currency:',
      content: 'Preferred currency: South African Rand (ZAR / R).',
      confidence: 0.9,
    });
  }

  if (/\b(no\s+emojis|don'?t\s+use\s+emojis|avoid\s+emojis)\b/i.test(lower)) {
    candidates.push({
      category: 'style',
      slotKey: 'Emoji preference:',
      content: 'Emoji preference: avoid emojis in responses.',
      confidence: 0.92,
    });
  }

  const langMatch = text.match(
    /\b(?:respond|reply|talk|speak|write)\s+(?:to\s+me\s+)?in\s+(English|isiZulu|Zulu|isiXhosa|Xhosa|Afrikaans|Sesotho|Sotho|Setswana|Tswana)\b/i
  );
  if (langMatch?.[1]) {
    const rawL = langMatch[1].toLowerCase();
    const canonical =
      rawL === 'zulu' || rawL === 'isizulu'
        ? 'isiZulu'
        : rawL === 'xhosa' || rawL === 'isixhosa'
        ? 'isiXhosa'
        : rawL === 'sotho' || rawL === 'sesotho'
        ? 'Sesotho'
        : rawL === 'tswana' || rawL === 'setswana'
        ? 'Setswana'
        : rawL === 'afrikaans'
        ? 'Afrikaans'
        : 'English';
    candidates.push({
      category: 'preference',
      slotKey: 'Preferred language:',
      content: `Preferred language: ${canonical}`,
      confidence: 0.92,
    });
  }

  // Deduplicate and enforce strict anti-vendor-brand memory guard per candidate
  const unique: ExtractedCandidate[] = [];
  for (const c of candidates) {
    if (BLOCKED_BRAND_PATTERN.test(c.content)) continue;
    const clamped = clampMemoryContent(c.content);
    if (clamped.length < 3 || clamped.length > 500) continue;
    if (unique.some((u) => u.content.toLowerCase() === clamped.toLowerCase() || (c.slotKey && u.slotKey === c.slotKey))) {
      continue;
    }
    unique.push({ ...c, content: clamped });
  }

  return unique.slice(0, 6);
}

function upsertLearnedMemory(
  userId: string,
  conversationId: string | null,
  candidate: ExtractedCandidate,
  now: string
): boolean {
  const existing = db
    .prepare(`SELECT * FROM user_memories WHERE user_id = ? ORDER BY created_at DESC LIMIT 120`)
    .all(userId) as StoredMemoryRow[];

  // 1. Exact slot replacement (keeps evolving preferences clean without contradiction)
  if (candidate.slotKey) {
    const slotMatch = existing.find((m) =>
      m.content.toLowerCase().startsWith(candidate.slotKey!.toLowerCase())
    );
    if (slotMatch) {
      const nextCount = Number(slotMatch.mention_count || 1) + 1;
      const nextConf = Math.min(1, Math.max(Number(slotMatch.confidence || 0.75), candidate.confidence) + 0.05);
      db.prepare(`
        UPDATE user_memories
        SET content = ?, category = ?, mention_count = ?, confidence = ?, last_seen_at = ?, updated_at = ?
        WHERE id = ? AND user_id = ?
      `).run(
        candidate.content,
        candidate.category.slice(0, 40),
        nextCount,
        Number(nextConf.toFixed(2)),
        now,
        now,
        slotMatch.id,
        userId
      );
      return true;
    }
  }

  // 2. Semantic token overlap reinforcement (no duplicate spam)
  const candTokens = tokenize(candidate.content);
  for (const row of existing) {
    if (row.content.toLowerCase() === candidate.content.toLowerCase()) {
      const nextCount = Number(row.mention_count || 1) + 1;
      const nextConf = Math.min(1, Number(row.confidence || 0.75) + 0.08);
      db.prepare(`
        UPDATE user_memories
        SET mention_count = ?, confidence = ?, last_seen_at = ?, updated_at = ?
        WHERE id = ? AND user_id = ?
      `).run(nextCount, Number(nextConf.toFixed(2)), now, now, row.id, userId);
      return true;
    }

    const sim = jaccardSimilarity(candTokens, tokenize(row.content));
    if (sim >= 0.62) {
      const nextCount = Number(row.mention_count || 1) + 1;
      const nextConf = Math.min(1, Math.max(Number(row.confidence || 0.75), candidate.confidence) + 0.06);
      const preferredContent =
        candidate.content.length > row.content.length && row.category !== 'saved-insight'
          ? candidate.content
          : row.content;
      db.prepare(`
        UPDATE user_memories
        SET content = ?, mention_count = ?, confidence = ?, last_seen_at = ?, updated_at = ?
        WHERE id = ? AND user_id = ?
      `).run(preferredContent, nextCount, Number(nextConf.toFixed(2)), now, now, row.id, userId);
      return true;
    }
  }

  // 3. Insert new durable memory (keeps soft cap of 120 auto-learned items per user by pruning lowest-value old auto entries if needed)
  const id = crypto.randomUUID();
  db.prepare(`
    INSERT INTO user_memories (
      id, user_id, category, content, source_conversation_id,
      mention_count, confidence, last_seen_at, updated_at, created_at
    )
    VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
  `).run(
    id,
    userId,
    candidate.category.slice(0, 40),
    candidate.content,
    conversationId,
    Number(candidate.confidence.toFixed(2)),
    now,
    now,
    now
  );

  // Enforce tidy cap if > 120 memories exist (never delete user-saved insights first)
  const countRow = db.prepare(`SELECT COUNT(*) as c FROM user_memories WHERE user_id = ?`).get(userId) as { c: number };
  if (countRow.c > 120) {
    db.prepare(`
      DELETE FROM user_memories
      WHERE id IN (
        SELECT id FROM user_memories
        WHERE user_id = ? AND category != 'saved-insight'
        ORDER BY COALESCE(mention_count, 1) ASC, COALESCE(last_seen_at, created_at) ASC
        LIMIT ?
      )
    `).run(userId, countRow.c - 120);
  }

  return true;
}

function detectTopics(text: string): string[] {
  const lower = text.toLowerCase();
  const matched: string[] = [];
  for (const entry of TOPIC_KEYWORDS) {
    let hits = 0;
    for (const kw of entry.keywords) {
      if (lower.includes(kw.toLowerCase())) hits += 1;
    }
    if (hits >= 1) matched.push(entry.topic);
  }
  return matched;
}

function updatePersonaProfile(
  userId: string,
  userMessage: string,
  presetId: string,
  now: string
): void {
  const row = db
    .prepare(`SELECT * FROM user_persona_profiles WHERE user_id = ?`)
    .get(userId) as
    | {
        user_id: string;
        interaction_count: number;
        preferred_tone: string;
        preferred_detail: string;
        preferred_format: string;
        expertise_level: string;
        avg_user_msg_chars: number;
        primary_topics_json: string;
        persona_notes: string;
        created_at: string;
        updated_at: string;
      }
    | undefined;

  const prevCount = row ? Number(row.interaction_count || 0) : 0;
  const nextCount = prevCount + 1;
  const msgLen = userMessage.trim().length;
  const prevAvg = row ? Number(row.avg_user_msg_chars || 0) : msgLen;
  const nextAvg = Math.round((prevAvg * prevCount + msgLen) / nextCount);

  let tone = (row?.preferred_tone as UserPersonaProfile['preferred_tone']) || 'balanced';
  let detail = (row?.preferred_detail as UserPersonaProfile['preferred_detail']) || 'balanced';
  let format = (row?.preferred_format as UserPersonaProfile['preferred_format']) || 'structured';
  let expertise = (row?.expertise_level as UserPersonaProfile['expertise_level']) || 'general';

  const lower = userMessage.toLowerCase();

  // Tone signals
  if (/\b(dear|regards|sincerely|formal|executive|board|proposal|policy|compliance)\b/i.test(lower)) {
    tone = 'formal';
  } else if (/\b(hey|hiya|shot|sharp|bro|dude|lol|haha|quick one|casual)\b/i.test(lower)) {
    tone = 'casual';
  } else if (msgLen < 65 && prevCount >= 3 && nextAvg < 90 && tone === 'balanced') {
    tone = 'direct';
  }

  // Detail signals
  if (/\b(brief|concise|short|summary|tldr|quick answer|just tell me)\b/i.test(lower)) {
    detail = 'concise';
  } else if (
    /\b(deep dive|detailed|thorough|step-by-step|architecture|comprehensive|full breakdown|explain why)\b/i.test(lower) ||
    presetId === 'zapp-reason' ||
    msgLen > 320
  ) {
    detail = 'detailed';
  }

  // Format signals
  if (/\b(code|typescript|react|python|sql|function|script|bug|error|stack trace|refactor)\b/i.test(lower)) {
    format = 'code_first';
  } else if (/\b(step[\s-]by[\s-]step|checklist|steps|how do i)\b/i.test(lower)) {
    format = 'step_by_step';
  } else if (/\b(bullets|bullet points|list|pros and cons|compare|table)\b/i.test(lower)) {
    format = 'bullet_points';
  } else if (/\b(essay|letter|email|paragraph|speech|story)\b/i.test(lower)) {
    format = 'prose';
  }

  // Expertise signals
  if (/\b(rls|jwt|oauth|webhook|hmac|ast|latency|async|schema|migration|docker|kubernetes|microservices|ci\/cd)\b/i.test(lower)) {
    expertise = 'technical';
  } else if (/\b(ebitda|unit economics|margin|pppfa|b-bbee|governance|board pack|revenue model)\b/i.test(lower)) {
    expertise = 'executive';
  } else if (expertise === 'general' && nextCount >= 5 && nextAvg > 130) {
    expertise = 'intermediate';
  }

  // Rolling topics map
  let topicMap: Record<string, number> = {};
  try {
    topicMap = row?.primary_topics_json ? (JSON.parse(row.primary_topics_json) as Record<string, number>) : {};
  } catch {
    topicMap = {};
  }

  const detected = detectTopics(userMessage);
  for (const t of detected) {
    topicMap[t] = Number(((topicMap[t] || 0) + 1).toFixed(2));
  }

  // Keep top 10 topics trimmed smoothly
  const sortedTopics = Object.entries(topicMap)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10);
  const trimmedMap = Object.fromEntries(sortedTopics);

  const topTopicNames = sortedTopics.slice(0, 3).map(([k]) => k);
  const notes = [
    `Tone: ${tone}`,
    `Detail: ${detail}`,
    `Format: ${format.replace('_', ' ')}`,
    `Expertise: ${expertise}`,
    topTopicNames.length > 0 ? `Recurring domains: ${topTopicNames.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  if (!row) {
    db.prepare(`
      INSERT INTO user_persona_profiles (
        user_id, interaction_count, preferred_tone, preferred_detail, preferred_format,
        expertise_level, avg_user_msg_chars, primary_topics_json, persona_notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(userId, nextCount, tone, detail, format, expertise, nextAvg, JSON.stringify(trimmedMap), notes, now, now);
  } else {
    db.prepare(`
      UPDATE user_persona_profiles
      SET interaction_count = ?, preferred_tone = ?, preferred_detail = ?, preferred_format = ?,
          expertise_level = ?, avg_user_msg_chars = ?, primary_topics_json = ?, persona_notes = ?, updated_at = ?
      WHERE user_id = ?
    `).run(nextCount, tone, detail, format, expertise, nextAvg, JSON.stringify(trimmedMap), notes, now, userId);
  }
}

export function learnFromInteraction(params: {
  userId: string;
  conversationId: string | null;
  userMessage: string;
  assistantMessage: string;
  presetId: string;
}): { memoriesUpdated: boolean; personaUpdated: boolean } {
  const userMsg = normalizeText(params.userMessage);
  if (!userMsg || !params.assistantMessage.trim()) {
    return { memoriesUpdated: false, personaUpdated: false };
  }

  const now = new Date().toISOString();
  let memoriesUpdated = false;

  // Apply explicit memory retractions first so forgotten facts never linger or contradict
  const retractedSlots = extractRetractedSlotKeys(userMsg);
  for (const slotKey of retractedSlots) {
    const del = db
      .prepare(`DELETE FROM user_memories WHERE user_id = ? AND LOWER(content) LIKE ?`)
      .run(params.userId, `${slotKey.toLowerCase()}%`);
    if (del.changes > 0) memoriesUpdated = true;
  }

  const candidates = extractMemoriesFromUserTurn(userMsg);
  for (const cand of candidates) {
    const changed = upsertLearnedMemory(params.userId, params.conversationId, cand, now);
    if (changed) memoriesUpdated = true;
  }

  updatePersonaProfile(params.userId, userMsg, params.presetId, now);

  return { memoriesUpdated, personaUpdated: true };
}

export function getUserPersonaProfile(userId: string): UserPersonaProfile {
  const row = db
    .prepare(`SELECT * FROM user_persona_profiles WHERE user_id = ?`)
    .get(userId) as
    | {
        user_id: string;
        interaction_count: number;
        preferred_tone: string;
        preferred_detail: string;
        preferred_format: string;
        expertise_level: string;
        avg_user_msg_chars: number;
        primary_topics_json: string;
        persona_notes: string;
        updated_at: string;
      }
    | undefined;

  if (!row) {
    return {
      user_id: userId,
      interaction_count: 0,
      preferred_tone: 'balanced',
      preferred_detail: 'balanced',
      preferred_format: 'structured',
      expertise_level: 'general',
      avg_user_msg_chars: 0,
      primary_topics: [],
      persona_notes: 'Learning your preferences and communication style as you chat.',
      maturity_stage: 'initial',
      updated_at: new Date().toISOString(),
    };
  }

  let topicMap: Record<string, number> = {};
  try {
    topicMap = row.primary_topics_json ? (JSON.parse(row.primary_topics_json) as Record<string, number>) : {};
  } catch {
    topicMap = {};
  }

  const primaryTopics = Object.entries(topicMap)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([topic, score]) => ({ topic, score }));

  const count = Number(row.interaction_count || 0);
  const maturity: UserPersonaProfile['maturity_stage'] =
    count >= 12 ? 'personalized' : count >= 4 ? 'adapting' : 'initial';

  return {
    user_id: row.user_id,
    interaction_count: count,
    preferred_tone: (row.preferred_tone as UserPersonaProfile['preferred_tone']) || 'balanced',
    preferred_detail: (row.preferred_detail as UserPersonaProfile['preferred_detail']) || 'balanced',
    preferred_format: (row.preferred_format as UserPersonaProfile['preferred_format']) || 'structured',
    expertise_level: (row.expertise_level as UserPersonaProfile['expertise_level']) || 'general',
    avg_user_msg_chars: Number(row.avg_user_msg_chars || 0),
    primary_topics: primaryTopics,
    persona_notes: row.persona_notes || '',
    maturity_stage: maturity,
    updated_at: row.updated_at,
  };
}

export function resetUserPersonaProfile(userId: string): UserPersonaProfile {
  db.prepare(`DELETE FROM user_persona_profiles WHERE user_id = ?`).run(userId);
  return getUserPersonaProfile(userId);
}

export function getAdaptivePromptContext(params: {
  userId: string;
  currentConversationId?: string | null;
  currentQuery: string;
}): {
  rankedMemories: Array<{ category: string; content: string; mentionCount: number }>;
  personaGuidance: string;
  crossThreadContext: string[];
} {
  const allMemories = db
    .prepare(`SELECT * FROM user_memories WHERE user_id = ? ORDER BY COALESCE(last_seen_at, created_at) DESC LIMIT 120`)
    .all(params.userId) as StoredMemoryRow[];

  const queryTokens = tokenize(params.currentQuery);
  const nowMs = Date.now();

  const ranked = allMemories
    .map((m) => {
      const memTokens = tokenize(m.content);
      let overlap = 0;
      for (const qt of queryTokens) {
        if (memTokens.has(qt)) overlap += 1;
      }
      const categoryWeight =
        m.category === 'style'
          ? 3.2
          : m.category === 'profile'
          ? 2.8
          : m.category === 'preference'
          ? 2.6
          : m.category === 'goal'
          ? 2.2
          : 1.5;

      const mentionBoost = Math.min(4, Math.log2(1 + Number(m.mention_count || 1)) * 1.4);
      const ageDays = Math.max(0, (nowMs - new Date(m.last_seen_at || m.created_at).getTime()) / (1000 * 60 * 60 * 24));
      const recencyBoost = Math.max(0, 2 - ageDays * 0.04);
      const score = overlap * 3.5 + categoryWeight + mentionBoost + recencyBoost;

      return {
        category: m.category,
        content: m.content,
        mentionCount: Number(m.mention_count || 1),
        score,
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 18)
    .map(({ category, content, mentionCount }) => ({ category, content, mentionCount }));

  // Build adaptive assistant persona instructions
  const profile = getUserPersonaProfile(params.userId);
  let personaGuidance = '';

  if (profile.interaction_count > 0) {
    const toneLine =
      profile.preferred_tone === 'formal'
        ? 'Use a polished, professional, executive tone.'
        : profile.preferred_tone === 'casual'
        ? 'Use a warm, conversational, approachable tone.'
        : profile.preferred_tone === 'direct'
        ? 'Be crisp, direct, and skip conversational filler.'
        : 'Match the user’s tone naturally (balanced, clear, and helpful).';

    const detailLine =
      profile.preferred_detail === 'concise'
        ? 'Default to concise, high-signal answers unless the user asks for full detail.'
        : profile.preferred_detail === 'detailed'
        ? 'Provide thorough, well-reasoned answers with helpful depth and concrete examples.'
        : 'Scale answer depth proportionally to the question complexity.';

    const formatLine =
      profile.preferred_format === 'code_first'
        ? 'When answering technical questions, lead with clean, production-grade code and concise explanation.'
        : profile.preferred_format === 'step_by_step'
        ? 'Present workflows as clear, numbered step-by-step instructions.'
        : profile.preferred_format === 'bullet_points'
        ? 'Structure insights with scannable headings and concise bullet points.'
        : profile.preferred_format === 'prose'
        ? 'Write cohesive, natural prose when drafting or explaining.'
        : 'Use clean, scannable formatting with headings/lists where helpful.';

    const expertiseLine =
      profile.expertise_level === 'technical'
        ? 'Treat the user as technically experienced; avoid explaining elementary programming basics unless asked.'
        : profile.expertise_level === 'executive'
        ? 'Frame business and strategy points with commercial clarity, ROI, and risk awareness.'
        : profile.expertise_level === 'intermediate'
        ? 'Provide practical depth without over-explaining obvious fundamentals.'
        : 'Keep explanations clear, accessible, and jargon-free unless technical precision is needed.';

    const topicsLine =
      profile.primary_topics.length > 0
        ? `Frequent areas the user works on: ${profile.primary_topics
            .slice(0, 4)
            .map((t) => t.topic)
            .join(', ')}.`
        : '';

    const stageLine =
      profile.maturity_stage === 'personalized'
        ? `Continuity maturity: Deeply personalized across ${profile.interaction_count} interactions. Seamlessly build on the user's known background, preferences, and ongoing work without asking them to repeat themselves.`
        : profile.maturity_stage === 'adapting'
        ? `Continuity maturity: Actively adapting across ${profile.interaction_count} interactions.`
        : `Continuity maturity: Early calibration (${profile.interaction_count} interactions).`;

    personaGuidance = [stageLine, toneLine, detailLine, formatLine, expertiseLine, topicsLine]
      .filter(Boolean)
      .join('\n- ');
  }

  // Pull compact cross-conversation continuity from up to 5 recent *other* conversations
  const convSql = params.currentConversationId
    ? `SELECT id, title, updated_at FROM conversations WHERE user_id = ? AND is_archived = 0 AND id != ? ORDER BY updated_at DESC LIMIT 5`
    : `SELECT id, title, updated_at FROM conversations WHERE user_id = ? AND is_archived = 0 ORDER BY updated_at DESC LIMIT 5`;
  const otherConvs = (
    params.currentConversationId
      ? db.prepare(convSql).all(params.userId, params.currentConversationId)
      : db.prepare(convSql).all(params.userId)
  ) as Array<{ id: string; title: string; updated_at: string }>;

  const crossThreadContext: string[] = [];
  const lastUserStmt = db.prepare(
    `SELECT content FROM messages WHERE conversation_id = ? AND user_id = ? AND role = 'user' ORDER BY created_at DESC LIMIT 1`
  );

  for (const conv of otherConvs) {
    const lastTurn = lastUserStmt.get(conv.id, params.userId) as { content: string } | undefined;
    const dateLabel = new Date(conv.updated_at).toISOString().slice(0, 10);
    const snippet = lastTurn?.content
      ? normalizeText(lastTurn.content).slice(0, 140)
      : '';
    if (conv.title || snippet) {
      crossThreadContext.push(
        `[${dateLabel}] "${conv.title}"${snippet ? ` — latest topic: "${snippet}${lastTurn && lastTurn.content.length > 140 ? '...' : ''}"` : ''}`
      );
    }
  }

  return {
    rankedMemories: ranked,
    personaGuidance,
    crossThreadContext,
  };
}

export function scrubSensitiveSecretsAndPii(rawText: string): string {
  const text = String(rawText || '');
  return text
    .replace(/\bAIza[0-9A-Za-z-_]{15,}\b/g, '[REDACTED_API_KEY]')
    .replace(/\bsk-[0-9A-Za-z-_]{20,}\b/g, '[REDACTED_API_KEY]')
    .replace(/\bcfut_[0-9A-Za-z-_]{20,}\b/g, '[REDACTED_API_KEY]')
    .replace(/\bghp_[0-9A-Za-z-_]{20,}\b/g, '[REDACTED_API_KEY]')
    .replace(/bearer\s+[0-9a-zA-Z._~+/-]{16,}/gi, 'Bearer [REDACTED_TOKEN]')
    .replace(/\b\d{13}\b/g, '[REDACTED_SA_ID]')
    .replace(/\b(?:\d[ -]*){13,19}\b/g, '[REDACTED_CARD_NUMBER]');
}

