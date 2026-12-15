import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import mammoth from 'mammoth';
import { db, getSetting, uploadsRootDir } from './db.ts';
import { confineUserFilePath } from './security/tenant-db.ts';

export const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
  'text/csv',
  'text/markdown',
  'application/json',
  'image/png',
  'image/jpeg',
  'image/webp',
]);

export const ALLOWED_EXTENSIONS = new Set([
  '.pdf',
  '.docx',
  '.txt',
  '.csv',
  '.md',
  '.json',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
]);

export function getMaxUploadBytes(): number {
  const mb = Number(getSetting('max_upload_mb', '10')) || 10;
  return mb * 1024 * 1024;
}

export function isImageMime(mimeType: string): boolean {
  return mimeType.startsWith('image/');
}

export function isBinaryMultimodalMime(mimeType: string): boolean {
  return mimeType === 'application/pdf' || isImageMime(mimeType);
}

export async function processAndStoreDocument(params: {
  userId: string;
  projectId: string | null;
  conversationId: string | null;
  originalName: string;
  mimeType: string;
  buffer: Buffer;
}): Promise<{
  id: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  extracted_text: string;
  summary: string;
  created_at: string;
}> {
  const safeBaseName = path.basename(params.originalName).replace(/[^\w.\- ()]/g, '_');
  const ext = path.extname(safeBaseName).toLowerCase();

  const normalizedMime = String(params.mimeType || '').split(';')[0].trim().toLowerCase();
  const hasAllowedExt = ALLOWED_EXTENSIONS.has(ext);
  const hasAcceptableMime =
    !normalizedMime || normalizedMime === 'application/octet-stream' || ALLOWED_MIME_TYPES.has(normalizedMime);

  if (!hasAllowedExt || !hasAcceptableMime) {
    throw new Error(`Unsupported file type (${ext || normalizedMime || 'unknown'}). Supported: PDF, DOCX, TXT, CSV, MD, JSON, PNG, JPG, WEBP.`);
  }

  const docId = crypto.randomUUID();
  const storedFilename = `${docId}${ext || '.bin'}`;
  const targetPath = confineUserFilePath(uploadsRootDir, params.userId, storedFilename);
  const userDir = path.dirname(targetPath);
  if (!fs.existsSync(userDir)) {
    fs.mkdirSync(userDir, { recursive: true, mode: 0o700 });
  }

  fs.writeFileSync(targetPath, params.buffer, { mode: 0o600 });

  let extractedText = '';
  let summary = '';
  const effectiveMime = resolveEffectiveMime(ext, params.mimeType);

  try {
    if (effectiveMime === 'text/plain' || effectiveMime === 'text/markdown' || effectiveMime === 'application/json') {
      extractedText = params.buffer.toString('utf8').slice(0, 120000);
      const lines = extractedText.split(/\r?\n/).length;
      summary = `Text document (${lines} lines, ${extractedText.length} characters extracted).`;
    } else if (effectiveMime === 'text/csv') {
      extractedText = params.buffer.toString('utf8').slice(0, 120000);
      const lines = extractedText.split(/\r?\n/).filter((l) => l.trim().length > 0);
      const headers = lines[0] ? lines[0].split(',').map((h) => h.trim()) : [];
      summary = `CSV dataset with ${Math.max(0, lines.length - 1)} data rows and ${headers.length} columns (${headers.slice(0, 6).join(', ')}${headers.length > 6 ? '...' : ''}).`;
    } else if (effectiveMime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
      const result = await mammoth.extractRawText({ buffer: params.buffer });
      extractedText = (result.value || '').slice(0, 120000);
      summary = extractedText
        ? `DOCX document (${extractedText.split(/\s+/).filter(Boolean).length} words extracted via server parser).`
        : 'DOCX uploaded (no readable text paragraphs found).';
    } else if (effectiveMime === 'application/pdf') {
      summary = `PDF document (${Math.round(params.buffer.length / 1024)} KB) ready for direct multimodal AI reading.`;
    } else if (effectiveMime.startsWith('image/')) {
      summary = `Image (${effectiveMime}, ${Math.round(params.buffer.length / 1024)} KB) ready for Zapp Vision analysis.`;
    }
  } catch {
    if (fs.existsSync(targetPath)) {
      fs.unlinkSync(targetPath);
    }
    throw new Error('Unable to process uploaded document. Please verify the file is valid and uncorrupted.');
  }

  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO documents (id, user_id, project_id, conversation_id, filename, mime_type, size_bytes, extracted_text, summary, storage_path, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    docId,
    params.userId,
    params.projectId,
    params.conversationId,
    safeBaseName,
    effectiveMime,
    params.buffer.length,
    extractedText,
    summary,
    storedFilename,
    now
  );

  return {
    id: docId,
    filename: safeBaseName,
    mime_type: effectiveMime,
    size_bytes: params.buffer.length,
    extracted_text: extractedText,
    summary,
    created_at: now,
  };
}

