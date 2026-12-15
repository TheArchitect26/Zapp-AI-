import crypto from 'crypto';
import { db } from '../db.ts';

export type SharedContextEntryType = 'plan' | 'finding' | 'artifact' | 'constraint' | 'review';

export interface SharedContextEntry {
  id: string;
  runId: string;
  userId: string;
  conversationId: string;
  authorAgentId: string;
  entryType: SharedContextEntryType;
  title: string;
  content: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export class SharedContextManager {
  readonly runId: string;
  readonly userId: string;
  readonly conversationId: string;
  private entries: SharedContextEntry[] = [];

  constructor(params: { runId: string; userId: string; conversationId: string }) {
    this.runId = params.runId;
    this.userId = params.userId;
    this.conversationId = params.conversationId;
  }

  addEntry(params: {
    authorAgentId: string;
    entryType: SharedContextEntryType;
    title: string;
    content: string;
    metadata?: Record<string, unknown>;
  }): SharedContextEntry {
    const cleanTitle = params.title.trim().slice(0, 160);
    const cleanContent = params.content.trim().slice(0, 18000);
    if (!cleanContent) {
      throw new Error('Cannot store empty shared context entry.');
    }

    // Deduplicate near-identical entries from the same author
    const existing = this.entries.find(
      (e) => e.authorAgentId === params.authorAgentId && e.title === cleanTitle && e.entryType === params.entryType
    );
    if (existing) {
      existing.content = cleanContent;
      existing.metadata = params.metadata;
      db.prepare(`UPDATE shared_context_entries SET content = ?, metadata_json = ? WHERE id = ? AND user_id = ?`).run(
        cleanContent,
        params.metadata ? JSON.stringify(params.metadata) : null,
        existing.id,
        this.userId
      );
      return existing;
    }

    const entry: SharedContextEntry = {
      id: crypto.randomUUID(),
      runId: this.runId,
      userId: this.userId,
      conversationId: this.conversationId,
      authorAgentId: params.authorAgentId,
      entryType: params.entryType,
      title: cleanTitle,
      content: cleanContent,
      metadata: params.metadata,
      createdAt: new Date().toISOString(),
    };
    this.entries.push(entry);

    db.prepare(`
      INSERT INTO shared_context_entries (
        id, run_id, user_id, conversation_id, author_agent_id, entry_type, title, content, metadata_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      entry.id,
      this.runId,
      this.userId,
      this.conversationId,
      entry.authorAgentId,
      entry.entryType,
      entry.title,
      entry.content,
      entry.metadata ? JSON.stringify(entry.metadata) : null,
      entry.createdAt
    );

    return entry;
  }

  getAllEntries(): SharedContextEntry[] {
    return [...this.entries];
  }

  /**
   * Builds compact, non-redundant shared context specifically for downstream dependent subtasks
   * or synthesis/review passes, isolating strictly to the active run & user.
   */
  formatScopedContext(options?: { filterAgentIds?: string[]; maxTotalChars?: number }): string {
    const maxChars = options?.maxTotalChars ?? 12000;
    const filterSet =
      options?.filterAgentIds && options.filterAgentIds.length > 0 ? new Set(options.filterAgentIds) : null;

    const relevant = this.entries.filter((e) => !filterSet || filterSet.has(e.authorAgentId));
    if (relevant.length === 0) return '';

    const chunks: string[] = [];
    let total = 0;
    for (const item of relevant) {
      const perEntryCap = Math.min(3500, Math.max(800, Math.floor(maxChars / relevant.length)));
      const snippet =
        item.content.length > perEntryCap ? `${item.content.slice(0, perEntryCap)}\n...[truncated]` : item.content;
      const block = `### [${item.entryType.toUpperCase()}] ${item.title} (by ${item.authorAgentId})\n${snippet}`;
      if (total + block.length > maxChars && chunks.length > 0) break;
      chunks.push(block);
      total += block.length;
    }

    return `--- SHARED WORKSPACE CONTEXT ---\n${chunks.join('\n\n')}\n--- END SHARED CONTEXT ---`;
  }
}
