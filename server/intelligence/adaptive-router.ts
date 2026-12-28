import crypto from 'crypto';
import { db, withSqliteBusyRetry } from '../db.ts';
import { redactSecretsInText } from '../tools/security.ts';
import type { AdaptiveRoutingDecision, IntelligenceMode } from '../../shared/intelligence.ts';

const GREETING_RE =
  /^(?:hi|hello|hey|yo|sup|howzit|sawubona|molo|dumela|good\s+(?:morning|afternoon|evening)|what'?s\s+up|how\s+are\s+you|how\s+is\s+it\s+going|thanks|thank\s+you|cheers|bye|goodbye)(?:\s+zapp)?[\s!.?,]*$/i;
const SIMPLE_CHAT_RE =
  /^(?:how\s+are\s+you|what\s+is\s+your\s+name|who\s+are\s+you|tell\s+me\s+a\s+joke|chat\s+with\s+me|let'?s\s+talk|nice\s+to\s+meet\s+you|i'?m\s+(?:good|fine|great|tired|bored)|thank\s+you\s+so\s+much)[\s!.?,]*$/i;
const QUICK_LOOKUP_RE =
  /^(?:what\s+does\s+.+\s+mean|define\s+.+|meaning\s+of\s+.+|spell\s+.+|synonym\s+of\s+.+|translate\s+.+|capital\s+of\s+.+|who\s+is\s+[a-z\s]{2,32}|when\s+was\s+.+|how\s+many\s+.+)[\s?.!]*$/i;
const OWNER_PREFIX_RE = /^\s*mcy\b/i;

const RESEARCH_INTENT_RE =
  /\b(research|latest|current|today|2025|2026|recent|news|sources?|citations?|verify|fact[- ]?check|documentation|papers?|arxiv|benchmark(?:s)?|regulations?|legislation|popia|sars|cipc|etenders?|exchange\s+rate|market\s+update|look\s+up|search\s+the\s+web)\b/gi;
const TECHNICAL_INTENT_RE =
  /\b(code|coding|bug|debug|refactor|algorithm|typescript|javascript|python|sql|postgres|sqlite|api|endpoint|schema|docker|react|express|compile|lint|unit\s+test|integration\s+test|stack\s+trace|vulnerability|xss|csrf|ssrf|owasp|security\s+audit|architecture|pipeline|database|query|regex|optimize|performance\s+bottleneck)\b/gi;
const COLLECTIVE_INTENT_RE =
  /\b(audit\s+this|deep\s+review|compare\s+(?:multiple|competing|approaches|architectures|models)|debate|challenge\s+(?:my|this)|second\s+opinion|multi[- ]?model|collective|pros?\s+and\s+cons?\s+of|prove|derive|rigorous(?:ly)?|stress[- ]?test|critique|evaluate\s+whether|trade[- ]?offs?|root\s+cause)\b/gi;
const MATH_INTENT_RE =
  /\b(equation|integral|derivative|theorem|proof|matrix|probability|statistical|statistics|bayesian|regression|variance|calculus|algebra|combinatorics|optimization|simulate|monte\s+carlo|brier\s+score|calibration|sharpe|drawdown|formula|solve\s+for)\b/gi;
const BUSINESS_PROF_RE =
  /\b(business\s+plan|strategy|strategic|financial|finance|revenue|margin|unit\s+economics|pricing|investor|pitch|contract|compliance|proposal|tender|forecast|budget|cash\s+flow|kpi|roi|executive|report|board\s+memo|risk\s+assessment|go[- ]?to[- ]?market)\b/gi;

function countHits(text: string, re: RegExp): number {
  const m = text.match(re);
  return m ? m.length : 0;
}

export function classifyAdaptiveIntent(params: {
  message: string;
  userRole?: string;
  userId?: string | null;
  conversationId?: string | null;
  hasAttachments?: boolean;
  webResearchRequested?: boolean;
  historyLength?: number;
  persist?: boolean;
}): AdaptiveRoutingDecision {
  const raw = String(params.message || '').trim();
  const normalized = raw.replace(/\s+/g, ' ');
  const signals: string[] = [];
  const lower = normalized.toLowerCase();

  const ownerKeywordDetected = OWNER_PREFIX_RE.test(normalized);
  const ownerAuthorized = ownerKeywordDetected && params.userRole === 'admin';
  if (ownerKeywordDetected) {
    signals.push(ownerAuthorized ? 'owner-prefix-rbac-verified' : 'owner-keyword-denied-non-admin');
  }

  const researchHits = countHits(normalized, RESEARCH_INTENT_RE) + (params.webResearchRequested ? 2 : 0);
  const technicalHits = countHits(normalized, TECHNICAL_INTENT_RE);
  const collectiveHits = countHits(normalized, COLLECTIVE_INTENT_RE);
  const mathHits = countHits(normalized, MATH_INTENT_RE);
  const businessHits = countHits(normalized, BUSINESS_PROF_RE);
  const hasCodeFence = /```[\s\S]*?```/.test(raw);
  const wordCount = normalized ? normalized.split(/\s+/).length : 0;
  const questionMarks = (normalized.match(/\?/g) || []).length;

  let primaryMode: IntelligenceMode = 'quick_answer';
  const combinedModes = new Set<IntelligenceMode>();
  let complexity: AdaptiveRoutingDecision['complexity'] = 'low';
  let estimatedCostTier: AdaptiveRoutingDecision['estimatedCostTier'] = 'minimal';
  let requiresWebVerification = Boolean(params.webResearchRequested);
  let requiresMultiModel = false;
  let confidence = 0.72;
  let confidenceBasis: AdaptiveRoutingDecision['confidenceBasis'] = 'heuristic_intent';
  let rationale = '';

  if (ownerAuthorized) {
    primaryMode = 'owner_mode';
    combinedModes.add('owner_mode');
    if (technicalHits >= 2) combinedModes.add('technical');
    if (researchHits >= 2) combinedModes.add('research');
    complexity = technicalHits >= 2 || collectiveHits >= 1 ? 'high' : 'medium';
    estimatedCostTier = complexity === 'high' ? 'moderate' : 'low';
    requiresWebVerification = researchHits >= 2;
    requiresMultiModel = collectiveHits >= 2;
    confidence = 1.0;
    confidenceBasis = 'rbac_verified';
    rationale = 'Authenticated administrator initiated MCY owner assistant mode.';
  } else if (GREETING_RE.test(normalized) || SIMPLE_CHAT_RE.test(normalized)) {
    primaryMode = 'friendly';
    combinedModes.add('friendly');
    complexity = 'trivial';
    estimatedCostTier = 'minimal';
    confidence = 0.94;
    signals.push('casual-greeting');
    rationale = 'Casual greeting or friendly check-in; routed to a single fast conversational model to avoid unnecessary debate cost.';
  } else if (
    wordCount <= 12 &&
    QUICK_LOOKUP_RE.test(normalized) &&
    researchHits === 0 &&
    technicalHits === 0 &&
    collectiveHits === 0 &&
    mathHits === 0 &&
    !params.hasAttachments
  ) {
    primaryMode = 'quick_answer';
    combinedModes.add('quick_answer');
    complexity = 'trivial';
    estimatedCostTier = 'minimal';
    confidence = 0.88;
    signals.push('short-direct-definition');
    rationale = 'Short factual or definition query; answered directly without multi-model overhead.';
  } else if (
    wordCount <= 6 &&
    researchHits === 0 &&
    technicalHits === 0 &&
    collectiveHits === 0 &&
    mathHits === 0 &&
    businessHits === 0 &&
    !params.hasAttachments
  ) {
    primaryMode = 'friendly';
    combinedModes.add('friendly');
    complexity = 'trivial';
    estimatedCostTier = 'minimal';
    confidence = 0.7;
    signals.push('short-casual-turn');
    rationale = 'Brief conversational message without technical or research intent; routed to low-latency friendly mode.';
  } else {
    // Score multi-dimensional natural-language intent
    if (researchHits >= 1) {
      combinedModes.add('research');
      signals.push(`research:${researchHits}`);
    }
    if (technicalHits >= 1 || hasCodeFence) {
      combinedModes.add('technical');
      signals.push(`technical:${technicalHits}${hasCodeFence ? '+fence' : ''}`);
    }
    if (mathHits >= 1 || businessHits >= 1 || params.hasAttachments) {
      combinedModes.add('professional');
      if (mathHits >= 1) signals.push(`math:${mathHits}`);
      if (businessHits >= 1) signals.push(`business:${businessHits}`);
      if (params.hasAttachments) signals.push('has-attachments');
    }
    if (collectiveHits >= 1 || (mathHits >= 2 && wordCount >= 12) || (technicalHits >= 3 && wordCount >= 20)) {
      combinedModes.add('collective_intelligence');
      signals.push(`collective:${collectiveHits}`);
    }

    // Decide primary mode from strongest signal hierarchy
    if (
      collectiveHits >= 1 &&
      (technicalHits >= 1 || mathHits >= 1 || researchHits >= 1 || businessHits >= 1 || wordCount >= 10)
    ) {
      primaryMode = 'collective_intelligence';
      requiresMultiModel = true;
      complexity = technicalHits >= 3 || mathHits >= 2 || wordCount >= 60 ? 'critical' : 'high';
      estimatedCostTier = 'high';
      confidence = Math.min(0.92, 0.7 + collectiveHits * 0.08 + (technicalHits + mathHits) * 0.03);
      rationale = 'Serious analytical, audit, or high-stakes comparison request; multi-model collective critique is justified.';
    } else if (researchHits >= 1 && researchHits >= technicalHits && !hasCodeFence) {
      primaryMode = 'research';
      requiresWebVerification = true;
      requiresMultiModel = researchHits >= 3 || wordCount >= 40;
      complexity = requiresMultiModel ? 'high' : 'medium';
      estimatedCostTier = requiresMultiModel ? 'moderate' : 'low';
      confidence = Math.min(0.92, 0.68 + researchHits * 0.08);
      rationale = 'Query requests current facts, sources, or verification; live research and source verification activated.';
    } else if (technicalHits >= 1 || hasCodeFence) {
      primaryMode = 'technical';
      requiresMultiModel = technicalHits >= 4 || (technicalHits >= 2 && mathHits >= 1);
      complexity = hasCodeFence || technicalHits >= 3 || wordCount >= 45 ? 'high' : 'medium';
      estimatedCostTier = requiresMultiModel ? 'moderate' : 'low';
      confidence = Math.min(0.92, 0.68 + technicalHits * 0.06 + (hasCodeFence ? 0.14 : 0));
      rationale = 'Software engineering or technical problem detected; routed to coding/technical analysis workflow.';
    } else if (mathHits >= 1 || businessHits >= 1 || params.hasAttachments || wordCount >= 35 || questionMarks >= 2) {
      primaryMode = 'professional';
      requiresMultiModel = mathHits >= 2 || businessHits >= 3;
      complexity = wordCount >= 55 || mathHits >= 2 || businessHits >= 2 ? 'high' : 'medium';
      estimatedCostTier = requiresMultiModel ? 'moderate' : 'low';
      confidence = Math.min(0.88, 0.62 + (mathHits + businessHits) * 0.07 + (params.hasAttachments ? 0.1 : 0));
      rationale = 'Substantive professional, analytical, or multi-part inquiry; routed to structured reasoning workflow.';
    } else {
      primaryMode = 'quick_answer';
      combinedModes.add('quick_answer');
      complexity = 'low';
      estimatedCostTier = 'minimal';
      confidence = 0.66;
      signals.push('general-knowledge-direct');
      rationale = 'General knowledge question without research or debate requirements; routed to a direct fast response.';
    }

    if (researchHits >= 1) requiresWebVerification = true;
  }

  // Handle implicit continuation hints in ongoing conversations (never escalate greetings!)
  if (
    !ownerAuthorized &&
    (params.historyLength ?? 0) >= 2 &&
    primaryMode === 'quick_answer' &&
    /\b(why|explain\s+more|go\s+deeper|what\s+about\s+that|can\s+you\s+elaborate)\b/i.test(lower)
  ) {
    primaryMode = 'professional';
    combinedModes.add('professional');
    complexity = 'medium';
    signals.push('conversation-followup');
    rationale = 'Follow-up deepening an existing conversation; elevated from quick answer to structured reasoning.';
  }

  // Never allow unauthorized MCY keyword to disclose owner privileges
  if (ownerKeywordDetected && !ownerAuthorized) {
    rationale += ' Note: "MCY" prefix ignored because the authenticated account does not hold administrator permissions.';
  }

  const decision: AdaptiveRoutingDecision = {
    id: crypto.randomUUID(),
    primaryMode,
    combinedModes: Array.from(combinedModes),
    complexity,
    estimatedCostTier,
    requiresWebVerification,
    requiresMultiModel,
    ownerKeywordDetected,
    ownerAuthorized,
    confidence: Number(confidence.toFixed(3)),
    confidenceBasis,
    rationale,
    signals,
    createdAt: new Date().toISOString(),
  };

  if (params.persist !== false) {
    logAdaptiveDecision({
      decision,
      userId: params.userId || null,
      conversationId: params.conversationId || null,
      messagePreview: redactSecretsInText(normalized).slice(0, 180),
    });
  }

  return decision;
}

export function logAdaptiveDecision(params: {
  decision: AdaptiveRoutingDecision;
  userId?: string | null;
  conversationId?: string | null;
  messagePreview?: string;
}): void {
  try {
    withSqliteBusyRetry(() => {
      db.prepare(
        `INSERT INTO zapp_decision_logs (
          id, user_id, conversation_id, message_preview, primary_mode, combined_modes_json,
          complexity, estimated_cost_tier, requires_web_verification, requires_multi_model,
          owner_keyword_detected, owner_authorized, confidence, confidence_basis, rationale,
          signals_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        params.decision.id,
        params.userId || null,
        params.conversationId || null,
        redactSecretsInText(params.messagePreview || '').slice(0, 180),
        params.decision.primaryMode,
        JSON.stringify(params.decision.combinedModes),
        params.decision.complexity,
        params.decision.estimatedCostTier,
        params.decision.requiresWebVerification ? 1 : 0,
        params.decision.requiresMultiModel ? 1 : 0,
        params.decision.ownerKeywordDetected ? 1 : 0,
        params.decision.ownerAuthorized ? 1 : 0,
        params.decision.confidence,
        params.decision.confidenceBasis,
        params.decision.rationale.slice(0, 420),
        JSON.stringify(params.decision.signals),
        params.decision.createdAt
      );
    });
  } catch {
    // non-fatal decision telemetry
  }
}

export function listAdaptiveDecisions(filters?: {
  mode?: IntelligenceMode;
  limit?: number;
}): Array<AdaptiveRoutingDecision & { userId: string | null; messagePreview: string }> {
  const limit = Math.max(1, Math.min(200, Number(filters?.limit || 50)));
  const rows = (
    filters?.mode
      ? db
          .prepare(`SELECT * FROM zapp_decision_logs WHERE primary_mode = ? ORDER BY created_at DESC LIMIT ?`)
          .all(filters.mode, limit)
      : db.prepare(`SELECT * FROM zapp_decision_logs ORDER BY created_at DESC LIMIT ?`).all(limit)
  ) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.id),
    userId: r.user_id ? String(r.user_id) : null,
    messagePreview: String(r.message_preview || ''),
    primaryMode: String(r.primary_mode) as IntelligenceMode,
    combinedModes: JSON.parse(String(r.combined_modes_json || '[]')) as IntelligenceMode[],
    complexity: String(r.complexity) as AdaptiveRoutingDecision['complexity'],
    estimatedCostTier: String(r.estimated_cost_tier) as AdaptiveRoutingDecision['estimatedCostTier'],
    requiresWebVerification: Boolean(r.requires_web_verification),
    requiresMultiModel: Boolean(r.requires_multi_model),
    ownerKeywordDetected: Boolean(r.owner_keyword_detected),
    ownerAuthorized: Boolean(r.owner_authorized),
    confidence: Number(r.confidence || 0),
    confidenceBasis: String(r.confidence_basis) as AdaptiveRoutingDecision['confidenceBasis'],
    rationale: String(r.rationale || ''),
    signals: JSON.parse(String(r.signals_json || '[]')) as string[],
    createdAt: String(r.created_at),
  }));
}
