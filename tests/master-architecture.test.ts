import test from 'node:test';
import assert from 'node:assert';
import { evaluateSafeArithmetic, analyzeStructuredDataset } from '../server/tools/registry.ts';
import { scrubSensitiveSecretsAndPii } from '../server/memory-engine.ts';
import { searchDocumentChunksForUser } from '../server/documents.ts';
import { db } from '../server/db.ts';

test('1. Safe Arithmetic Calculator', () => {
  const res = evaluateSafeArithmetic('(150000 * 0.15) + 4200');
  assert.strictEqual(res, 26700);

  const powRes = evaluateSafeArithmetic('pow(2, 3) + sqrt(16)');
  assert.strictEqual(powRes, 12);
});

test('2. Memory PII & Secret Scrubbing', () => {
  const dirty = 'My API key is AIzaSyDummyKey123456789 and SA ID is 9901015800080 and password is secret123.';
  const clean = scrubSensitiveSecretsAndPii(dirty);
  assert.ok(!clean.includes('AIzaSyDummyKey'));
  assert.ok(!clean.includes('9901015800080'));
  assert.ok(clean.includes('[REDACTED_API_KEY]'));
});

test('3. Dataset CSV/JSON Analyzer', () => {
  const csv = 'Month,Revenue\nJan,10000\nFeb,25000';
  const stats = analyzeStructuredDataset(csv);
  assert.strictEqual(stats.rowCount, 2);
  assert.deepStrictEqual(stats.columns, ['Month', 'Revenue']);
  assert.strictEqual(stats.numericSummary.Revenue?.sum, 35000);
});

test('4. Database & RAG Document Chunk Search', () => {
  const userId = 'test-user-master';
  db.prepare(`INSERT OR REPLACE INTO users (id, email, full_name, role, plan_tier, password_hash, created_at) VALUES (?, ?, ?, 'user', 'pro', 'dummy_hash', ?)`).run(
    userId,
    'test@example.com',
    'Test User',
    new Date().toISOString()
  );

  const docId = 'doc-test-1';
  db.prepare(`
    INSERT OR REPLACE INTO documents (id, user_id, filename, mime_type, size_bytes, extracted_text, summary, created_at)
    VALUES (?, ?, 'cipc-guide.txt', 'text/plain', 1200, 'South African CIPC (Pty) Ltd company registration requires name reservation and MOI.', 'CIPC Guide', ?)
  `).run(docId, userId, new Date().toISOString());

  const chunks = searchDocumentChunksForUser({
    userId,
    query: 'CIPC registration',
    limit: 3,
  });
  assert.ok(Array.isArray(chunks));
  assert.ok(chunks.length > 0);
  assert.ok(chunks[0].chunkText.includes('CIPC'));

  // Cleanup test row
  db.prepare(`DELETE FROM documents WHERE id = ?`).run(docId);
  db.prepare(`DELETE FROM users WHERE id = ?`).run(userId);
});
