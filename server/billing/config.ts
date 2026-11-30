import { calculateModelCostUsd, estimateTokens, type RequestClassification } from '../ai-engine.ts';
import { db, getSetting } from '../db.ts';
import {
  normalizePlanTier,
  type PaymentGatewayId,
  type PlanTier,
  type PresetId,
  type ProviderId,
} from '../types.ts';

export type BillingTaskCategory =
  | 'simple_question'
  | 'conversational'
  | 'rewrite'
  | 'summary'
  | 'coding'
  | 'debugging'
  | 'research'
  | 'document_analysis'
  | 'vision'
  | 'complex_reasoning';

export interface SubscriptionPlanRecord {
  id: PlanTier;
  name: string;
  tagline: string;
  monthly_price_zar: number;
  monthly_credits: number;
  ai_cost_target_zar: number;
  features: string[];
  allowed_presets: PresetId[];
  allow_vision: boolean;
  allow_heavy_docs: boolean;
  allow_complex_reasoning: boolean;
  max_credits_per_request: number;
  daily_request_limit: number;
  is_recommended: boolean;
  is_active: boolean;
  sort_order: number;
  updated_at: string;
}

export interface TopupPackageRecord {
  id: string;
  name: string;
  description: string;
  price_zar: number;
  credits: number;
  expiry_days: number;
  is_active: boolean;
  sort_order: number;
  updated_at: string;
}

export interface BillingConfig {
  usdToZarRate: number;
  usdPerCredit: number;
  creditMarkupMultiplier: number;
  defaultCostFallbackUsd: number;
  taskMultipliers: Record<BillingTaskCategory, number>;
  paymentFeePercent: number;
  paymentFeeFixedZar: number;
  monthlyHostingCostZar: number;
  monthlyOpsCostZar: number;
  globalMonthlyAiLimitZar: number;
  maxSingleRequestCostZar: number;
  emergencyRestrictExpensive: boolean;
  gracePeriodDays: number;
  topupExpiryDays: number;
  activePaymentGateway: PaymentGatewayId;
}

const DEFAULT_TASK_MULTIPLIERS: Record<BillingTaskCategory, number> = {
  simple_question: 1.0,
  conversational: 1.0,
  rewrite: 1.15,
  summary: 1.3,
  coding: 1.6,
  debugging: 1.85,
  research: 1.5,
  document_analysis: 2.1,
  vision: 2.0,
  complex_reasoning: 2.3,
};

export function getBillingConfig(): BillingConfig {
  let taskMultipliers = { ...DEFAULT_TASK_MULTIPLIERS };
  try {
    const parsed = JSON.parse(getSetting('task_multipliers_json', '{}')) as Record<string, number>;
    for (const key of Object.keys(DEFAULT_TASK_MULTIPLIERS) as BillingTaskCategory[]) {
      const n = Number(parsed[key]);
      if (Number.isFinite(n) && n >= 0.5 && n <= 10) {
        taskMultipliers[key] = n;
      }
    }
  } catch {
    taskMultipliers = { ...DEFAULT_TASK_MULTIPLIERS };
  }

  const rawGateway = getSetting('active_payment_gateway', 'paystack');
  const activePaymentGateway: PaymentGatewayId =
    rawGateway === 'payfast' || rawGateway === 'yoco' || rawGateway === 'ozow' ? rawGateway : 'paystack';

  return {
    usdToZarRate: Math.max(5, Number(getSetting('usd_to_zar_rate', '18.50')) || 18.5),
    usdPerCredit: Math.max(0.00005, Number(getSetting('usd_per_credit', '0.0004')) || 0.0004),
    creditMarkupMultiplier: Math.max(0.5, Number(getSetting('credit_markup_multiplier', '2.0')) || 2.0),
    defaultCostFallbackUsd: Math.max(0.0001, Number(getSetting('default_cost_fallback_usd', '0.0008')) || 0.0008),
    taskMultipliers,
    paymentFeePercent: Math.max(0, Number(getSetting('payment_fee_percent', '2.9')) || 2.9),
    paymentFeeFixedZar: Math.max(0, Number(getSetting('payment_fee_fixed_zar', '1.00')) || 1.0),
    monthlyHostingCostZar: Math.max(0, Number(getSetting('monthly_hosting_cost_zar', '450')) || 450),
    monthlyOpsCostZar: Math.max(0, Number(getSetting('monthly_ops_cost_zar', '250')) || 250),
    globalMonthlyAiLimitZar: Math.max(10, Number(getSetting('global_monthly_ai_limit_zar', '5000')) || 5000),
    maxSingleRequestCostZar: Math.max(0.1, Number(getSetting('max_single_request_cost_zar', '5.00')) || 5.0),
    emergencyRestrictExpensive: getSetting('emergency_restrict_expensive', 'false') === 'true',
    gracePeriodDays: Math.max(0, Math.min(30, Number(getSetting('grace_period_days', '5')) || 5)),
    topupExpiryDays: Math.max(7, Math.min(365, Number(getSetting('topup_expiry_days', '90')) || 90)),
    activePaymentGateway,
  };
}

