import crypto from 'crypto';
import { db, withSqliteBusyRetry } from '../db.ts';
import { redactSecretsInText, sanitizeUntrustedText } from '../tools/security.ts';
import type {
  EvidenceRecord,
  KnowledgeDomain,
  KnowledgeEvidenceClass,
  KnowledgeSourceType,
} from '../../shared/knowledge.ts';

function mapEvidenceRow(r: Record<string, unknown>): EvidenceRecord {
  return {
    id: String(r.id),
    topicKey: String(r.topic_key),
    domain: String(r.domain) as KnowledgeDomain,
    evidenceClass: String(r.evidence_class) as KnowledgeEvidenceClass,
    claimSummary: String(r.claim_summary),
    detail: String(r.detail || ''),
    sourceType: String(r.source_type) as KnowledgeSourceType,
    sourceUrl: String(r.source_url || ''),
    sourceDocumentId: r.source_document_id ? String(r.source_document_id) : null,
    confidence: Number(r.confidence ?? 0.5),
    confidenceBasis: String(r.confidence_basis || 'unverified') as EvidenceRecord['confidenceBasis'],
    submittedBy: String(r.submitted_by || 'system'),
    isUserCorrection: Boolean(r.is_user_correction),
    isAiConsensusOnly: Boolean(r.is_ai_consensus_only),
    contradictsId: r.contradicts_id ? String(r.contradicts_id) : null,
    resolutionStatus: String(r.resolution_status || 'active') as EvidenceRecord['resolutionStatus'],
    revisitNote: String(r.revisit_note || ''),
    verifiedAt: r.verified_at ? String(r.verified_at) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

function normalizeTopicKey(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
}

const VERIFIED_CLASSES = new Set<KnowledgeEvidenceClass>([
  'independently_verified',
  'confirmed_test',
]);

const HIGH_ASSERTION_STOPWORDS = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'are', 'was', 'were',
  'have', 'has', 'had', 'not', 'but', 'will', 'can', 'may', 'its', 'more', 'than',
  'is', 'be', 'to', 'of', 'in', 'on', 'at', 'by', 'as', 'or', 'an', 'it',
]);

const NEGATION_TOKENS = /\b(not|never|false|incorrect|invalid|deprecated|fails|fail|vulnerable|unsafe|disproven|wrong|no longer|breaks|regression)\b/i;

function claimsLikelyDiverge(claimA: string, claimB: string): boolean {
  const a = claimA.toLowerCase().trim();
  const b = claimB.toLowerCase().trim();
  if (!a || !b || a === b) return false;

  const negA = NEGATION_TOKENS.test(a);
  const negB = NEGATION_TOKENS.test(b);
  if (negA !== negB) return true;

  // Numeric disagreement on same topic (e.g. "Brier 0.12" vs "Brier 0.45")
  const numsA = a.match(/\b\d+(?:\.\d+)?\b/g) || [];
  const numsB = b.match(/\b\d+(?:\.\d+)?\b/g) || [];
  if (numsA.length > 0 && numsB.length > 0 && numsA.join(',') !== numsB.join(',')) {
    const wordsA = new Set(
      (a.match(/[a-z]{3,}/g) || []).filter((w) => !HIGH_ASSERTION_STOPWORDS.has(w))
    );
    const wordsB = new Set(
      (b.match(/[a-z]{3,}/g) || []).filter((w) => !HIGH_ASSERTION_STOPWORDS.has(w))
    );
    let overlap = 0;
    for (const w of wordsA) if (wordsB.has(w)) overlap += 1;
    if (overlap >= 1) return true;
  }

  return false;
}

export interface RecordEvidenceInput {
  topicKey: string;
  domain: KnowledgeDomain;
  evidenceClass: KnowledgeEvidenceClass;
  claimSummary: string;
  detail?: string;
  sourceType?: KnowledgeSourceType;
  sourceUrl?: string;
  sourceDocumentId?: string | null;
  confidence?: number;
  confidenceBasis?: EvidenceRecord['confidenceBasis'];
  submittedBy?: string;
  isUserCorrection?: boolean;
  isAiConsensusOnly?: boolean;
}

