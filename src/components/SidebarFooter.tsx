import { LogOut, Sparkles } from 'lucide-react';
import type { SafeUser } from '../types';
import type { WorkspaceSection } from './Sidebar';

export interface SidebarFooterProps {
  user: SafeUser;
  onSelectSection: (section: WorkspaceSection) => void;
  onCloseMobile: () => void;
  onLogout: () => Promise<void>;
}

function getPlanLabel(tier: SafeUser['plan_tier']): string {
  switch (tier) {
    case 'free':
      return 'Free';
    case 'starter':
      return 'Starter';
    case 'plus':
      return 'Plus';
    case 'pro':
      return 'Pro';
    default:
      return 'Free';
  }
}

export function SidebarFooter({
  user,
  onSelectSection,
  onCloseMobile,
  onLogout,
}: SidebarFooterProps) {
  const credits = user.credits;
  const remaining = credits?.totalRemaining ?? 0;
  const allocated = Math.max(1, credits?.monthlyAllocated ?? 100);
  const remainingPercent = Math.max(0, Math.min(100, Math.round((remaining / allocated) * 100)));
  const planLabel = getPlanLabel(user.plan_tier);

  const initials = user.full_name
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const barColor =
    credits?.warningLevel === 'exhausted_100'
      ? 'bg-red-500'
      : credits?.warningLevel === 'warning_90'
      ? 'bg-amber-500'
      : 'bg-[#1F6FFF]';

  return (
    <div className="border-t border-[var(--zapp-border)] p-4 pb-[max(1rem,env(safe-area-inset-bottom))] space-y-3 bg-[var(--zapp-bg-surface)]">
      {/* Plan & Credits Row (No truncation) */}
      <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <p className="text-[13px] font-medium text-[var(--zapp-text-primary)] tabular-nums">
            <span>{planLabel}</span>
            <span aria-hidden="true" className="mx-1.5 text-[var(--zapp-text-muted)]">·</span>
            <span>{remaining.toLocaleString()} credits</span>
          </p>
          <button
            type="button"
            onClick={() => {
              onSelectSection('billing');
              onCloseMobile();
            }}
            className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-lg bg-[#1F6FFF] hover:bg-[#145ce0] px-2.5 py-1 text-[12px] font-semibold text-white active:scale-95 transition-all"
          >
            <Sparkles className="h-3 w-3" />
            <span>{user.plan_tier === 'pro' ? 'Manage' : 'Upgrade'}</span>
          </button>
        </div>

        {/* Credits Progress Bar */}
        <div
          role="progressbar"
          aria-label="Remaining credits"
          aria-valuenow={remainingPercent}
          aria-valuemin={0}
          aria-valuemax={100}
          className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800"
        >
          <div
            className={`h-full rounded-full transition-all duration-200 ${barColor}`}
            style={{ width: `${remainingPercent}%` }}
          />
        </div>
      </div>

      {/* User Row + Logout */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => {
            onSelectSection('settings');
            onCloseMobile();
          }}
          className="flex min-h-[44px] flex-1 items-center gap-2.5 min-w-0 rounded-xl px-1.5 text-left hover:bg-[var(--zapp-bg-elevated)] transition-colors"
        >
          <div className="h-9 w-9 rounded-xl bg-[#1F6FFF] text-white flex items-center justify-center text-xs font-semibold shrink-0">
            {initials || 'ZA'}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-[14px] font-medium text-[var(--zapp-text-primary)] truncate">
              {user.full_name}
            </p>
            <p className="text-[12px] text-[var(--zapp-text-secondary)] truncate">
              Account settings
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => void onLogout()}
          title="Sign out"
          aria-label="Sign out"
          className="h-11 w-11 inline-flex items-center justify-center rounded-xl text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)] hover:text-[var(--zapp-text-primary)] active:scale-95 transition-all shrink-0"
        >
          <LogOut className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