interface RawPlanRow {
  id: string;
  name: string;
  tagline: string;
  monthly_price_zar: number;
  monthly_credits: number;
  ai_cost_target_zar: number;
  features_json: string;
  allowed_presets_json: string;
  allow_vision: number;
  allow_heavy_docs: number;
  allow_complex_reasoning: number;
  max_credits_per_request: number;
  daily_request_limit: number;
  is_recommended: number;
  is_active: number;
  sort_order: number;
  updated_at: string;
}

function mapPlanRow(row: RawPlanRow): SubscriptionPlanRecord {
  return {
    id: normalizePlanTier(row.id),
    name: row.name,
    tagline: row.tagline,
    monthly_price_zar: Number(row.monthly_price_zar),
    monthly_credits: Number(row.monthly_credits),
    ai_cost_target_zar: Number(row.ai_cost_target_zar),
    features: JSON.parse(row.features_json || '[]') as string[],
    allowed_presets: JSON.parse(row.allowed_presets_json || '["zapp-fast"]') as PresetId[],
    allow_vision: Boolean(row.allow_vision),
    allow_heavy_docs: Boolean(row.allow_heavy_docs),
    allow_complex_reasoning: Boolean(row.allow_complex_reasoning),
    max_credits_per_request: Number(row.max_credits_per_request),
    daily_request_limit: Number(row.daily_request_limit),
    is_recommended: Boolean(row.is_recommended),
    is_active: Boolean(row.is_active),
    sort_order: Number(row.sort_order),
    updated_at: row.updated_at,
  };
}

export function getAllPlans(includeInactive = false): SubscriptionPlanRecord[] {
  const rows = db
    .prepare(
      `SELECT * FROM subscription_plans ${includeInactive ? '' : 'WHERE is_active = 1 '}ORDER BY sort_order ASC`
    )
    .all() as RawPlanRow[];
  return rows.map(mapPlanRow);
}

export function getPlanById(planId: string): SubscriptionPlanRecord {
  const normalized = normalizePlanTier(planId);
  const row = db
    .prepare(`SELECT * FROM subscription_plans WHERE id = ?`)
    .get(normalized) as RawPlanRow | undefined;
  if (!row) {
    const freeRow = db.prepare(`SELECT * FROM subscription_plans WHERE id = 'free'`).get() as RawPlanRow;
    return mapPlanRow(freeRow);
  }
  return mapPlanRow(row);
}

interface RawTopupRow {
  id: string;
  name: string;
  description: string;
  price_zar: number;
  credits: number;
  expiry_days: number;
  is_active: number;
  sort_order: number;
  updated_at: string;
}

export function getAllTopupPackages(includeInactive = false): TopupPackageRecord[] {
  const rows = db
    .prepare(`SELECT * FROM topup_packages ${includeInactive ? '' : 'WHERE is_active = 1 '}ORDER BY sort_order ASC`)
    .all() as RawTopupRow[];
  return rows.map((r) => ({
    ...r,
    price_zar: Number(r.price_zar),
    credits: Number(r.credits),
    expiry_days: Number(r.expiry_days),
    is_active: Boolean(r.is_active),
    sort_order: Number(r.sort_order),
  }));
}

