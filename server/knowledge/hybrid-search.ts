import crypto from 'crypto';

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'are', 'was', 'were',
  'have', 'has', 'had', 'not', 'but', 'you', 'your', 'can', 'will', 'all',
  'about', 'into', 'over', 'after', 'before', 'when', 'where', 'what', 'which',
  'who', 'how', 'why', 'using', 'used', 'use', 'more', 'than', 'also', 'been',
  'such', 'their', 'there', 'they', 'its', 'our', 'new', 'one', 'two', 'may',
  'should', 'would', 'could', 'does', 'did', 'let', 'get', 'set', 'via', 'per',
]);

export function tokenizeTechnicalText(raw: string): string[] {
  const lowered = String(raw || '').toLowerCase();
  const tokens = lowered.match(/[a-z0-9][a-z0-9._+-]{1,36}/g) || [];
  return tokens.filter((t) => !STOP_WORDS.has(t) && t.length >= 2);
}

export function extractTopKeywords(raw: string, maxKeywords = 14): string[] {
  const freq = new Map<string, number>();
  for (const tok of tokenizeTechnicalText(raw)) {
    freq.set(tok, (freq.get(tok) || 0) + 1);
  }
  return [...freq.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, maxKeywords)
    .map(([tok]) => tok);
}

/**
 * Deterministic hashed sparse vector (128 buckets, L2-normalized) with sub-linear TF weighting
 * plus character bigram hashing for resilient technical/CVE/package-name similarity.
 */
export function buildSparseEmbeddingVector(raw: string): Record<string, number> {
  const buckets = new Map<number, number>();
  const tokens = tokenizeTechnicalText(raw);
  if (tokens.length === 0) return {};

  const hashBucket = (value: string): number => {
    const d = crypto.createHash('sha256').update(value).digest();
    return d.readUInt16BE(0) % 128;
  };

  for (const tok of tokens) {
    const idx = hashBucket(`w:${tok}`);
    buckets.set(idx, (buckets.get(idx) || 0) + 1.0);

    // Light prefix/stem bucket for technical variants (e.g. "optimizing" -> "optim")
    if (tok.length >= 5) {
      const pIdx = hashBucket(`p:${tok.slice(0, 5)}`);
      buckets.set(pIdx, (buckets.get(pIdx) || 0) + 0.35);
    }
  }

  let normSq = 0;
  const weighted: Array<[string, number]> = [];
  for (const [idx, count] of buckets.entries()) {
    const w = 1 + Math.log(count);
    normSq += w * w;
    weighted.push([String(idx), w]);
  }
  const norm = Math.sqrt(normSq) || 1;
  const normalized: Record<string, number> = {};
  for (const [k, v] of weighted) {
    normalized[k] = Number((v / norm).toFixed(4));
  }
  return normalized;
}

export function cosineSimilaritySparse(
  a: Record<string, number>,
  b: Record<string, number>
): number {
  let dot = 0;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length === 0 || bKeys.length === 0) return 0;

  const [small, large] = aKeys.length <= bKeys.length ? [a, b] : [b, a];
  for (const k of Object.keys(small)) {
    const lv = large[k];
    if (lv !== undefined) {
      dot += small[k] * lv;
    }
  }
  return Math.max(0, Math.min(1, Number(dot.toFixed(4))));
}

export function computeKeywordOverlapScore(queryTokens: string[], docTextLower: string, docKeywords: string[]): number {
  if (queryTokens.length === 0) return 0;
  const kwSet = new Set(docKeywords.map((k) => k.toLowerCase()));
  let hits = 0;
  for (const q of queryTokens) {
    if (kwSet.has(q)) {
      hits += 1.0;
    } else if (docTextLower.includes(q)) {
      hits += 0.65;
    }
  }
  return Math.max(0, Math.min(1, Number((hits / queryTokens.length).toFixed(4))));
}

export function computeContentHash(title: string, summary: string, url: string): string {
  const norm = `${title.trim().toLowerCase()}|${summary.trim().toLowerCase().slice(0, 400)}|${url.trim().toLowerCase()}`;
  return crypto.createHash('sha256').update(norm).digest('hex');
}
