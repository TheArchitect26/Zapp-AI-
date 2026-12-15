import {
  Bot,
  Check,
  ChevronDown,
  Code,
  Copy,
  Cpu,
  GraduationCap,
  Briefcase,
  Layers,
  Palette,
  Plus,
  Search,
  Settings2,
  Sparkles,
  Trash2,
  X,
  Workflow,
  Zap,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import type {
  AgentDefinition,
  AgentWorkspace,
  OrchestrationMode,
  ReviewMode,
  WorkspaceToolPermission,
} from '../types';
import { ALL_WORKSPACE_TOOLS, DEFAULT_WORKSPACE_LIMITS } from '../types';

interface WorkspaceSelectorProps {
  workspaces: AgentWorkspace[];
  agents: AgentDefinition[];
  activeWorkspaceId: string;
  activeMode: OrchestrationMode;
  onSelectWorkspace: (workspace: AgentWorkspace) => void;
  onSelectMode: (mode: OrchestrationMode) => void;
  onWorkspacesChanged: () => Promise<void>;
  disabled?: boolean;
}

const MODE_OPTIONS: Array<{
  id: OrchestrationMode;
  label: string;
  shortLabel: string;
  hint: string;
  icon: typeof Zap;
}> = [
  {
    id: 'auto',
    label: 'Auto',
    shortLabel: 'Auto',
    hint: 'Adaptive routing',
    icon: Zap,
  },
  {
    id: 'single',
    label: 'Single Agent',
    shortLabel: 'Single',
    hint: '1 focused specialist',
    icon: Bot,
  },
  {
    id: 'parallel',
    label: 'Parallel Team',
    shortLabel: 'Parallel',
    hint: 'Concurrent specialists',
    icon: Workflow,
  },
  {
    id: 'sequential',
    label: 'Sequential Team',
    shortLabel: 'Sequential',
    hint: 'Ordered workflow',
    icon: Layers,
  },
  {
    id: 'consensus',
    label: 'Consensus Team',
    shortLabel: 'Consensus',
    hint: 'Cross-checked QA',
    icon: Check,
  },
];

const REVIEW_OPTIONS: Array<{ id: ReviewMode; label: string }> = [
  { id: 'none', label: 'None (Fastest)' },
  { id: 'single', label: 'Single Auditor' },
  { id: 'multiple', label: 'Multiple Parallel Judges' },
  { id: 'peer', label: 'Peer Review' },
  { id: 'hybrid', label: 'Hybrid (Peer + Auditor)' },
];

function getWorkspaceIcon(id: string) {
  switch (id) {
    case 'ws-software-engineering':
      return Code;
    case 'ws-research-intelligence':
      return Search;
    case 'ws-business-entrepreneurship':
      return Briefcase;
    case 'ws-creative-studio':
      return Palette;
    case 'ws-education':
      return GraduationCap;
    case 'ws-general-intelligence':
      return Sparkles;
    default:
      return Cpu;
  }
}

export function WorkspaceSelector({
  workspaces,
  agents,
  activeWorkspaceId,
  activeMode,
  onSelectWorkspace,
  onSelectMode,
  onWorkspacesChanged,
  disabled = false,
}: WorkspaceSelectorProps) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [managerOpen, setManagerOpen] = useState(false);
  const [editingWsId, setEditingWsId] = useState<string | null>(null);
  const [formName, setFormName] = useState('');
  const [formDesc, setFormDesc] = useState('');
  const [formAgents, setFormAgents] = useState<string[]>(['agent-architect', 'agent-researcher']);
  const [formMode, setFormMode] = useState<OrchestrationMode>('auto');
  const [formReview, setFormReview] = useState<ReviewMode>('single');
  const [formTools, setFormTools] = useState<WorkspaceToolPermission[]>(
    ALL_WORKSPACE_TOOLS.map((t) => t.id)
  );
  const [formMaxAgents, setFormMaxAgents] = useState(DEFAULT_WORKSPACE_LIMITS.maxAgents);
  const [formMaxConc, setFormMaxConc] = useState(DEFAULT_WORKSPACE_LIMITS.maxConcurrentCalls);
  const [formMaxBudget, setFormMaxBudget] = useState(DEFAULT_WORKSPACE_LIMITS.maxBudgetUsd);
  const [formMaxReviews, setFormMaxReviews] = useState(DEFAULT_WORKSPACE_LIMITS.maxReviews);
  const [formCustomInstructions, setFormCustomInstructions] = useState('');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Inline custom agent builder state
  const [showNewAgent, setShowNewAgent] = useState(false);
  const [newAgentName, setNewAgentName] = useState('');
  const [newAgentRole, setNewAgentRole] = useState('');
  const [newAgentInstructions, setNewAgentInstructions] = useState('');

  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!popoverOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setPopoverOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPopoverOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [popoverOpen]);

  const activeWorkspace =
    workspaces.find((w) => w.id === activeWorkspaceId) || workspaces[0];
  const activeModeMeta = MODE_OPTIONS.find((m) => m.id === activeMode) || MODE_OPTIONS[0];
  const ActiveWsIcon = getWorkspaceIcon(activeWorkspace?.id || '');

  const loadWorkspaceIntoForm = (ws: AgentWorkspace | null) => {
    setErrorMsg('');
    if (!ws) {
      setEditingWsId(null);
      setFormName('');
      setFormDesc('');
      setFormAgents(['agent-architect', 'agent-researcher', 'agent-auditor']);
      setFormMode('auto');
      setFormReview('single');
      setFormTools(ALL_WORKSPACE_TOOLS.map((t) => t.id));
      setFormMaxAgents(DEFAULT_WORKSPACE_LIMITS.maxAgents);
      setFormMaxConc(DEFAULT_WORKSPACE_LIMITS.maxConcurrentCalls);
      setFormMaxBudget(DEFAULT_WORKSPACE_LIMITS.maxBudgetUsd);
      setFormMaxReviews(DEFAULT_WORKSPACE_LIMITS.maxReviews);
      setFormCustomInstructions('');
      return;
    }
    setEditingWsId(ws.isSystem ? null : ws.id);
    setFormName(ws.isSystem ? `${ws.name} (Custom)` : ws.name);
    setFormDesc(ws.description);
    setFormAgents(ws.activeAgentIds);
    setFormMode(ws.defaultMode);
    setFormReview(ws.reviewMode);
    setFormTools(ws.toolPermissions);
    setFormMaxAgents(ws.limits.maxAgents);
    setFormMaxConc(ws.limits.maxConcurrentCalls);
    setFormMaxBudget(ws.limits.maxBudgetUsd);
    setFormMaxReviews(ws.limits.maxReviews);
    setFormCustomInstructions(ws.customInstructions || '');
  };

  const handleOpenManager = (ws?: AgentWorkspace | null) => {
    setPopoverOpen(false);
    loadWorkspaceIntoForm(ws ?? activeWorkspace ?? null);
    setManagerOpen(true);
  };

  const handleSaveWorkspace = async () => {
    if (formName.trim().length < 2) {
      setErrorMsg('Workspace name must be at least 2 characters.');
      return;
    }
    if (formAgents.length === 0) {
      setErrorMsg('Select at least one active specialist agent.');
      return;
    }
    setSaving(true);
    setErrorMsg('');
    try {
      const payload = {
        name: formName.trim(),
        description: formDesc.trim(),
        activeAgentIds: formAgents,
        defaultMode: formMode,
        reviewMode: formReview,
        toolPermissions: formTools,
        limits: {
          maxAgents: formMaxAgents,
          maxConcurrentCalls: Math.min(formMaxConc, formMaxAgents),
          maxBudgetUsd: formMaxBudget,
          maxReviews: formMaxReviews,
        },
        customInstructions: formCustomInstructions.trim(),
      };
      const res = editingWsId
        ? await api.updateWorkspace(editingWsId, payload)
        : await api.createWorkspace(payload);
      await onWorkspacesChanged();
      onSelectWorkspace(res.workspace);
      setManagerOpen(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save workspace.');
    } finally {
      setSaving(false);
    }
  };

  const handleDuplicate = async (ws: AgentWorkspace) => {
    setSaving(true);
    setErrorMsg('');
    try {
      const res = await api.duplicateWorkspace(ws.id);
      await onWorkspacesChanged();
      onSelectWorkspace(res.workspace);
      loadWorkspaceIntoForm(res.workspace);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to duplicate workspace.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (ws: AgentWorkspace) => {
    setSaving(true);
    setErrorMsg('');
    try {
      await api.deleteWorkspace(ws.id);
      await onWorkspacesChanged();
      if (workspaces[0] && ws.id === activeWorkspaceId) {
        onSelectWorkspace(workspaces.find((w) => w.id !== ws.id) || workspaces[0]);
      }
      setEditingWsId(null);
      setManagerOpen(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to delete workspace.');
    } finally {
      setSaving(false);
    }
  };

  const handleCreateCustomAgent = async () => {
    if (newAgentName.trim().length < 2 || newAgentRole.trim().length < 2) {
      setErrorMsg('Agent name and role require at least 2 characters.');
      return;
    }
    setSaving(true);
    setErrorMsg('');
    try {
      const res = await api.createAgent({
        name: newAgentName.trim(),
        role: newAgentRole.trim(),
        systemInstructions:
          newAgentInstructions.trim() || `Act as ${newAgentName.trim()} (${newAgentRole.trim()}).`,
      });
      await onWorkspacesChanged();
      setFormAgents((prev) => Array.from(new Set([...prev, res.agent.id])));
      setShowNewAgent(false);
      setNewAgentName('');
      setNewAgentRole('');
      setNewAgentInstructions('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to create custom agent.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="relative" ref={popoverRef}>
      {/* Compact Header Trigger Button */}
      <button
        type="button"
        disabled={disabled}
        onClick={() => setPopoverOpen((v) => !v)}
        aria-expanded={popoverOpen}
        aria-label="Select Agent Workspace and Orchestration Mode"
        className="inline-flex h-9 sm:h-10 items-center gap-1.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] px-2.5 sm:px-3 text-xs font-medium text-zinc-900 dark:text-zinc-100 hover:bg-zinc-50 dark:hover:bg-zinc-800/80 transition-all shadow-xs max-w-[120px] sm:max-w-[180px]"
      >
        <span className="flex h-5 w-5 items-center justify-center rounded-md bg-blue-500/10 text-blue-600 dark:text-blue-400 shrink-0">
          <ActiveWsIcon className="h-3 w-3" />
        </span>
        <span className="truncate">{activeWorkspace?.name || 'General Intelligence'}</span>
        <ChevronDown className="h-3 w-3 text-zinc-400 shrink-0 ml-auto" />
      </button>

      {/* Clean Modal / Bottom Sheet Popover (Fully expanded, spacious, and readable) */}
      {popoverOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Agent Workspaces & Execution Strategy"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-3 sm:p-6 animate-in fade-in duration-150"
        >
          <div
            className="w-full sm:max-w-2xl max-h-[88vh] overflow-y-auto rounded-2xl sm:rounded-3xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#121216] shadow-2xl p-5 sm:p-6 space-y-5 animate-in zoom-in-95 duration-150"
          >
            {/* Header */}
            <div className="flex items-center justify-between pb-3.5 border-b border-zinc-200 dark:border-zinc-800">
              <div className="flex items-center gap-2.5">
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400">
                  <Bot className="h-4 w-4" />
                </span>
                <div>
                  <h2 className="text-sm sm:text-base font-semibold text-zinc-900 dark:text-zinc-100">
                    Agent Workspaces & Execution Strategy
                  </h2>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    Select a specialist workspace and multi-agent coordination mode.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPopoverOpen(false)}
                aria-label="Close agents popover"
                className="inline-flex h-8 w-8 items-center justify-center rounded-xl text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Execution Mode Selector */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Execution Strategy
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {MODE_OPTIONS.map((mode) => {
                  const selected = activeMode === mode.id;
                  const ModeIcon = mode.icon;
                  return (
                    <button
                      key={mode.id}
                      type="button"
                      onClick={() => {
                        onSelectMode(mode.id);
                        setPopoverOpen(false);
                      }}
                      title={mode.hint}
                      className={`flex flex-col items-start p-3 rounded-xl border text-left transition-all ${
                        selected
                          ? 'border-blue-500 bg-blue-500/10 text-blue-700 dark:text-blue-300 shadow-xs'
                          : 'border-zinc-200 dark:border-zinc-800 bg-zinc-50/50 dark:bg-[#16161a] text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                      }`}
                    >
                      <div className="flex items-center justify-between w-full mb-1">
                        <ModeIcon className={`h-4 w-4 ${selected ? 'text-blue-600 dark:text-blue-400' : 'text-zinc-400'}`} />
                        {selected && <Check className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />}
                      </div>
                      <span className="font-semibold text-xs text-zinc-900 dark:text-zinc-100">{mode.label}</span>
                      <span className="text-[10px] text-zinc-500 dark:text-zinc-400 truncate w-full">{mode.hint}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Workspace Cards */}
            <div className="border-t border-zinc-200 dark:border-zinc-800 pt-4">
              <div className="flex items-center justify-between mb-3">
                <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Available Workspaces ({workspaces.length})
                </span>
                <button
                  type="button"
                  onClick={() => handleOpenManager(null)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Create custom workspace
                </button>
              </div>

              <div className="space-y-2.5 max-h-[380px] overflow-y-auto pr-1">
                {workspaces.map((ws) => {
                  const isSelected = ws.id === activeWorkspace?.id;
                  const WsIcon = getWorkspaceIcon(ws.id);
                  const qaText =
                    ws.reviewMode === 'none'
                      ? 'Fast pass (No QA)'
                      : ws.reviewMode === 'single'
                      ? 'Single Judge QA'
                      : ws.reviewMode === 'hybrid'
                      ? 'Hybrid Peer QA'
                      : 'Multiple Parallel Judges';

                  return (
                    <div
                      key={ws.id}
                      className={`flex items-start justify-between gap-3 rounded-2xl border p-3.5 transition-all ${
                        isSelected
                          ? 'border-blue-500 bg-blue-500/10 shadow-xs ring-1 ring-blue-500/20'
                          : 'border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#151519] hover:border-zinc-300 dark:hover:border-zinc-700'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onSelectWorkspace(ws);
                          setPopoverOpen(false);
                        }}
                        className="min-w-0 flex-1 text-left flex items-start gap-3.5"
                      >
                        <span className={`flex h-10 w-10 items-center justify-center rounded-xl shrink-0 mt-0.5 ${
                          isSelected
                            ? 'bg-blue-600 text-white shadow-sm'
                            : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300'
                        }`}>
                          <WsIcon className="h-5 w-5" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-sm text-zinc-900 dark:text-zinc-100 truncate">
                              {ws.name}
                            </span>
                            {!ws.isSystem && (
                              <span className="rounded bg-blue-500/10 px-2 py-0.5 text-[10px] font-mono text-blue-600 dark:text-blue-400 shrink-0 font-medium">
                                Custom
                              </span>
                            )}
                            {isSelected && (
                              <span className="ml-auto inline-flex items-center gap-1 rounded-full bg-blue-500/20 px-2.5 py-0.5 text-[11px] font-medium text-blue-600 dark:text-blue-300">
                                <Check className="h-3 w-3" /> Active
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-zinc-600 dark:text-zinc-300 mt-1 line-clamp-2 leading-relaxed">
                            {ws.description}
                          </p>
                          <div className="flex items-center gap-2 text-[11px] text-zinc-400 mt-2">
                            <span className="font-medium text-zinc-700 dark:text-zinc-300">{ws.activeAgentIds.length} specialist agents</span>
                            <span>·</span>
                            <span>{qaText}</span>
                          </div>
                        </div>
                      </button>

                      <div className="flex items-center gap-1.5 shrink-0 pt-1">
                        <button
                          type="button"
                          onClick={() => handleOpenManager(ws)}
                          title={ws.isSystem ? 'Duplicate & customize workspace' : 'Edit custom workspace'}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-800/80 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors"
                        >
                          <Settings2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Workspace Configuration Modal */}
      {managerOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Configure Agent Workspace"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-3 sm:p-6 animate-in fade-in duration-150"
        >
          <div className="flex max-h-[90dvh] w-full max-w-2xl flex-col rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#121216] shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between border-b border-zinc-200 dark:border-zinc-800 px-4 sm:px-6 py-4">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400">
                  <Layers className="h-4 w-4" />
                </span>
                <h2 className="text-sm sm:text-base font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                  {editingWsId ? 'Edit Custom Workspace' : 'Create Custom Agent Workspace'}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setManagerOpen(false)}
                aria-label="Close workspace editor"
                className="inline-flex h-8 w-8 items-center justify-center rounded-xl text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-5 text-xs">
              {errorMsg && (
                <div className="rounded-xl border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-3.5 py-2.5 text-red-700 dark:text-red-300">
                  {errorMsg}
                </div>
              )}

              {/* Quick Switch / Duplicate existing custom workspaces */}
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-zinc-200 dark:border-zinc-800">
                <span className="text-zinc-500 dark:text-zinc-400">
                  {editingWsId
                    ? 'Editing your custom workspace.'
                    : 'Configure your agents, QA review mode, tools, and guardrails.'}
                </span>
                {activeWorkspace && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleDuplicate(activeWorkspace)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 px-3 py-1.5 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    Duplicate "{activeWorkspace.name}"
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block font-medium text-zinc-700 dark:text-zinc-300 mb-1.5">
                    Workspace Name
                  </label>
                  <input
                    type="text"
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    placeholder="e.g., FinTech Build Squad"
                    className="w-full rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#18181c] px-3.5 py-2.5 text-sm text-zinc-900 dark:text-zinc-100 focus:border-blue-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block font-medium text-zinc-700 dark:text-zinc-300 mb-1.5">
                    Description
                  </label>
                  <input
                    type="text"
                    value={formDesc}
                    onChange={(e) => setFormDesc(e.target.value)}
                    placeholder="Purpose and focus of this workspace"
                    className="w-full rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#18181c] px-3.5 py-2.5 text-sm text-zinc-900 dark:text-zinc-100 focus:border-blue-500 focus:outline-none"
                  />
                </div>
              </div>

              {/* Execution & Review Strategy */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block font-medium text-zinc-700 dark:text-zinc-300 mb-1.5">
                    Default Collaboration Mode
                  </label>
                  <select
                    value={formMode}
                    onChange={(e) => setFormMode(e.target.value as OrchestrationMode)}
                    className="w-full rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#18181c] px-3.5 py-2.5 text-sm text-zinc-900 dark:text-zinc-100"
                  >
                    {MODE_OPTIONS.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label} — {m.hint}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-medium text-zinc-700 dark:text-zinc-300 mb-1.5">
                    Judge / QA Review Mode
                  </label>
                  <select
                    value={formReview}
                    onChange={(e) => setFormReview(e.target.value as ReviewMode)}
                    className="w-full rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#18181c] px-3.5 py-2.5 text-sm text-zinc-900 dark:text-zinc-100"
                  >
                    {REVIEW_OPTIONS.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Active Specialist Agents */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="font-semibold text-zinc-800 dark:text-zinc-200">
                    Active Specialist Agents ({formAgents.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowNewAgent((v) => !v)}
                    className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline font-medium"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {showNewAgent ? 'Cancel new agent' : 'Create custom agent'}
                  </button>
                </div>

                {showNewAgent && (
                  <div className="mb-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#18181c] p-3.5 space-y-2.5">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <input
                        type="text"
                        value={newAgentName}
                        onChange={(e) => setNewAgentName(e.target.value)}
                        placeholder="Agent name (e.g., Legal Reviewer)"
                        className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#121216] px-3 py-2 text-xs"
                      />
                      <input
                        type="text"
                        value={newAgentRole}
                        onChange={(e) => setNewAgentRole(e.target.value)}
                        placeholder="Role (e.g., Contract & Regulatory Analyst)"
                        className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#121216] px-3 py-2 text-xs"
                      />
                    </div>
                    <textarea
                      rows={2}
                      value={newAgentInstructions}
                      onChange={(e) => setNewAgentInstructions(e.target.value)}
                      placeholder="System instructions for this specialist..."
                      className="w-full rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#121216] px-3 py-2 text-xs"
                    />
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleCreateCustomAgent()}
                      className="rounded-xl bg-blue-600 hover:bg-blue-500 text-white px-3.5 py-2 text-xs font-medium transition-colors"
                    >
                      Save Specialist Agent
                    </button>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {agents.map((agent) => {
                    const checked = formAgents.includes(agent.id);
                    return (
                      <label
                        key={agent.id}
                        className={`flex items-start gap-2.5 rounded-xl border p-3 cursor-pointer transition-all ${
                          checked
                            ? 'border-blue-500/60 bg-blue-500/5 ring-1 ring-blue-500/20'
                            : 'border-zinc-200 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-900'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setFormAgents((prev) => Array.from(new Set([...prev, agent.id])));
                            } else {
                              setFormAgents((prev) => prev.filter((id) => id !== agent.id));
                            }
                          }}
                          className="mt-0.5 accent-blue-600 h-4 w-4 rounded"
                        />
                        <div className="min-w-0">
                          <div className="font-semibold text-zinc-900 dark:text-zinc-100">
                            {agent.name}
                          </div>
                          <div className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate mt-0.5">
                            {agent.role}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Tool Permissions */}
              <div>
                <span className="block font-semibold text-zinc-800 dark:text-zinc-200 mb-2">
                  Workspace Tool Permissions
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {ALL_WORKSPACE_TOOLS.map((tool) => {
                    const checked = formTools.includes(tool.id);
                    return (
                      <label
                        key={tool.id}
                        className="flex items-start gap-2.5 rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-900 transition-colors"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setFormTools((prev) => Array.from(new Set([...prev, tool.id])));
                            } else {
                              setFormTools((prev) => prev.filter((id) => id !== tool.id));
                            }
                          }}
                          className="mt-0.5 accent-blue-600 h-4 w-4 rounded"
                        />
                        <div className="min-w-0">
                          <div className="font-semibold text-zinc-800 dark:text-zinc-200">
                            {tool.label}
                          </div>
                          <div className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate mt-0.5">
                            {tool.description}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Execution & Cost Guardrails */}
              <div>
                <span className="block font-semibold text-zinc-800 dark:text-zinc-200 mb-2">
                  Cost & Concurrency Guardrails
                </span>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 font-mono tabular-nums">
                  <label className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 bg-zinc-50 dark:bg-[#18181c]">
                    <span className="block text-[10px] font-sans text-zinc-500">Max Agents</span>
                    <input
                      type="number"
                      min={1}
                      max={10}
                      value={formMaxAgents}
                      onChange={(e) => setFormMaxAgents(Math.max(1, Math.min(10, Number(e.target.value) || 1)))}
                      className="mt-1 w-full bg-transparent text-sm font-semibold text-zinc-900 dark:text-zinc-100 focus:outline-none"
                    />
                  </label>
                  <label className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 bg-zinc-50 dark:bg-[#18181c]">
                    <span className="block text-[10px] font-sans text-zinc-500">Concurrency</span>
                    <input
                      type="number"
                      min={1}
                      max={6}
                      value={formMaxConc}
                      onChange={(e) => setFormMaxConc(Math.max(1, Math.min(6, Number(e.target.value) || 1)))}
                      className="mt-1 w-full bg-transparent text-sm font-semibold text-zinc-900 dark:text-zinc-100 focus:outline-none"
                    />
                  </label>
                  <label className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 bg-zinc-50 dark:bg-[#18181c]">
                    <span className="block text-[10px] font-sans text-zinc-500">Budget Cap ($)</span>
                    <input
                      type="number"
                      min={0.01}
                      max={2.5}
                      step={0.05}
                      value={formMaxBudget}
                      onChange={(e) => setFormMaxBudget(Math.max(0.01, Math.min(2.5, Number(e.target.value) || 0.25)))}
                      className="mt-1 w-full bg-transparent text-sm font-semibold text-zinc-900 dark:text-zinc-100 focus:outline-none"
                    />
                  </label>
                  <label className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 bg-zinc-50 dark:bg-[#18181c]">
                    <span className="block text-[10px] font-sans text-zinc-500">Max Reviews</span>
                    <input
                      type="number"
                      min={0}
                      max={3}
                      value={formMaxReviews}
                      onChange={(e) => setFormMaxReviews(Math.max(0, Math.min(3, Number(e.target.value) || 0)))}
                      className="mt-1 w-full bg-transparent text-sm font-semibold text-zinc-900 dark:text-zinc-100 focus:outline-none"
                    />
                  </label>
                </div>
              </div>

              <div>
                <label className="block font-semibold text-zinc-800 dark:text-zinc-200 mb-1.5">
                  Workspace Instructions (Optional)
                </label>
                <textarea
                  rows={2}
                  value={formCustomInstructions}
                  onChange={(e) => setFormCustomInstructions(e.target.value)}
                  placeholder="Domain rules, formatting standards, or audience preferences for all agents in this workspace..."
                  className="w-full rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#18181c] px-3.5 py-2.5 text-xs text-zinc-900 dark:text-zinc-100 focus:border-blue-500 focus:outline-none"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-200 dark:border-zinc-800 px-4 sm:px-6 py-4 bg-zinc-50/70 dark:bg-[#151519]">
              <div>
                {editingWsId && activeWorkspace && !activeWorkspace.isSystem && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleDelete(activeWorkspace)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-red-300 dark:border-red-900/70 px-3.5 py-2 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete Workspace
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setManagerOpen(false)}
                  className="rounded-xl border border-zinc-200 dark:border-zinc-800 px-4 py-2 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSaveWorkspace()}
                  className="rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white px-5 py-2 text-xs font-semibold transition-colors shadow-sm"
                >
                  {saving ? 'Saving...' : editingWsId ? 'Save Changes' : 'Create Workspace'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
