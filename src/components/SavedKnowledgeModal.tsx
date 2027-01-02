import { BookMarked, Check, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import type { MemoryItem } from '../types';

export interface SavedKnowledgeModalProps {
  open: boolean;
  onClose: () => void;
  memories: MemoryItem[];
  memoryEnabled: boolean;
  onRefreshMemories: () => Promise<void>;
  onOpenSettings: () => void;
}

export function SavedKnowledgeModal({
  open,
  onClose,
  memories,
  memoryEnabled,
  onRefreshMemories,
  onOpenSettings,
}: SavedKnowledgeModalProps) {
  const [query, setQuery] = useState('');
  const [newContent, setNewContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onEsc);
    return () => document.removeEventListener('keydown', onEsc);
  }, [open, onClose]);

  if (!open) return null;

  const filtered = query.trim()
    ? memories.filter(
        (m) =>
          m.content.toLowerCase().includes(query.trim().toLowerCase()) ||
          m.category.toLowerCase().includes(query.trim().toLowerCase())
      )
    : memories;

  const handleAdd = async (e: FormEvent) => {
    e.preventDefault();
    const content = newContent.trim();
    if (!content || saving) return;
    setSaving(true);
    setError('');
    try {
      await api.createMemory({ content, category: 'saved-insight' });
      setNewContent('');
      await onRefreshMemories();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save knowledge item.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveEdit = async (id: string) => {
    const trimmed = editingText.trim();
    if (trimmed.length < 3) return;
    setError('');
    try {
      await api.updateMemory(id, { content: trimmed });
      setEditingId(null);
      await onRefreshMemories();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update item.');
    }
  };

  const handleDelete = async (id: string) => {
    setError('');
    try {
      await api.deleteMemory(id);
      await onRefreshMemories();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to remove item.');
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Saved knowledge"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center"
    >
      <div
        onClick={onClose}
        aria-hidden="true"
        className="fixed inset-0 bg-black/65 backdrop-blur-xs transition-opacity"
      />

      <div className="relative z-10 flex w-full sm:max-w-xl max-h-[85dvh] flex-col rounded-t-[24px] sm:rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-sheet)] text-[var(--zapp-text-primary)] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-[var(--zapp-border)] px-5 py-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#1F6FFF]/12 text-[#1F6FFF]">
              <BookMarked className="h-4.5 w-4.5" />
            </span>
            <div className="min-w-0">
              <h2 className="font-display text-base font-semibold text-[var(--zapp-text-primary)]">
                Saved Knowledge
              </h2>
              <p className="text-[12px] text-[var(--zapp-text-secondary)] truncate">
                {memories.length} {memories.length === 1 ? 'item' : 'items'} · Recalled across your conversations
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close saved knowledge"
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)] transition-colors"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {!memoryEnabled && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-[13px] text-amber-200">
              <span>Cross-conversation memory is currently turned off in Settings.</span>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenSettings();
                }}
                className="font-semibold underline underline-offset-2 shrink-0"
              >
                Enable
              </button>
            </div>
          )}

          {error && (
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2 text-[13px] text-red-400">
              {error}
            </div>
          )}

          <form onSubmit={handleAdd} className="flex gap-2">
            <input
              type="text"
              value={newContent}
              onChange={(e) => setNewContent(e.target.value)}
              placeholder="Add a fact, preference, or standing instruction..."
              className="flex-1 min-h-[44px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3.5 py-2 text-[14px] text-[var(--zapp-text-primary)] placeholder:text-[var(--zapp-text-muted)] focus:border-[#1F6FFF] focus:outline-none"
            />
            <button
              type="submit"
              disabled={!newContent.trim() || saving}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-[#1F6FFF] hover:bg-[#145ce0] disabled:opacity-50 px-4 text-[13px] font-semibold text-white transition-colors shrink-0"
            >
              <Plus className="h-4 w-4" />
              <span>Save</span>
            </button>
          </form>

          {memories.length > 3 && (
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[var(--zapp-text-muted)]" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter saved knowledge..."
                className="w-full min-h-[40px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] pl-9 pr-3 py-1.5 text-[13px] text-[var(--zapp-text-primary)] placeholder:text-[var(--zapp-text-muted)] focus:border-[#1F6FFF] focus:outline-none"
              />
            </div>
          )}

          {filtered.length === 0 ? (
            <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-4 py-8 text-center">
              <p className="text-[14px] font-medium text-[var(--zapp-text-primary)]">
                {query ? 'No matching saved items' : 'No saved knowledge yet'}
              </p>
              <p className="mt-1 text-[13px] text-[var(--zapp-text-secondary)]">
                Save useful insights directly from any reply or add preferences above.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-[var(--zapp-border)]">
              {filtered.map((item) => {
                const isEditing = editingId === item.id;
                return (
                  <li key={item.id} className="py-3 flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      {isEditing ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            autoFocus
                            value={editingText}
                            onChange={(e) => setEditingText(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void handleSaveEdit(item.id);
                              if (e.key === 'Escape') setEditingId(null);
                            }}
                            className="flex-1 min-h-[40px] rounded-lg border border-[#1F6FFF] bg-[var(--zapp-bg-canvas)] px-3 py-1.5 text-[14px] text-[var(--zapp-text-primary)] focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => void handleSaveEdit(item.id)}
                            aria-label="Save change"
                            className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-emerald-500 hover:bg-[var(--zapp-bg-elevated)]"
                          >
                            <Check className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            aria-label="Cancel edit"
                            className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-[var(--zapp-text-muted)] hover:bg-[var(--zapp-bg-elevated)]"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        </div>
                      ) : (
                        <>
                          <p className="text-[14px] leading-relaxed text-[var(--zapp-text-primary)]">
                            {item.content}
                          </p>
                          <p className="mt-1 text-[12px] text-[var(--zapp-text-muted)] capitalize">
                            {item.category.replace('-', ' ')}
                            <span aria-hidden="true"> · </span>
                            {new Date(item.last_seen_at || item.created_at).toLocaleDateString()}
                          </p>
                        </>
                      )}
                    </div>

                    {!isEditing && (
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(item.id);
                            setEditingText(item.content);
                          }}
                          aria-label="Edit saved knowledge"
                          className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-[var(--zapp-text-muted)] hover:text-[var(--zapp-text-primary)] hover:bg-[var(--zapp-bg-elevated)]"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDelete(item.id)}
                          aria-label="Delete saved knowledge"
                          className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-[var(--zapp-text-muted)] hover:text-red-500 hover:bg-red-500/10"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