export function getTopupPackageById(id: string): TopupPackageRecord | null {
  const row = db.prepare(`SELECT * FROM topup_packages WHERE id = ?`).get(id) as RawTopupRow | undefined;
  if (!row) return null;
  return {
    ...row,
    price_zar: Number(row.price_zar),
    credits: Number(row.credits),
    expiry_days: Number(row.expiry_days),
    is_active: Boolean(row.is_active),
    sort_order: Number(row.sort_order),
  };
}

const TASK_USER_LABELS: Record<BillingTaskCategory, string> = {
  simple_question: 'Simple question',
  conversational: 'General AI chat',
  rewrite: 'Writing & rewriting',
  summary: 'Text summary',
  coding: 'Coding assistance',
  debugging: 'Code debugging',
  research: 'Web research',
  document_analysis: 'Document analysis',
  vision: 'Image & visual analysis',
  complex_reasoning: 'Complex reasoning',
};

export function classifyBillingTask(params: {
  classification: RequestClassification;
  promptText: string;
  toolId?: string | null;
  attachmentCount: number;
  totalDocChars: number;
}): { taskCategory: BillingTaskCategory; userVisibleLabel: string } {
  const lower = params.promptText.toLowerCase();
  const c = params.classification;

  if (c.requiresVision || c.taskType === 'vision') {
    return { taskCategory: 'vision', userVisibleLabel: TASK_USER_LABELS.vision };
  }
  if (c.requiresBinaryDocuments || c.taskType === 'document_analysis' || params.totalDocChars > 6000 || params.attachmentCount > 0) {
    return { taskCategory: 'document_analysis', userVisibleLabel: TASK_USER_LABELS.document_analysis };
  }
  if (c.requiresWebSearch || c.taskType === 'research') {
    return { taskCategory: 'research', userVisibleLabel: TASK_USER_LABELS.research };
  }
  if (c.taskType === 'coding') {
    const isDebug = /(debug|fix error|stack trace|exception|bug|not working|broken|troubleshoot|why is this failing)/.test(lower);
    const cat: BillingTaskCategory = isDebug ? 'debugging' : 'coding';
    return { taskCategory: cat, userVisibleLabel: TASK_USER_LABELS[cat] };
  }
  if (c.taskType === 'reasoning' || c.complexity === 'high') {
    return { taskCategory: 'complex_reasoning', userVisibleLabel: TASK_USER_LABELS.complex_reasoning };
  }
  if (/(summarize|summary|tl;dr|key takeaways|condense)/.test(lower) || params.toolId === 'doc-summarizer') {
    return { taskCategory: 'summary', userVisibleLabel: TASK_USER_LABELS.summary };
  }
  if (/(rewrite|rephrase|proofread|improve tone|edit this|polish|draft email|cover letter)/.test(lower)) {
    return { taskCategory: 'rewrite', userVisibleLabel: TASK_USER_LABELS.rewrite };
  }
  if (c.estimatedInputTokens <= 450 && params.promptText.length < 180 && c.complexity === 'low') {
    return { taskCategory: 'simple_question', userVisibleLabel: TASK_USER_LABELS.simple_question };
  }
  return { taskCategory: 'conversational', userVisibleLabel: TASK_USER_LABELS.conversational };
}

export function getCurrentMonthAiSpendZar(): number {
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0)).toISOString();
  const row = db
    .prepare(`SELECT COALESCE(SUM(estimated_cost_usd), 0) AS total_usd FROM usage_logs WHERE created_at >= ? AND status = 'success'`)
    .get(monthStart) as { total_usd: number };
  const cfg = getBillingConfig();
  return Number((Number(row?.total_usd || 0) * cfg.usdToZarRate).toFixed(2));
}

