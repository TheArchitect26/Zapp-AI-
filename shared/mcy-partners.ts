import type { McyDiscoverySource, McyTaskTier } from './mcy';

export type McyPartnerId = 'gemini' | 'openrouter';
export type McyProviderRole = 'primary_partner' | 'additional_provider';

export interface McyPartnerStatusEntry {
  providerId: string;
  displayName: string;
  role: McyProviderRole;
  roleLabel: string;
  capabilities: string[];
  configured: boolean;
  enabled: boolean;
  healthy: boolean;
  source: McyDiscoverySource;
  selectedModels: Record<McyTaskTier, string | null>;
  latencyMs: number | null;
  errorRate: number;
  requestCount: number;
  totalEstimatedCostUsd: number;
  error: string | null;
}

export interface McyPartnerEcosystemStatus {
  generatedAt: string;
  centralAlgorithmId: string;
  algorithmName: string;
  creator: string;
  primaryPartners: McyPartnerStatusEntry[];
  additionalProviders: McyPartnerStatusEntry[];
  cerebralRole: 'additional_provider';
  cerebralIsExclusiveArchitect: false;
  cohereRole: 'additional_provider';
  totalConfigured: number;
  totalProviders: number;
  improvementLifecycle: string[];
  collectiveRounds: string[];
}

export interface PartnerInvestigationResult {
  partner: McyPartnerId;
  modelUsed: string;
  isLiveApi: boolean;
  independentFindings: string;
  challengeToPeer: string;
  error: string | null;
}

export interface PartnerCollaborationResult {
  id: string;
  centralAlgorithmId: string;
  topic: string;
  taskTier: McyTaskTier;
  filesInspected: string[];
  gemini: PartnerInvestigationResult;
  openrouter: PartnerInvestigationResult;
  synthesizedRecommendations: string[];
  disagreementsNoted: string[];
  honestyNotice: string | null;
  requiresHumanApproval: true;
  latencyMs: number;
  createdAt: string;
}

export interface PartnerJointAuditResult {
  auditedAt: string;
  centralAlgorithmId: string;
  collaboration: PartnerCollaborationResult;
  totalAuthorizedFiles: number;
  defectFindingsCount: number;
  highOrCriticalDefects: number;
  algorithmAuditScore: number;
  healthOk: boolean;
}

export interface PartnerProposalReviewResult {
  proposalId: string;
  proposalTitle: string;
  centralAlgorithmId: string;
  reviewedAt: string;
  gemini: PartnerInvestigationResult;
  openrouter: PartnerInvestigationResult;
  consensusRisks: string[];
  recommendedAction: 'ready_for_musa_review' | 'needs_revision' | 'insufficient_live_review';
  approvedByPartner: false;
  requiresMusaApproval: true;
  honestyNotice: string | null;
}
