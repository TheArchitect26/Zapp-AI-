import {
  Archive,
  BookMarked,
  Briefcase,
  Check,
  ChevronDown,
  ChevronRight,
  Cpu,
  CreditCard,
  FolderKanban,
  MessageSquare,
  MessageSquarePlus,
  MoreHorizontal,
  Network,
  PanelLeftClose,
  Pencil,
  Pin,
  Search,
  Settings,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  SquarePen,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { ConversationItem, SafeUser } from '../types';
import { PWAInstallButton } from './PWAInstallButton';
import { SidebarFooter } from './SidebarFooter';
import { ZappLogo } from './ZappLogo';

export type WorkspaceSection =
  | 'chat'
  | 'collective'
  | 'workspaces'
  | 'autonomy'
  | 'projects'
  | 'tools'
  | 'billing'
  | 'settings'
  | 'admin'
  | 'owner_command';

interface SidebarProps {
  user: SafeUser;
  activeSection: WorkspaceSection;
  onSelectSection: (section: WorkspaceSection) => void;
  conversations: ConversationItem[];
  activeConversationId: string | null;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  showArchived: boolean;
  onToggleArchived: () => void;
  onNewChat: () => void;
  onSelectConversation: (conv: ConversationItem) => void;
  onRenameConversation: (id: string, newTitle: string) => Promise<void>;
  onTogglePin: (conv: ConversationItem) => Promise<void>;
  onToggleArchive: (conv: ConversationItem) => Promise<void>;
  onDeleteConversation: (id: string) => Promise<void>;
  onOpenSavedKnowledge?: () => void;
  savedKnowledgeCount?: number;
  onOpenModelSelector?: () => void;
  onLogout: () => Promise<void>;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  desktopCollapsed: boolean;
  onToggleDesktopCollapse: () => void;
}

type DateGroup = 'Pinned' | 'Today' | 'Yesterday' | 'Previous 7 Days' | 'Older';

function groupConversations(convs: ConversationItem[]): Array<{ label: DateGroup; items: ConversationItem[] }> {
  const groups: Record<DateGroup, ConversationItem[]> = {
    Pinned: [],
    Today: [],
    Yesterday: [],
    'Previous 7 Days': [],
    Older: [],
  };

  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86_400_000;
  const startOf7Days = startOfToday - 7 * 86_400_000;

  for (const c of convs) {
    if (c.is_pinned) {
      groups.Pinned.push(c);
      continue;
    }
    const ts = new Date(c.updated_at || c.created_at).getTime();
    if (!Number.isFinite(ts) || ts >= startOfToday) {
      groups.Today.push(c);
    } else if (ts >= startOfYesterday) {
      groups.Yesterday.push(c);
    } else if (ts >= startOf7Days) {
      groups['Previous 7 Days'].push(c);
    } else {
      groups.Older.push(c);
    }
  }

  return (['Pinned', 'Today', 'Yesterday', 'Previous 7 Days', 'Older'] as DateGroup[])
    .filter((label) => groups[label].length > 0)
    .map((label) => ({ label, items: groups[label] }));
}

export function Sidebar({
  user,
  activeSection,
  onSelectSection,
  conversations,
  activeConversationId,
  searchQuery,
  onSearchChange,
  showArchived,
  onToggleArchived,
  onNewChat,
  onSelectConversation,
  onRenameConversation,
  onTogglePin,
  onToggleArchive,
  onDeleteConversation,
  onOpenSavedKnowledge,
  savedKnowledgeCount = 0,
  onOpenModelSelector,
  onLogout,
  mobileOpen,
  onCloseMobile,
  desktopCollapsed,
  onToggleDesktopCollapse,
}: SidebarProps) {
  const [menuOpenId, setMenuOpenId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [adminExpanded, setAdminExpanded] = useState(false);

  useEffect(() => {
    if (!mobileOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseMobile();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [mobileOpen, onCloseMobile]);

  useEffect(() => {
    if (!menuOpenId) return;
    const closeMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-conv-menu-root]')) return;
      setMenuOpenId(null);
    };
    document.addEventListener('mousedown', closeMenu);
    return () => document.removeEventListener('mousedown', closeMenu);
  }, [menuOpenId]);

  const groupedConversations = useMemo(() => groupConversations(conversations), [conversations]);

  const startRename = (conv: ConversationItem) => {
    setEditingId(conv.id);
    setEditingTitle(conv.title);
    setMenuOpenId(null);
  };

  const commitRename = async (id: string) => {
    const trimmed = editingTitle.trim();
    if (trimmed) {
      await onRenameConversation(id, trimmed);
    }
    setEditingId(null);
  };

  const coreNavItems: Array<{ id: WorkspaceSection; label: string; icon: typeof MessageSquare }> = [
    { id: 'projects', label: 'Projects', icon: FolderKanban },
    { id: 'tools', label: 'AI Tools', icon: Sparkles },
    { id: 'billing', label: 'Plans & Usage', icon: CreditCard },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  const adminNavItems: Array<{ id: WorkspaceSection; label: string; icon: typeof MessageSquare }> =
    user.role === 'admin'
      ? [
          { id: 'owner_command', label: 'MCY Command', icon: ShieldCheck },
          { id: 'admin', label: 'Admin Console', icon: Shield },
          { id: 'workspaces', label: 'Workspaces', icon: Briefcase },
          { id: 'collective', label: 'Collective AI', icon: Network },
          { id: 'autonomy', label: 'Core Engine', icon: Cpu },
        ]
      : [];

  const isAdminSectionActive = adminNavItems.some((item) => item.id === activeSection);

  const sidebarContent = (
    <aside className="flex h-full w-[276px] flex-col border-r border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] text-[var(--zapp-text-primary)] pt-[env(safe-area-inset-top)]">
      {/* Top Bar: Brand + New Chat Icon + Close/Collapse */}
      <div className="flex items-center justify-between gap-1 px-3 py-2.5 border-b border-[var(--zapp-border)]">
        <button
          type="button"
          onClick={() => {
            onNewChat();
            onCloseMobile();
          }}
          className="text-left focus-visible:outline-none min-h-[40px] flex items-center px-1 rounded-lg hover:bg-[var(--zapp-bg-elevated)]/60 transition-colors"
        >
          <ZappLogo size={24} />
        </button>

        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => {
              onNewChat();
              onCloseMobile();
            }}
            aria-label="New conversation"
            title="New conversation"
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)] hover:text-[var(--zapp-text-primary)] transition-colors"
          >
            <SquarePen className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close navigation menu"
            className="lg:hidden inline-flex h-10 w-10 items-center justify-center rounded-xl text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)] transition-colors"
          >
            <X className="h-5 w-5" />
          </button>

          <button
            type="button"
            onClick={onToggleDesktopCollapse}
            aria-label="Collapse sidebar"
            title="Collapse sidebar"
            className="hidden lg:inline-flex h-10 w-10 items-center justify-center rounded-xl text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)] hover:text-[var(--zapp-text-primary)] transition-colors"
          >
            <PanelLeftClose className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Primary Action + Search */}
      <div className="px-3 pt-3 pb-2 space-y-2">
        <button
          type="button"
          onClick={() => {
            onNewChat();
            onCloseMobile();
          }}
          className="w-full min-h-[42px] inline-flex items-center gap-2.5 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)]/80 hover:border-[#1F6FFF]/60 hover:bg-[var(--zapp-bg-elevated)] px-3.5 py-2 text-[14px] font-medium text-[var(--zapp-text-primary)] active:scale-[0.99] transition-all"
        >
          <SquarePen className="h-4 w-4 text-[#1F6FFF]" />
          <span>New conversation</span>
        </button>

        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--zapp-text-muted)]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search conversations..."
            aria-label="Search conversations"
            className="w-full min-h-[38px] rounded-xl border border-[var(--zapp-border)] bg-transparent pl-8.5 pr-7 py-1.5 text-[13px] text-[var(--zapp-text-primary)] placeholder:text-[var(--zapp-text-muted)] focus:border-[#1F6FFF] focus:bg-[var(--zapp-bg-elevated)]/50 focus:outline-none transition-colors"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-[var(--zapp-text-muted)] hover:text-[var(--zapp-text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Chat History Grouped by Recency */}
      <div className="flex-1 overflow-y-auto px-2.5 py-1">
        <div className="flex items-center justify-between px-2 py-1 text-[11px] font-medium uppercase tracking-wider text-[var(--zapp-text-muted)]">
          <span>{showArchived ? 'Archived' : 'Recent'}</span>
          <button
            type="button"
            onClick={onToggleArchived}
            className="px-1.5 py-0.5 rounded-md text-[11px] normal-case tracking-normal text-[var(--zapp-text-secondary)] hover:text-[var(--zapp-text-primary)] hover:bg-[var(--zapp-bg-elevated)] transition-colors"
          >
            {showArchived ? 'View active' : 'Archived'}
          </button>
        </div>

        {conversations.length === 0 ? (
          <div className="mt-2 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)]/50 p-4 text-center space-y-2">
            <MessageSquarePlus className="mx-auto h-5 w-5 text-[var(--zapp-text-muted)]" />
            <p className="text-[13px] font-medium text-[var(--zapp-text-primary)]">
              {searchQuery
                ? 'No matching chats'
                : showArchived
                ? 'No archived chats'
                : 'No conversations yet'}
            </p>
            <p className="text-[12px] text-[var(--zapp-text-secondary)] leading-snug">
              {searchQuery
                ? 'Try a different keyword.'
                : showArchived
                ? 'Archived threads appear here.'
                : 'Start a conversation or choose a prompt starter.'}
            </p>
          </div>
        ) : (
          <div className="space-y-3 mt-1">
            {groupedConversations.map((group) => (
              <div key={group.label}>
                <p className="px-2 pb-1 text-[11px] font-medium text-[var(--zapp-text-muted)]">
                  {group.label}
                </p>
                <ul className="space-y-0.5">
                  {group.items.map((conv) => {
                    const isActive = activeSection === 'chat' && activeConversationId === conv.id;
                    const isEditing = editingId === conv.id;
                    return (
                      <li key={conv.id} className="group relative" data-conv-menu-root="true">
                        {isEditing ? (
                          <div className="flex items-center gap-1 px-1 py-0.5">
                            <input
                              type="text"
                              autoFocus
                              value={editingTitle}
                              onChange={(e) => setEditingTitle(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') void commitRename(conv.id);
                                if (e.key === 'Escape') setEditingId(null);
                              }}
                              className="flex-1 min-w-0 min-h-[36px] rounded-lg border border-[#1F6FFF] bg-[var(--zapp-bg-canvas)] px-2.5 py-1 text-[13px] text-[var(--zapp-text-primary)] focus:outline-none"
                            />
                            <button
                              type="button"
                              onClick={() => void commitRename(conv.id)}
                              aria-label="Save conversation title"
                              className="inline-flex h-9 w-9 items-center justify-center text-emerald-500 hover:bg-[var(--zapp-bg-elevated)] rounded-lg"
                            >
                              <Check className="h-4 w-4" />
                            </button>
                          </div>
                        ) : (
                          <div
                            className={`flex items-center gap-1 rounded-lg px-2 py-0.5 text-[13px] transition-colors ${
                              isActive
                                ? 'bg-[var(--zapp-bg-elevated)] text-[var(--zapp-text-primary)] font-medium'
                                : 'text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)]/60 hover:text-[var(--zapp-text-primary)]'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                onSelectConversation(conv);
                                onCloseMobile();
                              }}
                              className="flex-1 min-h-[36px] min-w-0 flex items-center gap-2 text-left"
                            >
                              {conv.is_pinned ? (
                                <Pin className="h-3.5 w-3.5 shrink-0 text-[#1F6FFF]" />
                              ) : (
                                <MessageSquare className="h-3.5 w-3.5 shrink-0 opacity-60" />
                              )}
                              <span className="truncate">{conv.title}</span>
                            </button>

                            <button
                              type="button"
                              aria-label="Conversation options"
                              onClick={(e) => {
                                e.stopPropagation();
                                setMenuOpenId(menuOpenId === conv.id ? null : conv.id);
                              }}
                              className="shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--zapp-text-muted)] opacity-100 lg:opacity-0 lg:group-hover:opacity-100 hover:bg-zinc-200/60 dark:hover:bg-zinc-700/60 hover:text-[var(--zapp-text-primary)] transition-opacity"
                            >
                              <MoreHorizontal className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )}

                        {menuOpenId === conv.id && (
                          <div className="absolute right-2 top-9 z-30 w-44 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-sheet)] py-1 shadow-xl text-[13px]">
                            <button
                              type="button"
                              onClick={() => startRename(conv)}
                              className="w-full min-h-[38px] flex items-center gap-2.5 px-3 py-1.5 text-left text-[var(--zapp-text-primary)] hover:bg-[var(--zapp-bg-elevated)]"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              <span>Rename</span>
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                setMenuOpenId(null);
                                await onTogglePin(conv);
                              }}
                              className="w-full min-h-[38px] flex items-center gap-2.5 px-3 py-1.5 text-left text-[var(--zapp-text-primary)] hover:bg-[var(--zapp-bg-elevated)]"
                            >
                              <Pin className="h-3.5 w-3.5" />
                              <span>{conv.is_pinned ? 'Unpin' : 'Pin'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                setMenuOpenId(null);
                                await onToggleArchive(conv);
                              }}
                              className="w-full min-h-[38px] flex items-center gap-2.5 px-3 py-1.5 text-left text-[var(--zapp-text-primary)] hover:bg-[var(--zapp-bg-elevated)]"
                            >
                              <Archive className="h-3.5 w-3.5" />
                              <span>{conv.is_archived ? 'Restore' : 'Archive'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                setMenuOpenId(null);
                                await onDeleteConversation(conv.id);
                              }}
                              className="w-full min-h-[38px] flex items-center gap-2.5 px-3 py-1.5 text-left text-red-500 hover:bg-red-500/10"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              <span>Delete</span>
                            </button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Workspace & Quick Tools Navigation */}
      <div className="border-t border-[var(--zapp-border)] px-2.5 py-2 space-y-0.5">
        {onOpenSavedKnowledge && (
          <button
            type="button"
            onClick={() => {
              onOpenSavedKnowledge();
              onCloseMobile();
            }}
            className="w-full min-h-[38px] flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[13px] font-medium text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)]/70 hover:text-[var(--zapp-text-primary)] transition-colors"
          >
            <span className="flex items-center gap-2.5">
              <BookMarked className="h-4 w-4" />
              <span>Saved Knowledge</span>
            </span>
            {savedKnowledgeCount > 0 && (
              <span className="text-[11px] font-mono tabular-nums text-[var(--zapp-text-muted)]">
                {savedKnowledgeCount}
              </span>
            )}
          </button>
        )}

        {onOpenModelSelector && (
          <button
            type="button"
            onClick={() => {
              onOpenModelSelector();
              onCloseMobile();
            }}
            className="w-full min-h-[38px] flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] font-medium text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)]/70 hover:text-[var(--zapp-text-primary)] transition-colors"
          >
            <SlidersHorizontal className="h-4 w-4" />
            <span>AI Models</span>
          </button>
        )}

        {coreNavItems.map((item) => {
          const Icon = item.icon;
          const active = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelectSection(item.id);
                onCloseMobile();
              }}
              className={`w-full min-h-[38px] flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] font-medium transition-colors ${
                active
                  ? 'bg-[var(--zapp-bg-elevated)] text-[var(--zapp-text-primary)]'
                  : 'text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)]/70 hover:text-[var(--zapp-text-primary)]'
              }`}
            >
              <Icon className={`h-4 w-4 ${active ? 'text-[#1F6FFF]' : ''}`} />
              <span>{item.label}</span>
            </button>
          );
        })}

        {adminNavItems.length > 0 && (
          <div className="pt-1">
            <button
              type="button"
              onClick={() => setAdminExpanded((v) => !v)}
              className={`w-full min-h-[38px] flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[13px] font-medium transition-colors ${
                isAdminSectionActive
                  ? 'text-[var(--zapp-text-primary)]'
                  : 'text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)]/70 hover:text-[var(--zapp-text-primary)]'
              }`}
            >
              <span className="flex items-center gap-2.5">
                <ShieldCheck className="h-4 w-4 text-[#1F6FFF]" />
                <span>MCY Control</span>
              </span>
              {adminExpanded || isAdminSectionActive ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
            </button>

            {(adminExpanded || isAdminSectionActive) && (
              <div className="mt-0.5 pl-3 space-y-0.5">
                {adminNavItems.map((item) => {
                  const Icon = item.icon;
                  const active = activeSection === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        onSelectSection(item.id);
                        onCloseMobile();
                      }}
                      className={`w-full min-h-[36px] flex items-center gap-2.5 rounded-lg px-2.5 py-1 text-[13px] font-medium transition-colors ${
                        active
                          ? 'bg-[var(--zapp-bg-elevated)] text-[var(--zapp-text-primary)]'
                          : 'text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)]/70 hover:text-[var(--zapp-text-primary)]'
                      }`}
                    >
                      <Icon className={`h-3.5 w-3.5 ${active ? 'text-[#1F6FFF]' : ''}`} />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        <div className="pt-1">
          <PWAInstallButton compact />
        </div>
      </div>

      {/* Account & Plan Footer */}
      <SidebarFooter
        user={user}
        onSelectSection={onSelectSection}
        onCloseMobile={onCloseMobile}
        onLogout={onLogout}
      />
    </aside>
  );

  return (
    <>
      {!desktopCollapsed && <div className="hidden lg:block h-full shrink-0">{sidebarContent}</div>}
      {mobileOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Navigation drawer"
          className="fixed inset-0 z-50 flex lg:hidden"
        >
          <div
            onClick={onCloseMobile}
            className="fixed inset-0 bg-black/60 backdrop-blur-[1px] transition-opacity"
            aria-hidden="true"
          />
          <div className="relative z-10 h-full max-w-[85vw] shadow-2xl">{sidebarContent}</div>
        </div>
      )}
    </>
  );
}
