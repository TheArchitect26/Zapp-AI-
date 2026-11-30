export type UserRole = 'user' | 'admin';
export type PlanTier = 'free' | 'starter' | 'plus' | 'pro';
export type LanguageCode = 'en' | 'zu' | 'xh' | 'af' | 'st' | 'tn';
export type PresetId = 'zapp-fast' | 'zapp-reason' | 'zapp-research' | 'zapp-vision';
export type SubscriptionStatus = 'active' | 'past_due' | 'cancelled' | 'expired';
export type WarningLevel = 'none' | 'notice_75' | 'warning_90' | 'exhausted_100';

export interface CreditSummary {
  planId: PlanTier;
  planName: string;
  subscriptionStatus: SubscriptionStatus;
  cancelAtPeriodEnd: boolean;
  monthlyAllocated: number;
  monthlyRemaining: number;
  monthlyUsed: number;
  topupRemaining: number;
  topupExpiresAt: string | null;
  totalRemaining: number;
  usagePercent: number;
  warningLevel: WarningLevel;
  resetAt: string;
  graceUntil: string | null;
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
  credits?: CreditSummary;
}

export interface SubscriptionPlanInfo {
  id: PlanTier;
  name: string;
  tagline: string;
  monthly_price_zar: number;
  monthly_credits: number;
  features: string[];
  allowed_presets: PresetId[];
  allow_vision: boolean;
  allow_heavy_docs: boolean;
  allow_complex_reasoning: boolean;
  is_recommended: boolean;
}

export interface TopupPackageInfo {
  id: string;
  name: string;
  description: string;
  price_zar: number;
  credits: number;
  expiry_days: number;
}

export interface UserLedgerEntry {
  id: string;
  transaction_type: string;
  bucket: string;
  amount: number;
  balance_before: number;
  balance_after: number;
  reason: string;
  status: string;
  created_at: string;
}

export interface UserPaymentRecord {
  id: string;
  kind: 'subscription' | 'renewal' | 'topup';
  target_id: string;
  gateway: string;
  gateway_reference: string | null;
  amount_zar: number;
  status: 'pending' | 'paid' | 'failed' | 'refunded' | 'cancelled';
  failure_reason: string | null;
  created_at: string;
}

export interface BillingOverviewResponse {
  summary: CreditSummary;
  plans: SubscriptionPlanInfo[];
  topups: TopupPackageInfo[];
  ledger: UserLedgerEntry[];
  payments: UserPaymentRecord[];
  gateway: {
    activeProvider: string;
    configured: boolean;
  };
}

export interface ModelPresetInfo {
  preset_id: PresetId;
  display_name: string;
  description: string;
  available: boolean;
  enable_search: boolean;
}

export interface ProjectItem {
  id: string;
  name: string;
  description: string;
  instructions: string;
  category: string;
  conversation_count?: number;
  document_count?: number;
  created_at: string;
  updated_at: string;
}

export interface ConversationItem {
  id: string;
  project_id: string | null;
  title: string;
  preset: PresetId;
  tool_id: string | null;
  is_pinned: number;
  is_archived: number;
  created_at: string;
  updated_at: string;
}

export interface Citation {
  title: string;
  url: string;
}

export interface AttachmentMeta {
  id: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  summary?: string;
  previewUrl?: string;
}

export interface ChatMessage {
  id: string;
  conversation_id: string;
  role: 'user' | 'assistant';
  content: string;
  citations?: Citation[];
  attachments?: AttachmentMeta[];
  feedback?: number;
  latency_ms?: number;
  created_at: string;
}

export interface DocumentItem {
  id: string;
  project_id: string | null;
  conversation_id: string | null;
  filename: string;
  mime_type: string;
  size_bytes: number;
  summary: string;
  created_at: string;
}

export interface MemoryItem {
  id: string;
  category: string;
  content: string;
  mention_count?: number;
  confidence?: number;
  last_seen_at?: string | null;
  updated_at?: string | null;
  created_at: string;
}

export interface UserPersonaProfile {
  user_id: string;
  interaction_count: number;
  preferred_tone: 'balanced' | 'formal' | 'casual' | 'direct';
  preferred_detail: 'concise' | 'balanced' | 'detailed';
  preferred_format: 'structured' | 'bullet_points' | 'step_by_step' | 'code_first' | 'prose';
  expertise_level: 'general' | 'intermediate' | 'technical' | 'executive';
  avg_user_msg_chars: number;
  primary_topics: Array<{ topic: string; score: number }>;
  persona_notes: string;
  maturity_stage: 'initial' | 'adapting' | 'personalized';
  updated_at: string;
}

export interface ToolDefinition {
  id: string;
  name: string;
  category: string;
  description: string;
  recommendedPreset: PresetId;
  starterPrompt: string;
  suggestedInputs: string[];
}
