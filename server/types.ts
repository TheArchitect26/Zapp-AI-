export type UserRole = 'user' | 'admin';
export type PlanTier = 'free' | 'starter' | 'plus' | 'pro';
export type LanguageCode = 'en' | 'zu' | 'xh' | 'af' | 'st' | 'tn';
export type PresetId = 'zapp-fast' | 'zapp-reason' | 'zapp-research' | 'zapp-vision';
export type ProviderId =
  | 'gemini'
  | 'deepseek'
  | 'grok'
  | 'openrouter'
  | 'groq'
  | 'openai'
  | 'anthropic'
  | 'foundry'
  | 'qwen'
  | 'llama'
  | 'cloudflare'
  | 'cohere'
  | 'mistral';

export type SubscriptionStatus = 'active' | 'past_due' | 'cancelled' | 'expired';
export type LedgerTransactionType =
  | 'monthly_allocation'
  | 'usage_deduction'
  | 'refund'
  | 'topup_purchase'
  | 'promo_credit'
  | 'admin_adjustment'
  | 'expiration';
export type WarningLevel = 'none' | 'notice_75' | 'warning_90' | 'exhausted_100';
export type PaymentGatewayId = 'payfast' | 'paystack' | 'yoco' | 'ozow';

export function normalizePlanTier(raw?: string | null): PlanTier {
  if (raw === 'starter' || raw === 'plus' || raw === 'pro') return raw;
  if (raw === 'business') return 'pro';
  return 'free';
}

export interface UserRecord {
  id: string;
  email: string;
  password_hash: string;
  full_name: string;
  role: UserRole;
  plan_tier: PlanTier;
  preferred_language: LanguageCode;
  theme_preference: 'dark' | 'light';
  memory_enabled: number;
  status: 'active' | 'suspended';
  created_at: string;
  last_login_at: string | null;
}

export interface SafeUser {
  id: string;
  email: string;
  full_name: string;
  role: UserRole;
  plan_tier: PlanTier;
  preferred_language: LanguageCode;
  theme_preference: 'dark' | 'light';
  memory_enabled: boolean;
  status: 'active' | 'suspended';
  created_at: string;
  last_login_at: string | null;
}

export type KnowledgeMode = 'live_data' | 'baseline_knowledge';

export interface ComplianceReminder {
  id: string;
  keywordGroup: string;
  title: string;
  statute: string;
  institutionName: string;
  actionSummary: string;
  disclaimer: string;
}

export interface Citation {
  title: string;
  url: string;
  sourceName?: string;
  accessedAt?: string;
  isOfficialSa?: boolean;
  snippet?: string;
  publishedAt?: string;
}

export interface AttachmentRef {
  id: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
}

export interface ProviderConfig {
  id: ProviderId;
  display_name: string;
  env_var_name: string;
  base_url: string;
  is_enabled: number;
  priority: number;
  available_models_json: string;
  updated_at: string;
}

export interface RoutingPreset {
  preset_id: PresetId;
  display_name: string;
  description: string;
  primary_provider_id: ProviderId;
  primary_model: string;
  fallback_provider_id: ProviderId | null;
  fallback_model: string | null;
  thinking_level: string;
  enable_search: number;
  updated_at: string;
}

export type TaskStatus = 'open' | 'in_progress' | 'done';

export interface ProjectTask {
  id: string;
  user_id: string;
  project_id: string | null;
  conversation_id: string | null;
  title: string;
  status: TaskStatus;
  owner_label: string | null;
  due_date: string | null;
  sort_order: number;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SessionHandoffSummary {
  title: string;
  generatedAt: string;
  generatedAtSa: string;
  completed: ProjectTask[];
  outstanding: ProjectTask[];
  nextSteps: string[];
  responsiblePeople: Array<{ owner: string; openCount: number; doneCount: number }>;
  markdownSummary: string;
}

export interface TrackerCommandResult {
  executed: boolean;
  action: 'added' | 'completed' | 'listed' | 'handoff' | null;
  summary: string;
  affectedTasks: ProjectTask[];
  tasksSnapshot: ProjectTask[];
  handoff?: SessionHandoffSummary;
}

export type ExportFormat = 'csv' | 'pdf' | 'json' | 'docx' | 'markdown' | 'txt';

export interface RoutingSimulationResult {
  winningCandidate: {
    providerId: string;
    modelId: string;
    score: number;
    reason: string;
    estimatedCostUsd: number;
  };
  classification: {
    taskType: string;
    complexity: string;
    sensitivity: string;
    requiresTools: boolean;
    requiresStructuredOutput: boolean;
  };
  candidatesEvaluated: Array<{
    providerId: string;
    modelId: string;
    score: number;
    reason: string;
    disqualified?: boolean;
    disqualificationReason?: string;
  }>;
}