export function estimateRequestCredits(params: {
  plan: SubscriptionPlanRecord;
  presetId: PresetId;
  classification: RequestClassification;
  promptText: string;
  toolId?: string | null;
  attachmentCount: number;
  totalDocChars: number;
  hasVisionAttachment: boolean;
  hasBinaryDocument: boolean;
}): {
  taskCategory: BillingTaskCategory;
  userVisibleLabel: string;
  estimatedCredits: number;
  estimatedCostUsd: number;
  estimatedCostZar: number;
  blockedByPlanReason?: string;
  blockedByProtectionReason?: string;
} {
  const cfg = getBillingConfig();
  const { taskCategory, userVisibleLabel } = classifyBillingTask({
    classification: params.classification,
    promptText: params.promptText,
    toolId: params.toolId,
    attachmentCount: params.attachmentCount,
    totalDocChars: params.totalDocChars,
  });

  const isExpensiveTask =
    taskCategory === 'complex_reasoning' ||
    taskCategory === 'vision' ||
    taskCategory === 'document_analysis' ||
    params.presetId === 'zapp-reason' ||
    params.presetId === 'zapp-vision' ||
    params.totalDocChars > 24000;

  // Global monthly AI spend safety circuit breaker
  const monthSpendZar = getCurrentMonthAiSpendZar();
  if (monthSpendZar >= cfg.globalMonthlyAiLimitZar) {
    return {
      taskCategory,
      userVisibleLabel,
      estimatedCredits: 0,
      estimatedCostUsd: 0,
      estimatedCostZar: 0,
      blockedByProtectionReason:
        'Zapp AI is temporarily limiting high-volume processing while global capacity resets. Please try again later or contact your administrator.',
    };
  }

  // Emergency expensive operations throttle (keeps basic chat running)
  if (cfg.emergencyRestrictExpensive && isExpensiveTask) {
    return {
      taskCategory,
      userVisibleLabel,
      estimatedCredits: 0,
      estimatedCostUsd: 0,
      estimatedCostZar: 0,
      blockedByProtectionReason:
        'Advanced reasoning, image analysis, and large document processing are temporarily paused for cost protection. Basic Zapp Fast conversations remain available.',
    };
  }

  // Plan capability entitlements (Free & Starter restrictions)
  if (!params.plan.allowed_presets.includes(params.presetId)) {
    return {
      taskCategory,
      userVisibleLabel,
      estimatedCredits: 0,
      estimatedCostUsd: 0,
      estimatedCostZar: 0,
      blockedByPlanReason: `${params.plan.name} plan supports standard presets. Upgrade to Plus or Pro for full access to this mode, or switch back to Zapp Fast.`,
    };
  }
  if ((params.hasVisionAttachment || taskCategory === 'vision') && !params.plan.allow_vision) {
    return {
      taskCategory,
      userVisibleLabel,
      estimatedCredits: 0,
      estimatedCostUsd: 0,
      estimatedCostZar: 0,
      blockedByPlanReason: `Image understanding is available on Zapp Plus and Zapp Pro plans. Upgrade to unlock visual analysis.`,
    };
  }
  if ((params.hasBinaryDocument || params.totalDocChars > 18000) && !params.plan.allow_heavy_docs) {
    return {
      taskCategory,
      userVisibleLabel,
      estimatedCredits: 0,
      estimatedCostUsd: 0,
      estimatedCostZar: 0,
      blockedByPlanReason: `Large document & PDF analysis requires Zapp Plus or Zapp Pro. Upgrade your plan or send a shorter text excerpt.`,
    };
  }
  if (taskCategory === 'complex_reasoning' && !params.plan.allow_complex_reasoning && params.presetId === 'zapp-reason') {
    return {
      taskCategory,
      userVisibleLabel,
      estimatedCredits: 0,
      estimatedCostUsd: 0,
      estimatedCostZar: 0,
      blockedByPlanReason: `Deep complex reasoning is included in Zapp Plus and Zapp Pro plans.`,
    };
  }

  // Estimate baseline USD cost using internal token expectations without exposing model details
  const inTokens = Math.max(120, params.classification.estimatedInputTokens);
  const outTokens = Math.max(180, params.classification.expectedOutputTokens);

  // Conservative reservation pricing ceiling so fast chat is cheap while deep reasoning reserves enough
  const rateInPer1M = taskCategory === 'complex_reasoning' || taskCategory === 'vision' ? 0.25 : 0.12;
  const rateOutPer1M = taskCategory === 'complex_reasoning' || taskCategory === 'vision' ? 1.0 : 0.45;
  const mediaSurchargeUsd = (params.hasVisionAttachment ? 0.0005 : 0) + (params.hasBinaryDocument ? 0.0006 : 0);

  const estimatedCostUsd = Number(
    ((inTokens / 1_000_000) * rateInPer1M + (outTokens / 1_000_000) * rateOutPer1M + mediaSurchargeUsd).toFixed(6)
  );
  const estimatedCostZar = Number((estimatedCostUsd * cfg.usdToZarRate).toFixed(4));

  if (estimatedCostZar > cfg.maxSingleRequestCostZar) {
    return {
      taskCategory,
      userVisibleLabel,
      estimatedCredits: 0,
      estimatedCostUsd,
      estimatedCostZar,
      blockedByProtectionReason:
        'This request exceeds the maximum allowed size for a single turn. Please shorten your prompt or split the document into smaller parts.',
    };
  }

  const multiplier = cfg.taskMultipliers[taskCategory] || 1.0;
  const rawCredits = (estimatedCostUsd / cfg.usdPerCredit) * cfg.creditMarkupMultiplier * multiplier;
  const minFloor =
    taskCategory === 'simple_question'
      ? 1
      : taskCategory === 'conversational' || taskCategory === 'rewrite'
      ? 2
      : taskCategory === 'summary' || taskCategory === 'coding' || taskCategory === 'research'
      ? 3
      : 5;

  const estimatedCredits = Math.max(minFloor, Math.min(params.plan.max_credits_per_request, Math.ceil(rawCredits)));

  return {
    taskCategory,
    userVisibleLabel,
    estimatedCredits,
    estimatedCostUsd,
    estimatedCostZar,
  };
}

