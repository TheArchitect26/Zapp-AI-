import {
  CheckSquare,
  ChevronDown,
  Menu,
  Moon,
  MoreHorizontal,
  PanelLeftOpen,
  Sun,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { AgentWorkspace, PresetId, ProjectItem, ToolDefinition } from '../types';
import { getModelIcon, getShortModelLabel, type PublicProfileChoice } from './ModelSheet';
import { getWorkspaceIcon } from './WorkspaceSheet';

export interface HeaderProps {
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  mobileMenuOpen?: boolean;
  onOpenMobileMenu: () => void;
  desktopSidebarCollapsed: boolean;
  onExpandDesktopSidebar: () => void;
  activeWorkspace: AgentWorkspace | undefined;
  selectedPreset: PresetId;
  selectedProfile?: PublicProfileChoice;
  selectedProfileLabel?: string;
  showWorkspaceSelector?: boolean;
  onOpenWorkspaceSheet: () => void;
  onOpenModelSheet: () => void;
  trackerOpen: boolean;
  openTaskCount: number;
  onToggleTracker: () => void;
  activeProject: ProjectItem | null;
  activeTool: ToolDefinition | null;
  disabled?: boolean;
}

export function Header({
  theme,
  onToggleTheme,
  mobileMenuOpen = false,
  onOpenMobileMenu,
  desktopSidebarCollapsed,
  onExpandDesktopSidebar,
  activeWorkspace,
  selectedPreset,
  selectedProfile,
  selectedProfileLabel,
  showWorkspaceSelector = false,
  onOpenWorkspaceSheet,
  onOpenModelSheet,
  trackerOpen,
  openTaskCount,
  onToggleTracker,
  activeProject,
  activeTool,
  disabled = false,
}: HeaderProps) {
  const [overflowOpen, setOverflowOpen] = useState(false);
  const overflowRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!overflowOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (overflowRef.current && !overflowRef.current.contains(e.target as Node)) {
        setOverflowOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOverflowOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [overflowOpen]);

  const WsIcon = getWorkspaceIcon(activeWorkspace?.id || '');
  const ModelIcon = getModelIcon(selectedPreset, selectedProfile);
  const shortModelLabel = selectedProfileLabel || getShortModelLabel(selectedPreset, selectedProfile);
  const workspaceName = activeWorkspace?.name || 'General Intelligence';

  return (
    <header className="shrink-0 border-b border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)]/90 backdrop-blur-md pt-[env(safe-area-inset-top)]">
      <div className="flex min-h-[56px] items-center justify-between gap-2 px-4 sm:px-5 py-1.5">
        {/* Slot 1: [menu] */}
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            aria-label="Open navigation menu"
            aria-expanded={mobileMenuOpen}
            className="lg:hidden inline-flex h-11 w-11 items-center justify-center rounded-xl text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)] hover:text-[var(--zapp-text-primary)] active:scale-95 transition-all"
          >
            <Menu className="h-5 w-5" />
          </button>

          {desktopSidebarCollapsed && (
            <button
              type="button"
              onClick={onExpandDesktopSidebar}
              aria-label="Expand sidebar"
              title="Expand sidebar"
              className="hidden lg:inline-flex h-11 w-11 items-center justify-center rounded-xl text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)] hover:text-[var(--zapp-text-primary)] active:scale-95 transition-all"
            >
              <PanelLeftOpen className="h-5 w-5" />
            </button>
          )}
        </div>

        {/* Slot 2 & 3: clean Zapp model pill (workspace pill visible strictly to admins) */}
        <div className="flex flex-1 min-w-0 items-center gap-2">
          {showWorkspaceSelector && (
            <button
              type="button"
              disabled={disabled}
              onClick={onOpenWorkspaceSheet}
              aria-label={`Workspace: ${workspaceName}. Change workspace`}
              className="inline-flex min-h-[44px] min-w-0 flex-1 sm:flex-initial items-center gap-2 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-3 py-2 text-[14px] font-medium text-[var(--zapp-text-primary)] hover:border-[var(--zapp-border-strong)] active:scale-[0.98] transition-all disabled:opacity-60"
            >
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[#1F6FFF]/15 text-[#1F6FFF]">
                <WsIcon className="h-3.5 w-3.5" />
              </span>
              <span className="truncate max-w-[14ch] sm:max-w-[24ch] text-left">
                {workspaceName}
              </span>
              <ChevronDown className="h-4 w-4 shrink-0 text-[var(--zapp-text-muted)] ml-auto" />
            </button>
          )}

          <button
            type="button"
            disabled={disabled}
            onClick={onOpenModelSheet}
            aria-label={`Zapp model: ${shortModelLabel}. Change model`}
            className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-3 py-2 text-[14px] font-medium text-[var(--zapp-text-primary)] hover:border-[var(--zapp-border-strong)] active:scale-[0.98] transition-all disabled:opacity-60"
          >
            <ModelIcon className="h-4 w-4 shrink-0 text-[#1F6FFF]" />
            <span className="whitespace-nowrap">{shortModelLabel}</span>
            <ChevronDown className="h-4 w-4 shrink-0 text-[var(--zapp-text-muted)]" />
          </button>

          {(activeProject || activeTool) && (
            <div className="hidden xl:flex items-center gap-1.5 text-[13px] text-[var(--zapp-text-secondary)] truncate">
              <span aria-hidden="true">/</span>
              <span className="truncate font-medium text-[var(--zapp-text-primary)]">
                {activeProject ? activeProject.name : activeTool?.name}
              </span>
            </div>
          )}
        </div>

        {/* Slot 4: [overflow ⋯] */}
        <div className="relative shrink-0" ref={overflowRef}>
          <button
            type="button"
            onClick={() => setOverflowOpen((v) => !v)}
            aria-label="More header options"
            aria-haspopup="menu"
            aria-expanded={overflowOpen}
            className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] text-[var(--zapp-text-secondary)] hover:text-[var(--zapp-text-primary)] hover:border-[var(--zapp-border-strong)] active:scale-95 transition-all relative"
          >
            <MoreHorizontal className="h-5 w-5" />
            {openTaskCount > 0 && (
              <span className="sr-only">{openTaskCount} open tasks</span>
            )}
          </button>

          {overflowOpen && (
            <div
              role="menu"
              aria-label="Workspace actions"
              className="absolute right-0 top-full mt-2 z-50 w-56 rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-sheet)] p-1.5 shadow-2xl"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOverflowOpen(false);
                  onToggleTracker();
                }}
                className="flex w-full min-h-[44px] items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[14px] font-medium text-[var(--zapp-text-primary)] hover:bg-[var(--zapp-bg-elevated)] transition-colors"
              >
                <span className="flex items-center gap-2.5">
                  <CheckSquare className="h-4 w-4 text-[#1F6FFF]" />
                  <span>{trackerOpen ? 'Hide tasks' : 'Project tasks'}</span>
                </span>
                {openTaskCount > 0 && (
                  <span className="font-mono tabular-nums text-[13px] text-[var(--zapp-text-secondary)]">
                    {openTaskCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOverflowOpen(false);
                  onToggleTheme();
                }}
                className="flex w-full min-h-[44px] items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[14px] font-medium text-[var(--zapp-text-primary)] hover:bg-[var(--zapp-bg-elevated)] transition-colors"
              >
                <span className="flex items-center gap-2.5">
                  {theme === 'dark' ? (
                    <Sun className="h-4 w-4 text-amber-400" />
                  ) : (
                    <Moon className="h-4 w-4 text-[#1F6FFF]" />
                  )}
                  <span>{theme === 'dark' ? 'Switch to light' : 'Switch to dark'}</span>
                </span>
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
