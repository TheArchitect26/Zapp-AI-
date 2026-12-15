import { Scale, X } from 'lucide-react';
import type { ComplianceReminder } from '../types';

interface ComplianceBannerProps {
  reminders: ComplianceReminder[];
  onDismiss?: () => void;
}

export function ComplianceBanner({ reminders, onDismiss }: ComplianceBannerProps) {
  if (!reminders || reminders.length === 0) return null;

  const disclaimer = reminders[0]?.disclaimer || 'Not legal advice, verify with qualified professional.';

  return (
    <aside
      aria-label="South African compliance reminders"
      className="rounded-lg border border-amber-300/80 dark:border-amber-800/60 bg-amber-50/75 dark:bg-amber-950/20 px-3.5 py-3 text-xs text-zinc-800 dark:text-zinc-200"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2 font-semibold text-amber-900 dark:text-amber-200">
          <Scale className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
          <span>South African Compliance Reminder</span>
        </div>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss compliance reminder"
            className="inline-flex h-6 w-6 items-center justify-center rounded text-zinc-500 hover:bg-amber-200/50 dark:hover:bg-amber-900/40 hover:text-zinc-900 dark:hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 shrink-0"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <ul className="mt-2 space-y-2">
        {reminders.map((item) => (
          <li key={item.id} className="leading-relaxed">
            <div className="font-medium text-zinc-900 dark:text-zinc-100">
              <span>{item.title}</span>
              <span aria-hidden="true" className="mx-1.5 text-zinc-400">·</span>
              <span className="font-normal text-zinc-600 dark:text-zinc-400">{item.statute}</span>
            </div>
            <p className="mt-0.5 text-zinc-700 dark:text-zinc-300">{item.actionSummary}</p>
            <p className="mt-0.5 text-[11px] text-zinc-600 dark:text-zinc-400">
              Official body: <span className="font-medium text-zinc-800 dark:text-zinc-200">{item.institutionName}</span>
            </p>
          </li>
        ))}
      </ul>

      <p className="mt-2.5 pt-2 border-t border-amber-200/80 dark:border-amber-900/40 text-[11px] text-zinc-600 dark:text-zinc-400">
        {disclaimer}
      </p>
    </aside>
  );
}
