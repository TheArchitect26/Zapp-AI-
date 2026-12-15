import {
  ArrowRight,
  BarChart3,
  Bot,
  Briefcase,
  Calculator,
  CheckCircle2,
  Code2,
  FileSearch,
  FileUser,
  Globe,
  GraduationCap,
  HeartHandshake,
  KeyRound,
  Menu,
  PenTool,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Unplug,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import {
  clearGoogleWorkspaceAccessToken,
  connectGoogleWorkspacePopup,
  getGoogleWorkspaceAccessToken,
  getGoogleWorkspaceEmail,
} from '../lib/firebase';
import type {
  AutomationWorkflowItem,
  AutomationWorkflowRunItem,
  AutomationWorkflowStep,
  ConnectorMarketplaceItem,
  ToolApprovalItem,
  ToolDefinition,
  ToolExecutionLogItem,
  ToolExecutionOutcome,
  UnifiedToolInfo,
} from '../types';

interface ToolsViewProps {
  onOpenMobileMenu: () => void;
  tools: ToolDefinition[];
  onLaunchTool: (tool: ToolDefinition, prompt?: string) => void;
}

const TOOL_ICONS: Record<string, typeof PenTool> = {
  'work-agent': Bot,
  'daily-companion': HeartHandshake,
  'ai-writer': PenTool,
  'research-assistant': Globe,
  'study-coach': GraduationCap,
  'tender-compliance': ShieldCheck,
  'financial-modeller': Calculator,
  'document-analyst': FileSearch,
  'business-plan-builder': Briefcase,
  'cv-builder': FileUser,
  'data-analyst': BarChart3,
  'coding-assistant': Code2,
};

function buildDefaultArgsForTool(tool: UnifiedToolInfo): Record<string, unknown> {
  const examples: Record<string, Record<string, unknown>> = {
    math_eval: { expression: '(150000 * 0.15) + 4200' },
    web_search: { query: 'CIPC annual return filing deadlines South Africa' },
    web_fetch: { url: 'https://www.gov.za' },
    browser_navigate: { url: 'https://www.gov.za' },
    browser_extract: { url: 'https://www.gov.za', extractType: 'links' },
    website_analyze: { url: 'https://www.gov.za' },
    js_sandbox: { code: "const vat = 150000 * 0.15; console.log('VAT:', vat); return vat;" },
    python_eval: { code: 'import math\nresult = round(math.sqrt(144) * 1.15, 2)\nprint(result)' },
    data_analyze: { data: 'Month,Revenue,Expenses\nJan,45000,32000\nFeb,52000,34000\nMar,61000,35500' },
    spreadsheet_parse: { format: 'csv', content: 'Item,Qty,UnitPrice\nLaptop,3,14500\nMonitor,4,4200' },
    workspace_sql_query: { table: 'project_tasks', limit: 10 },
    chart_report: {
      chartType: 'bar',
      title: 'Q1 Revenue',
      unit: 'ZAR',
      labels: ['Jan', 'Feb', 'Mar'],
      values: [45000, 52000, 61000],
    },
    memory_store: { content: 'Primary accounting currency is South African Rand (ZAR).', category: 'business' },
    task_manager: { action: 'list' },
    github_repo: { owner: 'vercel', repo: 'next.js', action: 'info' },
    gmail_messages: { action: 'list', maxResults: 5 },
    google_calendar: { action: 'list', maxResults: 5 },
    google_drive: { action: 'list', maxResults: 5 },
    slack_workspace: { action: 'list_channels' },
    notion_workspace: { action: 'search', query: 'roadmap' },
    microsoft_graph: { service: 'outlook', action: 'list_messages' },
    trello_asana: { provider: 'asana', action: 'list_projects' },
    image_generate: { prompt: 'Minimal architectural studio desk in warm morning light', aspectRatio: '16:9' },
    text_to_speech: { text: 'Welcome to Zapp AI workspace automation.' },
    http_webhook_call: { url: 'https://httpbin.org/post', method: 'POST', body: { ping: 'zapp' } },
    rest_api_call: { url: 'https://httpbin.org/get', method: 'GET' },
    crm_pipeline: { action: 'list', limit: 10 },
    invoice_document_process: {
      text: 'INVOICE INV-2026-014\nTotal Due: R 18,450.00\nDate: 2026-04-01\nVendor: Apex Logistics (Pty) Ltd',
    },
  };

  if (examples[tool.id]) return examples[tool.id];

  const fallback: Record<string, unknown> = {};
  for (const key of Object.keys(tool.inputSchema || {})) {
    fallback[key] = '';
  }
  return fallback;
}

function isMutatingToolCall(toolId: string, args: Record<string, unknown>): boolean {
  const action = String(args.action || '').toLowerCase();
  if (toolId === 'gmail_messages' && action === 'send') return true;
  if (toolId === 'google_calendar' && (action === 'create' || action === 'delete' || action === 'update')) return true;
  if (toolId === 'google_drive' && (action === 'create' || action === 'delete' || action === 'upload')) return true;
  if (toolId === 'github_actions' && (action === 'create_issue' || action === 'dispatch_workflow')) return true;
  if (toolId === 'browser_fill_form' || toolId === 'http_webhook_call' || toolId === 'automation_trigger') return true;
  if (toolId === 'rest_api_call' && String(args.method || 'GET').toUpperCase() !== 'GET') return true;
  return false;
}

function GoogleSignInButton({ onClick, disabled, label }: { onClick: () => void; disabled?: boolean; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="inline-flex items-center gap-2.5 rounded-md border border-[#747775] dark:border-zinc-700 bg-white dark:bg-[#131314] hover:bg-zinc-50 dark:hover:bg-zinc-800 px-3.5 py-2 text-xs font-medium text-[#1F1F1F] dark:text-[#E3E3E3] transition-colors disabled:opacity-50"
    >
      <svg viewBox="0 0 48 48" className="h-4 w-4 shrink-0" aria-hidden="true">
        <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
        <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
        <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
        <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
      </svg>
      <span>{label}</span>
    </button>
  );
}

export function ToolsView({ onOpenMobileMenu, tools, onLaunchTool }: ToolsViewProps) {
  const [activeTab, setActiveTab] = useState<
    'workflows' | 'connectors' | 'sandbox' | 'automations' | 'approvals' | 'logs'
  >('workflows');

  const [toolsCatalog, setToolsCatalog] = useState<UnifiedToolInfo[]>([]);
  const [connectorsCatalog, setConnectorsCatalog] = useState<ConnectorMarketplaceItem[]>([]);
  const [approvalsList, setApprovalsList] = useState<ToolApprovalItem[]>([]);
  const [toolLogs, setToolLogs] = useState<ToolExecutionLogItem[]>([]);
  const [workflows, setWorkflows] = useState<AutomationWorkflowItem[]>([]);
  const [workflowRuns, setWorkflowRuns] = useState<AutomationWorkflowRunItem[]>([]);

  // Sandbox state
  const [sandboxToolFilter, setSandboxToolFilter] = useState('');
  const [sandboxCategoryFilter, setSandboxCategoryFilter] = useState('all');
  const [selectedSandboxTool, setSelectedSandboxTool] = useState<string>('math_eval');
  const [sandboxArgsJson, setSandboxArgsJson] = useState<string>(
    JSON.stringify({ expression: '(150000 * 0.15) + 4200' }, null, 2)
  );
  const [sandboxExecuting, setSandboxExecuting] = useState(false);
  const [sandboxResult, setSandboxResult] = useState<ToolExecutionOutcome | null>(null);
  const [confirmMutation, setConfirmMutation] = useState<{
    toolId: string;
    args: Record<string, unknown>;
  } | null>(null);

  // Marketplace & connections state
  const [connectorQuery, setConnectorQuery] = useState('');
  const [connectorCategory, setConnectorCategory] = useState('All');
  const [credModalConnector, setCredModalConnector] = useState<ConnectorMarketplaceItem | null>(null);
  const [credAccountLabel, setCredAccountLabel] = useState('');
  const [credFieldsValues, setCredFieldsValues] = useState<Record<string, string>>({});
  const [busyProviderId, setBusyProviderId] = useState<string | null>(null);
  const [workspaceTokenActive, setWorkspaceTokenActive] = useState<boolean>(
    Boolean(getGoogleWorkspaceAccessToken())
  );

  // Automations state
  const [newWfName, setNewWfName] = useState('');
  const [newWfDesc, setNewWfDesc] = useState('');
  const [newWfSteps, setNewWfSteps] = useState<Array<{ id: string; toolId: string; argsJson: string }>>([
    {
      id: 'step-1',
      toolId: 'web_search',
      argsJson: JSON.stringify({ query: 'South Africa prime lending rate' }, null, 2),
    },
  ]);
  const [runningWfId, setRunningWfId] = useState<string | null>(null);

  // Workflows launcher filter
  const [query, setQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');

  const [actionNotice, setActionNotice] = useState('');
  const [errorNotice, setErrorNotice] = useState('');

  const flashNotice = (msg: string) => {
    setErrorNotice('');
    setActionNotice(msg);
    setTimeout(() => setActionNotice(''), 3500);
  };

  const refreshData = useCallback(async () => {
    setWorkspaceTokenActive(Boolean(getGoogleWorkspaceAccessToken()));
    const [catRes, apRes, connRes, logsRes, wfRes] = await Promise.allSettled([
      api.getToolsCatalog(),
      api.getToolApprovals(),
      api.getConnections(),
      api.getToolLogs(40),
      api.getWorkflows(),
    ]);

    if (catRes.status === 'fulfilled') {
      setToolsCatalog(catRes.value.tools);
      setConnectorsCatalog(catRes.value.connectors);
    }
    if (connRes.status === 'fulfilled') {
      setConnectorsCatalog(connRes.value.connections);
    }
    if (apRes.status === 'fulfilled') {
      setApprovalsList(apRes.value.approvals);
    }
    if (logsRes.status === 'fulfilled') {
      setToolLogs(logsRes.value.logs);
    }
    if (wfRes.status === 'fulfilled') {
      setWorkflows(wfRes.value.workflows);
      setWorkflowRuns(wfRes.value.runs);
    }
  }, []);

  useEffect(() => {
    void refreshData();
  }, [refreshData, activeTab]);

  // Select sandbox defaults when clicking a tool
  const handleSelectSandboxTool = (toolId: string) => {
    setSelectedSandboxTool(toolId);
    const spec = toolsCatalog.find((t) => t.id === toolId);
    if (spec) {
      setSandboxArgsJson(JSON.stringify(buildDefaultArgsForTool(spec), null, 2));
    }
  };

  const executeSandboxConfirmed = async (toolId: string, parsedArgs: Record<string, unknown>) => {
    setSandboxExecuting(true);
    setSandboxResult(null);
    setErrorNotice('');
    try {
      const res = await api.executeTool({ toolId, args: parsedArgs });
      setSandboxResult(res.outcome);
      await refreshData();
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : 'Tool execution failed.');
    } finally {
      setSandboxExecuting(false);
    }
  };

  const handleRunSandbox = async () => {
    setErrorNotice('');
    let parsedArgs: Record<string, unknown> = {};
    try {
      parsedArgs = JSON.parse(sandboxArgsJson) as Record<string, unknown>;
    } catch {
      setErrorNotice('Invalid JSON arguments format.');
      return;
    }

    if (isMutatingToolCall(selectedSandboxTool, parsedArgs)) {
      setConfirmMutation({ toolId: selectedSandboxTool, args: parsedArgs });
      return;
    }
    await executeSandboxConfirmed(selectedSandboxTool, parsedArgs);
  };

  const handleDecideApproval = async (approvalId: string, decision: 'approved' | 'denied') => {
    setErrorNotice('');
    try {
      await api.decideToolApproval(approvalId, { decision, executeOnApprove: true });
      await refreshData();
      flashNotice(`Approval request ${decision}.`);
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : 'Unable to decide approval.');
    }
  };

  // ==================== WORKSPACE & 3P OAUTH HANDLERS ====================

  const handleConnectGoogleWorkspace = async () => {
    setBusyProviderId('google_workspace');
    setErrorNotice('');
    try {
      const result = await connectGoogleWorkspacePopup();
      setWorkspaceTokenActive(true);
      await api.updateGoogleWorkspaceStatus({
        connected: true,
        accountLabel: result.email,
        scopes: result.scopes,
      });
      await refreshData();
      flashNotice(`Connected Google Workspace (${result.email}) for Gmail, Calendar & Drive.`);
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : 'Google Workspace authorization cancelled or failed.');
    } finally {
      setBusyProviderId(null);
    }
  };

  const handleDisconnectGoogleWorkspace = async () => {
    setBusyProviderId('google_workspace');
    setErrorNotice('');
    try {
      clearGoogleWorkspaceAccessToken();
      setWorkspaceTokenActive(false);
      await api.updateGoogleWorkspaceStatus({ connected: false });
      await refreshData();
      flashNotice('Google Workspace access disconnected from this session.');
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : 'Failed to clear Google Workspace status.');
    } finally {
      setBusyProviderId(null);
    }
  };

  const handleStartThreePartyOAuth = async (connector: ConnectorMarketplaceItem) => {
    setBusyProviderId(connector.id);
    setErrorNotice('');

    // Open blank popup immediately inside click gesture to avoid popup blockers
    const popup = window.open('about:blank', 'zapp_oauth_connect', 'width=540,height=680');
    if (!popup) {
      setBusyProviderId(null);
      setErrorNotice('Popup was blocked by the browser. Please allow popups or use API key connection.');
      return;
    }

    let settled = false;
    let closePoll: number | null = null;

    const cleanup = () => {
      window.removeEventListener('message', onMessage);
      if (closePoll !== null) window.clearInterval(closePoll);
      setBusyProviderId(null);
    };

    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (event.source !== popup) return;
      const data = event.data as { type?: string; ok?: boolean; providerId?: string; message?: string } | null;
      if (!data || data.type !== 'zapp_oauth_result') return;
      settled = true;
      cleanup();
      try {
        popup.close();
      } catch {
        // ignore
      }
      void refreshData();
      if (data.ok) {
        flashNotice(data.message || `${connector.name} connected.`);
      } else {
        setErrorNotice(data.message || `${connector.name} OAuth authorization failed.`);
      }
    };

    window.addEventListener('message', onMessage);

    closePoll = window.setInterval(() => {
      if (popup.closed) {
        cleanup();
        if (!settled) {
          void refreshData();
        }
      }
    }, 500);

    try {
      const res = await api.getOAuthUrl(connector.id);
      popup.location.href = res.url;
    } catch (err) {
      cleanup();
      try {
        popup.close();
      } catch {
        // ignore
      }
      setErrorNotice(err instanceof Error ? err.message : 'Unable to start OAuth flow.');
    }
  };

  const openCredentialModal = (connector: ConnectorMarketplaceItem) => {
    setErrorNotice('');
    setCredModalConnector(connector);
    setCredAccountLabel(connector.accountLabel || connector.name);
    const initial: Record<string, string> = {};
    for (const f of connector.credentialFields || [{ key: 'apiKey', label: 'API Key / Access Token', placeholder: '', secret: true }]) {
      initial[f.key] = '';
    }
    setCredFieldsValues(initial);
  };

  const handleSaveCredentials = async (e: FormEvent) => {
    e.preventDefault();
    if (!credModalConnector) return;
    setBusyProviderId(credModalConnector.id);
    setErrorNotice('');
    try {
      const res = await api.connectProviderCredentials(credModalConnector.id, {
        accountLabel: credAccountLabel.trim() || credModalConnector.name,
        credentials: credFieldsValues,
      });
      setConnectorsCatalog(res.connections);
      setCredModalConnector(null);
      flashNotice(
        `${credModalConnector.name} saved. Test result: ${res.testResult.ok ? 'Connected' : res.testResult.message}`
      );
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : 'Failed to store credentials.');
    } finally {
      setBusyProviderId(null);
    }
  };

  const handleTestConnector = async (connector: ConnectorMarketplaceItem) => {
    setBusyProviderId(connector.id);
    setErrorNotice('');
    try {
      const res = await api.testConnection(connector.id);
      setConnectorsCatalog(res.connections);
      if (res.ok) {
        flashNotice(`${connector.name}: ${res.message} (${res.latencyMs}ms)`);
      } else {
        setErrorNotice(`${connector.name}: ${res.message}`);
      }
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : 'Connection test failed.');
    } finally {
      setBusyProviderId(null);
    }
  };

  const handleRefreshConnector = async (connector: ConnectorMarketplaceItem) => {
    setBusyProviderId(connector.id);
    setErrorNotice('');
    try {
      const res = await api.refreshConnection(connector.id);
      setConnectorsCatalog(res.connections);
      flashNotice(`${connector.name}: ${res.message}`);
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : 'Token refresh failed.');
    } finally {
      setBusyProviderId(null);
    }
  };

  const handleDisconnectConnector = async (connector: ConnectorMarketplaceItem) => {
    if (connector.authMode === 'workspace_oauth') {
      await handleDisconnectGoogleWorkspace();
      return;
    }
    setBusyProviderId(connector.id);
    setErrorNotice('');
    try {
      const res = await api.disconnectConnection(connector.id);
      setConnectorsCatalog(res.connections);
      flashNotice(res.message);
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : 'Failed to disconnect integration.');
    } finally {
      setBusyProviderId(null);
    }
  };

  // ==================== AUTOMATION WORKFLOW HANDLERS ====================

  const handleCreateWorkflow = async (e: FormEvent) => {
    e.preventDefault();
    setErrorNotice('');
    try {
      const parsedSteps: AutomationWorkflowStep[] = newWfSteps.map((s, idx) => ({
        id: s.id.trim() || `step-${idx + 1}`,
        toolId: s.toolId,
        label: s.toolId,
        args: JSON.parse(s.argsJson || '{}') as Record<string, unknown>,
      }));
      await api.createWorkflow({
        name: newWfName.trim(),
        description: newWfDesc.trim(),
        triggerType: 'manual',
        steps: parsedSteps,
      });
      setNewWfName('');
      setNewWfDesc('');
      await refreshData();
      flashNotice('Automation workflow created.');
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : 'Unable to create workflow.');
    }
  };

  const handleRunWorkflow = async (workflowId: string) => {
    setRunningWfId(workflowId);
    setErrorNotice('');
    try {
      const res = await api.runWorkflow(workflowId);
      await refreshData();
      if (res.run.status === 'pending_approval') {
        flashNotice('Workflow paused awaiting approval in the Approvals tab.');
      } else if (res.run.status === 'completed') {
        flashNotice(`Workflow completed in ${res.run.durationMs}ms.`);
      } else {
        setErrorNotice(res.run.errorMessage || 'Workflow run failed.');
      }
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : 'Workflow execution failed.');
    } finally {
      setRunningWfId(null);
    }
  };

  const handleDeleteWorkflow = async (workflowId: string) => {
    setErrorNotice('');
    try {
      await api.deleteWorkflow(workflowId);
      await refreshData();
      flashNotice('Workflow deleted.');
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : 'Unable to delete workflow.');
    }
  };

  // ==================== COMPUTED FILTERS ====================

  const categories = useMemo(() => ['All', ...Array.from(new Set(tools.map((t) => t.category)))], [tools]);

  const filteredTools = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tools.filter((tool) => {
      if (selectedCategory !== 'All' && tool.category !== selectedCategory) return false;
      if (!q) return true;
      return (
        tool.name.toLowerCase().includes(q) ||
        tool.description.toLowerCase().includes(q) ||
        tool.category.toLowerCase().includes(q) ||
        tool.suggestedInputs.some((s) => s.toLowerCase().includes(q))
      );
    });
  }, [tools, selectedCategory, query]);

  const connectorCategories = useMemo(() => {
    const unique = Array.from(new Set(connectorsCatalog.map((c) => c.category)));
    return ['All', 'Connected', ...unique];
  }, [connectorsCatalog]);

  const filteredConnectors = useMemo(() => {
    const q = connectorQuery.trim().toLowerCase();
    return connectorsCatalog.filter((c) => {
      if (connectorCategory === 'Connected' && c.status !== 'connected') return false;
      if (connectorCategory !== 'All' && connectorCategory !== 'Connected' && c.category !== connectorCategory) {
        return false;
      }
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q) ||
        c.category.toLowerCase().includes(q) ||
        (c.toolIds || []).some((id) => id.toLowerCase().includes(q))
      );
    });
  }, [connectorsCatalog, connectorCategory, connectorQuery]);

  const sandboxFilteredCatalog = useMemo(() => {
    const q = sandboxToolFilter.trim().toLowerCase();
    return toolsCatalog.filter((t) => {
      if (sandboxCategoryFilter !== 'all' && t.category !== sandboxCategoryFilter) return false;
      if (!q) return true;
      return (
        t.id.toLowerCase().includes(q) ||
        t.name.toLowerCase().includes(q) ||
        t.provider.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q)
      );
    });
  }, [toolsCatalog, sandboxCategoryFilter, sandboxToolFilter]);

  const selectedToolSpec = useMemo(
    () => toolsCatalog.find((t) => t.id === selectedSandboxTool) || null,
    [toolsCatalog, selectedSandboxTool]
  );

  const pendingApprovalsCount = approvalsList.filter((a) => a.status === 'pending').length;
  const connectedCount = connectorsCatalog.filter((c) => c.status === 'connected').length;

  return (
    <div className="flex h-full flex-1 flex-col min-w-0 bg-zinc-50 dark:bg-[#09090B]">
      {/* Confirmation Modal for Mutating Tool Actions */}
      {confirmMutation && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
          <div className="w-full max-w-md rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2 text-amber-600 dark:text-amber-400">
                <ShieldAlert className="h-5 w-5 shrink-0" />
                <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Confirm External Action
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setConfirmMutation(null)}
                className="text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200"
                aria-label="Cancel confirmation"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
              You are about to execute a mutating action with{' '}
              <span className="font-mono font-semibold text-zinc-900 dark:text-zinc-100">{confirmMutation.toolId}</span>.
              Review the exact parameters below before proceeding.
            </p>
            <pre className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 p-3 text-[11px] font-mono overflow-x-auto max-h-48 text-zinc-800 dark:text-zinc-200">
              {JSON.stringify(confirmMutation.args, null, 2)}
            </pre>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmMutation(null)}
                className="rounded-lg border border-zinc-300 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const payload = confirmMutation;
                  setConfirmMutation(null);
                  void executeSandboxConfirmed(payload.toolId, payload.args);
                }}
                className="rounded-lg bg-blue-600 hover:bg-blue-500 px-3.5 py-1.5 text-xs font-medium text-white"
              >
                Confirm & Execute
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Credential Entry Modal */}
      {credModalConnector && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
          <form
            onSubmit={handleSaveCredentials}
            className="w-full max-w-md rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  Connect {credModalConnector.name}
                </h2>
                <p className="text-xs text-zinc-500 mt-0.5">{credModalConnector.setupNote}</p>
              </div>
              <button
                type="button"
                onClick={() => setCredModalConnector(null)}
                className="text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200"
                aria-label="Close modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">Account Label</label>
              <input
                type="text"
                value={credAccountLabel}
                onChange={(e) => setCredAccountLabel(e.target.value)}
                placeholder="e.g. Production Workspace"
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-3 py-2 text-xs text-zinc-900 dark:text-zinc-100 focus:border-blue-500 focus:outline-none"
              />
            </div>

            {(credModalConnector.credentialFields && credModalConnector.credentialFields.length > 0
              ? credModalConnector.credentialFields
              : [{ key: 'apiKey', label: 'API Key / Personal Access Token', placeholder: 'Paste token...', secret: true }]
            ).map((field) => (
              <div key={field.key}>
                <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                  {field.label}
                </label>
                <input
                  type={field.secret === false ? 'text' : 'password'}
                  required
                  value={credFieldsValues[field.key] || ''}
                  onChange={(e) => setCredFieldsValues((prev) => ({ ...prev, [field.key]: e.target.value }))}
                  placeholder={field.placeholder}
                  autoComplete="off"
                  className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-3 py-2 text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:border-blue-500 focus:outline-none"
                />
              </div>
            ))}

            <p className="text-[11px] text-zinc-500">
              Credentials are encrypted server-side with AES-256-GCM before storage and are never returned to the browser.
            </p>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setCredModalConnector(null)}
                className="rounded-lg border border-zinc-300 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyProviderId === credModalConnector.id}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 px-4 py-1.5 text-xs font-medium text-white"
              >
                <KeyRound className="h-3.5 w-3.5" />
                <span>{busyProviderId === credModalConnector.id ? 'Testing...' : 'Encrypt & Save'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Header + Navigation Tabs */}
      <header className="flex flex-wrap min-h-14 shrink-0 items-center justify-between gap-3 border-b border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-[#09090B] px-4 sm:px-6 py-2">
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            aria-label="Open navigation menu"
            className="lg:hidden inline-flex h-10 w-10 items-center justify-center rounded-lg text-zinc-600 dark:text-zinc-300"
          >
            <Menu className="h-5 w-5" />
          </button>
          <h1 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100 whitespace-nowrap">
            Tools & Integrations
          </h1>
        </div>

        <div className="flex items-center gap-1 rounded-lg bg-zinc-200/70 dark:bg-zinc-900 p-1 max-w-full overflow-x-auto no-scrollbar">
          {[
            { id: 'workflows', label: 'Workflows' },
            { id: 'connectors', label: `Marketplace (${connectedCount})` },
            { id: 'sandbox', label: `Sandbox (${toolsCatalog.length})` },
            { id: 'automations', label: `Automations (${workflows.length})` },
            { id: 'approvals', label: `Approvals (${pendingApprovalsCount})` },
            { id: 'logs', label: 'Audit Logs' },
          ].map((tb) => (
            <button
              key={tb.id}
              type="button"
              onClick={() => setActiveTab(tb.id as typeof activeTab)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                activeTab === tb.id
                  ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
              }`}
            >
              {tb.label}
            </button>
          ))}
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-4 sm:p-6">
        <div className="mx-auto max-w-6xl space-y-6">
          {errorNotice && (
            <div className="rounded-lg border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-4 py-2.5 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-2">
              <span>{errorNotice}</span>
              <button type="button" onClick={() => setErrorNotice('')} aria-label="Dismiss error">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {actionNotice && (
            <div className="rounded-lg border border-emerald-300 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-2.5 text-xs text-emerald-800 dark:text-emerald-200 flex items-center justify-between gap-2">
              <span>{actionNotice}</span>
              <button type="button" onClick={() => setActionNotice('')} aria-label="Dismiss notice">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* ==================== TAB 1: WORKFLOWS ==================== */}
          {activeTab === 'workflows' && (
            <div className="space-y-6">
              <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
                <div>
                  <h2 className="font-display text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
                    Specialized AI Workflows
                  </h2>
                  <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400 max-w-2xl">
                    Launch domain-tuned agents connected to Zapp AI&apos;s unified tool registry, research pipeline, and South African context.
                  </p>
                </div>

                <div className="relative w-full md:w-64">
                  <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-zinc-400" />
                  <input
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search AI workflows..."
                    aria-label="Search AI workflows"
                    className="w-full rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] pl-9 pr-3 py-2 text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:border-blue-500 focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {categories.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setSelectedCategory(cat)}
                    className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      selectedCategory === cat
                        ? 'border-blue-500/40 bg-blue-600/10 text-blue-600 dark:text-blue-400'
                        : 'border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {filteredTools.map((tool) => {
                  const Icon = TOOL_ICONS[tool.id] || PenTool;
                  return (
                    <div
                      key={tool.id}
                      className="flex flex-col justify-between rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2 mb-3">
                          <div className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-zinc-100 dark:bg-zinc-900 text-blue-600 dark:text-blue-400">
                            <Icon className="h-4 w-4" />
                          </div>
                          <span className="text-xs text-zinc-500 dark:text-zinc-400">{tool.category}</span>
                        </div>

                        <h3 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
                          {tool.name}
                        </h3>
                        <p className="mt-1.5 text-sm text-zinc-600 dark:text-zinc-400 leading-relaxed">
                          {tool.description}
                        </p>

                        {tool.visualCapabilities && tool.visualCapabilities.length > 0 && (
                          <p className="mt-3 text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                            {tool.visualCapabilities.join(' · ')}
                          </p>
                        )}

                        <div className="mt-4 space-y-1.5">
                          <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">Quick workflows</p>
                          {tool.suggestedInputs.map((sample, idx) => (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => onLaunchTool(tool, sample)}
                              className="w-full rounded-lg border border-zinc-200/80 dark:border-zinc-800 px-3 py-1.5 text-left text-xs text-zinc-700 dark:text-zinc-300 hover:border-blue-500/60 hover:text-blue-600 dark:hover:text-blue-400 transition-colors truncate"
                            >
                              {sample}
                            </button>
                          ))}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => onLaunchTool(tool, tool.starterPrompt)}
                        className="mt-5 w-full inline-flex items-center justify-center gap-2 rounded-lg bg-zinc-900 dark:bg-zinc-100 hover:opacity-90 px-4 py-2 text-xs font-medium text-white dark:text-zinc-900 transition-opacity"
                      >
                        <span>Open {tool.name}</span>
                        <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* ==================== TAB 2: MARKETPLACE & CONNECTIONS ==================== */}
          {activeTab === 'connectors' && (
            <div className="space-y-5">
              {/* Summary Bar */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {[
                  { label: 'Connected Accounts', value: connectedCount },
                  {
                    label: 'Workspace Session',
                    value: workspaceTokenActive ? getGoogleWorkspaceEmail() || 'Active' : 'Not Signed In',
                  },
                  { label: 'Active Registry Tools', value: toolsCatalog.length },
                  { label: 'Pending Approvals', value: pendingApprovalsCount },
                ].map((stat) => (
                  <div
                    key={stat.label}
                    className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-4"
                  >
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">{stat.label}</p>
                    <p className="mt-1 font-mono tabular-nums text-base font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                      {stat.value}
                    </p>
                  </div>
                ))}
              </div>

              {/* Google Workspace Unified Connect Banner */}
              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="space-y-1">
                  <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    Google Workspace Integration (Gmail, Calendar & Drive)
                  </h2>
                  <p className="text-xs text-zinc-600 dark:text-zinc-400 max-w-2xl">
                    OAuth tokens stay exclusively in browser memory for your active session and are cleared on sign-out. Mutating email, calendar, and Drive actions require explicit confirmation.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {workspaceTokenActive ? (
                    <>
                      <span className="text-xs font-mono text-emerald-600 dark:text-emerald-400">
                        Active · {getGoogleWorkspaceEmail() || 'Authorized'}
                      </span>
                      <button
                        type="button"
                        disabled={busyProviderId === 'google_workspace'}
                        onClick={() => void handleDisconnectGoogleWorkspace()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-red-300 dark:border-red-900 px-3 py-1.5 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30"
                      >
                        <Unplug className="h-3.5 w-3.5" />
                        <span>Disconnect Workspace</span>
                      </button>
                    </>
                  ) : (
                    <GoogleSignInButton
                      onClick={() => void handleConnectGoogleWorkspace()}
                      disabled={busyProviderId === 'google_workspace'}
                      label={
                        busyProviderId === 'google_workspace'
                          ? 'Connecting Workspace...'
                          : 'Sign in with Google Workspace'
                      }
                    />
                  )}
                </div>
              </div>

              {/* Search & Category Filter */}
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div className="flex flex-wrap gap-1.5">
                  {connectorCategories.map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setConnectorCategory(cat)}
                      className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        connectorCategory === cat
                          ? 'border-blue-500/40 bg-blue-600/10 text-blue-600 dark:text-blue-400'
                          : 'border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] text-zinc-600 dark:text-zinc-400'
                      }`}
                    >
                      {cat}
                    </button>
                  ))}
                </div>

                <div className="relative w-full md:w-64">
                  <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-zinc-400" />
                  <input
                    type="search"
                    value={connectorQuery}
                    onChange={(e) => setConnectorQuery(e.target.value)}
                    placeholder="Filter connectors..."
                    aria-label="Filter ecosystem connectors"
                    className="w-full rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] pl-9 pr-3 py-2 text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:border-blue-500 focus:outline-none"
                  />
                </div>
              </div>

              {/* Connectors Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {filteredConnectors.map((conn) => {
                  const isBusy = busyProviderId === conn.id;
                  const statusTone =
                    conn.status === 'connected'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : conn.status === 'error' || conn.status === 'expired'
                      ? 'text-red-600 dark:text-red-400'
                      : 'text-amber-600 dark:text-amber-400';

                  return (
                    <div
                      key={conn.id}
                      className="flex flex-col justify-between rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-3"
                    >
                      <div className="space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                              {conn.name}
                            </h3>
                            <p className="text-[11px] text-zinc-500 dark:text-zinc-400 font-mono">
                              {conn.category} · {conn.authMode}
                            </p>
                          </div>
                          <span className={`font-mono text-[11px] font-semibold uppercase whitespace-nowrap ${statusTone}`}>
                            {conn.status.replace(/_/g, ' ')}
                          </span>
                        </div>

                        <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">{conn.description}</p>

                        {(conn.accountLabel || (conn.grantedScopes && conn.grantedScopes.length > 0)) && (
                          <div className="text-[11px] font-mono text-zinc-600 dark:text-zinc-400 space-y-0.5 pt-1">
                            {conn.accountLabel && (
                              <p>
                                Account: <span className="text-zinc-900 dark:text-zinc-200">{conn.accountLabel}</span>
                              </p>
                            )}
                            {conn.grantedScopes && conn.grantedScopes.length > 0 && (
                              <p className="truncate" title={conn.grantedScopes.join(', ')}>
                                Scopes: {conn.grantedScopes.join(', ')}
                              </p>
                            )}
                          </div>
                        )}

                        {conn.lastError && (
                          <p className="text-[11px] text-red-600 dark:text-red-400 font-mono">{conn.lastError}</p>
                        )}
                      </div>

                      <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-2">
                        <p className="text-[11px] text-zinc-500">{conn.setupNote}</p>

                        {conn.authMode !== 'built_in' && conn.authMode !== 'mcp' && (
                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            {conn.authMode === 'workspace_oauth' && (
                              <GoogleSignInButton
                                onClick={() => void handleConnectGoogleWorkspace()}
                                disabled={isBusy}
                                label={workspaceTokenActive ? 'Reconnect Google' : 'Connect Google'}
                              />
                            )}

                            {conn.authMode === 'oauth2' && (
                              <>
                                {conn.oauthConfigured && (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleStartThreePartyOAuth(conn)}
                                    className="rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 px-3 py-1.5 text-xs font-medium text-white"
                                  >
                                    {conn.status === 'connected' ? 'Reconnect OAuth' : 'Connect OAuth'}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => openCredentialModal(conn)}
                                  className="rounded-lg border border-zinc-300 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                                >
                                  Use Token / API Key
                                </button>
                              </>
                            )}

                            {conn.authMode === 'api_key' && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => openCredentialModal(conn)}
                                className="rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 hover:opacity-90 px-3 py-1.5 text-xs font-medium"
                              >
                                {conn.status === 'connected' ? 'Update Credentials' : 'Connect Credentials'}
                              </button>
                            )}

                            {(conn.status === 'connected' || (conn.authMode === 'workspace_oauth' && workspaceTokenActive)) && (
                              <>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleTestConnector(conn)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-zinc-300 dark:border-zinc-700 px-2.5 py-1.5 text-xs text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                                >
                                  <CheckCircle2 className="h-3 w-3" />
                                  <span>Test</span>
                                </button>
                                {conn.authMode === 'oauth2' && (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleRefreshConnector(conn)}
                                    className="inline-flex items-center gap-1 rounded-lg border border-zinc-300 dark:border-zinc-700 px-2.5 py-1.5 text-xs text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                                  >
                                    <RefreshCw className="h-3 w-3" />
                                    <span>Refresh</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleDisconnectConnector(conn)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-red-300 dark:border-red-900 px-2.5 py-1.5 text-xs text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30"
                                >
                                  <Unplug className="h-3 w-3" />
                                  <span>Revoke</span>
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* ==================== TAB 3: LIVE TOOLS & SANDBOX ==================== */}
          {activeTab === 'sandbox' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Left Sidebar: Tool Picker + JSON Arguments */}
              <div className="lg:col-span-5 space-y-4">
                <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                      Registered Tool Catalog ({sandboxFilteredCatalog.length})
                    </h2>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-zinc-400" />
                      <input
                        type="search"
                        value={sandboxToolFilter}
                        onChange={(e) => setSandboxToolFilter(e.target.value)}
                        placeholder="Search tools..."
                        className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 pl-8 pr-2.5 py-1.5 text-xs"
                      />
                    </div>
                    <select
                      value={sandboxCategoryFilter}
                      onChange={(e) => setSandboxCategoryFilter(e.target.value)}
                      className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-1.5 text-xs"
                    >
                      <option value="all">All Categories</option>
                      <option value="research">Web & Research</option>
                      <option value="productivity">Productivity</option>
                      <option value="development">Development</option>
                      <option value="data">Data & Analytics</option>
                      <option value="compute">Compute</option>
                      <option value="creative">Creative</option>
                      <option value="business">Business & Automation</option>
                      <option value="workspace">Workspace</option>
                      <option value="integrations">MCP & Integrations</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5">
                      Select Tool
                    </label>
                    <select
                      value={selectedSandboxTool}
                      onChange={(e) => handleSelectSandboxTool(e.target.value)}
                      className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-3 py-2 text-xs font-mono"
                    >
                      {sandboxFilteredCatalog.map((tool) => (
                        <option key={tool.id} value={tool.id}>
                          {tool.id} — {tool.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  {selectedToolSpec && (
                    <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#09090B] p-3 space-y-1.5 text-[11px]">
                      <p className="font-medium text-zinc-900 dark:text-zinc-100">{selectedToolSpec.description}</p>
                      <p className="font-mono tabular-nums text-zinc-500">
                        v{selectedToolSpec.version} · {selectedToolSpec.provider} · {selectedToolSpec.riskLevel} ·{' '}
                        {selectedToolSpec.executionLimits.maxTimeoutMs}ms timeout ·{' '}
                        {selectedToolSpec.rateLimitPerMin}/min
                      </p>
                      <p className="font-mono text-zinc-500">
                        Schema: {Object.entries(selectedToolSpec.inputSchema).map(([k, v]) => `${k} (${v})`).join(' · ')}
                      </p>
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5">
                      Arguments (JSON)
                    </label>
                    <textarea
                      rows={7}
                      value={sandboxArgsJson}
                      onChange={(e) => setSandboxArgsJson(e.target.value)}
                      className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 p-3 text-xs font-mono"
                    />
                  </div>

                  <button
                    type="button"
                    disabled={sandboxExecuting}
                    onClick={() => void handleRunSandbox()}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 px-4 py-2 text-xs font-medium text-white transition-colors"
                  >
                    <Play className="h-3.5 w-3.5" />
                    <span>{sandboxExecuting ? 'Executing tool...' : 'Execute Tool Live'}</span>
                  </button>
                </div>
              </div>

              {/* Right Panel: Execution Outcome */}
              <div className="lg:col-span-7 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-4">
                <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Execution Outcome
                </h3>

                {sandboxResult ? (
                  <div className="space-y-4 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 dark:border-zinc-800 pb-2">
                      <span className="font-mono font-semibold text-zinc-800 dark:text-zinc-200">
                        {sandboxResult.toolId} ·{' '}
                        <span
                          className={
                            sandboxResult.status === 'executed'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : sandboxResult.status === 'pending_approval' ||
                                sandboxResult.status === 'requires_credentials'
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-red-600 dark:text-red-400'
                          }
                        >
                          {sandboxResult.status}
                        </span>
                      </span>
                      <span className="font-mono tabular-nums text-zinc-500">
                        {sandboxResult.durationMs}ms · {sandboxResult.riskLevel}
                      </span>
                    </div>

                    <p className="text-zinc-700 dark:text-zinc-300 font-medium">{sandboxResult.summary}</p>

                    {sandboxResult.approvalId && (
                      <div className="rounded-lg border border-amber-300 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 p-3 flex flex-wrap items-center justify-between gap-2 text-amber-800 dark:text-amber-200">
                        <span>Approval required before execution ({sandboxResult.approvalId}).</span>
                        <button
                          type="button"
                          onClick={() => setActiveTab('approvals')}
                          className="rounded bg-amber-600 hover:bg-amber-500 px-2.5 py-1 text-xs font-medium text-white"
                        >
                          Open Approvals Queue
                        </button>
                      </div>
                    )}

                    {/* Media Previews for Creative Studio Tools */}
                    {Boolean(
                      sandboxResult.data &&
                        typeof sandboxResult.data === 'object' &&
                        ('dataUrl' in (sandboxResult.data as Record<string, unknown>) ||
                          'base64' in (sandboxResult.data as Record<string, unknown>))
                    ) && (
                      <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-3 bg-zinc-50 dark:bg-zinc-900">
                        <img
                          src={
                            String((sandboxResult.data as Record<string, unknown>).dataUrl || '') ||
                            `data:${String((sandboxResult.data as Record<string, unknown>).mimeType || 'image/png')};base64,${String((sandboxResult.data as Record<string, unknown>).base64 || '')}`
                          }
                          alt="Generated visual output"
                          className="max-h-72 rounded-lg object-contain mx-auto"
                        />
                      </div>
                    )}

                    {Boolean(
                      sandboxResult.data &&
                        typeof sandboxResult.data === 'object' &&
                        'audioDataUrl' in (sandboxResult.data as Record<string, unknown>)
                    ) && (
                      <audio
                        controls
                        src={String((sandboxResult.data as Record<string, unknown>).audioDataUrl)}
                        className="w-full"
                      />
                    )}

                    <div>
                      <p className="text-[11px] font-medium text-zinc-400 mb-1">Result Payload:</p>
                      <pre className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 p-3 text-[11px] font-mono overflow-x-auto text-zinc-800 dark:text-zinc-200 max-h-[28rem]">
                        {JSON.stringify(sandboxResult.data || sandboxResult, null, 2)}
                      </pre>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-zinc-500 py-16 text-center">
                    Pick any registered tool or approved MCP tool, configure JSON arguments, and click &quot;Execute Tool Live&quot;.
                  </p>
                )}
              </div>
            </div>
          )}

          {/* ==================== TAB 4: AUTOMATIONS ==================== */}
          {activeTab === 'automations' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <form
                onSubmit={handleCreateWorkflow}
                className="lg:col-span-5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-4 h-fit"
              >
                <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Create Multi-Step Automation
                </h2>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Chain any registered tools. Reference earlier step outputs using{' '}
                  <code className="font-mono text-[11px]">{'{{step-1.summary}}'}</code>.
                </p>

                <div>
                  <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                    Workflow Name
                  </label>
                  <input
                    type="text"
                    required
                    value={newWfName}
                    onChange={(e) => setNewWfName(e.target.value)}
                    placeholder="e.g. Daily Competitor Digest"
                    className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-3 py-2 text-xs"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                    Description
                  </label>
                  <input
                    type="text"
                    value={newWfDesc}
                    onChange={(e) => setNewWfDesc(e.target.value)}
                    placeholder="Optional summary of this automation"
                    className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-3 py-2 text-xs"
                  />
                </div>

                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">Pipeline Steps</span>
                    <button
                      type="button"
                      onClick={() =>
                        setNewWfSteps((prev) => [
                          ...prev,
                          {
                            id: `step-${prev.length + 1}`,
                            toolId: toolsCatalog[0]?.id || 'math_eval',
                            argsJson: JSON.stringify(
                              toolsCatalog[0] ? buildDefaultArgsForTool(toolsCatalog[0]) : {},
                              null,
                              2
                            ),
                          },
                        ])
                      }
                      className="inline-flex items-center gap-1 rounded border border-zinc-300 dark:border-zinc-700 px-2 py-1 text-[11px]"
                    >
                      <Plus className="h-3 w-3" />
                      <span>Add Step</span>
                    </button>
                  </div>

                  {newWfSteps.map((step, idx) => (
                    <div
                      key={idx}
                      className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#09090B] p-3 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[11px] font-semibold text-zinc-700 dark:text-zinc-300">
                          {step.id}
                        </span>
                        {newWfSteps.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setNewWfSteps((prev) => prev.filter((_, i) => i !== idx))}
                            className="text-zinc-400 hover:text-red-500"
                            aria-label="Remove step"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                      <select
                        value={step.toolId}
                        onChange={(e) => {
                          const tid = e.target.value;
                          const spec = toolsCatalog.find((t) => t.id === tid);
                          setNewWfSteps((prev) =>
                            prev.map((s, i) =>
                              i === idx
                                ? {
                                    ...s,
                                    toolId: tid,
                                    argsJson: spec ? JSON.stringify(buildDefaultArgsForTool(spec), null, 2) : '{}',
                                  }
                                : s
                            )
                          );
                        }}
                        className="w-full rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 py-1.5 text-xs font-mono"
                      >
                        {toolsCatalog.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.id} ({t.name})
                          </option>
                        ))}
                      </select>
                      <textarea
                        rows={3}
                        value={step.argsJson}
                        onChange={(e) =>
                          setNewWfSteps((prev) =>
                            prev.map((s, i) => (i === idx ? { ...s, argsJson: e.target.value } : s))
                          )
                        }
                        className="w-full rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2 text-[11px] font-mono"
                      />
                    </div>
                  ))}
                </div>

                <button
                  type="submit"
                  className="w-full rounded-lg bg-blue-600 hover:bg-blue-500 px-4 py-2 text-xs font-medium text-white"
                >
                  Save Automation Workflow
                </button>
              </form>

              <div className="lg:col-span-7 space-y-4">
                <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800">
                    <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                      Saved Workflows ({workflows.length})
                    </h2>
                  </div>
                  <div className="divide-y divide-zinc-200 dark:divide-zinc-800">
                    {workflows.length === 0 ? (
                      <p className="p-6 text-center text-xs text-zinc-500">No automation workflows created yet.</p>
                    ) : (
                      workflows.map((wf) => (
                        <div key={wf.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <div className="space-y-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-xs text-zinc-900 dark:text-zinc-100">{wf.name}</span>
                              <span className="font-mono text-[11px] text-zinc-500 tabular-nums">
                                {wf.steps.length} {wf.steps.length === 1 ? 'step' : 'steps'}
                                {wf.lastStatus ? ` · Last: ${wf.lastStatus}` : ''}
                              </span>
                            </div>
                            {wf.description && <p className="text-xs text-zinc-500 truncate">{wf.description}</p>}
                            <p className="font-mono text-[11px] text-zinc-400 truncate">
                              {wf.steps.map((s) => s.toolId).join(' -> ')}
                            </p>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              disabled={runningWfId === wf.id}
                              onClick={() => void handleRunWorkflow(wf.id)}
                              className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                            >
                              <Play className="h-3 w-3" />
                              <span>{runningWfId === wf.id ? 'Running...' : 'Run'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteWorkflow(wf.id)}
                              className="rounded-lg border border-red-300 dark:border-red-900 px-2.5 py-1.5 text-xs text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30"
                              aria-label={`Delete workflow ${wf.name}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {/* Recent Runs */}
                <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800">
                    <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                      Recent Workflow Runs
                    </h3>
                  </div>
                  <div className="divide-y divide-zinc-200 dark:divide-zinc-800">
                    {workflowRuns.length === 0 ? (
                      <p className="p-5 text-center text-xs text-zinc-500">No runs recorded yet.</p>
                    ) : (
                      workflowRuns.map((run) => (
                        <div key={run.id} className="p-4 space-y-1.5 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono font-medium text-zinc-900 dark:text-zinc-100">
                              {run.workflow_id} · {run.status}
                            </span>
                            <span className="font-mono tabular-nums text-[11px] text-zinc-500">
                              {run.duration_ms}ms · {new Date(run.started_at).toLocaleString()}
                            </span>
                          </div>
                          {run.stepResults.map((sr) => (
                            <p key={sr.stepId} className="font-mono text-[11px] text-zinc-500 truncate">
                              [{sr.stepId}] {sr.toolId} · {sr.status} — {sr.summary}
                            </p>
                          ))}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ==================== TAB 5: APPROVALS QUEUE ==================== */}
          {activeTab === 'approvals' && (
            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] overflow-hidden">
              <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800">
                <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Tool Approvals & Consent Queue
                </h2>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                  Sensitive external communications, webhooks, browser form submissions, and MCP actions require explicit approval before execution.
                </p>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500">
                    <tr>
                      <th className="px-4 py-3 font-medium">Tool</th>
                      <th className="px-4 py-3 font-medium">Risk</th>
                      <th className="px-4 py-3 font-medium">Reason</th>
                      <th className="px-4 py-3 font-medium">Status</th>
                      <th className="px-4 py-3 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                    {approvalsList.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-4 py-6 text-center text-zinc-500">
                          No tool approval requests in the queue.
                        </td>
                      </tr>
                    ) : (
                      approvalsList.map((app) => (
                        <tr key={app.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-900/50">
                          <td className="px-4 py-3 font-mono font-medium text-zinc-900 dark:text-zinc-100">
                            {app.tool_id}
                          </td>
                          <td className="px-4 py-3 font-mono capitalize text-zinc-600 dark:text-zinc-400">
                            {app.risk_level}
                          </td>
                          <td className="px-4 py-3 text-zinc-600 dark:text-zinc-400 max-w-xs truncate">{app.reason}</td>
                          <td className="px-4 py-3">
                            <span
                              className={`font-mono font-medium uppercase ${
                                app.status === 'approved'
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : app.status === 'denied'
                                  ? 'text-red-600 dark:text-red-400'
                                  : 'text-amber-600 dark:text-amber-400'
                              }`}
                            >
                              {app.status}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right">
                            {app.status === 'pending' ? (
                              <div className="inline-flex items-center gap-1.5 justify-end">
                                <button
                                  type="button"
                                  onClick={() => void handleDecideApproval(app.id, 'approved')}
                                  className="rounded bg-emerald-600 hover:bg-emerald-500 px-2.5 py-1 text-xs font-medium text-white"
                                >
                                  Approve & Run
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleDecideApproval(app.id, 'denied')}
                                  className="rounded border border-red-300 dark:border-red-900 px-2.5 py-1 text-xs text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30"
                                >
                                  Deny
                                </button>
                              </div>
                            ) : (
                              <span className="text-zinc-400 font-mono text-[11px]">{app.decision_note || 'Resolved'}</span>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ==================== TAB 6: AUDIT LOGS ==================== */}
          {activeTab === 'logs' && (
            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] overflow-hidden">
              <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800">
                <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Personal Tool Execution Audit Logs
                </h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500">
                    <tr>
                      <th className="px-4 py-3 font-medium">Tool</th>
                      <th className="px-4 py-3 font-medium">Status</th>
                      <th className="px-4 py-3 font-medium">Risk</th>
                      <th className="px-4 py-3 font-medium text-right">Duration</th>
                      <th className="px-4 py-3 font-medium">Summary</th>
                      <th className="px-4 py-3 font-medium">Time</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                    {toolLogs.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-6 text-center text-zinc-500">
                          No tool executions logged yet.
                        </td>
                      </tr>
                    ) : (
                      toolLogs.map((log) => (
                        <tr key={log.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-900/50">
                          <td className="px-4 py-2.5 font-mono text-zinc-900 dark:text-zinc-100">{log.tool_id}</td>
                          <td className="px-4 py-2.5 font-mono">{log.status}</td>
                          <td className="px-4 py-2.5 font-mono text-zinc-500">{log.risk_level}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">{log.duration_ms}ms</td>
                          <td className="px-4 py-2.5 text-zinc-600 dark:text-zinc-400 max-w-xs truncate">
                            {log.error_message || log.summary}
                          </td>
                          <td className="px-4 py-2.5 font-mono text-zinc-500 whitespace-nowrap">
                            {new Date(log.created_at).toLocaleString()}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
