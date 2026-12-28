import crypto from 'node:crypto';
import { db, withSqliteBusyRetry } from '../db.ts';

export type TechnicalMemoryCategory =
  | 'architecture'
  | 'implementation'
  | 'decision'
  | 'bug'
  | 'solution'
  | 'test_result'
  | 'model_performance'
  | 'research'
  | 'improvement';

export interface TechnicalMemoryItem {
  id: string;
  userId: string | null;
  category: TechnicalMemoryCategory;
  title: string;
  content: string;
  tags: string[];
  sourceRef: string;
  confidence: number;
  hitCount: number;
  createdAt: string;
  updatedAt: string;
}

const VALID_CATEGORIES = new Set<TechnicalMemoryCategory>([
  'architecture',
  'implementation',
  'decision',
  'bug',
  'solution',
  'test_result',
  'model_performance',
  'research',
  'improvement',
]);

function rowToItem(r: Record<string, unknown>): TechnicalMemoryItem {
  return {
    id: String(r.id),
    userId: r.user_id ? String(r.user_id) : null,
    category: r.category as TechnicalMemoryCategory,
    title: String(r.title),
    content: String(r.content),
    tags: JSON.parse(String(r.tags_json || '[]')),
    sourceRef: String(r.source_ref || ''),
    confidence: Number(r.confidence ?? 0.8),
    hitCount: Number(r.hit_count ?? 0),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

export function createTechnicalMemory(
  userId: string | null,
  input: {
    category: TechnicalMemoryCategory;
    title: string;
    content: string;
    tags?: string[];
    sourceRef?: string;
    confidence?: number;
  }
): TechnicalMemoryItem {
  if (!VALID_CATEGORIES.has(input.category)) {
    throw new Error(`Invalid technical memory category: ${input.category}`);
  }
  const title = String(input.title || '').trim().slice(0, 180);
  const content = String(input.content || '').trim().slice(0, 8000);
  if (!title || !content) {
    throw new Error('Title and content are required for technical memory entries.');
  }
  const tags = Array.isArray(input.tags)
    ? input.tags.map((t) => String(t).trim().toLowerCase().slice(0, 40)).filter(Boolean).slice(0, 20)
    : [];
  const confidence = Math.max(0, Math.min(1, Number.isFinite(input.confidence) ? Number(input.confidence) : 0.8));
  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  withSqliteBusyRetry(() => {
    db.prepare(`
      INSERT INTO technical_memory (
        id, user_id, category, title, content, tags_json, source_ref, confidence, hit_count, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
    `).run(
      id,
      userId,
      input.category,
      title,
      content,
      JSON.stringify(tags),
      String(input.sourceRef || '').slice(0, 240),
      confidence,
      now,
      now
    );
  });

  return {
    id,
    userId,
    category: input.category,
    title,
    content,
    tags,
    sourceRef: String(input.sourceRef || '').slice(0, 240),
    confidence,
    hitCount: 0,
    createdAt: now,
    updatedAt: now,
  };
}

export function listTechnicalMemory(
  userId: string,
  options?: { category?: TechnicalMemoryCategory; limit?: number }
): TechnicalMemoryItem[] {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(options?.limit ?? 50)));
  const rows = options?.category
    ? (db
        .prepare(
          `SELECT * FROM technical_memory
           WHERE (user_id = ? OR user_id IS NULL) AND category = ?
           ORDER BY updated_at DESC LIMIT ?`
        )
        .all(userId, options.category, safeLimit) as Array<Record<string, unknown>>)
    : (db
        .prepare(
          `SELECT * FROM technical_memory
           WHERE (user_id = ? OR user_id IS NULL)
           ORDER BY updated_at DESC LIMIT ?`
        )
        .all(userId, safeLimit) as Array<Record<string, unknown>>);

  return rows.map(rowToItem);
}

export function retrieveRelevantTechnicalMemory(
  userId: string,
  query: string,
  options?: { categories?: TechnicalMemoryCategory[]; limit?: number }
): Array<TechnicalMemoryItem & { relevanceScore: number }> {
  const tokens = String(query || '')
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((t) => t.length >= 2);
  const limit = Math.max(1, Math.min(30, Math.floor(options?.limit ?? 8)));

  const candidates = listTechnicalMemory(userId, { limit: 200 }).filter((item) => {
    if (options?.categories?.length && !options.categories.includes(item.category)) return false;
    return true;
  });

  const scored = candidates
    .map((item) => {
      const titleLow = item.title.toLowerCase();
      const contentLow = item.content.toLowerCase();
      let score = 0;
      for (const tok of tokens) {
        if (titleLow.includes(tok)) score += 4;
        if (item.tags.some((tag) => tag.includes(tok))) score += 3;
        if (contentLow.includes(tok)) score += 1.5;
      }
      if (tokens.length === 0) score = 0.5;
      score *= 0.5 + item.confidence * 0.5;
      return { ...item, relevanceScore: Math.round(score * 100) / 100 };
    })
    .filter((i) => (tokens.length === 0 ? true : i.relevanceScore > 0))
    .sort((a, b) => b.relevanceScore - a.relevanceScore)
    .slice(0, limit);

  if (scored.length > 0) {
    withSqliteBusyRetry(() => {
      const stmt = db.prepare(`UPDATE technical_memory SET hit_count = hit_count + 1 WHERE id = ?`);
      const tx = db.transaction(() => {
        for (const item of scored) stmt.run(item.id);
      });
      tx.immediate();
    });
  }

  return scored;
}

export function deleteTechnicalMemory(id: string, userId: string, isAdmin: boolean): boolean {
  const res = isAdmin
    ? db.prepare(`DELETE FROM technical_memory WHERE id = ?`).run(id)
    : db.prepare(`DELETE FROM technical_memory WHERE id = ? AND user_id = ?`).run(id, userId);
  return res.changes > 0;
}