/**
 * Records evidence into the persistent ledger with strict epistemic guardrails:
 * - User corrections NEVER automatically override verified/confirmed facts.
 * - AI-model consensus alone is NEVER promoted to independently_verified or confirmed_test.
 * - Divergent active claims under the same topic_key are automatically flagged as contested.
 */
export function recordEvidence(input: RecordEvidenceInput): {
  record: EvidenceRecord;
  guardrailNotes: string[];
  contradictionDetected: boolean;
} {
  const topicKey = normalizeTopicKey(input.topicKey);
  if (!topicKey) throw new Error('topicKey is required.');

  const claimSummary = redactSecretsInText(sanitizeUntrustedText(input.claimSummary || '', 500)).trim();
  if (!claimSummary) throw new Error('claimSummary is required.');
  const detail = redactSecretsInText(sanitizeUntrustedText(input.detail || '', 2000)).trim();

  const guardrailNotes: string[] = [];
  let evidenceClass: KnowledgeEvidenceClass = input.evidenceClass;
  let confidenceBasis: EvidenceRecord['confidenceBasis'] = input.confidenceBasis || 'unverified';
  const isUserCorrection = Boolean(input.isUserCorrection);
  const isAiConsensusOnly = Boolean(input.isAiConsensusOnly);
  const sourceType: KnowledgeSourceType = input.sourceType || 'unknown';

  // Guardrail 1: AI consensus alone is NOT proof
  if (isAiConsensusOnly && VERIFIED_CLASSES.has(evidenceClass)) {
    evidenceClass = 'ai_hypothesis';
    confidenceBasis = 'heuristic';
    guardrailNotes.push(
      'AI-model agreement alone cannot be stored as independently_verified or confirmed_test; downgraded to ai_hypothesis.'
    );
  }

  // Check existing active/contested records on this topic for contradictions and verified facts
  const existingRows = db
    .prepare(
      `SELECT * FROM zkn_evidence_ledger
       WHERE topic_key = ? AND resolution_status IN ('active', 'contested')
       ORDER BY created_at DESC
       LIMIT 20`
    )
    .all(topicKey) as Array<Record<string, unknown>>;

  const hasVerifiedFact = existingRows.some((r) =>
    VERIFIED_CLASSES.has(String(r.evidence_class) as KnowledgeEvidenceClass)
  );

  // Guardrail 2: User corrections are preserved with context and NEVER auto-override verified facts
  if (isUserCorrection) {
    const backedByPrimaryOrTest =
      (sourceType === 'primary_source' || sourceType === 'official_docs' || sourceType === 'official_advisory') &&
      Boolean(input.sourceUrl?.trim());
    if (!backedByPrimaryOrTest || VERIFIED_CLASSES.has(evidenceClass)) {
      if (evidenceClass !== 'unverified_suggestion' && evidenceClass !== 'rejected_disproven') {
        evidenceClass = 'unverified_suggestion';
      }
      if (confidenceBasis !== 'unverified') {
        confidenceBasis = 'unverified';
      }
      guardrailNotes.push(
        hasVerifiedFact
          ? 'User correction recorded as unverified_suggestion with context; existing verified facts were NOT overridden.'
          : 'User correction recorded as unverified_suggestion until confirmed by independent source or test.'
      );
    }
  }

  let contradictsId: string | null = null;
  let resolutionStatus: EvidenceRecord['resolutionStatus'] = 'active';
  let contradictionDetected = false;

  for (const prev of existingRows) {
    if (claimsLikelyDiverge(String(prev.claim_summary || ''), claimSummary)) {
      contradictsId = String(prev.id);
      contradictionDetected = true;
      // Preserve verified records as active when challenged by unverified suggestions or hypotheses;
      // mark the new record contested and only contest existing verified records if contradicted by verified/test evidence.
      resolutionStatus = 'contested';
      const prevClass = String(prev.evidence_class) as KnowledgeEvidenceClass;
      const shouldContestPrev =
        VERIFIED_CLASSES.has(evidenceClass) || !VERIFIED_CLASSES.has(prevClass);
      if (shouldContestPrev) {
        withSqliteBusyRetry(() => {
          db.prepare(
            `UPDATE zkn_evidence_ledger SET resolution_status = 'contested', updated_at = ? WHERE id = ?`
          ).run(new Date().toISOString(), String(prev.id));
        });
      }
      guardrailNotes.push(
        `Potential contradiction detected against record ${String(prev.id).slice(0, 8)} (${prevClass}). Marked for review.`
      );
      break;
    }
  }

  const rawConf = Number(input.confidence ?? (VERIFIED_CLASSES.has(evidenceClass) ? 0.85 : 0.45));
  const boundedConf = Number.isFinite(rawConf)
    ? Math.max(
        0.05,
        Math.min(VERIFIED_CLASSES.has(evidenceClass) ? 0.99 : 0.7, Number(rawConf.toFixed(3)))
      )
    : 0.45;

  const id = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const verifiedAt = VERIFIED_CLASSES.has(evidenceClass) ? nowIso : null;

  withSqliteBusyRetry(() => {
    db.prepare(
      `INSERT INTO zkn_evidence_ledger (
        id, topic_key, domain, evidence_class, claim_summary, detail,
        source_type, source_url, source_document_id, confidence, confidence_basis,
        submitted_by, is_user_correction, is_ai_consensus_only, contradicts_id,
        resolution_status, revisit_note, verified_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?)`
    ).run(
      id,
      topicKey,
      input.domain,
      evidenceClass,
      claimSummary,
      detail,
      sourceType,
      String(input.sourceUrl || '').trim().slice(0, 500),
      input.sourceDocumentId || null,
      boundedConf,
      confidenceBasis,
      String(input.submittedBy || 'system').slice(0, 120),
      isUserCorrection ? 1 : 0,
      isAiConsensusOnly ? 1 : 0,
      contradictsId,
      resolutionStatus,
      verifiedAt,
      nowIso,
      nowIso
    );
  });

  const saved = db.prepare(`SELECT * FROM zkn_evidence_ledger WHERE id = ?`).get(id) as Record<string, unknown>;
  return {
    record: mapEvidenceRow(saved),
    guardrailNotes,
    contradictionDetected,
  };
}

