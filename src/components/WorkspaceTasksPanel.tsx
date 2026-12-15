import {
  AlertTriangle,
  Check,
  Columns3,
  ListChecks,
  Play,
  Plus,
  RotateCcw,
  Send,
  ShieldAlert,
  Square,
  X,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import type {
  AgentDefinition,
  MasterWorkspaceItem,
  MasterWorkspaceTaskItem,
  ToolApprovalItem,
  WorkspaceArtifactItem,
  WorkspaceTaskPriority,
} from '../types';

interface WorkspaceTasksPanelProps {
  workspace: MasterWorkspaceItem;
  tasks: MasterWorkspaceTaskItem[];
  artifacts: WorkspaceArtifactItem[];
  availableAgents: AgentDefinition[];
  pendingApprovals: ToolApprovalItem[];
  liveEvents: Array<{ id: string; type: string; title: string; detail?: string; timestamp: string }>;
  onRefresh: () => Promise<void>;
  onError: (msg: string) => void;
  onNotice: (msg: string) => void;
}

const KANBAN_COLUMNS: Array<{ id: string; label: string; statuses: MasterWorkspaceTaskItem['status'][] }> = [
  { id: 'planned', label: 'Draft & Queued', statuses: ['draft', 'queued'] },
  { id: 'active', label: 'Running & Planning', statuses: ['planning', 'running'] },
  { id: 'blocked', label: 'Needs Approval', statuses: ['awaiting_approval'] },
  { id: 'done', label: 'Completed / Closed', statuses: ['completed', 'failed', 'cancelled'] },
];

function statusTextClass(status: MasterWorkspaceTaskItem['status']): string {
  switch (status) {
    case 'completed':
      return 'text-emerald-600 dark:text-emerald-400';
    case 'awaiting_approval':
      return 'text-amber-600 dark:text-amber-400';
    case 'failed':
      return 'text-rose-600 dark:text-rose-400';
    case 'cancelled':
      return 'text-[var(--zapp-text-muted)]';
    case 'running':
    case 'planning':
      return 'text-[#1F6FFF]';
    default:
      return 'text-[var(--zapp-text-secondary)]';
  }
}

export function WorkspaceTasksPanel({
  workspace,
  tasks,
  artifacts,
  availableAgents,
  pendingApprovals,
  liveEvents,
  onRefresh,
  onError,
  onNotice,
}: WorkspaceTasksPanelProps) {
  const [viewMode, setViewMode] = useState<'list' | 'board'>('list');
  const [goalPrompt, setGoalPrompt] = useState('');
  const [launchingTeam, setLaunchingTeam] = useState(false);

  const [showNewTask, setShowNewTask] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newPriority, setNewPriority] = useState<WorkspaceTaskPriority>('medium');
  const [newDueDate, setNewDueDate] = useState('');
  const [newAgentId, setNewAgentId] = useState('');
  const [creatingTask, setCreatingTask] = useState(false);

  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [taskDetail, setTaskDetail] = useState<{
    task: MasterWorkspaceTaskItem;
    executions: Array<Record<string, unknown>>;
    artifacts: WorkspaceArtifactItem[];
  } | null>(null);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [decidingApprovalId, setDecidingApprovalId] = useState<string | null>(null);

  const openApprovals = pendingApprovals.filter((a) => a.status === 'pending');
  const readOnlyWorkspace = workspace.status !== 'active';

  const handleTeamLaunch = async (e: FormEvent) => {
    e.preventDefault();
    if (!goalPrompt.trim() || launchingTeam || readOnlyWorkspace) return;
    setLaunchingTeam(true);
    try {
      const res = await api.launchMasterWorkspaceTeamGoal(workspace.id, {
        goalPrompt: goalPrompt.trim(),
        autoExecute: true,
      });
      setGoalPrompt('');
      onNotice(`Team workflow finished planning ${res.tasks.length} step(s).`);
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to launch team execution.');
    } finally {
      setLaunchingTeam(false);
    }
  };

  const handleCreateTask = async (e: FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim() || creatingTask || readOnlyWorkspace) return;
    setCreatingTask(true);
    try {
      await api.createMasterWorkspaceTask(workspace.id, {
        title: newTitle.trim(),
        description: newDesc.trim(),
        priority: newPriority,
        dueDate: newDueDate || null,
        assignedAgentId: newAgentId || null,
        initialStatus: 'queued',
      });
      setNewTitle('');
      setNewDesc('');
      setNewDueDate('');
      setShowNewTask(false);
      onNotice('Task created.');
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to create task.');
    } finally {
      setCreatingTask(false);
    }
  };

  const loadTaskDetail = async (taskId: string) => {
    setSelectedTaskId(taskId);
    try {
      const res = await api.getMasterWorkspaceTaskDetail(workspace.id, taskId);
      setTaskDetail({
        task: res.task,
        executions: res.executions,
        artifacts: res.artifacts,
      });
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to load task details.');
    }
  };

  const handleRunTask = async (taskId: string) => {
    setBusyTaskId(taskId);
    try {
      const res = await api.runMasterWorkspaceTask(workspace.id, taskId, {});
      onNotice(
        res.executionStatus === 'awaiting_approval'
          ? 'Task paused waiting for human tool approval.'
          : res.executionStatus === 'completed'
          ? 'Task completed and deliverable saved.'
          : `Task ended with status: ${res.executionStatus}`
      );
      await onRefresh();
      if (selectedTaskId === taskId) {
        await loadTaskDetail(taskId);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Task run failed.');
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleRetryTask = async (taskId: string) => {
    setBusyTaskId(taskId);
    try {
      await api.retryMasterWorkspaceTask(workspace.id, taskId);
      onNotice('Task retried.');
      await onRefresh();
      if (selectedTaskId === taskId) await loadTaskDetail(taskId);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Retry failed.');
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleCancelTask = async (taskId: string) => {
    setBusyTaskId(taskId);
    try {
      await api.cancelMasterWorkspaceTask(workspace.id, taskId);
      onNotice('Task cancelled.');
      await onRefresh();
      if (selectedTaskId === taskId) await loadTaskDetail(taskId);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Cancel failed.');
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleDecideApproval = async (approvalId: string, decision: 'approved' | 'denied') => {
    setDecidingApprovalId(approvalId);
    try {
      await api.decideMasterWorkspaceApproval(workspace.id, approvalId, { decision });
      onNotice(decision === 'approved' ? 'Approval granted and task resumed.' : 'Approval denied.');
      await onRefresh();
      if (selectedTaskId) await loadTaskDetail(selectedTaskId);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to record approval decision.');
    } finally {
      setDecidingApprovalId(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* AI Project Team Execution Bar */}
      <form
        onSubmit={handleTeamLaunch}
        className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[14px] font-semibold text-[var(--zapp-text-primary)]">
              Launch AI Project Team Goal
            </h3>
            <p className="text-[12px] text-[var(--zapp-text-secondary)]">
              Decomposes an objective into multi-agent subtasks, executes eligible steps, and generates workspace deliverables.
            </p>
          </div>
          <span className="font-mono tabular-nums text-[12px] text-[var(--zapp-text-secondary)]">
            Max {workspace.maxAutonomousSteps} steps · Cap ${workspace.budgetLimitUsd.toFixed(2)}
          </span>
        </div>

        <div className="flex flex-col sm:flex-row gap-2.5">
          <input
            type="text"
            value={goalPrompt}
            onChange={(e) => setGoalPrompt(e.target.value)}
            disabled={readOnlyWorkspace || launchingTeam}
            placeholder="e.g. Research the South African fleet management software market and draft an executive comparison..."
            className="flex-1 min-h-[44px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-3.5 py-2 text-[14px] text-[var(--zapp-text-primary)] placeholder:text-[var(--zapp-text-muted)] focus:border-[#1F6FFF] focus:outline-none"
          />
          <button
            type="submit"
            disabled={readOnlyWorkspace || launchingTeam || goalPrompt.trim().length < 4}
            className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#1F6FFF] hover:bg-[#145ce0] disabled:opacity-50 px-4 py-2 text-[13px] font-medium text-white transition-colors"
          >
            <Send className="h-4 w-4" />
            <span>{launchingTeam ? 'Running Team...' : 'Run Team Goal'}</span>
          </button>
        </div>
      </form>

      {/* Pending Human Approvals Banner */}
      {openApprovals.length > 0 && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-4 space-y-3">
          <div className="flex items-center gap-2 text-amber-600 dark:text-amber-400">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <h4 className="text-[13px] font-semibold">
              Human Approval Required ({openApprovals.length})
            </h4>
          </div>
          <div className="divide-y divide-[var(--zapp-border)] border-t border-[var(--zapp-border)]">
            {openApprovals.map((app) => (
              <div key={app.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-0.5 min-w-0">
                  <p className="text-[13px] font-medium text-[var(--zapp-text-primary)]">
                    Tool: <span className="font-mono">{app.tool_id}</span> · {app.risk_level}
                  </p>
                  <p className="text-[12px] text-[var(--zapp-text-secondary)] truncate">{app.reason}</p>
                  <p className="font-mono text-[11px] text-[var(--zapp-text-muted)] truncate">
                    Args: {app.args_json}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={decidingApprovalId === app.id}
                    onClick={() => void handleDecideApproval(app.id, 'approved')}
                    className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 text-[12px] font-medium text-white disabled:opacity-50"
                  >
                    <Check className="h-3.5 w-3.5" />
                    Approve &amp; Resume
                  </button>
                  <button
                    type="button"
                    disabled={decidingApprovalId === app.id}
                    onClick={() => void handleDecideApproval(app.id, 'denied')}
                    className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg border border-[var(--zapp-border)] px-3 py-1.5 text-[12px] font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 disabled:opacity-50"
                  >
                    <X className="h-3.5 w-3.5" />
                    Deny
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Live Execution Events Strip */}
      {liveEvents.length > 0 && (
        <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-4 py-3">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--zapp-text-muted)] mb-1.5">
            Live Execution Feed
          </p>
          <div className="space-y-1 max-h-28 overflow-y-auto">
            {liveEvents.slice(0, 6).map((ev) => (
              <div key={ev.id} className="text-[12px] flex items-baseline justify-between gap-2">
                <span className="text-[var(--zapp-text-primary)] truncate">
                  <span className="font-mono text-[11px] text-[#1F6FFF] mr-1.5">{ev.type}</span>
                  {ev.title}
                </span>
                <span className="font-mono tabular-nums text-[11px] text-[var(--zapp-text-muted)] shrink-0">
                  {new Date(ev.timestamp).toLocaleTimeString()}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Toolbar: View Switch + Add Task */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-1">
          <button
            type="button"
            onClick={() => setViewMode('list')}
            className={`min-h-[36px] inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium transition-colors ${
              viewMode === 'list'
                ? 'bg-[#1F6FFF] text-white'
                : 'text-[var(--zapp-text-secondary)] hover:text-[var(--zapp-text-primary)]'
            }`}
          >
            <ListChecks className="h-3.5 w-3.5" />
            List ({tasks.length})
          </button>
          <button
            type="button"
            onClick={() => setViewMode('board')}
            className={`min-h-[36px] inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium transition-colors ${
              viewMode === 'board'
                ? 'bg-[#1F6FFF] text-white'
                : 'text-[var(--zapp-text-secondary)] hover:text-[var(--zapp-text-primary)]'
            }`}
          >
            <Columns3 className="h-3.5 w-3.5" />
            Kanban
          </button>
        </div>

        <button
          type="button"
          disabled={readOnlyWorkspace}
          onClick={() => setShowNewTask((v) => !v)}
          className="min-h-[44px] inline-flex items-center gap-1.5 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] hover:bg-[var(--zapp-bg-elevated)] px-3.5 py-2 text-[13px] font-medium text-[var(--zapp-text-primary)] disabled:opacity-50"
        >
          <Plus className="h-4 w-4" />
          New Task
        </button>
      </div>

      {/* Inline Create Task Form */}
      {showNewTask && (
        <form
          onSubmit={handleCreateTask}
          className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input
              type="text"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="Task title..."
              required
              className="min-h-[44px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-3 py-2 text-[14px] text-[var(--zapp-text-primary)] focus:border-[#1F6FFF] focus:outline-none"
            />
            <div className="grid grid-cols-3 gap-2">
              <select
                value={newPriority}
                onChange={(e) => setNewPriority(e.target.value as WorkspaceTaskPriority)}
                aria-label="Priority"
                className="min-h-[44px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-2.5 text-[13px] text-[var(--zapp-text-primary)]"
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="urgent">Urgent</option>
              </select>
              <input
                type="date"
                value={newDueDate}
                onChange={(e) => setNewDueDate(e.target.value)}
                aria-label="Due date"
                className="min-h-[44px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-2 text-[12px] text-[var(--zapp-text-primary)]"
              />
              <select
                value={newAgentId}
                onChange={(e) => setNewAgentId(e.target.value)}
                aria-label="Assign agent"
                className="min-h-[44px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-2 text-[12px] text-[var(--zapp-text-primary)]"
              >
                <option value="">Auto agent</option>
                {availableAgents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <textarea
            value={newDesc}
            onChange={(e) => setNewDesc(e.target.value)}
            rows={2}
            placeholder="Instructions, acceptance criteria, or context for this task..."
            className="w-full rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-3 py-2 text-[13px] text-[var(--zapp-text-primary)] focus:border-[#1F6FFF] focus:outline-none"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowNewTask(false)}
              className="min-h-[40px] rounded-lg px-3 py-1.5 text-[13px] text-[var(--zapp-text-secondary)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creatingTask || newTitle.trim().length < 2}
              className="min-h-[40px] rounded-lg bg-[#1F6FFF] hover:bg-[#145ce0] px-4 py-1.5 text-[13px] font-medium text-white disabled:opacity-50"
            >
              {creatingTask ? 'Saving...' : 'Create Task'}
            </button>
          </div>
        </form>
      )}

      {/* List or Kanban View */}
      {tasks.length === 0 ? (
        <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-8 text-center">
          <p className="text-[14px] font-medium text-[var(--zapp-text-primary)]">No tasks in this workspace yet</p>
          <p className="mt-1 text-[13px] text-[var(--zapp-text-secondary)]">
            Create an individual task or launch an AI Project Team goal above.
          </p>
        </div>
      ) : viewMode === 'list' ? (
        <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] overflow-hidden divide-y divide-[var(--zapp-border)]">
          {tasks.map((t) => (
            <div
              key={t.id}
              className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-[var(--zapp-bg-elevated)]/40 transition-colors"
            >
              <button
                type="button"
                onClick={() => void loadTaskDetail(t.id)}
                className="text-left min-w-0 flex-1 space-y-1"
              >
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[14px] font-medium text-[var(--zapp-text-primary)]">
                  <span className="truncate">{t.title}</span>
                  <span className={`font-mono text-[11px] uppercase ${statusTextClass(t.status)}`}>
                    {t.status.replace('_', ' ')}
                  </span>
                </div>
                <p className="text-[12px] text-[var(--zapp-text-secondary)] font-mono tabular-nums">
                  {t.priority} · {t.assignedAgentName || 'Auto-assigned'}
                  {t.dueDate ? ` · Due ${t.dueDate}` : ''}
                  {t.dependsOnTaskIds.length > 0 ? ` · ${t.dependsOnTaskIds.length} dep(s)` : ''}
                  {t.actualCostUsd > 0 ? ` · $${t.actualCostUsd.toFixed(4)}` : ''}
                </p>
                {t.outputSummary && (
                  <p className="text-[12px] text-[var(--zapp-text-secondary)] line-clamp-1">{t.outputSummary}</p>
                )}
                {t.errorMessage && (
                  <p className="text-[12px] text-rose-600 dark:text-rose-400 flex items-center gap-1">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{t.errorMessage}</span>
                  </p>
                )}
              </button>

              <div className="flex items-center gap-2 shrink-0">
                {(t.status === 'draft' || t.status === 'queued') && !readOnlyWorkspace && (
                  <button
                    type="button"
                    disabled={busyTaskId === t.id}
                    onClick={() => void handleRunTask(t.id)}
                    className="min-h-[38px] inline-flex items-center gap-1.5 rounded-lg bg-[#1F6FFF] hover:bg-[#145ce0] px-3 py-1.5 text-[12px] font-medium text-white disabled:opacity-50"
                  >
                    <Play className="h-3.5 w-3.5" />
                    Run
                  </button>
                )}
                {t.status === 'failed' && t.retryCount < t.maxRetries && !readOnlyWorkspace && (
                  <button
                    type="button"
                    disabled={busyTaskId === t.id}
                    onClick={() => void handleRetryTask(t.id)}
                    className="min-h-[38px] inline-flex items-center gap-1.5 rounded-lg border border-[var(--zapp-border)] px-3 py-1.5 text-[12px] font-medium text-[var(--zapp-text-primary)] hover:bg-[var(--zapp-bg-elevated)]"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Retry
                  </button>
                )}
                {(t.status === 'queued' || t.status === 'planning' || t.status === 'running' || t.status === 'awaiting_approval') && (
                  <button
                    type="button"
                    disabled={busyTaskId === t.id}
                    onClick={() => void handleCancelTask(t.id)}
                    className="min-h-[38px] inline-flex items-center gap-1.5 rounded-lg border border-[var(--zapp-border)] px-3 py-1.5 text-[12px] font-medium text-[var(--zapp-text-secondary)] hover:text-rose-600"
                  >
                    <Square className="h-3 w-3" />
                    Cancel
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
          {KANBAN_COLUMNS.map((col) => {
            const colTasks = tasks.filter((t) => col.statuses.includes(t.status));
            return (
              <div
                key={col.id}
                className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] flex flex-col min-h-[220px]"
              >
                <div className="px-3.5 py-2.5 border-b border-[var(--zapp-border)] flex items-center justify-between">
                  <span className="text-[12px] font-semibold text-[var(--zapp-text-primary)]">{col.label}</span>
                  <span className="font-mono tabular-nums text-[11px] text-[var(--zapp-text-muted)]">
                    {colTasks.length}
                  </span>
                </div>
                <div className="p-2.5 space-y-2 flex-1">
                  {colTasks.map((t) => (
                    <div
                      key={t.id}
                      onClick={() => void loadTaskDetail(t.id)}
                      className="cursor-pointer rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] p-3 space-y-1.5 hover:border-[#1F6FFF]/50 transition-colors"
                    >
                      <p className="text-[13px] font-medium text-[var(--zapp-text-primary)] line-clamp-2">{t.title}</p>
                      <p className={`font-mono text-[11px] ${statusTextClass(t.status)}`}>
                        {t.status.replace('_', ' ')} · {t.priority}
                      </p>
                      <p className="text-[11px] text-[var(--zapp-text-muted)]">
                        {t.assignedAgentName || 'Auto agent'}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Task Detail Inspection Panel */}
      {selectedTaskId && taskDetail && (
        <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
          <div className="flex items-start justify-between gap-2 border-b border-[var(--zapp-border)] pb-3">
            <div>
              <h4 className="text-[15px] font-semibold text-[var(--zapp-text-primary)]">
                {taskDetail.task.title}
              </h4>
              <p className="font-mono text-[12px] text-[var(--zapp-text-secondary)]">
                Status: {taskDetail.task.status} · Priority: {taskDetail.task.priority} · Retries:{' '}
                {taskDetail.task.retryCount}/{taskDetail.task.maxRetries} · Cost: $
                {taskDetail.task.actualCostUsd.toFixed(4)}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setSelectedTaskId(null);
                setTaskDetail(null);
              }}
              aria-label="Close task detail"
              className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {taskDetail.task.description && (
            <p className="text-[13px] text-[var(--zapp-text-secondary)] whitespace-pre-wrap">
              {taskDetail.task.description}
            </p>
          )}

          {taskDetail.task.outputSummary && (
            <div className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] p-3">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--zapp-text-muted)] mb-1">
                Output Summary
              </p>
              <p className="text-[13px] text-[var(--zapp-text-primary)]">{taskDetail.task.outputSummary}</p>
            </div>
          )}

          <div className="space-y-1.5">
            <p className="text-[12px] font-semibold text-[var(--zapp-text-primary)]">
              Execution History ({taskDetail.executions.length})
            </p>
            {taskDetail.executions.length === 0 ? (
              <p className="text-[12px] text-[var(--zapp-text-muted)]">No execution attempts yet.</p>
            ) : (
              <div className="divide-y divide-[var(--zapp-border)] border border-[var(--zapp-border)] rounded-lg">
                {taskDetail.executions.map((ex) => (
                  <div key={String(ex.id)} className="px-3 py-2 text-[12px] flex flex-wrap justify-between gap-2">
                    <span className="text-[var(--zapp-text-primary)]">
                      Attempt #{String(ex.attemptNumber)} · {String(ex.status)} ·{' '}
                      {ex.providerId ? `${String(ex.providerId)}/${String(ex.modelId || '')}` : 'orchestrator'}
                    </span>
                    <span className="font-mono tabular-nums text-[var(--zapp-text-muted)]">
                      {Number(ex.durationMs || 0)}ms · ${Number(ex.actualCostUsd || 0).toFixed(4)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {artifacts.filter((a) => a.sourceTaskId === taskDetail.task.id).length > 0 && (
            <div className="space-y-1">
              <p className="text-[12px] font-semibold text-[var(--zapp-text-primary)]">Task Deliverables</p>
              {artifacts
                .filter((a) => a.sourceTaskId === taskDetail.task.id)
                .map((a) => (
                  <div key={a.id} className="flex items-center justify-between text-[12px] border border-[var(--zapp-border)] rounded-lg px-3 py-2">
                    <span>
                      {a.name}
                      {a.fileExt} · v{a.versionNumber}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        api
                          .downloadWorkspaceArtifact(workspace.id, a.id, `${a.name}${a.fileExt}`)
                          .catch((err) => onError(err instanceof Error ? err.message : 'Download failed.'));
                      }}
                      className="text-[#1F6FFF] hover:underline font-medium"
                    >
                      Download
                    </button>
                  </div>
                ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
