import {
  Archive,
  Check,
  CreditCard,
  FolderKanban,
  LogOut,
  MessageSquare,
  MoreHorizontal,
  PanelLeftClose,
  Pencil,
  Pin,
  Plus,
  Search,
  Settings,
  Shield,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ConversationItem, SafeUser } from '../types';
import { PWAInstallButton } from './PWAInstallButton';
import { ZappLogo } from './ZappLogo';

export type WorkspaceSection = 'chat' | 'projects' | 'tools' | 'billing' | 'settings' | 'admin';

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

  if (user.role === 'admin') {
    navItems.push({ id: 'admin', label: 'Admin', icon: Shield });
  }

  const sidebarContent = (
    <aside className="flex h-full w-[272px] flex-col border-r border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-[#111114] text-zinc-900 dark:text-zinc-100">
      {/* Top Brand + New Chat */}
      <div className="flex items-center justify-between px-4 py-3.5 border-b border-zinc-200/80 dark:border-zinc-800/80">
        <button
          type="button"
          onClick={() => {
            onSelectSection('chat');
            onCloseMobile();
          }}
          className="text-left focus-visible:outline-none"
        >
          <ZappLogo size={26} />
        </button>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation menu"
          className="lg:hidden inline-flex h-11 w-11 items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
        >
          <X className="h-5 w-5" />
        </button>
        <button
          type="button"
          onClick={onToggleDesktopCollapse}
          aria-label="Collapse sidebar"
          title="Collapse sidebar"
          className="hidden lg:inline-flex h-9 w-9 items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
        >
          <PanelLeftClose className="h-4 w-4" />
        </button>
      </div>

      <div className="p-3 space-y-2.5">
        <button
          type="button"
          onClick={() => {
            onNewChat();
            onCloseMobile();
          }}
          className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-500 px-3.5 py-2.5 text-sm font-medium text-white transition-colors"
        >
          <Plus className="h-4 w-4" />
          <span>New chat</span>
        </button>

        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-zinc-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search conversations..."
            aria-label="Search conversations"
            className="w-full rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/90 pl-8 pr-3 py-2 text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:border-blue-500 focus:outline-none"
          />
        </div>
      </div>

      {/* Chat History List */}
      <div className="flex-1 overflow-y-auto px-2.5 py-1">
        <div className="flex items-center justify-between px-2 py-1.5 text-xs font-medium text-zinc-500 dark:text-zinc-400">
          <span>{showArchived ? 'Archived chats' : 'Chat history'}</span>
          <button
            type="button"
            onClick={onToggleArchived}
            className="text-[11px] text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200 transition-colors"
          >
            {showArchived ? 'Active' : 'Archived'}
          </button>
        </div>

        {conversations.length === 0 ? (
          <p className="px-2 py-4 text-xs text-zinc-500 dark:text-zinc-500">
            {searchQuery
              ? 'No matching conversations.'
              : showArchived
              ? 'No archived conversations.'
              : 'Start a conversation to save your history.'}
          </p>
        ) : (
          <ul className="space-y-0.5">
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
                        className="flex-1 min-w-0 rounded border border-blue-500 bg-white dark:bg-zinc-900 px-2 py-1 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => void commitRename(conv.id)}
                        aria-label="Save conversation title"
                        className="p-1 text-emerald-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded"
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : (
                    <div
                      className={`flex items-center gap-1.5 rounded-lg px-2.5 py-2 text-[13px] transition-colors ${
                        isActive
                          ? 'bg-zinc-100 dark:bg-zinc-800/90 text-zinc-900 dark:text-zinc-50 font-medium'
                          : 'text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100/70 dark:hover:bg-zinc-800/50'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onSelectConversation(conv);
                          onCloseMobile();
                        }}
                        className="flex-1 min-w-0 flex items-center gap-2 text-left"
                      >
                        {conv.is_pinned ? (
                          <Pin className="h-3.5 w-3.5 shrink-0 text-blue-500" />
                        ) : (
                          <MessageSquare className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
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
                        className="shrink-0 rounded p-2 lg:p-1 text-zinc-400 opacity-100 lg:opacity-0 lg:group-hover:opacity-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-700/70 hover:text-zinc-800 dark:hover:text-zinc-100 transition-opacity"
                      >
                        <MoreHorizontal className="h-4 w-4 lg:h-3.5 lg:w-3.5" />
                      </button>
                    </div>
                  )}

                  {menuOpenId === conv.id && (
                    <div
                      onMouseLeave={() => setMenuOpenId(null)}
                      className="absolute right-2 top-9 z-30 w-40 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 py-1 shadow-lg text-xs"
                    >
                      <button
                        type="button"
                        onClick={() => startRename(conv)}
                        className="w-full flex items-center gap-2 px-3 py-2 text-left text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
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
                        className="w-full flex items-center gap-2 px-3 py-2 text-left text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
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
                        className="w-full flex items-center gap-2 px-3 py-2 text-left text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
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
                        className="w-full flex items-center gap-2 px-3 py-2 text-left text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40"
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
      <div className="border-t border-zinc-200 dark:border-zinc-800/80 px-2.5 py-2 space-y-0.5">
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
              className={`w-full flex items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] font-medium transition-colors ${
                active
                  ? 'bg-zinc-100 dark:bg-zinc-800 text-zinc-900 dark:text-zinc-50'
                  : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100/70 dark:hover:bg-zinc-800/50 hover:text-zinc-900 dark:hover:text-zinc-100'
              }`}
            >
              <Icon className={`h-4 w-4 ${active ? 'text-blue-500' : ''}`} />
              <span>{item.label}</span>
            </button>
          );
        })}
        <div className="pt-1">
          <PWAInstallButton compact />
        </div>
      </div>

      {/* Account Footer */}
      <div className="border-t border-zinc-200 dark:border-zinc-800/80 p-3 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => {
            onSelectSection('settings');
            onCloseMobile();
          }}
          className="flex items-center gap-2.5 min-w-0 text-left hover:opacity-85 transition-opacity"
        >
          <div className="h-8 w-8 rounded-lg bg-blue-600 text-white flex items-center justify-center text-xs font-semibold shrink-0">
            {user.full_name
              .split(' ')
              .map((p) => p[0])
              .join('')
              .slice(0, 2)
              .toUpperCase()}
          </div>
          <div className="min-w-0">
            <p className="text-xs font-medium text-zinc-900 dark:text-zinc-100 truncate">{user.full_name}</p>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
              <span className="capitalize">
                {user.plan_tier === 'free' ? 'Free plan' : `Zapp ${user.plan_tier}`}
              </span>
              {user.credits ? (
                <span className="font-mono tabular-nums">
                  {' '}· {user.credits.totalRemaining.toLocaleString()} credits
                </span>
              ) : null}
              {user.role === 'admin' ? ' · Admin' : ''}
            </p>
          </div>
        </button>
        <button
          type="button"
          onClick={() => void onLogout()}
          title="Sign out"
          aria-label="Sign out"
          className="h-9 w-9 inline-flex items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors shrink-0"
        >
          <LogOut className="h-4 w-4" />
        </button>
      </div>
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
