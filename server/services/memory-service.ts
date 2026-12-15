import { db } from '../db.ts';
import type { ChatTurnInput } from '../ai/types.ts';

export interface ConversationWindowResult {
  summary: string | null;
  recentHistory: ChatTurnInput[];
  totalMessages: number;
  summarizedCount: number;
}

function compactLine(text: string, maxChars = 150): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars - 3).trim()}...`;
}

/**
 * Compacts older turns deterministically into a rolling conversational digest so long threads stay
 * well within model context limits without losing earlier decisions, facts, or goals.
 */
export function buildExtractiveSummary(olderTurns: ChatTurnInput[], previousSummary?: string | null): string {
  const bullets: string[] = [];
  if (previousSummary && previousSummary.trim()) {
    const prevLines = previousSummary
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 6);
    bullets.push(...prevLines);
  }

  for (let i = 0; i < olderTurns.length; i += 2) {
    const userTurn = olderTurns[i];
    const assistantTurn = olderTurns[i + 1];
    if (userTurn?.role === 'user') {
      const q = compactLine(userTurn.content, 110);
      const a = assistantTurn?.role === 'assistant' ? compactLine(assistantTurn.content, 110) : '';
      const entry = a ? `- Discussed "${q}" -> "${a}"` : `- User raised: "${q}"`;
      if (!bullets.includes(entry)) {
        bullets.push(entry);
      }
    }
  }

  return bullets.slice(-10).join('\n').slice(0, 1800);
}

export function getConversationHistoryWithSummary(params: {
  userId: string;
  conversationId: string;
  recentLimit?: number;
  trimLastCount?: number;
}): ConversationWindowResult {
  const rows = db
    .prepare(
      `SELECT role, content FROM messages WHERE conversation_id = ? AND user_id = ? ORDER BY created_at ASC`
    )
    .all(params.conversationId, params.userId) as ChatTurnInput[];

  const effectiveRows =
    params.trimLastCount && params.trimLastCount > 0
      ? rows.slice(0, Math.max(0, rows.length - params.trimLastCount))
      : rows;

  const recentLimit = Math.max(4, Math.min(24, params.recentLimit ?? 12));

  if (effectiveRows.length <= recentLimit) {
    const existing = db
      .prepare(`SELECT summary, summarized_message_count FROM conversation_summaries WHERE conversation_id = ? AND user_id = ?`)
      .get(params.conversationId, params.userId) as { summary: string; summarized_message_count: number } | undefined;

    return {
      summary: existing?.summary || null,
      recentHistory: effectiveRows,
      totalMessages: effectiveRows.length,
      summarizedCount: existing?.summarized_message_count || 0,
    };
  }

  const splitIndex = effectiveRows.length - recentLimit;
  const olderTurns = effectiveRows.slice(0, splitIndex);
  const recentHistory = effectiveRows.slice(splitIndex);

  const existing = db
    .prepare(`SELECT summary, summarized_message_count FROM conversation_summaries WHERE conversation_id = ? AND user_id = ?`)
    .get(params.conversationId, params.userId) as { summary: string; summarized_message_count: number } | undefined;

  let summary = existing?.summary || '';
  let summarizedCount = existing?.summarized_message_count || 0;

  if (!existing || splitIndex > summarizedCount) {
    const deltaTurns = olderTurns.slice(Math.min(summarizedCount, olderTurns.length));
    summary = buildExtractiveSummary(deltaTurns.length > 0 ? deltaTurns : olderTurns, summary);
    summarizedCount = splitIndex;
    db.prepare(`
      INSERT INTO conversation_summaries (conversation_id, user_id, summary, summarized_message_count, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(conversation_id) DO UPDATE SET
        summary = excluded.summary,
        summarized_message_count = excluded.summarized_message_count,
        updated_at = excluded.updated_at
    `).run(params.conversationId, params.userId, summary, summarizedCount, new Date().toISOString());
  }

  return {
    summary: summary || null,
    recentHistory,
    totalMessages: effectiveRows.length,
    summarizedCount,
  };
}
