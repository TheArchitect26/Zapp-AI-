import {
  Bot,
  Briefcase,
  Check,
  Code,
  Copy,
  Cpu,
  GraduationCap,
  HelpCircle,
  Layers,
  Palette,
  Plus,
  Search,
  Settings,
  Sparkles,
  Trash2,
  Users,
  Workflow,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type TouchEvent } from 'react';
import { api } from '../lib/api';
import type {
  AgentDefinition,
  AgentWorkspace,
  OrchestrationMode,
  ReviewMode,
  WorkspaceToolPermission,
} from '../types';
import { ALL_WORKSPACE_TOOLS, DEFAULT_WORKSPACE_LIMITS } from '../types';

export interface WorkspaceSheetProps {
  open: boolean;
  onClose: () => void;
  workspaces: AgentWorkspace[];
  agents: AgentDefinition[];
  activeWorkspaceId: string;
  activeMode: OrchestrationMode;
  onSelectWorkspace: (workspace: AgentWorkspace) => void;
  onSelectMode: (mode: OrchestrationMode) => void;
  onWorkspacesChanged: () => Promise<void>;
}

const RECENT_WORKSPACES_KEY = 'zapp_recent_workspaces_v1';

const MODE_OPTIONS: Array<{
  id: OrchestrationMode;
  label: string;
  hint: string;
}> = [
  { id: 'auto', label: 'Auto', hint: 'Adaptive routing' },
  { id: 'single', label: 'Single', hint: '1 specialist' },
  { id: 'parallel', label: 'Parallel', hint: 'Run together' },
  { id: 'sequential', label: 'Sequential', hint: 'Step-by-step' },
  { id: 'consensus', label: 'Consensus', hint: 'Cross-checked QA' },
];

const REVIEW_OPTIONS: Array<{ id: ReviewMode; label: string }> = [
  { id: 'none', label: 'None (Fastest)' },
  { id: 'single', label: 'Single judge' },
  { id: 'multiple', label: 'Multiple judges' },
  { id: 'peer', label: 'Peer review' },
  { id: 'hybrid', label: 'Peer + single judge' },
];

function getQualityCheckInfo(reviewMode: ReviewMode): {
  label: string;
  explanation: string;
} {
  switch (reviewMode) {
    case 'none':
      return {
        label: 'Quality check: None',
        explanation: 'Fastest direct output with no extra review pass.',
      };
    case 'single':
      return {
        label: 'Quality check: Single judge',
        explanation: 'One independent AI reviewer checks accuracy and safety before replying.',
      };
    case 'multiple':
      return {
        label: 'Quality check: Multiple judges',
        explanation: 'Multiple AI reviewers cross-check facts, logic, and edge cases in parallel.',
      };
    case 'peer':
      return {
        label: 'Quality check: Peer review',
        explanation: 'Specialist agents critique and refine each other’s work before synthesis.',
      };
    case 'hybrid':
      return {
        label: 'Quality check: Peer + judge',
        explanation: 'Specialists cross-check each other, then a final judge verifies the result.',
      };
    default:
      return {
        label: 'Quality check: Standard',
        explanation: 'Verifies answer completeness before final delivery.',
      };
  }
}

