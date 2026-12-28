import { Brain, Check, Code2, Eye, Globe, Lock, X, Zap } from 'lucide-react';
import { useEffect, useRef, useState, type TouchEvent } from 'react';
import type { ModelPresetInfo, PresetId } from '../types';

export type PublicProfileChoice = 'instant' | 'advanced' | 'research' | 'developer';

export interface ModelSheetProps {
  open: boolean;
  onClose: () => void;
  presets: ModelPresetInfo[];
  selectedPreset: PresetId;
  selectedProfile?: PublicProfileChoice;
  onSelectPreset: (preset: PresetId) => void;
  onSelectProfile?: (profile: PublicProfileChoice, backingPreset: PresetId) => void;
  onOpenBilling: () => void;
}

const PUBLIC_PROFILE_OPTIONS: Array<{
  id: PublicProfileChoice;
  backingPresetId: PresetId;
  displayName: string;
  shortLabel: string;
  oneLine: string;
  detailLine: string;
  icon: typeof Zap;
}> = [
  {
    id: 'instant',
    backingPresetId: 'zapp-fast',
    displayName: 'Zapp Instant',
    shortLabel: 'Zapp Instant',
    oneLine: 'Fast, helpful answers for everyday chat, greetings, and quick explanations.',
    detailLine: 'Fast · Everyday assistance',
    icon: Zap,
  },
  {
    id: 'advanced',
    backingPresetId: 'zapp-reason',
    displayName: 'Zapp Advanced',
    shortLabel: 'Zapp Advanced',
    oneLine: 'Deeper reasoning, planning, and cross-checked answers for complex questions.',
    detailLine: 'Deep reasoning · Cross-checked',
    icon: Brain,
  },
  {
    id: 'research',
    backingPresetId: 'zapp-research',
    displayName: 'Zapp Research',
    shortLabel: 'Zapp Research',
    oneLine: 'Current information and fact-checking backed by verifiable web sources.',
    detailLine: 'Live search · Verified sources',
    icon: Globe,
  },
  {
    id: 'developer',
    backingPresetId: 'zapp-reason',
    displayName: 'Zapp Developer',
    shortLabel: 'Zapp Developer',
    oneLine: 'Coding, debugging, system architecture, mathematics, and data analysis.',
    detailLine: 'Coding & math · Technical checks',
    icon: Code2,
  },
];

const MODEL_META: Record<
  PresetId,
  {
    shortLabel: string;
    icon: typeof Zap;
  }
> = {
  'zapp-fast': { shortLabel: 'Zapp Instant', icon: Zap },
  'zapp-reason': { shortLabel: 'Zapp Advanced', icon: Brain },
  'zapp-research': { shortLabel: 'Zapp Research', icon: Globe },
  'zapp-vision': { shortLabel: 'Zapp Instant', icon: Eye },
};

export function getShortModelLabel(presetId: PresetId, profile?: PublicProfileChoice): string {
  if (profile === 'developer') return 'Zapp Developer';
  if (profile === 'advanced') return 'Zapp Advanced';
  if (profile === 'research') return 'Zapp Research';
  if (profile === 'instant') return 'Zapp Instant';
  return MODEL_META[presetId]?.shortLabel || 'Zapp Instant';
}

export function getModelIcon(presetId: PresetId, profile?: PublicProfileChoice) {
  if (profile === 'developer') return Code2;
  if (profile === 'advanced') return Brain;
  if (profile === 'research') return Globe;
  if (profile === 'instant') return Zap;
  return MODEL_META[presetId]?.icon || Zap;
}

