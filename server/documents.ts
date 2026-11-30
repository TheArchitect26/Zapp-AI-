import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import mammoth from 'mammoth';
import { db, getSetting, uploadsRootDir } from './db.ts';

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

  const userDir = path.resolve(uploadsRootDir, params.userId);
  if (!userDir.startsWith(uploadsRootDir + path.sep)) {
    throw new Error('Invalid user upload directory.');
  }
  if (!fs.existsSync(userDir)) {
    fs.mkdirSync(userDir, { recursive: true });
  }

  const docId = crypto.randomUUID();
  const storedFilename = `${docId}${ext || '.bin'}`;
  const targetPath = path.resolve(userDir, storedFilename);
  if (!targetPath.startsWith(userDir + path.sep)) {
    throw new Error('Invalid target upload path.');
  }

  fs.writeFileSync(targetPath, params.buffer);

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
  const userDir = path.resolve(uploadsRootDir, userId);
  const fullPath = path.resolve(userDir, storagePath);
  if (!fullPath.startsWith(userDir + path.sep)) {
    return null;
  }
  if (!fs.existsSync(fullPath)) return null;
  return fs.readFileSync(fullPath);
}

export function deleteStoredDocumentFile(userId: string, storagePath: string | null): void {
  if (!storagePath) return;
  const userDir = path.resolve(uploadsRootDir, userId);
  const fullPath = path.resolve(userDir, storagePath);
  if (!fullPath.startsWith(userDir + path.sep)) return;
  if (fs.existsSync(fullPath)) {
    fs.unlinkSync(fullPath);
  }
}
