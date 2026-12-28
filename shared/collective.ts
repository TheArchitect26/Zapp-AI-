export type ZciMode = 'full_collective' | 'balanced' | 'fast' | 'deep_research';

export type ZciTaskType =
  | 'coding'
  | 'research'
  | 'mathematics'
  | 'business'
  | 'creative'
  | 'general';

export type ZciSynthesisStrategy =
  | 'selected_best'
  | 'combined_synthesis'
  | 'multi_perspective'
  | 'disagreement_explained'
  | 'single_provider_fallback';

export type ZciDisagreementLevel = 'low' | 'medium' | 'high';

export interface ZciUnavailableProvider {
  providerId: string;
  displayName: string;
  reason: 'not_configured' | 'disabled_by_admin' | 'circuit_open' | 'timeout' | 'rate_limited' | 'error' | 'budget_limit' | 'cancelled' | 'mode_excluded';
  detail: string;
}

export interface ZciRound1Answer {
  providerId: string;
  displayName: string;
  model: string;
  anonymousLabel: string;
  answer: string;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
  costUsd: number;
  generatedAt: string;
}

export interface ZciStructuredCritique {
  reviewerProviderId: string;
  reviewerDisplayName: string;
  targetLabel: string;
  targetProviderId: string;
  factualMistakes: string[];
  incorrectAssumptions: string[];
  weakArguments: string[];
  missingInformation: string[];
  contradictions: string[];
  unsupportedClaims: string[];
  betterApproaches: string[];
  potentialRisks: string[];
  strongArguments: string[];
  areasNeedingResearch: string[];
  rawSummary: string;
  latencyMs: number;
  costUsd: number;
}

export interface ZciRevisedAnswer {
  providerId: string;
  displayName: string;
  model: string;
  anonymousLabel: string;
  revisedAnswer: string;
  changeSummary: string;
  concessions: string[];
  defenses: string[];
  latencyMs: number;
  costUsd: number;
}

export interface ZciJudgeDimensionScores {
  factualAccuracy: number;
  evidenceQuality: number;
  logicalConsistency: number;
  relevance: number;
  completeness: number;
  clarity: number;
  practicalUsefulness: number;
  uncertaintyHandling: number;
}

export interface ZciJudgeRanking {
  rank: number;
  providerId: string;
  displayName: string;
  anonymousLabel: string;
  overallScore: number;
  dimensions: ZciJudgeDimensionScores;
  rationale: string;
  hallucinationRisk: 'low' | 'medium' | 'high';
}

export interface ZciJudgeResult {
  judgeProviderId: string;
  judgeModel: string;
  isIndependentJudge: boolean;
  presentationOrder: string[];
  rankings: ZciJudgeRanking[];
  contradictions: string[];
  verifiedFindings: string[];
  unresolvedDisagreements: string[];
  summary: string;
  fallbackUsed: boolean;
  latencyMs: number;
  costUsd: number;
}

export interface ZciSessionResult {
  id: string;
  userId: string;
  conversationId: string | null;
  question: string;
  taskType: ZciTaskType;
  mode: ZciMode;
  status: 'running' | 'completed' | 'partial' | 'failed' | 'cancelled';
  roundsCompleted: number;
  maxRounds: number;
  participatingProviders: Array<{ providerId: string; displayName: string; model: string }>;
  unavailableProviders: ZciUnavailableProvider[];
  round1Answers: ZciRound1Answer[];
  round2Critiques: ZciStructuredCritique[];
  round3Revisions: ZciRevisedAnswer[];
  judgeResult: ZciJudgeResult;
  synthesisStrategy: ZciSynthesisStrategy;
  finalAnswer: string;
  confidenceScore: number;
  disagreementLevel: ZciDisagreementLevel;
  contradictions: string[];
  verifiedFindings: string[];
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalCostUsd: number;
  totalLatencyMs: number;
  budgetUsd: number;
  createdAt: string;
}

export interface ZciProviderPerformanceRow {
  providerId: string;
  taskType: ZciTaskType;
  totalRuns: number;
  successfulRuns: number;
  failedRuns: number;
  avgJudgeScore: number;
  avgLatencyMs: number;
  avgCostUsd: number;
  winRate: number;
  hallucinationFlags: number;
  userThumbsUp: number;
  userThumbsDown: number;
  learnedWeight: number;
  updatedAt: string;
}

export interface ZciStreamEvent {
  stage:
    | 'session_started'
    | 'round1_started'
    | 'round1_provider_done'
    | 'round1_complete'
    | 'round2_started'
    | 'round2_complete'
    | 'round3_started'
    | 'round3_complete'
    | 'round4_judging'
    | 'round4_complete'
    | 'round5_synthesizing'
    | 'done'
    | 'error';
  message: string;
  providerId?: string;
  round?: number;
  session?: ZciSessionResult;
  error?: string;
}
