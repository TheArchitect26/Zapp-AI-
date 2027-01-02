import { LogOut, Settings } from 'lucide-react';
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
    <div className="border-t border-[var(--zapp-border)] px-3 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] space-y-2 bg-[var(--zapp-bg-surface)]">
      {/* Compact Credits & Plan Bar */}
      <button
        type="button"
        onClick={() => {
          onSelectSection('billing');
          onCloseMobile();
        }}
        className="w-full rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)]/70 hover:border-[var(--zapp-border-strong)] px-3 py-2 text-left transition-colors"
      >
        <div className="flex items-center justify-between gap-2 text-[12px]">
          <span className="font-medium text-[var(--zapp-text-primary)] tabular-nums">
            {planLabel}
            <span aria-hidden="true" className="mx-1.5 text-[var(--zapp-text-muted)]">·</span>
            <span className="text-[var(--zapp-text-secondary)]">{remaining.toLocaleString()} credits</span>
          </span>
          <span className="font-semibold text-[#1F6FFF]">
            {user.plan_tier === 'pro' ? 'Manage' : 'Upgrade'}
          </span>
        </div>
        <div
          role="progressbar"
          aria-label="Remaining credits"
          aria-valuenow={remainingPercent}
          aria-valuemin={0}
          aria-valuemax={100}
          className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800"
        >
          <div
            className={`h-full rounded-full transition-all duration-200 ${barColor}`}
            style={{ width: `${remainingPercent}%` }}
          />
        </div>
      </button>

      {/* Account Row + Settings + Logout */}
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => {
            onSelectSection('settings');
            onCloseMobile();
          }}
          className="flex min-h-[44px] flex-1 items-center gap-2.5 min-w-0 rounded-xl px-2 text-left hover:bg-[var(--zapp-bg-elevated)] transition-colors"
        >
          <div className="h-8 w-8 rounded-full bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 flex items-center justify-center text-[11px] font-semibold shrink-0">
            {initials || 'ZA'}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-medium text-[var(--zapp-text-primary)] truncate">
              {user.full_name}
            </p>
            <p className="text-[11px] text-[var(--zapp-text-muted)] truncate">
              {user.role === 'admin' ? 'Owner / Admin' : user.email}
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            onSelectSection('settings');
            onCloseMobile();
          }}
          title="Settings"
          aria-label="Settings"
          className="h-10 w-10 inline-flex items-center justify-center rounded-xl text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)] hover:text-[var(--zapp-text-primary)] transition-colors shrink-0"
        >
          <Settings className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={() => void onLogout()}
          title="Sign out"
          aria-label="Sign out"
          className="h-10 w-10 inline-flex items-center justify-center rounded-xl text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)] hover:text-[var(--zapp-text-primary)] transition-colors shrink-0"
        >
          <LogOut className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
