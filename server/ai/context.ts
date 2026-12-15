import { db } from '../db.ts';
import { getConversationHistoryWithSummary } from '../services/memory-service.ts';
import { buildUnifiedIdentityPrompt } from './identity.ts';
import type { AttachedDocumentRow, ChatTurnInput } from './types.ts';
import type { LanguageCode } from '../types.ts';

export interface AssembledContext {
  systemInstruction: string;
  saDomainsUsed: string[];
  history: ChatTurnInput[];
  conversationSummary: string | null;
  attachments: AttachedDocumentRow[];
}

export function assembleConversationContext(params: {
  userId: string;
  preferredLanguage: LanguageCode;
  userRole: 'admin' | 'user';
  memoryEnabled: boolean;
  conversationId?: string | null;
  projectInstructions?: string;
  toolPrompt?: string;
  userQuery: string;
  attachmentIds?: string[];
  projectDocIds?: string[];
  trimLastHistoryCount?: number;
  trackerPromptBlock?: string;
  hasWebSearch: boolean;
  voiceMode?: boolean;
}): AssembledContext {
  const windowed = params.conversationId
    ? getConversationHistoryWithSummary({
        userId: params.userId,
        conversationId: params.conversationId,
        recentLimit: 12,
        trimLastCount: params.trimLastHistoryCount,
      })
    : { summary: null, recentHistory: [], totalMessages: 0, summarizedCount: 0 };

  const allDocIds = Array.from(
    new Set([...(params.attachmentIds || []), ...(params.projectDocIds || [])])
  );
  let attachments: AttachedDocumentRow[] = [];
  if (allDocIds.length > 0) {
    const placeholders = allDocIds.map(() => '?').join(',');
    attachments = db
      .prepare(
        `SELECT id, user_id, filename, mime_type, extracted_text, storage_path FROM documents WHERE user_id = ? AND id IN (${placeholders})`
      )
      .all(params.userId, ...allDocIds) as AttachedDocumentRow[];
  }

  const { systemInstruction, saDomainsUsed } = buildUnifiedIdentityPrompt({
    userId: params.userId,
    preferredLanguage: params.preferredLanguage,
    userRole: params.userRole,
    memoryEnabled: params.memoryEnabled,
    conversationId: params.conversationId,
    userQuery: params.userQuery,
    toolPrompt: params.toolPrompt,
    projectInstructions: params.projectInstructions,
    conversationSummary: windowed.summary,
    trackerPromptBlock: params.trackerPromptBlock,
    hasWebSearch: params.hasWebSearch,
    voiceMode: params.voiceMode,
  });

  return {
    systemInstruction,
    saDomainsUsed,
    history: windowed.recentHistory,
    conversationSummary: windowed.summary,
    attachments,
  };
}
