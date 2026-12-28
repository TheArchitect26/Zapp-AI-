import {
  Archive,
  Briefcase,
  Check,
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
  Plus,
  Search,
  Settings,
  Shield,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ConversationItem, SafeUser } from '../types';
import { PWAInstallButton } from './PWAInstallButton';
import { SidebarFooter } from './SidebarFooter';
import { ZappLogo } from './ZappLogo';

export type WorkspaceSection = 'chat' | 'collective' | 'workspaces' | 'autonomy' | 'projects' | 'tools' | 'billing' | 'settings' | 'admin' | 'owner_command';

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
  onLogout: () => Promise<void>;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  desktopCollapsed: boolean;
  onToggleDesktopCollapse: () => void;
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
  onLogout,
  mobileOpen,
  onCloseMobile,
  desktopCollapsed,
  onToggleDesktopCollapse,
}: SidebarProps) {
  const [menuOpenId, setMenuOpenId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');

  useEffect(() => {
    if (!mobileOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseMobile();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [mobileOpen, onCloseMobile]);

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

  const navItems: Array<{ id: WorkspaceSection; label: string; icon: typeof MessageSquare }> = [
    { id: 'projects', label: 'Projects', icon: FolderKanban },
    { id: 'tools', label: 'AI Tools', icon: Sparkles },
    { id: 'billing', label: 'Plans & Usage', icon: CreditCard },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  // Show internal agent, orchestration, Core Engine, MCY Command Centre, and Admin strictly for authenticated admins
  if (user.role === 'admin') {
    navItems.unshift(
      { id: 'collective', label: 'Collective AI', icon: Network },
      { id: 'workspaces', label: 'Workspaces', icon: Briefcase },
      { id: 'autonomy', label: 'Core Engine', icon: Cpu }
    );
    navItems.push({ id: 'owner_command', label: 'MCY Command', icon: ShieldCheck });
    navItems.push({ id: 'admin', label: 'Admin', icon: Shield });
  }

  const sidebarContent = (
    <aside className="flex h-full w-[288px] flex-col border-r border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] text-[var(--zapp-text-primary)] pt-[env(safe-area-inset-top)]">
      {/* Top Brand + Close/Collapse */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--zapp-border)]">
        <button
          type="button"
          onClick={() => {
            onSelectSection('chat');
            onCloseMobile();
          }}
          className="text-left focus-visible:outline-none min-h-[44px] flex items-center"
        >
          <ZappLogo size={26} />
        </button>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation menu"
          className="lg:hidden inline-flex h-11 w-11 items-center justify-center rounded-xl text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)] active:scale-95 transition-all"
        >
          <X className="h-5 w-5" />
        </button>
        <button
          type="button"
          onClick={onToggleDesktopCollapse}
          aria-label="Collapse sidebar"
          title="Collapse sidebar"
          className="hidden lg:inline-flex h-10 w-10 items-center justify-center rounded-xl text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)] transition-colors"
        >
          <PanelLeftClose className="h-4 w-4" />
        </button>
      </div>

      <div className="p-4 space-y-2.5">
        <button
          type="button"
          onClick={() => {
            onNewChat();
            onCloseMobile();
          }}
          className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#1F6FFF] hover:bg-[#145ce0] px-4 py-2.5 text-[15px] font-medium text-white active:scale-[0.98] transition-all"
        >
          <Plus className="h-4 w-4" />
          <span>New chat</span>
        </button>

        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[var(--zapp-text-muted)]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search conversations..."
            aria-label="Search conversations"
            className="w-full min-h-[44px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] pl-9 pr-3 py-2 text-[14px] text-[var(--zapp-text-primary)] placeholder:text-[var(--zapp-text-muted)] focus:border-[#1F6FFF] focus:outline-none"
          />
        </div>
      </div>

      {/* Chat History List */}
      <div className="flex-1 overflow-y-auto px-3 py-1">
        <div className="flex items-center justify-between px-1 py-1.5 text-[13px] font-medium text-[var(--zapp-text-secondary)]">
          <span>{showArchived ? 'Archived chats' : 'Chat history'}</span>
          <button
            type="button"
            onClick={onToggleArchived}
            className="min-h-[32px] px-2 rounded-lg text-[13px] text-[var(--zapp-text-secondary)] hover:text-[var(--zapp-text-primary)] hover:bg-[var(--zapp-bg-elevated)] transition-colors"
          >
            {showArchived ? 'Active' : 'Archived'}
          </button>
        </div>

        {conversations.length === 0 ? (
          <div className="mt-3 rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] p-4 text-center space-y-3">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-[#1F6FFF]/15 text-[#1F6FFF]">
              <MessageSquarePlus className="h-5 w-5" />
            </div>
            <div>
              <p className="text-[14px] font-semibold text-[var(--zapp-text-primary)]">
                {searchQuery
                  ? 'No matching chats'
                  : showArchived
                  ? 'No archived chats'
                  : 'No chats yet'}
              </p>
              <p className="mt-1 text-[13px] text-[var(--zapp-text-secondary)] leading-snug">
                {searchQuery
                  ? 'Try a different keyword.'
                  : showArchived
                  ? 'Archived threads will appear here.'
                  : 'Ask anything or pick a workspace to begin.'}
              </p>
            </div>
            {!searchQuery && !showArchived && (
              <button
                type="button"
                onClick={() => {
                  onNewChat();
                  onCloseMobile();
                }}
                className="inline-flex w-full min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[#1F6FFF] hover:bg-[#145ce0] px-3 py-2 text-[14px] font-medium text-white active:scale-[0.98] transition-all"
              >
                <Plus className="h-4 w-4" />
                <span>Start your first chat</span>
              </button>
            )}
          </div>
        ) : (
          <ul className="space-y-1">
            {conversations.map((conv) => {
              const isActive = activeSection === 'chat' && activeConversationId === conv.id;
              const isEditing = editingId === conv.id;
              return (
                <li key={conv.id} className="group relative">
                  {isEditing ? (
                    <div className="flex items-center gap-1 px-2 py-1">
                      <input
                        type="text"
                        autoFocus
                        value={editingTitle}
                        onChange={(e) => setEditingTitle(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void commitRename(conv.id);
                          if (e.key === 'Escape') setEditingId(null);
                        }}
                        className="flex-1 min-w-0 min-h-[40px] rounded-lg border border-[#1F6FFF] bg-[var(--zapp-bg-canvas)] px-2.5 py-1 text-[14px] text-[var(--zapp-text-primary)] focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => void commitRename(conv.id)}
                        aria-label="Save conversation title"
                        className="inline-flex h-10 w-10 items-center justify-center text-emerald-500 hover:bg-[var(--zapp-bg-elevated)] rounded-lg"
                      >
                        <Check className="h-4 w-4" />
                      </button>
                    </div>
                  ) : (
                    <div
                      className={`flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-[14px] transition-colors ${
                        isActive
                          ? 'bg-[var(--zapp-bg-elevated)] text-[var(--zapp-text-primary)] font-medium'
                          : 'text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)]/70 hover:text-[var(--zapp-text-primary)]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onSelectConversation(conv);
                          onCloseMobile();
                        }}
                        className="flex-1 min-h-[40px] min-w-0 flex items-center gap-2.5 text-left"
                      >
                        {conv.is_pinned ? (
                          <Pin className="h-4 w-4 shrink-0 text-[#1F6FFF]" />
                        ) : (
                          <MessageSquare className="h-4 w-4 shrink-0 opacity-70" />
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
                        className="shrink-0 inline-flex h-9 w-9 items-center justify-center rounded-lg text-[var(--zapp-text-muted)] opacity-100 lg:opacity-0 lg:group-hover:opacity-100 hover:bg-zinc-200/60 dark:hover:bg-zinc-700/60 hover:text-[var(--zapp-text-primary)] transition-opacity"
                      >
                        <MoreHorizontal className="h-4 w-4" />
                      </button>
                    </div>
                  )}

                  {menuOpenId === conv.id && (
                    <div
                      onMouseLeave={() => setMenuOpenId(null)}
                      className="absolute right-2 top-11 z-30 w-44 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-sheet)] py-1 shadow-xl text-[13px]"
                    >
                      <button
                        type="button"
                        onClick={() => startRename(conv)}
                        className="w-full min-h-[40px] flex items-center gap-2.5 px-3 py-2 text-left text-[var(--zapp-text-primary)] hover:bg-[var(--zapp-bg-elevated)]"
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
                        className="w-full min-h-[40px] flex items-center gap-2.5 px-3 py-2 text-left text-[var(--zapp-text-primary)] hover:bg-[var(--zapp-bg-elevated)]"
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
                        className="w-full min-h-[40px] flex items-center gap-2.5 px-3 py-2 text-left text-[var(--zapp-text-primary)] hover:bg-[var(--zapp-bg-elevated)]"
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
                        className="w-full min-h-[40px] flex items-center gap-2.5 px-3 py-2 text-left text-red-500 hover:bg-red-500/10"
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
        )}
      </div>

      {/* Workspace Navigation */}
      <div className="border-t border-[var(--zapp-border)] px-3 py-2 space-y-0.5">
        {navItems.map((item) => {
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
              className={`w-full min-h-[44px] flex items-center gap-3 rounded-xl px-3 py-2 text-[14px] font-medium transition-colors ${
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
