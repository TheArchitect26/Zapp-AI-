import {
  Check,
  CheckSquare,
  ChevronDown,
  Menu,
  Moon,
  MoreHorizontal,
  PanelLeftOpen,
  Pencil,
  SquarePen,
  Sun,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { AgentWorkspace, ConversationItem, PresetId, ProjectItem, ProviderId, ToolDefinition } from '../types';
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
  selectedProviderOverride?: ProviderId | null;
  selectedProviderLabel?: string | null;
  showWorkspaceSelector?: boolean;
  onOpenWorkspaceSheet: () => void;
  onOpenModelSheet: () => void;
  trackerOpen: boolean;
  openTaskCount: number;
  onToggleTracker: () => void;
  activeConversation: ConversationItem | null;
  onRenameActiveConversation?: (newTitle: string) => Promise<void>;
  onStartNewChat?: () => void;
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
  selectedProviderOverride,
  selectedProviderLabel,
  showWorkspaceSelector = false,
  onOpenWorkspaceSheet,
  onOpenModelSheet,
  trackerOpen,
  openTaskCount,
  onToggleTracker,
  activeConversation,
  onRenameActiveConversation,
  onStartNewChat,
  activeProject,
  activeTool,
  disabled = false,
}: HeaderProps) {
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const overflowRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setRenaming(false);
    setRenameDraft(activeConversation?.title || '');
  }, [activeConversation?.id, activeConversation?.title]);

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
  const baseModelLabel = selectedProfileLabel || getShortModelLabel(selectedPreset, selectedProfile);
  const shortModelLabel =
    selectedProviderOverride && selectedProviderLabel
      ? `${baseModelLabel} · ${selectedProviderLabel}`
      : baseModelLabel;
  const workspaceName = activeWorkspace?.name || 'General Intelligence';

  const commitHeaderRename = async () => {
    const trimmed = renameDraft.trim();
    if (!trimmed || !onRenameActiveConversation) {
      setRenaming(false);
      return;
    }
    await onRenameActiveConversation(trimmed);
    setRenaming(false);
  };

  return (
    <header className="shrink-0 border-b border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)]/90 backdrop-blur-md pt-[env(safe-area-inset-top)]">
      <div className="flex min-h-[54px] items-center justify-between gap-2 px-3 sm:px-5 py-1.5">
        {/* Left: Drawer / Expand + Model selector */}
        <div className="flex flex-1 min-w-0 items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            aria-label="Open navigation menu"
            aria-expanded={mobileMenuOpen}
            className="lg:hidden inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)] hover:text-[var(--zapp-text-primary)] active:scale-95 transition-all"
          >
            <Menu className="h-5 w-5" />
          </button>

          {desktopSidebarCollapsed && (
            <button
              type="button"
              onClick={onExpandDesktopSidebar}
              aria-label="Expand sidebar"
              title="Expand sidebar"
              className="hidden lg:inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)] hover:text-[var(--zapp-text-primary)] active:scale-95 transition-all"
            >
              <PanelLeftOpen className="h-5 w-5" />
            </button>
          )}

          {showWorkspaceSelector && (
            <button
              type="button"
              disabled={disabled}
              onClick={onOpenWorkspaceSheet}
              aria-label={`Workspace: ${workspaceName}. Change workspace`}
              className="hidden sm:inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-2.5 py-1.5 text-[13px] font-medium text-[var(--zapp-text-primary)] hover:border-[var(--zapp-border-strong)] transition-all disabled:opacity-60"
            >
              <WsIcon className="h-3.5 w-3.5 shrink-0 text-[#1F6FFF]" />
              <span className="truncate max-w-[18ch]">{workspaceName}</span>
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--zapp-text-muted)]" />
            </button>
          )}

          <button
            type="button"
            disabled={disabled}
            onClick={onOpenModelSheet}
            aria-label={`Zapp model: ${shortModelLabel}. Change model`}
            className="inline-flex min-h-[40px] max-w-full items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-[14px] font-semibold text-[var(--zapp-text-primary)] hover:bg-[var(--zapp-bg-elevated)] active:scale-[0.98] transition-all disabled:opacity-60"
          >
            <ModelIcon className="h-4 w-4 shrink-0 text-[#1F6FFF]" />
            <span className="truncate max-w-[20ch] sm:max-w-none">{shortModelLabel}</span>
            <ChevronDown className="h-4 w-4 shrink-0 text-[var(--zapp-text-muted)]" />
          </button>

          {/* Active conversation rename or project/tool breadcrumb */}
          {activeConversation && onRenameActiveConversation ? (
            renaming ? (
              <div className="hidden md:flex items-center gap-1 min-w-0">
                <input
                  type="text"
                  autoFocus
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void commitHeaderRename();
                    if (e.key === 'Escape') setRenaming(false);
                  }}
                  aria-label="Conversation title"
                  className="h-8 w-52 rounded-lg border border-[#1F6FFF] bg-[var(--zapp-bg-surface)] px-2.5 text-[13px] text-[var(--zapp-text-primary)] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => void commitHeaderRename()}
                  aria-label="Save title"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-emerald-500 hover:bg-[var(--zapp-bg-elevated)]"
                >
                  <Check className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setRenaming(false)}
                  aria-label="Cancel rename"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--zapp-text-muted)] hover:bg-[var(--zapp-bg-elevated)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setRenameDraft(activeConversation.title);
                  setRenaming(true);
                }}
                title="Rename conversation"
                className="hidden md:inline-flex items-center gap-1.5 min-w-0 max-w-[26ch] rounded-lg px-2 py-1 text-[13px] text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)] hover:text-[var(--zapp-text-primary)] transition-colors"
              >
                <span aria-hidden="true" className="text-[var(--zapp-text-muted)]">/</span>
                <span className="truncate">{activeConversation.title}</span>
              </button>
            )
          ) : (activeProject || activeTool) ? (
            <div className="hidden md:flex items-center gap-1.5 text-[13px] text-[var(--zapp-text-secondary)] truncate">
              <span aria-hidden="true" className="text-[var(--zapp-text-muted)]">/</span>
              <span className="truncate font-medium text-[var(--zapp-text-primary)]">
                {activeProject ? activeProject.name : activeTool?.name}
              </span>
            </div>
          ) : null}
        </div>

        {/* Right: Quick New Chat (mobile) + Overflow */}
        <div className="flex items-center gap-1 shrink-0" ref={overflowRef}>
          {onStartNewChat && activeConversation && (
            <button
              type="button"
              onClick={onStartNewChat}
              aria-label="New conversation"
              title="New conversation"
              className="lg:hidden inline-flex h-10 w-10 items-center justify-center rounded-xl text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)] hover:text-[var(--zapp-text-primary)] transition-colors"
            >
              <SquarePen className="h-4.5 w-4.5" />
            </button>
          )}

          <div className="relative">
            <button
              type="button"
              onClick={() => setOverflowOpen((v) => !v)}
              aria-label="More header options"
              aria-haspopup="menu"
              aria-expanded={overflowOpen}
              className="inline-flex h-10 w-10 items-center justify-center rounded-xl text-[var(--zapp-text-secondary)] hover:text-[var(--zapp-text-primary)] hover:bg-[var(--zapp-bg-elevated)] active:scale-95 transition-all"
            >
              <MoreHorizontal className="h-5 w-5" />
              {openTaskCount > 0 && <span className="sr-only">{openTaskCount} open tasks</span>}
            </button>

            {overflowOpen && (
              <div
                role="menu"
                aria-label="Workspace actions"
                className="absolute right-0 top-full mt-2 z-50 w-56 rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-sheet)] p-1.5 shadow-2xl"
              >
                {activeConversation && onRenameActiveConversation && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOverflowOpen(false);
                      setRenameDraft(activeConversation.title);
                      setRenaming(true);
                    }}
                    className="flex w-full min-h-[42px] items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] font-medium text-[var(--zapp-text-primary)] hover:bg-[var(--zapp-bg-elevated)] transition-colors"
                  >
                    <Pencil className="h-4 w-4 text-[var(--zapp-text-secondary)]" />
                    <span>Rename conversation</span>
                  </button>
                )}

                {showWorkspaceSelector && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOverflowOpen(false);
                      onOpenWorkspaceSheet();
                    }}
                    className="sm:hidden flex w-full min-h-[42px] items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] font-medium text-[var(--zapp-text-primary)] hover:bg-[var(--zapp-bg-elevated)] transition-colors"
                  >
                    <WsIcon className="h-4 w-4 text-[#1F6FFF]" />
                    <span className="truncate">Workspace: {workspaceName}</span>
                  </button>
                )}

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOverflowOpen(false);
                    onToggleTracker();
                  }}
                  className="flex w-full min-h-[42px] items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[13px] font-medium text-[var(--zapp-text-primary)] hover:bg-[var(--zapp-bg-elevated)] transition-colors"
                >
                  <span className="flex items-center gap-2.5">
                    <CheckSquare className="h-4 w-4 text-[#1F6FFF]" />
                    <span>{trackerOpen ? 'Hide tasks' : 'Project tasks'}</span>
                  </span>
                  {openTaskCount > 0 && (
                    <span className="font-mono tabular-nums text-[12px] text-[var(--zapp-text-secondary)]">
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
                  className="flex w-full min-h-[42px] items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[13px] font-medium text-[var(--zapp-text-primary)] hover:bg-[var(--zapp-bg-elevated)] transition-colors"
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
      </div>

      {/* Mobile inline rename bar when active */}
      {renaming && activeConversation && onRenameActiveConversation && (
        <div className="md:hidden flex items-center gap-1.5 border-t border-[var(--zapp-border)] px-3 py-2 bg-[var(--zapp-bg-surface)]">
          <input
            type="text"
            autoFocus
            value={renameDraft}
            onChange={(e) => setRenameDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void commitHeaderRename();
              if (e.key === 'Escape') setRenaming(false);
            }}
            aria-label="Conversation title"
            className="flex-1 min-h-[38px] rounded-lg border border-[#1F6FFF] bg-[var(--zapp-bg-canvas)] px-3 text-[13px] text-[var(--zapp-text-primary)] focus:outline-none"
          />
          <button
            type="button"
            onClick={() => void commitHeaderRename()}
            className="inline-flex h-9 px-3 items-center justify-center rounded-lg bg-[#1F6FFF] text-xs font-semibold text-white"
          >
            Save
          </button>
          <button
            type="button"
            onClick={() => setRenaming(false)}
            aria-label="Cancel rename"
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-[var(--zapp-text-muted)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
    </header>
  );
}