export function calculateActualCredits(params: {
  providerId: ProviderId;
  modelId: string;
  promptTokens: number;
  completionTokens: number;
  fallbackTextLength?: number;
  taskCategory: BillingTaskCategory;
  hasVisionAttachment: boolean;
  hasBinaryDocument: boolean;
  reservedCap: number;
}): {
  actualCredits: number;
  actualCostUsd: number;
  actualCostZar: number;
  usedFallbackEstimate: boolean;
} {
  const cfg = getBillingConfig();
  const hasUsage = params.promptTokens > 0 || params.completionTokens > 0;

  let actualCostUsd = 0;
  let usedFallbackEstimate = false;

  if (hasUsage) {
    actualCostUsd = calculateModelCostUsd(
      params.providerId,
      params.modelId,
      params.promptTokens,
      params.completionTokens
    );
  } else {
    usedFallbackEstimate = true;
    const estOutTokens = Math.max(60, estimateTokens(String(params.fallbackTextLength || '').repeat(1)) || Math.ceil((params.fallbackTextLength || 240) / 4));
    actualCostUsd = Math.max(
      cfg.defaultCostFallbackUsd,
      calculateModelCostUsd(params.providerId, params.modelId, 400, estOutTokens)
    );
  }

  // Account for media overhead when provider usage doesn't isolate image tokens
  if (params.hasVisionAttachment && actualCostUsd < 0.0004) {
    actualCostUsd += 0.00035;
  }
  if (params.hasBinaryDocument && actualCostUsd < 0.0005) {
    actualCostUsd += 0.0004;
  }

  const multiplier = cfg.taskMultipliers[params.taskCategory] || 1.0;
  const contextFactor = params.promptTokens > 24000 ? 1.25 : params.promptTokens > 12000 ? 1.12 : 1.0;
  const rawCredits = (actualCostUsd / cfg.usdPerCredit) * cfg.creditMarkupMultiplier * multiplier * contextFactor;

  const roundedCredits = Math.max(1, Math.round(rawCredits));
  const boundedCredits = params.reservedCap > 0 ? Math.min(params.reservedCap, roundedCredits) : roundedCredits;
  const actualCostZar = Number((actualCostUsd * cfg.usdToZarRate).toFixed(4));

  return {
    actualCredits: boundedCredits,
    actualCostUsd: Number(actualCostUsd.toFixed(6)),
    actualCostZar,
    usedFallbackEstimate,
  };
}