/**
 * Safely revises an existing evidence entry when stronger evidence arrives,
 * preserving full audit trail and revisit notes (never deleting history).
 */
export function revisitEvidence(params: {
  id: string;
  newClass: KnowledgeEvidenceClass;
  revisitNote: string;
  sourceUrl?: string;
  confidenceBasis?: EvidenceRecord['confidenceBasis'];
  isAiConsensusOnly?: boolean;
  resolutionStatus?: EvidenceRecord['resolutionStatus'];
}): EvidenceRecord {
  const existing = db.prepare(`SELECT * FROM zkn_evidence_ledger WHERE id = ?`).get(params.id) as
    | Record<string, unknown>
    | undefined;
  if (!existing) throw new Error('Evidence record not found.');

  let nextClass = params.newClass;
  if (params.isAiConsensusOnly && VERIFIED_CLASSES.has(nextClass)) {
    throw new Error('Cannot promote an evidence record to verified based solely on AI consensus.');
  }

  const nowIso = new Date().toISOString();
  const prevNote = String(existing.revisit_note || '').trim();
  const sanitizedNote = redactSecretsInText(sanitizeUntrustedText(params.revisitNote || '', 600)).trim();
  const combinedNote = prevNote
    ? `${prevNote}\n[${nowIso}] ${sanitizedNote}`.slice(-2000)
    : `[${nowIso}] ${sanitizedNote}`;

  const nextStatus: EvidenceRecord['resolutionStatus'] =
    params.resolutionStatus ||
    (nextClass === 'rejected_disproven'
      ? 'disproven'
      : VERIFIED_CLASSES.has(nextClass)
      ? 'active'
      : (String(existing.resolution_status) as EvidenceRecord['resolutionStatus']));

  const verifiedAt = VERIFIED_CLASSES.has(nextClass)
    ? nowIso
    : existing.verified_at
    ? String(existing.verified_at)
    : null;

  const nextBasis =
    params.confidenceBasis || (String(existing.confidence_basis) as EvidenceRecord['confidenceBasis']);
  const nextSourceUrl = params.sourceUrl?.trim()
    ? params.sourceUrl.trim().slice(0, 500)
    : String(existing.source_url || '');

  withSqliteBusyRetry(() => {
    db.prepare(
      `UPDATE zkn_evidence_ledger
       SET evidence_class = ?, resolution_status = ?, revisit_note = ?,
           source_url = ?, confidence_basis = ?, verified_at = ?, updated_at = ?
       WHERE id = ?`
    ).run(nextClass, nextStatus, combinedNote, nextSourceUrl, nextBasis, verifiedAt, nowIso, params.id);
  });

  const updated = db.prepare(`SELECT * FROM zkn_evidence_ledger WHERE id = ?`).get(params.id) as Record<string, unknown>;
  return mapEvidenceRow(updated);
}

