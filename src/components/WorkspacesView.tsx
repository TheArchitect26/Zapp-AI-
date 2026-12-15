import {
  Activity,
  AlertTriangle,
  Archive,
  Bot,
  BookOpen,
  Briefcase,
  Check,
  Download,
  FileText,
  FolderOpen,
  LayoutDashboard,
  ListTodo,
  Menu,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import type {
  MasterWorkspaceItem,
  MasterWorkspaceType,
  WorkspaceDetailSnapshot,
  WorkspaceFeatureStatusInfo,
  WorkspaceTypeDefaultInfo,
} from '../types';
import {
  WorkspaceActivityUsagePanel,
  WorkspaceAgentsIntegrationsPanel,
  WorkspaceFilesArtifactsPanel,
  WorkspaceKnowledgePanel,
  WorkspaceSettingsPanel,
} from './WorkspaceSubPanels';
import { WorkspaceTasksPanel } from './WorkspaceTasksPanel';

type WorkspaceTab =
  | 'overview'
  | 'tasks'
  | 'files'
  | 'agents'
  | 'knowledge'
  | 'integrations'
  | 'activity'
  | 'settings';

interface WorkspacesViewProps {
  onOpenMobileMenu: () => void;
}

const WORKSPACE_TABS: Array<{ id: WorkspaceTab; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'tasks', label: 'Tasks & Team', icon: ListTodo },
  { id: 'files', label: 'Files & Deliverables', icon: FolderOpen },
  { id: 'agents', label: 'Agents & Teams', icon: Bot },
  { id: 'knowledge', label: 'Knowledge', icon: BookOpen },
  { id: 'integrations', label: 'Integrations', icon: Plug },
  { id: 'activity', label: 'Activity & Usage', icon: Activity },
  { id: 'settings', label: 'Settings', icon: Settings },
];

const WORKSPACE_TYPE_ORDER: MasterWorkspaceType[] = [
  'business',
  'software_development',
  'research',
  'education',
  'content_creation',
  'personal_productivity',
  'finance_planning',
  'custom',
];