export function ModelSheet({
  open,
  onClose,
  presets,
  selectedPreset,
  selectedProfile,
  onSelectPreset,
  onSelectProfile,
  onOpenBilling,
}: ModelSheetProps) {
  const [dragY, setDragY] = useState(0);
  const touchStartYRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open) {
      setDragY(0);
      return;
    }
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleEsc);
    return () => document.removeEventListener('keydown', handleEsc);
  }, [open, onClose]);

  if (!open) return null;

  const activeProfile: PublicProfileChoice =
    selectedProfile ||
    (selectedPreset === 'zapp-reason'
      ? 'advanced'
      : selectedPreset === 'zapp-research'
      ? 'research'
      : 'instant');

  const handleTouchStart = (e: TouchEvent) => {
    touchStartYRef.current = e.touches[0]?.clientY ?? null;
  };

  const handleTouchMove = (e: TouchEvent) => {
    if (touchStartYRef.current === null) return;
    const currentY = e.touches[0]?.clientY ?? touchStartYRef.current;
    const delta = currentY - touchStartYRef.current;
    if (delta > 0) setDragY(delta);
  };

  const handleTouchEnd = () => {
    if (dragY > 90) {
      setDragY(0);
      touchStartYRef.current = null;
      onClose();
    } else {
      setDragY(0);
      touchStartYRef.current = null;
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Choose Zapp model"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center"
    >
      <div
        onClick={onClose}
        aria-hidden="true"
        className="fixed inset-0 bg-black/65 backdrop-blur-xs transition-opacity duration-200"
      />

      <div
        style={{
          transform: dragY > 0 ? `translateY(${dragY}px)` : undefined,
          transition: dragY > 0 ? 'none' : 'transform 180ms cubic-bezier(0.16, 1, 0.3, 1)',
        }}
        className="relative z-10 flex w-full sm:max-w-lg max-h-[85dvh] flex-col rounded-t-[24px] sm:rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-sheet)] text-[var(--zapp-text-primary)] shadow-2xl overflow-hidden"
      >
        <div
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          className="shrink-0 border-b border-[var(--zapp-border)] px-4 pt-2 pb-3.5"
        >
          <div className="flex justify-center pb-2" aria-hidden="true">
            <div className="h-1.5 w-10 rounded-full bg-zinc-300 dark:bg-zinc-700" />
          </div>

          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-lg font-semibold text-[var(--zapp-text-primary)]">
                Choose Zapp
              </h2>
              <p className="text-[13px] text-[var(--zapp-text-secondary)]">
                Same intelligence, tailored to what you are working on.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close model picker"
              className="inline-flex h-11 w-11 items-center justify-center rounded-xl text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)] active:scale-95 transition-all"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-2.5">
          {PUBLIC_PROFILE_OPTIONS.map((option) => {
            const backingInfo = presets.find((p) => p.preset_id === option.backingPresetId);
            const Icon = option.icon;
            const isSelected = activeProfile === option.id;
            const isLocked = backingInfo ? backingInfo.plan_allowed === false : false;
            const isUnavailable = backingInfo ? !backingInfo.available : false;

            return (
              <div
                key={option.id}
                className={`rounded-2xl border p-4 transition-all duration-150 ${
                  isSelected
                    ? 'border-[#1F6FFF] bg-[#1F6FFF]/10 ring-1 ring-[#1F6FFF]/30'
                    : 'border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] hover:border-[var(--zapp-border-strong)]'
                } ${isUnavailable ? 'opacity-55' : ''}`}
              >
                <button
                  type="button"
                  disabled={isUnavailable}
                  onClick={() => {
                    if (isLocked) {
                      onClose();
                      onOpenBilling();
                      return;
                    }
                    if (onSelectProfile) {
                      onSelectProfile(option.id, option.backingPresetId);
                    } else {
                      onSelectPreset(option.backingPresetId);
                    }
                    onClose();
                  }}
                  className="flex w-full items-start gap-3.5 text-left active:scale-[0.99] transition-transform disabled:cursor-not-allowed"
                >
                  <span
                    className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${
                      isSelected
                        ? 'bg-[#1F6FFF] text-white'
                        : 'bg-[#1F6FFF]/14 text-[#1F6FFF]'
                    }`}
                  >
                    <Icon className="h-5 w-5" />
                  </span>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-[15px] font-semibold text-[var(--zapp-text-primary)]">
                          {option.displayName}
                        </span>
                        {isLocked && (
                          <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-2 py-0.5 text-[12px] font-medium text-amber-400">
                            <Lock className="h-3 w-3" />
                            Plus / Pro
                          </span>
                        )}
                        {isUnavailable && (
                          <span className="text-[12px] text-[var(--zapp-text-muted)]">
                            Unavailable
                          </span>
                        )}
                      </div>

                      {isSelected && (
                        <span
                          aria-label="Selected model"
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#1F6FFF] text-white"
                        >
                          <Check className="h-4 w-4 stroke-[2.5]" />
                        </span>
                      )}
                    </div>

                    <p className="mt-1 text-[14px] text-[var(--zapp-text-secondary)] leading-snug">
                      {option.oneLine}
                    </p>

                    <div className="mt-2 text-[13px] text-[var(--zapp-text-muted)]">
                      {option.detailLine}
                    </div>
                  </div>
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