export function listEvidence(filters?: {
  domain?: KnowledgeDomain;
  evidenceClass?: KnowledgeEvidenceClass;
  topicKey?: string;
  resolutionStatus?: EvidenceRecord['resolutionStatus'];
  limit?: number;
}): EvidenceRecord[] {
  const domain = filters?.domain || null;
  const evidenceClass = filters?.evidenceClass || null;
  const topicKey = filters?.topicKey ? normalizeTopicKey(filters.topicKey) : null;
  const resolutionStatus = filters?.resolutionStatus || null;
  const safeLimit = Math.max(1, Math.min(200, filters?.limit ?? 60));
  const rows = db
    .prepare(
      `SELECT * FROM zkn_evidence_ledger
       WHERE (? IS NULL OR domain = ?)
         AND (? IS NULL OR evidence_class = ?)
         AND (? IS NULL OR topic_key = ?)
         AND (? IS NULL OR resolution_status = ?)
       ORDER BY updated_at DESC LIMIT ?`
    )
    .all(
      domain,
      domain,
      evidenceClass,
      evidenceClass,
      topicKey,
      topicKey,
      resolutionStatus,
      resolutionStatus,
      safeLimit
    ) as Array<Record<string, unknown>>;
  return rows.map(mapEvidenceRow);
}

export function getContradictions(limit = 20): Array<{
  topicKey: string;
  claimA: string;
  claimB: string;
  status: string;
  recordId: string;
  contradictsId: string;
}> {
  const rows = db
    .prepare(
      `SELECT a.id, a.topic_key, a.claim_summary AS claim_a, a.resolution_status,
              a.contradicts_id, b.claim_summary AS claim_b
       FROM zkn_evidence_ledger a
       JOIN zkn_evidence_ledger b ON b.id = a.contradicts_id
       WHERE a.contradicts_id IS NOT NULL
       ORDER BY a.updated_at DESC
       LIMIT ?`
    )
    .all(Math.max(1, Math.min(100, limit))) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    topicKey: String(r.topic_key),
    claimA: String(r.claim_a),
    claimB: String(r.claim_b),
    status: String(r.resolution_status),
    recordId: String(r.id),
    contradictsId: String(r.contradicts_id),
  }));
}

export function getEvidenceSummaryCounts(): {
  byClass: Record<string, number>;
  contestedCount: number;
  verifiedCount: number;
} {
  const rows = db
    .prepare(`SELECT evidence_class, COUNT(*) as cnt FROM zkn_evidence_ledger GROUP BY evidence_class`)
    .all() as Array<{ evidence_class: string; cnt: number }>;
  const byClass: Record<string, number> = {
    raw_info: 0,
    ai_hypothesis: 0,
    unverified_suggestion: 0,
    independently_verified: 0,
    confirmed_test: 0,
    rejected_disproven: 0,
  };
  for (const r of rows) {
    byClass[r.evidence_class] = Number(r.cnt || 0);
  }
  const contestedRow = db
    .prepare(`SELECT COUNT(*) as cnt FROM zkn_evidence_ledger WHERE resolution_status = 'contested'`)
    .get() as { cnt: number };
  return {
    byClass,
    contestedCount: Number(contestedRow?.cnt || 0),
    verifiedCount: (byClass.independently_verified || 0) + (byClass.confirmed_test || 0),
  };
}