function resolveEffectiveMime(ext: string, rawMime: string): string {
  if (ext === '.pdf') return 'application/pdf';
  if (ext === '.docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (ext === '.csv') return 'text/csv';
  if (ext === '.md') return 'text/markdown';
  if (ext === '.json') return 'application/json';
  if (ext === '.txt') return 'text/plain';
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  return rawMime;
}

export function readStoredDocumentBuffer(userId: string, storagePath: string): Buffer | null {
  if (!storagePath) return null;
  try {
    const fullPath = confineUserFilePath(uploadsRootDir, userId, storagePath);
    if (!fs.existsSync(fullPath)) return null;
    return fs.readFileSync(fullPath);
  } catch {
    return null;
  }
}

export function deleteStoredDocumentFile(userId: string, storagePath: string | null): void {
  if (!storagePath) return;
  try {
    const fullPath = confineUserFilePath(uploadsRootDir, userId, storagePath);
    if (fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
    }
  } catch {
    // ignore invalid traversal path on cleanup
  }
}

export interface DocumentChunkMatch {
  documentId: string;
  filename: string;
  chunkIndex: number;
  chunkText: string;
  score: number;
}

export function searchDocumentChunksForUser(params: {
  userId: string;
  query: string;
  projectId?: string | null;
  docIds?: string[];
  limit?: number;
}): DocumentChunkMatch[] {
  const { userId, query, projectId, docIds, limit = 5 } = params;
  if (!query || query.trim().length === 0) return [];

  let sql = `SELECT id, filename, extracted_text FROM documents WHERE user_id = ? AND extracted_text IS NOT NULL AND extracted_text != ''`;
  const sqlArgs: any[] = [userId];

  if (projectId) {
    sql += ` AND project_id = ?`;
    sqlArgs.push(projectId);
  }

  const rows = db.prepare(sql).all(...sqlArgs) as Array<{ id: string; filename: string; extracted_text: string }>;
  const queryTerms = query.toLowerCase().split(/\s+/).filter(Boolean);

  const results: DocumentChunkMatch[] = [];

  for (const row of rows) {
    if (docIds && docIds.length > 0 && !docIds.includes(row.id)) {
      continue;
    }
    const text = row.extracted_text || '';
    const chunks = text.split(/\r?\n\r?|\.\s+/).filter((c) => c.trim().length > 10);
    const effectiveChunks = chunks.length > 0 ? chunks : [text];

    for (let i = 0; i < effectiveChunks.length; i++) {
      const chunk = effectiveChunks[i];
      const lowerChunk = chunk.toLowerCase();
      let matchCount = 0;
      for (const term of queryTerms) {
        if (lowerChunk.includes(term)) {
          matchCount++;
        }
      }
      if (matchCount > 0 || queryTerms.length === 0) {
        const score = matchCount / Math.max(1, queryTerms.length) + (lowerChunk.includes(query.toLowerCase()) ? 1 : 0);
        results.push({
          documentId: row.id,
          filename: row.filename,
          chunkIndex: i,
          chunkText: chunk.trim(),
          score,
        });
      }
    }
  }

  results.sort((a, b) => b.score - a.score);
  return results.slice(0, Math.max(1, limit));
}