export function getWorkspaceIcon(id: string) {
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

function getAgentInitials(name: string): string {
  const words = name.trim().split(/\s+/);
  if (words.length >= 2) return `${words[0][0]}${words[1][0]}`.toUpperCase();
  return name.slice(0, 2).toUpperCase();
}

function readRecentIds(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_WORKSPACES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function recordRecentId(id: string): string[] {
  const prev = readRecentIds().filter((item) => item !== id);
  const next = [id, ...prev].slice(0, 5);
  try {
    localStorage.setItem(RECENT_WORKSPACES_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota issues
  }
  return next;
}

export function WorkspaceSheet({
  open,
  onClose,
  workspaces,
  agents,
  activeWorkspaceId,
  activeMode,
  onSelectWorkspace,
  onSelectMode,
  onWorkspacesChanged,
}: WorkspaceSheetProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedDescIds, setExpandedDescIds] = useState<Record<string, boolean>>({});
  const [expandedAgentIds, setExpandedAgentIds] = useState<Record<string, boolean>>({});
  const [openTooltipId, setOpenTooltipId] = useState<string | null>(null);
  const [recentIds, setRecentIds] = useState<string[]>(() => readRecentIds());

  // Swipe-down gesture state
  const [dragY, setDragY] = useState(0);
  const touchStartYRef = useRef<number | null>(null);

  // Configuration Modal State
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

  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) {
      setDragY(0);
      setOpenTooltipId(null);
      return;
    }
    setRecentIds(readRecentIds());
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !managerOpen) onClose();
    };
    document.addEventListener('keydown', handleEsc);
    return () => document.removeEventListener('keydown', handleEsc);
  }, [open, managerOpen, onClose]);

  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.id === activeWorkspaceId) || workspaces[0],
    [workspaces, activeWorkspaceId]
  );

  const agentMap = useMemo(() => {
    const map = new Map<string, AgentDefinition>();
    for (const ag of agents) map.set(ag.id, ag);
    return map;
  }, [agents]);

  const filteredWorkspaces = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = q
      ? workspaces.filter((ws) => {
          const nameMatch = ws.name.toLowerCase().includes(q);
          const descMatch = ws.description.toLowerCase().includes(q);
          const agentMatch = ws.activeAgentIds.some((id) => {
            const ag = agentMap.get(id);
            return ag ? `${ag.name} ${ag.role}`.toLowerCase().includes(q) : false;
          });
          return nameMatch || descMatch || agentMatch;
        })
      : workspaces;

    // Pin the active workspace at the top when not searching, or preserve active-first ordering
    return [...list].sort((a, b) => {
      if (a.id === activeWorkspace?.id) return -1;
      if (b.id === activeWorkspace?.id) return 1;
      return 0;
    });
  }, [workspaces, searchQuery, agentMap, activeWorkspace?.id]);

  const recentWorkspaces = useMemo(() => {
    if (searchQuery.trim()) return [];
    const byId = new Map(workspaces.map((w) => [w.id, w]));
    return recentIds
      .filter((id) => id !== activeWorkspace?.id && byId.has(id))
      .map((id) => byId.get(id)!)
      .slice(0, 3);
  }, [workspaces, recentIds, activeWorkspace?.id, searchQuery]);

  const handleSelectWs = (ws: AgentWorkspace) => {
    setRecentIds(recordRecentId(ws.id));
    onSelectWorkspace(ws);
    onClose();
  };

  const handleTouchStart = (e: TouchEvent) => {
    touchStartYRef.current = e.touches[0]?.clientY ?? null;
  };

  const handleTouchMove = (e: TouchEvent) => {
    if (touchStartYRef.current === null) return;
    const currentY = e.touches[0]?.clientY ?? touchStartYRef.current;
    const delta = currentY - touchStartYRef.current;
    if (delta > 0) {
      setDragY(delta);
    }
  };

  const handleTouchEnd = () => {
    if (dragY > 90) {
      setDragY(0);
      touchStartYRef.current = null;
      onClose();
    } else {
      setDragY(0);
      touchStartYRef.current = null;
    }
  };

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
    loadWorkspaceIntoForm(ws ?? null);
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
      setRecentIds(recordRecentId(res.workspace.id));
      onSelectWorkspace(res.workspace);
      setManagerOpen(false);
      onClose();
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

  if (!open && !managerOpen) return null;

  return (
    <>
      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Choose workspace"
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center"
        >
          {/* Dimmed backdrop — tap outside to close */}
          <div
            onClick={onClose}
            aria-hidden="true"
            className="fixed inset-0 bg-black/65 backdrop-blur-xs transition-opacity duration-200"
          />

          {/* Bottom Sheet (~85% height on mobile, centered panel on desktop) */}
          <div
            style={{
              transform: dragY > 0 ? `translateY(${dragY}px)` : undefined,
              transition: dragY > 0 ? 'none' : 'transform 180ms cubic-bezier(0.16, 1, 0.3, 1)',
            }}
            className="relative z-10 flex w-full sm:max-w-xl h-[85dvh] sm:h-auto sm:max-h-[85dvh] flex-col rounded-t-[24px] sm:rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-sheet)] text-[var(--zapp-text-primary)] shadow-2xl overflow-hidden"
          >
            {/* Drag Handle + Sticky Top Bar */}
            <div
              onTouchStart={handleTouchStart}
              onTouchMove={handleTouchMove}
              onTouchEnd={handleTouchEnd}
              className="shrink-0 border-b border-[var(--zapp-border)] bg-[var(--zapp-bg-sheet)] px-4 pt-2 pb-4"
            >
              <div className="flex justify-center pb-2" aria-hidden="true">
                <div className="h-1.5 w-10 rounded-full bg-zinc-300 dark:bg-zinc-700" />
              </div>

              <div className="flex items-center justify-between gap-2 mb-3">
                <h2 className="font-display text-lg font-semibold tracking-tight text-[var(--zapp-text-primary)]">
                  Choose workspace
                </h2>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close workspace picker"
                  className="inline-flex h-11 w-11 items-center justify-center rounded-xl text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)] active:scale-95 transition-all"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              {/* Search Field */}
              <div className="relative">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[var(--zapp-text-muted)]" />
                <input
                  ref={searchInputRef}
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search workspaces or agents..."
                  aria-label="Search workspaces"
                  className="w-full min-h-[44px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] pl-10 pr-4 py-2.5 text-[15px] text-[var(--zapp-text-primary)] placeholder:text-[var(--zapp-text-muted)] focus:border-[#1F6FFF] focus:outline-none transition-colors"
                />
              </div>
            </div>

            {/* Single Unified Scroll Area */}
            <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
              {/* Orchestration Strategy Bar */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[13px] font-medium text-[var(--zapp-text-secondary)]">
                    Team coordination mode
                  </span>
                  <span className="text-[13px] text-[var(--zapp-text-muted)]">
                    {MODE_OPTIONS.find((m) => m.id === activeMode)?.hint}
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] p-1">
                  {MODE_OPTIONS.map((mode) => {
                    const isSelected = activeMode === mode.id;
                    return (
                      <button
                        key={mode.id}
                        type="button"
                        onClick={() => onSelectMode(mode.id)}
                        aria-pressed={isSelected}
                        className={`min-h-[40px] rounded-lg px-2 py-1.5 text-[13px] font-medium transition-all active:scale-[0.98] ${
                          isSelected
                            ? 'bg-[#1F6FFF] text-white shadow-xs'
                            : 'text-[var(--zapp-text-secondary)] hover:text-[var(--zapp-text-primary)]'
                        }`}
                      >
                        {mode.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Recently Used Row */}
              {recentWorkspaces.length > 0 && (
                <div>
                  <p className="text-[13px] font-medium text-[var(--zapp-text-secondary)] mb-2">
                    Recently used
                  </p>
                  <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
                    {recentWorkspaces.map((rw) => {
                      const RIcon = getWorkspaceIcon(rw.id);
                      return (
                        <button
                          key={rw.id}
                          type="button"
                          onClick={() => handleSelectWs(rw)}
                          className="inline-flex min-h-[44px] shrink-0 items-center gap-2 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-3 py-2 text-[13px] font-medium text-[var(--zapp-text-primary)] hover:border-[#1F6FFF]/60 active:scale-[0.98] transition-all"
                        >
                          <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-[#1F6FFF]/15 text-[#1F6FFF]">
                            <RIcon className="h-3.5 w-3.5" />
                          </span>
                          <span>{rw.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Workspace Cards */}
              {filteredWorkspaces.length === 0 ? (
                <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-6 text-center">
                  <p className="text-[15px] font-medium text-[var(--zapp-text-primary)]">
                    No matching workspaces
                  </p>
                  <p className="mt-1 text-[13px] text-[var(--zapp-text-secondary)]">
                    Try another search term or create a custom workspace below.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredWorkspaces.map((ws) => {
                    const isSelected = ws.id === activeWorkspace?.id;
                    const WsIcon = getWorkspaceIcon(ws.id);
                    const isDescExpanded = Boolean(expandedDescIds[ws.id]);
                    const isAgentsExpanded = Boolean(expandedAgentIds[ws.id]);
                    const isTooltipOpen = openTooltipId === ws.id;
                    const qa = getQualityCheckInfo(ws.reviewMode);
                    const resolvedAgents = ws.activeAgentIds
                      .map((id) => agentMap.get(id))
                      .filter((a): a is AgentDefinition => Boolean(a));
                    const canShowReadMore = ws.description.length > 72;

                    return (
                      <div
                        key={ws.id}
                        className={`rounded-2xl border p-4 transition-all duration-150 ${
                          isSelected
                            ? 'border-[#1F6FFF] bg-[#1F6FFF]/8 ring-1 ring-[#1F6FFF]/30'
                            : 'border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] hover:border-[var(--zapp-border-strong)]'
                        }`}
                      >
                        {/* Top row: Icon + Full Name + Selected Check Badge */}
                        <div className="flex items-start gap-3">
                          <button
                            type="button"
                            onClick={() => handleSelectWs(ws)}
                            className="flex flex-1 min-w-0 items-start gap-3 text-left active:scale-[0.99] transition-transform"
                          >
                            <span
                              className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${
                                isSelected
                                  ? 'bg-[#1F6FFF] text-white'
                                  : 'bg-[#1F6FFF]/14 text-[#1F6FFF]'
                              }`}
                            >
                              <WsIcon className="h-5 w-5" />
                            </span>

                            <div className="min-w-0 flex-1">
                              <div className="flex items-start justify-between gap-2">
                                <h3 className="text-[15px] font-semibold leading-snug text-[var(--zapp-text-primary)] line-clamp-2">
                                  {ws.name}
                                  {!ws.isSystem && (
                                    <span className="ml-2 inline-block align-middle text-[12px] font-normal text-[#1F6FFF]">
                                      · Custom
                                    </span>
                                  )}
                                </h3>
                              </div>
                              {isSelected && (
                                <p className="mt-0.5 text-[13px] font-medium text-[#1F6FFF]">
                                  Pinned active workspace
                                </p>
                              )}
                            </div>
                          </button>

                          {isSelected && (
                            <span
                              aria-label="Selected workspace"
                              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#1F6FFF] text-white"
                            >
                              <Check className="h-4 w-4 stroke-[2.5]" />
                            </span>
                          )}
                        </div>

                        {/* Description (2 lines + Read more toggle) */}
                        <div className="mt-2.5 pl-14">
                          <p
                            className={`text-[14px] leading-relaxed text-[var(--zapp-text-secondary)] ${
                              isDescExpanded ? '' : 'line-clamp-2'
                            }`}
                          >
                            {ws.description || 'Custom multi-agent workspace tailored to your workflow.'}
                          </p>
                          {canShowReadMore && (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedDescIds((prev) => ({
                                  ...prev,
                                  [ws.id]: !prev[ws.id],
                                }))
                              }
                              className="mt-1 inline-flex min-h-[32px] items-center text-[13px] font-medium text-[#1F6FFF] hover:underline"
                            >
                              {isDescExpanded ? 'Show less' : 'Read more'}
                            </button>
                          )}

                          {/* Interactive Metadata Chips + Configure Button */}
                          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedAgentIds((prev) => ({
                                    ...prev,
                                    [ws.id]: !prev[ws.id],
                                  }))
                                }
                                aria-expanded={isAgentsExpanded}
                                className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[13px] font-medium transition-colors ${
                                  isAgentsExpanded
                                    ? 'border-[#1F6FFF] bg-[#1F6FFF]/12 text-[#1F6FFF]'
                                    : 'border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] text-[var(--zapp-text-primary)] hover:border-[var(--zapp-border-strong)]'
                                }`}
                              >
                                <Users className="h-3.5 w-3.5" />
                                <span className="tabular-nums">{ws.activeAgentIds.length} agents</span>
                              </button>

                              <button
                                type="button"
                                onClick={() =>
                                  setOpenTooltipId((prev) => (prev === ws.id ? null : ws.id))
                                }
                                aria-expanded={isTooltipOpen}
                                title={qa.explanation}
                                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-2.5 py-1 text-[13px] text-[var(--zapp-text-secondary)] hover:text-[var(--zapp-text-primary)] transition-colors"
                              >
                                <span>{qa.label}</span>
                                <HelpCircle className="h-3.5 w-3.5 shrink-0 opacity-80" />
                              </button>
                            </div>

                            <button
                              type="button"
                              onClick={() => handleOpenManager(ws)}
                              aria-label={`Configure ${ws.name}`}
                              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3 py-2 text-[13px] font-medium text-[var(--zapp-text-primary)] hover:border-[var(--zapp-border-strong)] active:scale-95 transition-all"
                            >
                              <Settings className="h-4 w-4" />
                              <span>Configure</span>
                            </button>
                          </div>

                          {/* Quality check tooltip explanation */}
                          {isTooltipOpen && (
                            <div className="mt-2 rounded-xl border border-[#1F6FFF]/30 bg-[#1F6FFF]/10 px-3 py-2 text-[13px] text-[var(--zapp-text-primary)]">
                              {qa.explanation}
                            </div>
                          )}

                          {/* Expandable Agent Preview Row */}
                          {isAgentsExpanded && (
                            <div className="mt-3 pt-3 border-t border-[var(--zapp-border)]">
                              <p className="text-[12px] font-medium text-[var(--zapp-text-muted)] mb-2">
                                Active specialists in this workspace
                              </p>
                              <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
                                {resolvedAgents.length > 0 ? (
                                  resolvedAgents.map((agent) => (
                                    <div
                                      key={agent.id}
                                      className="flex shrink-0 items-center gap-2 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-2.5 py-1.5"
                                    >
                                      <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[#1F6FFF]/18 text-[11px] font-semibold text-[#1F6FFF]">
                                        {getAgentInitials(agent.name)}
                                      </span>
                                      <div className="min-w-0">
                                        <p className="text-[13px] font-medium text-[var(--zapp-text-primary)] whitespace-nowrap">
                                          {agent.name}
                                        </p>
                                        <p className="text-[11px] text-[var(--zapp-text-secondary)] whitespace-nowrap">
                                          {agent.role}
                                        </p>
                                      </div>
                                    </div>
                                  ))
                                ) : (
                                  <span className="text-[13px] text-[var(--zapp-text-secondary)]">
                                    {ws.activeAgentIds.length} configured specialist agents
                                  </span>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Pinned Bottom Action: + Create custom workspace */}
            <div className="shrink-0 border-t border-[var(--zapp-border)] bg-[var(--zapp-bg-sheet)] px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
              <button
                type="button"
                onClick={() => handleOpenManager(null)}
                className="flex w-full min-h-[48px] items-center justify-center gap-2 rounded-xl border border-[var(--zapp-border-strong)] bg-transparent px-4 py-2.5 text-[15px] font-medium text-[var(--zapp-text-primary)] hover:border-[#1F6FFF] hover:text-[#1F6FFF] active:scale-[0.99] transition-all"
              >
                <Plus className="h-4 w-4" />
                <span>Create custom workspace</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Full Workspace Configuration Modal */}
      {managerOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Configure Agent Workspace"
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 backdrop-blur-xs p-3 sm:p-6"
        >
          <div className="flex max-h-[90dvh] w-full max-w-2xl flex-col rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-sheet)] text-[var(--zapp-text-primary)] shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between border-b border-[var(--zapp-border)] px-4 sm:px-6 py-4">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#1F6FFF]/15 text-[#1F6FFF]">
                  <Layers className="h-4 w-4" />
                </span>
                <h2 className="font-display text-base font-semibold truncate">
                  {editingWsId ? 'Edit Custom Workspace' : 'Create Custom Workspace'}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setManagerOpen(false)}
                aria-label="Close workspace editor"
                className="inline-flex h-11 w-11 items-center justify-center rounded-xl text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)] transition-colors"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-5 text-[13px]">
              {errorMsg && (
                <div className="rounded-xl border border-red-400/50 bg-red-500/10 px-4 py-3 text-red-400">
                  {errorMsg}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[var(--zapp-border)]">
                <span className="text-[var(--zapp-text-secondary)]">
                  {editingWsId
                    ? 'Editing your custom workspace.'
                    : 'Configure agents, quality check mode, tools, and guardrails.'}
                </span>
                {activeWorkspace && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleDuplicate(activeWorkspace)}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-[var(--zapp-border)] px-3 py-1.5 hover:bg-[var(--zapp-bg-elevated)] transition-colors"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    Duplicate "{activeWorkspace.name}"
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block font-medium text-[var(--zapp-text-primary)] mb-1.5">
                    Workspace Name
                  </label>
                  <input
                    type="text"
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    placeholder="e.g., FinTech Build Squad"
                    className="w-full min-h-[44px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3.5 py-2.5 text-[15px] text-[var(--zapp-text-primary)] focus:border-[#1F6FFF] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block font-medium text-[var(--zapp-text-primary)] mb-1.5">
                    Description
                  </label>
                  <input
                    type="text"
                    value={formDesc}
                    onChange={(e) => setFormDesc(e.target.value)}
                    placeholder="Purpose and focus of this workspace"
                    className="w-full min-h-[44px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3.5 py-2.5 text-[15px] text-[var(--zapp-text-primary)] focus:border-[#1F6FFF] focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block font-medium text-[var(--zapp-text-primary)] mb-1.5">
                    Default Coordination Mode
                  </label>
                  <select
                    value={formMode}
                    onChange={(e) => setFormMode(e.target.value as OrchestrationMode)}
                    className="w-full min-h-[44px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3.5 py-2.5 text-[15px] text-[var(--zapp-text-primary)]"
                  >
                    {MODE_OPTIONS.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label} — {m.hint}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-medium text-[var(--zapp-text-primary)] mb-1.5">
                    Quality Check Mode
                  </label>
                  <select
                    value={formReview}
                    onChange={(e) => setFormReview(e.target.value as ReviewMode)}
                    className="w-full min-h-[44px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3.5 py-2.5 text-[15px] text-[var(--zapp-text-primary)]"
                  >
                    {REVIEW_OPTIONS.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="font-semibold text-[var(--zapp-text-primary)]">
                    Active Specialist Agents ({formAgents.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowNewAgent((v) => !v)}
                    className="inline-flex min-h-[36px] items-center gap-1 text-[#1F6FFF] hover:underline font-medium"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {showNewAgent ? 'Cancel new agent' : 'Create custom agent'}
                  </button>
                </div>

                {showNewAgent && (
                  <div className="mb-3.5 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] p-3.5 space-y-2.5">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <input
                        type="text"
                        value={newAgentName}
                        onChange={(e) => setNewAgentName(e.target.value)}
                        placeholder="Agent name (e.g., Legal Reviewer)"
                        className="min-h-[44px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-3 py-2 text-[14px]"
                      />
                      <input
                        type="text"
                        value={newAgentRole}
                        onChange={(e) => setNewAgentRole(e.target.value)}
                        placeholder="Role (e.g., Contract Analyst)"
                        className="min-h-[44px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-3 py-2 text-[14px]"
                      />
                    </div>
                    <textarea
                      rows={2}
                      value={newAgentInstructions}
                      onChange={(e) => setNewAgentInstructions(e.target.value)}
                      placeholder="System instructions for this specialist..."
                      className="w-full rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-3 py-2 text-[14px]"
                    />
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleCreateCustomAgent()}
                      className="min-h-[44px] rounded-xl bg-[#1F6FFF] hover:bg-[#145ce0] text-white px-4 py-2 text-[14px] font-medium transition-colors"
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
                            ? 'border-[#1F6FFF] bg-[#1F6FFF]/10'
                            : 'border-[var(--zapp-border)] hover:bg-[var(--zapp-bg-elevated)]'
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
                          className="mt-0.5 accent-[#1F6FFF] h-4 w-4 rounded"
                        />
                        <div className="min-w-0">
                          <div className="font-semibold text-[var(--zapp-text-primary)]">
                            {agent.name}
                          </div>
                          <div className="text-[12px] text-[var(--zapp-text-secondary)] mt-0.5">
                            {agent.role}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div>
                <span className="block font-semibold text-[var(--zapp-text-primary)] mb-2">
                  Workspace Tool Permissions
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {ALL_WORKSPACE_TOOLS.map((tool) => {
                    const checked = formTools.includes(tool.id);
                    return (
                      <label
                        key={tool.id}
                        className="flex items-start gap-2.5 rounded-xl border border-[var(--zapp-border)] p-3 cursor-pointer hover:bg-[var(--zapp-bg-elevated)] transition-colors"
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
                          className="mt-0.5 accent-[#1F6FFF] h-4 w-4 rounded"
                        />
                        <div className="min-w-0">
                          <div className="font-semibold text-[var(--zapp-text-primary)]">
                            {tool.label}
                          </div>
                          <div className="text-[12px] text-[var(--zapp-text-secondary)] mt-0.5">
                            {tool.description}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div>
                <span className="block font-semibold text-[var(--zapp-text-primary)] mb-2">
                  Cost & Concurrency Guardrails
                </span>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 font-mono tabular-nums">
                  <label className="rounded-xl border border-[var(--zapp-border)] p-3 bg-[var(--zapp-bg-elevated)]">
                    <span className="block text-[11px] font-sans text-[var(--zapp-text-secondary)]">Max Agents</span>
                    <input
                      type="number"
                      min={1}
                      max={10}
                      value={formMaxAgents}
                      onChange={(e) => setFormMaxAgents(Math.max(1, Math.min(10, Number(e.target.value) || 1)))}
                      className="mt-1 w-full bg-transparent text-[15px] font-semibold text-[var(--zapp-text-primary)] focus:outline-none"
                    />
                  </label>
                  <label className="rounded-xl border border-[var(--zapp-border)] p-3 bg-[var(--zapp-bg-elevated)]">
                    <span className="block text-[11px] font-sans text-[var(--zapp-text-secondary)]">Concurrency</span>
                    <input
                      type="number"
                      min={1}
                      max={6}
                      value={formMaxConc}
                      onChange={(e) => setFormMaxConc(Math.max(1, Math.min(6, Number(e.target.value) || 1)))}
                      className="mt-1 w-full bg-transparent text-[15px] font-semibold text-[var(--zapp-text-primary)] focus:outline-none"
                    />
                  </label>
                  <label className="rounded-xl border border-[var(--zapp-border)] p-3 bg-[var(--zapp-bg-elevated)]">
                    <span className="block text-[11px] font-sans text-[var(--zapp-text-secondary)]">Budget Cap ($)</span>
                    <input
                      type="number"
                      min={0.01}
                      max={2.5}
                      step={0.05}
                      value={formMaxBudget}
                      onChange={(e) => setFormMaxBudget(Math.max(0.01, Math.min(2.5, Number(e.target.value) || 0.25)))}
                      className="mt-1 w-full bg-transparent text-[15px] font-semibold text-[var(--zapp-text-primary)] focus:outline-none"
                    />
                  </label>
                  <label className="rounded-xl border border-[var(--zapp-border)] p-3 bg-[var(--zapp-bg-elevated)]">
                    <span className="block text-[11px] font-sans text-[var(--zapp-text-secondary)]">Max Reviews</span>
                    <input
                      type="number"
                      min={0}
                      max={3}
                      value={formMaxReviews}
                      onChange={(e) => setFormMaxReviews(Math.max(0, Math.min(3, Number(e.target.value) || 0)))}
                      className="mt-1 w-full bg-transparent text-[15px] font-semibold text-[var(--zapp-text-primary)] focus:outline-none"
                    />
                  </label>
                </div>
              </div>

              <div>
                <label className="block font-semibold text-[var(--zapp-text-primary)] mb-1.5">
                  Workspace Instructions (Optional)
                </label>
                <textarea
                  rows={2}
                  value={formCustomInstructions}
                  onChange={(e) => setFormCustomInstructions(e.target.value)}
                  placeholder="Domain rules, formatting standards, or audience preferences..."
                  className="w-full rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3.5 py-2.5 text-[14px] text-[var(--zapp-text-primary)] focus:border-[#1F6FFF] focus:outline-none"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--zapp-border)] px-4 sm:px-6 py-4 bg-[var(--zapp-bg-elevated)]">
              <div>
                {editingWsId && activeWorkspace && !activeWorkspace.isSystem && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleDelete(activeWorkspace)}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-red-400/50 px-3.5 py-2 text-[13px] font-medium text-red-400 hover:bg-red-500/10 transition-colors"
                  >
                    <Trash2 className="h-4 w-4" />
                    Delete Workspace
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setManagerOpen(false)}
                  className="min-h-[44px] rounded-xl border border-[var(--zapp-border)] px-4 py-2 text-[14px] font-medium text-[var(--zapp-text-primary)] hover:bg-[var(--zapp-bg-surface)] transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSaveWorkspace()}
                  className="min-h-[44px] rounded-xl bg-[#1F6FFF] hover:bg-[#145ce0] disabled:opacity-60 text-white px-5 py-2 text-[14px] font-semibold transition-colors shadow-xs"
                >
                  {saving ? 'Saving...' : editingWsId ? 'Save Changes' : 'Create Workspace'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
