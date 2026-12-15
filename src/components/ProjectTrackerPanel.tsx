import {
  ArrowDown,
  ArrowUp,
  Check,
  ClipboardCheck,
  Download,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import type { ExportFormat, ProjectTask, SessionHandoffSummary, TaskStatus } from '../types';

interface ProjectTrackerPanelProps {
  open: boolean;
  onClose: () => void;
  tasks: ProjectTask[];
  projectId: string | null;
  conversationId: string | null;
  onTasksChanged: () => Promise<void>;
  onInsertHandoffToChat?: (markdown: string) => void;
}

function formatDueSa(isoDate?: string | null): string {
  if (!isoDate) return '';
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) return `${match[3]}/${match[2]}/${match[1]}`;
  return isoDate;
}

export function ProjectTrackerPanel({
  open,
  onClose,
  tasks,
  projectId,
  conversationId,
  onTasksChanged,
  onInsertHandoffToChat,
}: ProjectTrackerPanelProps) {
  const [filter, setFilter] = useState<'open' | 'done' | 'all'>('open');
  const [newTitle, setNewTitle] = useState('');
  const [newOwner, setNewOwner] = useState('');
  const [newDue, setNewDue] = useState('');
  const [saving, setSaving] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editOwner, setEditOwner] = useState('');
  const [editDue, setEditDue] = useState('');
  const [handoff, setHandoff] = useState<SessionHandoffSummary | null>(null);
  const [handoffLoading, setHandoffLoading] = useState(false);
  const [exportingFmt, setExportingFmt] = useState<ExportFormat | null>(null);
  const [errorMsg, setErrorMsg] = useState('');

  if (!open) return null;

  const openTasks = tasks.filter((t) => t.status !== 'done');
  const doneTasks = tasks.filter((t) => t.status === 'done');
  const visibleTasks =
    filter === 'open' ? openTasks : filter === 'done' ? doneTasks : tasks;

  const handleAddTask = async (e: FormEvent) => {
    e.preventDefault();
    const clean = newTitle.trim();
    if (clean.length < 2) return;
    setSaving(true);
    setErrorMsg('');
    try {
      await api.createTask({
        title: clean,
        projectId,
        conversationId,
        owner_label: newOwner.trim() || null,
        due_date: newDue || null,
      });
      setNewTitle('');
      setNewOwner('');
      setNewDue('');
      await onTasksChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to add task.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleStatus = async (task: ProjectTask) => {
    setErrorMsg('');
    const nextStatus: TaskStatus = task.status === 'done' ? 'open' : 'done';
    try {
      await api.updateTask(task.id, { status: nextStatus });
      await onTasksChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to update task status.');
    }
  };

  const startEdit = (task: ProjectTask) => {
    setEditingId(task.id);
    setEditTitle(task.title);
    setEditOwner(task.owner_label || '');
    setEditDue(task.due_date || '');
  };

  const handleSaveEdit = async (taskId: string) => {
    if (editTitle.trim().length < 2) return;
    setSaving(true);
    setErrorMsg('');
    try {
      await api.updateTask(taskId, {
        title: editTitle.trim(),
        owner_label: editOwner.trim() || null,
        due_date: editDue || null,
      });
      setEditingId(null);
      await onTasksChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save task.');
    } finally {
      setSaving(false);
    }
  };

  const handleMove = async (indexInAll: number, direction: -1 | 1) => {
    const targetIdx = indexInAll + direction;
    if (targetIdx < 0 || targetIdx >= tasks.length) return;
    const reordered = [...tasks];
    const [moved] = reordered.splice(indexInAll, 1);
    reordered.splice(targetIdx, 0, moved);
    try {
      await api.reorderTasks(reordered.map((t) => t.id));
      await onTasksChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to reorder tasks.');
    }
  };

  const handleDelete = async (taskId: string) => {
    setErrorMsg('');
    try {
      await api.deleteTask(taskId);
      await onTasksChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to delete task.');
    }
  };

  const handleGenerateHandoff = async () => {
    setHandoffLoading(true);
    setErrorMsg('');
    try {
      const res = await api.generateHandoff({ projectId, conversationId });
      setHandoff(res.handoff);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to generate handoff summary.');
    } finally {
      setHandoffLoading(false);
    }
  };

  const handleExport = async (format: ExportFormat, sourceType: 'tracker' | 'handoff') => {
    setExportingFmt(format);
    setErrorMsg('');
    try {
      await api.exportArtifact({
        format,
        sourceType,
        projectId,
        conversationId,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setExportingFmt(null);
    }
  };

  return (
    <aside
      aria-label="Project tracker checklist"
      className="fixed inset-y-0 right-0 z-30 flex w-full max-w-sm flex-col border-l border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#0D0D10] lg:static lg:z-auto lg:w-88 xl:w-96 shrink-0"
    >
      {/* Header */}
      <div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-zinc-200 dark:border-zinc-800 px-4">
        <div className="flex items-center gap-2 min-w-0">
          <ClipboardCheck className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
          <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
            Project Tracker
          </h2>
          <span className="font-mono tabular-nums text-xs text-zinc-500 dark:text-zinc-400">
            {openTasks.length}/{tasks.length}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close project tracker"
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Add Task Form */}
      <form
        onSubmit={handleAddTask}
        className="border-b border-zinc-200 dark:border-zinc-800 p-3.5 space-y-2 bg-zinc-50/70 dark:bg-[#111114]"
      >
        <input
          type="text"
          value={newTitle}
          onChange={(e) => setNewTitle(e.target.value)}
          placeholder="Add action item (or type 'add task: ...' in chat)"
          className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:border-blue-500 focus:outline-none"
        />
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={newOwner}
            onChange={(e) => setNewOwner(e.target.value)}
            placeholder="Owner (name/role)"
            aria-label="Task owner label"
            className="min-w-0 flex-1 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:border-blue-500 focus:outline-none"
          />
          <input
            type="date"
            value={newDue}
            onChange={(e) => setNewDue(e.target.value)}
            aria-label="Due date"
            className="w-[122px] rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 py-1.5 text-xs font-mono tabular-nums text-zinc-900 dark:text-zinc-100 focus:border-blue-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={saving || newTitle.trim().length < 2}
            className="inline-flex items-center gap-1 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 px-2.5 py-1.5 text-xs font-medium text-white whitespace-nowrap shrink-0 transition-colors"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add</span>
          </button>
        </div>
        <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
          POPIA: use first name or role only (no ID numbers, phones, or emails).
        </p>
      </form>

      {/* Filter Segmented Control */}
      <div className="flex items-center gap-1 border-b border-zinc-200 dark:border-zinc-800 px-3.5 py-2">
        {(
          [
            { key: 'open', label: `Open (${openTasks.length})` },
            { key: 'done', label: `Done (${doneTasks.length})` },
            { key: 'all', label: `All (${tasks.length})` },
          ] as const
        ).map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setFilter(tab.key)}
            className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
              filter === tab.key
                ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {errorMsg && (
        <div className="mx-3.5 mt-2.5 rounded-lg border border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 px-2.5 py-1.5 text-xs text-red-700 dark:text-red-300">
          {errorMsg}
        </div>
      )}

      {/* Checklist Body */}
      <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-2">
        {visibleTasks.length === 0 ? (
          <div className="py-8 text-center text-xs text-zinc-500 dark:text-zinc-400 space-y-1.5">
            <p className="font-medium text-zinc-700 dark:text-zinc-300">
              {filter === 'done' ? 'No completed tasks yet.' : 'No checklist tasks in this view.'}
            </p>
            <p>
              Add above or say <span className="font-mono">&ldquo;add task: ...&rdquo;</span> in chat.
            </p>
          </div>
        ) : (
          visibleTasks.map((task) => {
            const idxInAll = tasks.findIndex((t) => t.id === task.id);
            const isEditing = editingId === task.id;
            const isDone = task.status === 'done';

            return (
              <div
                key={task.id}
                className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50/50 dark:bg-[#111114] p-2.5 text-xs"
              >
                {isEditing ? (
                  <div className="space-y-2">
                    <input
                      type="text"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      className="w-full rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 py-1 text-xs text-zinc-900 dark:text-zinc-100"
                    />
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={editOwner}
                        onChange={(e) => setEditOwner(e.target.value)}
                        placeholder="Owner"
                        className="min-w-0 flex-1 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 py-1 text-xs"
                      />
                      <input
                        type="date"
                        value={editDue}
                        onChange={(e) => setEditDue(e.target.value)}
                        className="w-[115px] rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-1.5 py-1 text-xs font-mono"
                      />
                    </div>
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="rounded px-2 py-1 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/70 dark:hover:bg-zinc-800"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void handleSaveEdit(task.id)}
                        className="rounded bg-blue-600 px-2.5 py-1 font-medium text-white hover:bg-blue-500"
                      >
                        Save
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-start gap-2">
                    <button
                      type="button"
                      onClick={() => void handleToggleStatus(task)}
                      aria-label={isDone ? `Mark "${task.title}" open` : `Mark "${task.title}" done`}
                      className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors ${
                        isDone
                          ? 'border-emerald-600 bg-emerald-600 text-white'
                          : 'border-zinc-400 dark:border-zinc-600 hover:border-blue-500'
                      }`}
                    >
                      {isDone && <Check className="h-3 w-3" />}
                    </button>

                    <div className="min-w-0 flex-1">
                      <p
                        className={`leading-snug break-words ${
                          isDone
                            ? 'line-through text-zinc-400 dark:text-zinc-500'
                            : 'font-medium text-zinc-900 dark:text-zinc-100'
                        }`}
                      >
                        {task.title}
                      </p>
                      {(task.owner_label || task.due_date) && (
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                          {task.owner_label && <span>{task.owner_label}</span>}
                          {task.owner_label && task.due_date && <span aria-hidden="true">·</span>}
                          {task.due_date && (
                            <span className="font-mono tabular-nums">
                              Due {formatDueSa(task.due_date)}
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleMove(idxInAll, -1)}
                        disabled={idxInAll <= 0}
                        aria-label="Move task up"
                        className="rounded p-1 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 disabled:opacity-25"
                      >
                        <ArrowUp className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleMove(idxInAll, 1)}
                        disabled={idxInAll < 0 || idxInAll >= tasks.length - 1}
                        aria-label="Move task down"
                        className="rounded p-1 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 disabled:opacity-25"
                      >
                        <ArrowDown className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => startEdit(task)}
                        aria-label="Edit task"
                        className="rounded p-1 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(task.id)}
                        aria-label="Delete task"
                        className="rounded p-1 text-zinc-400 hover:text-red-500"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}

        {/* Handoff Preview Card */}
        {handoff && (
          <div className="mt-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#111114] p-3 text-xs space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                Session Handoff Summary
              </span>
              <span className="font-mono tabular-nums text-[11px] text-zinc-500">
                {handoff.generatedAtSa}
              </span>
            </div>
            <div className="text-[11px] text-zinc-600 dark:text-zinc-400 space-y-1">
              <p>
                Completed: <span className="font-mono tabular-nums font-medium text-zinc-900 dark:text-zinc-100">{handoff.completed.length}</span>
                <span aria-hidden="true"> · </span>
                Outstanding: <span className="font-mono tabular-nums font-medium text-zinc-900 dark:text-zinc-100">{handoff.outstanding.length}</span>
              </p>
              {handoff.responsiblePeople.length > 0 && (
                <p>
                  Owners:{' '}
                  {handoff.responsiblePeople
                    .map((p) => `${p.owner} (${p.openCount} open)`)
                    .join(', ')}
                </p>
              )}
              {handoff.nextSteps.length > 0 && (
                <div>
                  <p className="font-medium text-zinc-700 dark:text-zinc-300 mt-1">Next steps:</p>
                  <ul className="list-disc pl-4 space-y-0.5 mt-0.5">
                    {handoff.nextSteps.slice(0, 3).map((s, idx) => (
                      <li key={idx}>{s}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-zinc-200 dark:border-zinc-800">
              {onInsertHandoffToChat && (
                <button
                  type="button"
                  onClick={() => onInsertHandoffToChat(handoff.markdownSummary)}
                  className="rounded-md bg-zinc-900 dark:bg-zinc-100 px-2 py-1 text-[11px] font-medium text-white dark:text-zinc-900 hover:opacity-90"
                >
                  Copy to prompt
                </button>
              )}
              {(['pdf', 'csv', 'json'] as ExportFormat[]).map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  disabled={exportingFmt !== null}
                  onClick={() => void handleExport(fmt, 'handoff')}
                  className="inline-flex items-center gap-1 rounded-md border border-zinc-300 dark:border-zinc-700 px-2 py-1 text-[11px] font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                >
                  <Download className="h-3 w-3" />
                  <span>{fmt.toUpperCase()}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Footer Actions */}
      <div className="shrink-0 border-t border-zinc-200 dark:border-zinc-800 p-3 space-y-2 bg-zinc-50/70 dark:bg-[#111114]">
        <button
          type="button"
          disabled={handoffLoading}
          onClick={() => void handleGenerateHandoff()}
          className="w-full rounded-lg bg-zinc-900 dark:bg-zinc-100 px-3 py-2 text-xs font-medium text-white dark:text-zinc-900 hover:opacity-90 disabled:opacity-50 transition-opacity"
        >
          {handoffLoading ? 'Preparing handoff summary...' : 'Generate end-of-session handoff'}
        </button>
        {tasks.length > 0 && (
          <div className="flex items-center justify-between gap-1 text-[11px] text-zinc-500">
            <span>Export checklist:</span>
            <div className="flex items-center gap-1">
              {(['csv', 'pdf', 'json'] as ExportFormat[]).map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  disabled={exportingFmt !== null}
                  onClick={() => void handleExport(fmt, 'tracker')}
                  className="rounded border border-zinc-300 dark:border-zinc-700 px-2 py-0.5 font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                >
                  {fmt.toUpperCase()}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