function formatTypeLabel(
  workspaceType: MasterWorkspaceType,
  defaults?: Record<MasterWorkspaceType, WorkspaceTypeDefaultInfo> | null
): string {
  if (defaults?.[workspaceType]?.label) return defaults[workspaceType].label;
  return workspaceType.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function WorkspacesView({ onOpenMobileMenu }: WorkspacesViewProps) {
  const [featureStatus, setFeatureStatus] = useState<WorkspaceFeatureStatusInfo | null>(null);
  const [typeDefaults, setTypeDefaults] = useState<Record<MasterWorkspaceType, WorkspaceTypeDefaultInfo> | null>(null);
  const [workspaces, setWorkspaces] = useState<MasterWorkspaceItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<WorkspaceDetailSnapshot | null>(null);

  const [statusFilter, setStatusFilter] = useState<'active' | 'archived' | 'all'>('active');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('overview');

  const [loadingList, setLoadingList] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [noticeMsg, setNoticeMsg] = useState('');
  const [resuming, setResuming] = useState(false);
  const [liveEvents, setLiveEvents] = useState<
    Array<{ id: string; type: string; title: string; detail?: string; timestamp: string }>
  >([]);

  // New Workspace Modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [createType, setCreateType] = useState<MasterWorkspaceType>('business');
  const [createName, setCreateName] = useState('');
  const [createDescription, setCreateDescription] = useState('');
  const [createObjective, setCreateObjective] = useState('');
  const [createInstructions, setCreateInstructions] = useState('');
  const [createBudget, setCreateBudget] = useState('5');
  const [creating, setCreating] = useState(false);

  const noticeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flashNotice = useCallback((msg: string) => {
    setNoticeMsg(msg);
    setErrorMsg('');
    if (noticeTimeoutRef.current) clearTimeout(noticeTimeoutRef.current);
    noticeTimeoutRef.current = setTimeout(() => setNoticeMsg(''), 4000);
  }, []);

  const loadList = useCallback(
    async (preferSelectId?: string | null) => {
      setLoadingList(true);
      try {
        const statusRes = await api.getMasterWorkspacesStatus();
        setFeatureStatus(statusRes.status);
        setTypeDefaults(statusRes.typeDefaults);

        if (!statusRes.status.enabled) {
          setWorkspaces([]);
          setSelectedId(null);
          setDetail(null);
          return;
        }

        const listRes = await api.listMasterWorkspaces({
          status: statusFilter,
          workspaceType: typeFilter === 'all' ? undefined : typeFilter,
          search: searchQuery.trim() || undefined,
        });
        setWorkspaces(listRes.workspaces);
        setSelectedId((prev) => {
          const target = preferSelectId !== undefined ? preferSelectId : prev;
          if (target && listRes.workspaces.some((w) => w.id === target)) return target;
          return listRes.workspaces[0]?.id || null;
        });
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to load workspaces.');
      } finally {
        setLoadingList(false);
      }
    },
    [statusFilter, typeFilter, searchQuery]
  );

  const loadDetail = useCallback(async (wsId: string | null) => {
    if (!wsId) {
      setDetail(null);
      return;
    }
    setLoadingDetail(true);
    try {
      const snap = await api.getMasterWorkspaceDetail(wsId);
      setDetail(snap);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load workspace detail.');
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  const refreshAll = useCallback(async () => {
    await loadList(selectedId);
    if (selectedId) {
      await loadDetail(selectedId);
    }
  }, [loadList, loadDetail, selectedId]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    setLiveEvents([]);
    if (selectedId) {
      void loadDetail(selectedId);
    } else {
      setDetail(null);
    }
  }, [selectedId, loadDetail]);

  // Live SSE Event Stream subscription for the open workspace
  useEffect(() => {
    if (!selectedId || !featureStatus?.enabled) return;
    let source: EventSource | null = null;
    try {
      source = new EventSource(`/api/master-workspaces/${encodeURIComponent(selectedId)}/events`, {
        withCredentials: true,
      });

      const handleWorkspaceEvent = (ev: MessageEvent) => {
        try {
          const data = JSON.parse(String(ev.data || '{}')) as {
            type?: string;
            title?: string;
            detail?: string;
            timestamp?: string;
          };
          const evType = data.type || 'workspace_event';
          setLiveEvents((prev) => [
            {
              id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              type: evType,
              title: data.title || evType,
              detail: data.detail,
              timestamp: data.timestamp || new Date().toISOString(),
            },
            ...prev.slice(0, 29),
          ]);
          if (
            evType === 'task_completed' ||
            evType === 'task_failed' ||
            evType === 'awaiting_approval' ||
            evType === 'artifact_created'
          ) {
            void loadDetail(selectedId);
          }
        } catch {
          // Ignore malformed event payloads
        }
      };

      source.addEventListener('workspace_event', handleWorkspaceEvent as EventListener);
      source.onerror = () => {
        // Non-fatal fallback: actions & manual refresh still keep state synced
      };
    } catch {
      // Ignore if EventSource unsupported
    }

    return () => {
      source?.close();
    };
  }, [selectedId, featureStatus?.enabled, loadDetail]);

  const applyTypeDefaultsToModal = (nextType: MasterWorkspaceType) => {
    setCreateType(nextType);
    const def = typeDefaults?.[nextType];
    if (def) {
      setCreateObjective(def.defaultObjective);
      setCreateInstructions(def.defaultInstructions);
      setCreateBudget(String(def.defaultBudgetUsd));
    }
  };

  const openCreateModal = () => {
    applyTypeDefaultsToModal('business');
    setCreateName('');
    setCreateDescription('');
    setShowCreateModal(true);
  };

  const handleCreateWorkspace = async (e: FormEvent) => {
    e.preventDefault();
    if (!createName.trim() || creating) return;
    setCreating(true);
    setErrorMsg('');
    try {
      const def = typeDefaults?.[createType];
      const res = await api.createMasterWorkspace({
        name: createName.trim(),
        description: createDescription.trim(),
        objective: createObjective.trim() || def?.defaultObjective || '',
        workspaceType: createType,
        workingStyle: def?.workingStyle || 'structured',
        customInstructions: createInstructions.trim(),
        budgetLimitUsd: Number(createBudget) || def?.defaultBudgetUsd || 5,
      });
      setShowCreateModal(false);
      setActiveTab('overview');
      flashNotice(`Workspace "${res.workspace.name}" created.`);
      await loadList(res.workspace.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to create workspace.');
    } finally {
      setCreating(false);
    }
  };

  const handleResume = async () => {
    if (!detail || resuming) return;
    setResuming(true);
    try {
      await api.resumeMasterWorkspace(detail.workspace.id);
      flashNotice('Workspace context resumed — ready for next execution.');
      await loadDetail(detail.workspace.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to resume workspace.');
    } finally {
      setResuming(false);
    }
  };

  const ws = detail?.workspace || null;
  const openApprovals = detail?.pendingApprovals.filter((a) => a.status === 'pending') || [];

  return (
    <div className="flex h-full flex-1 min-w-0 bg-[var(--zapp-bg-canvas)] text-[var(--zapp-text-primary)]">
      {/* Left Workspace Directory */}
      <aside className="hidden md:flex w-72 shrink-0 flex-col border-r border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)]">
        <div className="p-3.5 border-b border-[var(--zapp-border)] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Briefcase className="h-4 w-4 text-[#1F6FFF]" />
              <span className="font-display text-[14px] font-semibold">Workspaces</span>
            </div>
            <button
              type="button"
              disabled={featureStatus ? !featureStatus.enabled : false}
              onClick={openCreateModal}
              className="min-h-[36px] inline-flex items-center gap-1 rounded-lg bg-[#1F6FFF] hover:bg-[#145ce0] disabled:opacity-40 px-2.5 py-1 text-[12px] font-medium text-white"
            >
              <Plus className="h-3.5 w-3.5" />
              New
            </button>
          </div>

          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--zapp-text-muted)]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search workspaces..."
              className="w-full min-h-[38px] rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] pl-8 pr-2.5 text-[13px] focus:border-[#1F6FFF] focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
              aria-label="Filter by workspace status"
              className="min-h-[34px] rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-2 text-[12px]"
            >
              <option value="active">Active</option>
              <option value="archived">Archived</option>
              <option value="all">All</option>
            </select>
            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              aria-label="Filter by workspace type"
              className="min-h-[34px] rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-2 text-[12px]"
            >
              <option value="all">All Types</option>
              {WORKSPACE_TYPE_ORDER.map((t) => (
                <option key={t} value={t}>
                  {formatTypeLabel(t, typeDefaults)}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {loadingList ? (
            <div className="p-3 text-[12px] text-[var(--zapp-text-muted)]">Loading workspaces...</div>
          ) : workspaces.length === 0 ? (
            <div className="p-4 text-center space-y-2">
              <p className="text-[13px] font-medium">No workspaces found</p>
              <p className="text-[12px] text-[var(--zapp-text-secondary)]">
                Create a persistent workspace for your project, business, or research team.
              </p>
            </div>
          ) : (
            workspaces.map((item) => {
              const active = item.id === selectedId;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelectedId(item.id)}
                  className={`w-full text-left rounded-xl p-2.5 border transition-colors ${
                    active
                      ? 'border-[#1F6FFF]/50 bg-[#1F6FFF]/10'
                      : 'border-transparent hover:bg-[var(--zapp-bg-elevated)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-[13px] font-semibold truncate">{item.name}</span>
                    {item.status !== 'active' && (
                      <span className="font-mono text-[10px] uppercase text-[var(--zapp-text-muted)]">
                        {item.status}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[11px] text-[var(--zapp-text-secondary)] truncate">
                    {formatTypeLabel(item.workspaceType, typeDefaults)}
                    {item.stats ? ` · ${item.stats.tasksCompleted}/${item.stats.tasksTotal} tasks` : ''}
                  </p>
                  <p className="mt-0.5 font-mono tabular-nums text-[10px] text-[var(--zapp-text-muted)]">
                    ${item.spentUsd.toFixed(2)} / ${item.budgetLimitUsd.toFixed(2)}
                  </p>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Main Workspace Area */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Header Bar */}
        <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-4 sm:px-6">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={onOpenMobileMenu}
              aria-label="Open navigation menu"
              className="lg:hidden inline-flex h-10 w-10 items-center justify-center rounded-lg text-[var(--zapp-text-secondary)]"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="min-w-0">
              <h1 className="font-display text-[15px] font-semibold truncate">
                {ws ? ws.name : 'Zapp AI Workspaces'}
              </h1>
              {ws && (
                <p className="font-mono tabular-nums text-[11px] text-[var(--zapp-text-secondary)] truncate">
                  {formatTypeLabel(ws.workspaceType, typeDefaults)} · {ws.status.toUpperCase()} · $
                  {ws.spentUsd.toFixed(2)} / ${ws.budgetLimitUsd.toFixed(2)}
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {workspaces.length > 0 && (
              <select
                value={selectedId || ''}
                onChange={(e) => setSelectedId(e.target.value)}
                aria-label="Select workspace on mobile"
                className="md:hidden min-h-[38px] max-w-[140px] rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-2 text-[12px]"
              >
                {workspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              onClick={openCreateModal}
              disabled={featureStatus ? !featureStatus.enabled : false}
              className="md:hidden min-h-[38px] inline-flex items-center gap-1 rounded-lg bg-[#1F6FFF] px-2.5 text-[12px] font-medium text-white"
            >
              <Plus className="h-3.5 w-3.5" />
              New
            </button>
            {ws && ws.status === 'active' && (
              <button
                type="button"
                disabled={resuming}
                onClick={() => void handleResume()}
                className="min-h-[38px] inline-flex items-center gap-1.5 rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] hover:bg-[var(--zapp-bg-elevated)] px-3 py-1.5 text-[12px] font-medium"
              >
                <Play className="h-3.5 w-3.5 text-[#1F6FFF]" />
                <span>{resuming ? 'Resuming...' : 'Resume'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void refreshAll()}
              aria-label="Refresh workspace"
              className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg border border-[var(--zapp-border)] hover:bg-[var(--zapp-bg-elevated)]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>
        </header>

        {/* Feature Disabled / Kill Switch Gate */}
        {featureStatus && !featureStatus.enabled ? (
          <div className="flex-1 flex items-center justify-center p-6">
            <div className="max-w-md rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-6 text-center space-y-3">
              <ShieldAlert className="h-8 w-8 mx-auto text-amber-500" />
              <h2 className="font-display text-[16px] font-semibold">
                Workspaces Unavailable
              </h2>
              <p className="text-[13px] text-[var(--zapp-text-secondary)]">
                {featureStatus.killSwitchActive
                  ? 'Zapp AI Workspaces is temporarily paused by platform administrators.'
                  : featureStatus.reason ||
                    `Workspaces rollout stage is currently "${featureStatus.rolloutStage}". Ask an administrator for access.`}
              </p>
            </div>
          </div>
        ) : (
          <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
            {/* Section Tab Bar */}
            {ws && (
              <nav
                aria-label="Workspace sections"
                className="flex items-center gap-1 overflow-x-auto border-b border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-4 sm:px-6"
              >
                {WORKSPACE_TABS.map((t) => {
                  const Icon = t.icon;
                  const active = activeTab === t.id;
                  const badge =
                    t.id === 'tasks' && openApprovals.length > 0 ? ` (${openApprovals.length} pending)` : '';
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setActiveTab(t.id)}
                      className={`min-h-[44px] inline-flex items-center gap-1.5 px-3 py-2.5 text-[13px] font-medium border-b-2 whitespace-nowrap transition-colors ${
                        active
                          ? 'border-[#1F6FFF] text-[var(--zapp-text-primary)]'
                          : 'border-transparent text-[var(--zapp-text-secondary)] hover:text-[var(--zapp-text-primary)]'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      <span>
                        {t.label}
                        {badge}
                      </span>
                    </button>
                  );
                })}
              </nav>
            )}

            {/* Main Scrollable Content */}
            <div className="flex-1 overflow-y-auto p-4 sm:p-6">
              <div className="mx-auto max-w-5xl space-y-5">
                {errorMsg && (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-[13px] text-rose-600 dark:text-rose-400">
                    <span>{errorMsg}</span>
                    <button type="button" onClick={() => setErrorMsg('')} aria-label="Dismiss error">
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                )}

                {noticeMsg && (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-2.5 text-[13px] text-emerald-600 dark:text-emerald-400">
                    <span>{noticeMsg}</span>
                    <button type="button" onClick={() => setNoticeMsg('')} aria-label="Dismiss notice">
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                )}

                {ws?.status === 'suspended' && (
                  <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 flex items-start gap-3">
                    <AlertTriangle className="h-5 w-5 text-rose-500 shrink-0 mt-0.5" />
                    <div>
                      <p className="text-[13px] font-semibold text-rose-600 dark:text-rose-400">
                        Workspace Suspended by Administrator
                      </p>
                      <p className="text-[12px] text-[var(--zapp-text-secondary)]">
                        {ws.suspendedReason || 'Task execution and mutations are locked pending review.'}
                      </p>
                    </div>
                  </div>
                )}

                {ws?.status === 'archived' && (
                  <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 text-[13px] text-[var(--zapp-text-secondary)]">
                      <Archive className="h-4 w-4" />
                      <span>This workspace is archived (read-only). Restore it in Settings to resume tasks.</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveTab('settings')}
                      className="text-[12px] font-medium text-[#1F6FFF] hover:underline shrink-0"
                    >
                      Open Settings
                    </button>
                  </div>
                )}

                {!ws && !loadingList && (
                  <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-8 text-center space-y-4">
                    <Briefcase className="h-9 w-9 mx-auto text-[#1F6FFF]" />
                    <div className="space-y-1.5 max-w-lg mx-auto">
                      <h2 className="font-display text-[18px] font-semibold">
                        Create Your First AI Project Workspace
                      </h2>
                      <p className="text-[13px] text-[var(--zapp-text-secondary)]">
                        Manage persistent goals, multi-agent task queues, reference documents, confirmed knowledge,
                        deliverables, and budgets in one organized command center.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={openCreateModal}
                      className="min-h-[44px] inline-flex items-center gap-2 rounded-xl bg-[#1F6FFF] hover:bg-[#145ce0] px-5 py-2.5 text-[14px] font-medium text-white"
                    >
                      <Plus className="h-4 w-4" />
                      Create Workspace
                    </button>
                  </div>
                )}

                {ws && loadingDetail && !detail && (
                  <div className="h-48 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] animate-pulse" />
                )}

                {ws && detail && activeTab === 'overview' && (
                  <div className="space-y-5">
                    {/* KPI Strip */}
                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                      {[
                        {
                          label: 'Tasks Completed',
                          value: `${detail.tasks.filter((t) => t.status === 'completed').length} / ${detail.tasks.length}`,
                        },
                        {
                          label: 'Budget Used / Cap',
                          value: `$${detail.usage.spentUsd.toFixed(4)} / $${ws.budgetLimitUsd.toFixed(2)}`,
                        },
                        {
                          label: 'Files & Deliverables',
                          value: `${detail.files.length} / ${detail.artifacts.length}`,
                        },
                        {
                          label: 'Confirmed Knowledge',
                          value: `${detail.knowledge.filter((k) => k.isConfirmed).length} (${detail.knowledge.length} total)`,
                        },
                      ].map((kpi) => (
                        <div
                          key={kpi.label}
                          className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4"
                        >
                          <p className="text-[12px] text-[var(--zapp-text-secondary)]">{kpi.label}</p>
                          <p className="mt-1 font-mono tabular-nums text-[16px] font-semibold">{kpi.value}</p>
                        </div>
                      ))}
                    </div>

                    {/* Objective & Charter */}
                    <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-5 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h2 className="font-display text-[15px] font-semibold">Workspace Objective &amp; Charter</h2>
                        <span className="font-mono text-[11px] text-[var(--zapp-text-muted)]">
                          Style: {ws.workingStyle}
                          {ws.lastResumedAt ? ` · Last resumed ${new Date(ws.lastResumedAt).toLocaleString()}` : ''}
                        </span>
                      </div>
                      <p className="text-[14px] text-[var(--zapp-text-primary)] whitespace-pre-wrap">
                        {ws.objective || ws.description || 'No objective set yet — customize this in Settings.'}
                      </p>
                      {ws.customInstructions && (
                        <div className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] p-3">
                          <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--zapp-text-muted)] mb-1">
                            Persistent Agent Rules
                          </p>
                          <p className="text-[13px] text-[var(--zapp-text-secondary)] whitespace-pre-wrap">
                            {ws.customInstructions}
                          </p>
                        </div>
                      )}
                      <div className="flex flex-wrap gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => setActiveTab('tasks')}
                          className="min-h-[38px] rounded-lg bg-[#1F6FFF] hover:bg-[#145ce0] px-3.5 py-1.5 text-[12px] font-medium text-white"
                        >
                          Open Tasks &amp; Team Runner
                        </button>
                        <button
                          type="button"
                          onClick={() => setActiveTab('files')}
                          className="min-h-[38px] rounded-lg border border-[var(--zapp-border)] px-3.5 py-1.5 text-[12px] font-medium hover:bg-[var(--zapp-bg-elevated)]"
                        >
                          Upload Reference File
                        </button>
                        <button
                          type="button"
                          onClick={() => setActiveTab('knowledge')}
                          className="min-h-[38px] rounded-lg border border-[var(--zapp-border)] px-3.5 py-1.5 text-[12px] font-medium hover:bg-[var(--zapp-bg-elevated)]"
                        >
                          Manage Knowledge
                        </button>
                      </div>
                    </div>

                    {/* Pending Approvals Quick Box */}
                    {openApprovals.length > 0 && (
                      <div className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-4 flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5 text-amber-600 dark:text-amber-400">
                          <ShieldAlert className="h-4 w-4 shrink-0" />
                          <span className="text-[13px] font-medium">
                            {openApprovals.length} sensitive tool execution(s) awaiting your explicit human approval.
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setActiveTab('tasks')}
                          className="min-h-[36px] inline-flex items-center gap-1 rounded-lg bg-amber-600 px-3 py-1.5 text-[12px] font-medium text-white"
                        >
                          <Check className="h-3.5 w-3.5" />
                          Review in Tasks
                        </button>
                      </div>
                    )}

                    {/* Recent Deliverables + Recent Activity */}
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] overflow-hidden">
                        <div className="px-4 py-3 border-b border-[var(--zapp-border)] flex items-center justify-between">
                          <h3 className="text-[13px] font-semibold">Recent Deliverables</h3>
                          <button
                            type="button"
                            onClick={() => setActiveTab('files')}
                            className="text-[12px] text-[#1F6FFF] hover:underline"
                          >
                            View all
                          </button>
                        </div>
                        {detail.artifacts.length === 0 ? (
                          <p className="p-4 text-[12px] text-[var(--zapp-text-secondary)]">
                            No generated artifacts yet.
                          </p>
                        ) : (
                          <div className="divide-y divide-[var(--zapp-border)]">
                            {detail.artifacts.slice(0, 5).map((a) => (
                              <div key={a.id} className="px-4 py-2.5 flex items-center justify-between gap-2 text-[12px]">
                                <div className="min-w-0 flex items-center gap-2">
                                  <FileText className="h-3.5 w-3.5 text-[var(--zapp-text-muted)] shrink-0" />
                                  <span className="truncate">
                                    {a.name}
                                    {a.fileExt} · v{a.versionNumber}
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => {
                                    api
                                      .downloadWorkspaceArtifact(ws.id, a.id, `${a.name}${a.fileExt}`)
                                      .catch((err) => setErrorMsg(err instanceof Error ? err.message : 'Download failed.'));
                                  }}
                                  className="inline-flex items-center gap-1 text-[#1F6FFF] hover:underline shrink-0"
                                >
                                  <Download className="h-3 w-3" />
                                  Download
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] overflow-hidden">
                        <div className="px-4 py-3 border-b border-[var(--zapp-border)] flex items-center justify-between">
                          <h3 className="text-[13px] font-semibold">Recent Activity</h3>
                          <button
                            type="button"
                            onClick={() => setActiveTab('activity')}
                            className="text-[12px] text-[#1F6FFF] hover:underline"
                          >
                            View timeline
                          </button>
                        </div>
                        {detail.activity.length === 0 ? (
                          <p className="p-4 text-[12px] text-[var(--zapp-text-secondary)]">No activity logged yet.</p>
                        ) : (
                          <div className="divide-y divide-[var(--zapp-border)]">
                            {detail.activity.slice(0, 5).map((ev) => (
                              <div key={ev.id} className="px-4 py-2.5 flex items-baseline justify-between gap-2 text-[12px]">
                                <span className="truncate text-[var(--zapp-text-primary)]">{ev.title}</span>
                                <span className="font-mono tabular-nums text-[11px] text-[var(--zapp-text-muted)] shrink-0">
                                  {new Date(ev.createdAt).toLocaleTimeString()}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {ws && detail && activeTab === 'tasks' && (
                  <WorkspaceTasksPanel
                    workspace={ws}
                    tasks={detail.tasks}
                    artifacts={detail.artifacts}
                    availableAgents={detail.agentsAndIntegrations.availableAgents}
                    pendingApprovals={detail.pendingApprovals}
                    liveEvents={liveEvents}
                    onRefresh={() => loadDetail(ws.id)}
                    onError={setErrorMsg}
                    onNotice={flashNotice}
                  />
                )}

                {ws && detail && activeTab === 'files' && (
                  <WorkspaceFilesArtifactsPanel
                    workspace={ws}
                    files={detail.files}
                    artifacts={detail.artifacts}
                    onRefresh={() => loadDetail(ws.id)}
                    onError={setErrorMsg}
                    onNotice={flashNotice}
                  />
                )}

                {ws && detail && (activeTab === 'agents' || activeTab === 'integrations') && (
                  <WorkspaceAgentsIntegrationsPanel
                    mode={activeTab}
                    workspace={ws}
                    data={detail.agentsAndIntegrations}
                    onRefresh={() => loadDetail(ws.id)}
                    onError={setErrorMsg}
                    onNotice={flashNotice}
                  />
                )}

                {ws && detail && activeTab === 'knowledge' && (
                  <WorkspaceKnowledgePanel
                    workspace={ws}
                    knowledge={detail.knowledge}
                    onRefresh={() => loadDetail(ws.id)}
                    onError={setErrorMsg}
                    onNotice={flashNotice}
                  />
                )}

                {ws && detail && activeTab === 'activity' && (
                  <WorkspaceActivityUsagePanel activity={detail.activity} usage={detail.usage} />
                )}

                {ws && detail && activeTab === 'settings' && (
                  <WorkspaceSettingsPanel
                    workspace={ws}
                    onRefresh={refreshAll}
                    onDeleted={async () => {
                      flashNotice(`Workspace "${ws.name}" permanently deleted.`);
                      setDetail(null);
                      setSelectedId(null);
                      setActiveTab('overview');
                      await loadList(null);
                    }}
                    onError={setErrorMsg}
                    onNotice={flashNotice}
                  />
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Create Workspace Modal */}
      {showCreateModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Create new workspace"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        >
          <form
            onSubmit={handleCreateWorkspace}
            className="w-full max-w-lg rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-5 space-y-4 shadow-2xl max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-[16px] font-semibold">Create New Workspace</h2>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                aria-label="Close modal"
                className="rounded-lg p-1.5 text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[12px] font-medium text-[var(--zapp-text-secondary)] mb-1">
                  Workspace Name
                </label>
                <input
                  type="text"
                  required
                  value={createName}
                  onChange={(e) => setCreateName(e.target.value)}
                  placeholder="e.g. Q3 SA SaaS Launch"
                  className="w-full min-h-[42px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-3 text-[14px]"
                />
              </div>
              <div>
                <label className="block text-[12px] font-medium text-[var(--zapp-text-secondary)] mb-1">
                  Workspace Type
                </label>
                <select
                  value={createType}
                  onChange={(e) => applyTypeDefaultsToModal(e.target.value as MasterWorkspaceType)}
                  className="w-full min-h-[42px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-3 text-[13px]"
                >
                  {WORKSPACE_TYPE_ORDER.map((t) => (
                    <option key={t} value={t}>
                      {formatTypeLabel(t, typeDefaults)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-[12px] font-medium text-[var(--zapp-text-secondary)] mb-1">
                Short Description
              </label>
              <input
                type="text"
                value={createDescription}
                onChange={(e) => setCreateDescription(e.target.value)}
                placeholder="Concise summary of scope..."
                className="w-full min-h-[42px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-3 text-[13px]"
              />
            </div>

            <div>
              <label className="block text-[12px] font-medium text-[var(--zapp-text-secondary)] mb-1">
                Primary Objective
              </label>
              <textarea
                rows={2}
                value={createObjective}
                onChange={(e) => setCreateObjective(e.target.value)}
                className="w-full rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-3 py-2 text-[13px]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-[12px] font-medium text-[var(--zapp-text-secondary)] mb-1">
                  Default Team Rules
                </label>
                <input
                  type="text"
                  value={createInstructions}
                  onChange={(e) => setCreateInstructions(e.target.value)}
                  className="w-full min-h-[42px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-3 text-[13px]"
                />
              </div>
              <div>
                <label className="block text-[12px] font-medium text-[var(--zapp-text-secondary)] mb-1">
                  Budget Cap ($)
                </label>
                <input
                  type="number"
                  step="0.5"
                  min="0.5"
                  max={featureStatus?.maxBudgetUsd || 50}
                  value={createBudget}
                  onChange={(e) => setCreateBudget(e.target.value)}
                  className="w-full min-h-[42px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-3 font-mono text-[13px]"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="min-h-[42px] rounded-xl border border-[var(--zapp-border)] px-4 text-[13px]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creating || createName.trim().length < 2}
                className="min-h-[42px] rounded-xl bg-[#1F6FFF] hover:bg-[#145ce0] disabled:opacity-50 px-5 text-[13px] font-medium text-white"
              >
                {creating ? 'Creating...' : 'Create Workspace'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
