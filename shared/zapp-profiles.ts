import type { PresetId } from '../server/types.ts';

export type PublicZappProfileId = 'instant' | 'advanced' | 'research' | 'developer';
export type ZappProfileId = PublicZappProfileId | 'owner';

export interface ZappOperatingProfile {
  id: ZappProfileId;
  publicVisible: boolean;
  displayName: string;
  shortLabel: string;
  description: string;
  detailLine: string;
  /** Underlying preset used for billing/plan gating and existing DB compatibility */
  backingPresetId: PresetId;
  /** Hard resource limits enforced by the single Central Zapp Algorithm */
  maxBudgetUsd: number;
  maxProviders: number;
  maxRounds: number;
  targetLatencyMs: number;
  webResearch: 'off' | 'auto' | 'required';
  allowMultiModel: boolean;
  codeToolsEnabled: boolean;
  verificationLevel: 'standard' | 'cross_model' | 'source_grounded' | 'technical_strict';
  /** Minimum plan tiers allowed (checked server-side; admins always allowed) */
  requiresPaidPlan: boolean;
}

export const ZAPP_PROFILES: Record<ZappProfileId, ZappOperatingProfile> = {
  instant: {
    id: 'instant',
    publicVisible: true,
    displayName: 'Zapp Instant',
    shortLabel: 'Instant',
    description: 'Fast, helpful answers for everyday chat, greetings, and quick explanations.',
    detailLine: 'Fast · Everyday assistance',
    backingPresetId: 'zapp-fast',
    maxBudgetUsd: 0.05,
    maxProviders: 1,
    maxRounds: 1,
    targetLatencyMs: 6_000,
    webResearch: 'off',
    allowMultiModel: false,
    codeToolsEnabled: false,
    verificationLevel: 'standard',
    requiresPaidPlan: false,
  },
  advanced: {
    id: 'advanced',
    publicVisible: true,
    displayName: 'Zapp Advanced',
    shortLabel: 'Advanced',
    description: 'Deeper reasoning, planning, and careful cross-checking for complex questions.',
    detailLine: 'Deep reasoning · Cross-checked',
    backingPresetId: 'zapp-reason',
    maxBudgetUsd: 0.65,
    maxProviders: 4,
    maxRounds: 3,
    targetLatencyMs: 45_000,
    webResearch: 'auto',
    allowMultiModel: true,
    codeToolsEnabled: false,
    verificationLevel: 'cross_model',
    requiresPaidPlan: true,
  },
  research: {
    id: 'research',
    publicVisible: true,
    displayName: 'Zapp Research',
    shortLabel: 'Research',
    description: 'Live web research and fact-checking backed by verifiable sources.',
    detailLine: 'Live search · Verified sources',
    backingPresetId: 'zapp-research',
    maxBudgetUsd: 0.55,
    maxProviders: 3,
    maxRounds: 2,
    targetLatencyMs: 35_000,
    webResearch: 'required',
    allowMultiModel: true,
    codeToolsEnabled: false,
    verificationLevel: 'source_grounded',
    requiresPaidPlan: true,
  },
  developer: {
    id: 'developer',
    publicVisible: true,
    displayName: 'Zapp Developer',
    shortLabel: 'Developer',
    description: 'Focused help for programming, debugging, architecture, math, and data analysis.',
    detailLine: 'Coding & math · Structured checks',
    backingPresetId: 'zapp-reason',
    maxBudgetUsd: 0.6,
    maxProviders: 3,
    maxRounds: 3,
    targetLatencyMs: 40_000,
    webResearch: 'auto',
    allowMultiModel: true,
    codeToolsEnabled: true,
    verificationLevel: 'technical_strict',
    requiresPaidPlan: true,
  },
  owner: {
    id: 'owner',
    publicVisible: false,
    displayName: 'MCY Algorithm',
    shortLabel: 'MCY',
    description: "Musa's private Jarvis intelligence system — Multi-AI Collective Intelligence & Continuous Evolution.",
    detailLine: 'Owner only · Single Central Brain',
    backingPresetId: 'zapp-reason',
    maxBudgetUsd: 0.85,
    maxProviders: 6,
    maxRounds: 4,
    targetLatencyMs: 60_000,
    webResearch: 'auto',
    allowMultiModel: true,
    codeToolsEnabled: true,
    verificationLevel: 'technical_strict',
    requiresPaidPlan: false,
  },
};

export const PUBLIC_ZAPP_PROFILE_IDS: PublicZappProfileId[] = [
  'instant',
  'advanced',
  'research',
  'developer',
];

export const PUBLIC_ZAPP_PROFILES: ZappOperatingProfile[] = PUBLIC_ZAPP_PROFILE_IDS.map(
  (id) => ZAPP_PROFILES[id]
);

export function resolvePublicProfileId(raw: unknown): PublicZappProfileId {
  const value = String(raw || '').trim().toLowerCase();
  if (value === 'instant' || value === 'zapp-instant' || value === 'zapp-fast') return 'instant';
  if (value === 'advanced' || value === 'zapp-advanced' || value === 'zapp-reason') return 'advanced';
  if (value === 'research' || value === 'zapp-research') return 'research';
  if (value === 'developer' || value === 'zapp-developer' || value === 'code' || value === 'dev') return 'developer';
  return 'instant';
}

export function mapPresetToPublicProfile(presetId: PresetId): PublicZappProfileId {
  if (presetId === 'zapp-reason') return 'advanced';
  if (presetId === 'zapp-research') return 'research';
  return 'instant';
}

export function getPublicProfileInfo(id: PublicZappProfileId) {
  const p = ZAPP_PROFILES[id];
  return {
    id: p.id as PublicZappProfileId,
    displayName: p.displayName,
    shortLabel: p.shortLabel,
    description: p.description,
    detailLine: p.detailLine,
    backingPresetId: p.backingPresetId,
    webResearch: p.webResearch,
    requiresPaidPlan: p.requiresPaidPlan,
  };
}
