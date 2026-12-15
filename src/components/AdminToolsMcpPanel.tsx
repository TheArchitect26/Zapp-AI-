import { CheckCircle2, Plus, RefreshCw, Search, ShieldCheck, Trash2, XCircle } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import type { AgentDefinition, McpServerItem, ToolExecutionLogItem, UnifiedToolInfo } from '../types';

interface AdminToolsMcpPanelProps {
  onFlashStatus: (msg: string) => void;
  onError: (msg: string) => void;
}

export function AdminToolsMcpPanel({ onFlashStatus, onError }: AdminToolsMcpPanelProps) {
  const [tools, setTools] = useState<UnifiedToolInfo[]>([]);
  const [mcpServers, setMcpServers] = useState<McpServerItem[]>([]);
  const [agents, setAgents] = useState<AgentDefinition[]>([]);
  const [logs, setLogs] = useState<ToolExecutionLogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [toolFilter, setToolFilter] = useState('');

  // Add MCP server form
  const [mcpName, setMcpName] = useState('');
  const [mcpEndpoint, setMcpEndpoint] = useState('');
  const [mcpDesc, setMcpDesc] = useState('');
  const [mcpAuthType, setMcpAuthType] = useState<'none' | 'bearer' | 'api_key' | 'custom_header'>('none');
  const [mcpAuthHeader, setMcpAuthHeader] = useState('Authorization');
  const [mcpAuthSecret, setMcpAuthSecret] = useState('');
  const [creatingMcp, setCreatingMcp] = useState(false);

  // Selected agent for Tool ACL editing
  const [selectedAgentId, setSelectedAgentId] = useState<string>('');
  const [agentToolDraft, setAgentToolDraft] = useState<string[]>([]);
  const [savingAgentAcl, setSavingAgentAcl] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [toolsRes, mcpRes, wsRes, logsRes] = await Promise.all([
        api.adminGetTools(),
        api.adminGetMcpServers(),
        api.getWorkspaces(),
        api.adminGetToolLogs(50),
      ]);
      setTools(toolsRes.tools);
      setMcpServers(mcpRes.servers);
      setAgents(wsRes.agents);
      setLogs(logsRes.logs);

      if (!selectedAgentId && wsRes.agents.length > 0) {
        const first = wsRes.agents[0];
        setSelectedAgentId(first.id);
        setAgentToolDraft(first.allowedToolIds || []);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to load tool governance data.');
    } finally {
      setLoading(false);
    }
  }, [onError, selectedAgentId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleToggleToolEnabled = async (tool: UnifiedToolInfo) => {
    try {
      await api.adminUpdateToolPolicy(tool.id, { isEnabled: !tool.isEnabled });
      await loadAll();
      onFlashStatus(`Tool ${tool.id} ${!tool.isEnabled ? 'enabled' : 'disabled'}.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to update tool policy.');
    }
  };

  const handleToggleToolApproval = async (tool: UnifiedToolInfo) => {
    try {
      await api.adminUpdateToolPolicy(tool.id, { requiresApproval: !tool.requiresApproval });
      await loadAll();
      onFlashStatus(`Approval policy updated for ${tool.id}.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to update approval policy.');
    }
  };

  const handleUpdateRateLimit = async (tool: UnifiedToolInfo, nextLimit: number) => {
    if (!Number.isFinite(nextLimit) || nextLimit < 1) return;
    try {
      await api.adminUpdateToolPolicy(tool.id, { rateLimitPerMin: Math.round(nextLimit) });
      await loadAll();
      onFlashStatus(`Updated rate limit for ${tool.id} to ${Math.round(nextLimit)}/min.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to update rate limit.');
    }
  };

  const handleCreateMcp = async (e: FormEvent) => {
    e.preventDefault();
    setCreatingMcp(true);
    try {
      await api.adminCreateMcpServer({
        name: mcpName.trim(),
        endpointUrl: mcpEndpoint.trim(),
        description: mcpDesc.trim(),
        authType: mcpAuthType,
        authHeaderName: mcpAuthHeader.trim() || 'Authorization',
        authSecret: mcpAuthSecret.trim() || undefined,
      });
      setMcpName('');
      setMcpEndpoint('');
      setMcpDesc('');
      setMcpAuthSecret('');
      await loadAll();
      onFlashStatus('MCP server registered (pending discovery and approval).');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to add MCP server.');
    } finally {
      setCreatingMcp(false);
    }
  };

  const handleDiscoverMcp = async (serverId: string) => {
    try {
      const res = await api.adminDiscoverMcpServer(serverId);
      await loadAll();
      if (res.ok) {
        onFlashStatus(`Discovered ${res.toolsDiscovered ?? 0} tools from MCP server.`);
      } else {
        onError(res.error || 'MCP discovery failed.');
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : 'MCP discovery error.');
    }
  };

  const handleApproveMcpServer = async (
    serverId: string,
    approvalStatus: 'approved' | 'rejected',
    isEnabled: boolean
  ) => {
    try {
      await api.adminUpdateMcpServer(serverId, { approvalStatus, isEnabled });
      await loadAll();
      onFlashStatus(`MCP server ${approvalStatus}.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to update MCP server.');
    }
  };

  const handleApproveMcpTool = async (toolRowId: string, isApproved: boolean, isEnabled: boolean) => {
    try {
      await api.adminUpdateMcpTool(toolRowId, { isApproved, isEnabled });
      await loadAll();
      onFlashStatus('MCP tool approval updated.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to update MCP tool.');
    }
  };

  const handleDeleteMcpServer = async (serverId: string) => {
    try {
      await api.adminDeleteMcpServer(serverId);
      await loadAll();
      onFlashStatus('MCP server removed.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to delete MCP server.');
    }
  };

  const handleSaveAgentAcl = async () => {
    if (!selectedAgentId) return;
    setSavingAgentAcl(true);
    try {
      await api.adminUpdateAgent(selectedAgentId, { allowedToolIds: agentToolDraft });
      await loadAll();
      onFlashStatus('Agent tool allowlist saved.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to save agent tool allowlist.');
    } finally {
      setSavingAgentAcl(false);
    }
  };

  const filteredTools = useMemo(() => {
    const q = toolFilter.trim().toLowerCase();
    if (!q) return tools;
    return tools.filter(
      (t) =>
        t.id.toLowerCase().includes(q) ||
        t.name.toLowerCase().includes(q) ||
        t.category.toLowerCase().includes(q) ||
        t.provider.toLowerCase().includes(q)
    );
  }, [tools, toolFilter]);

  if (loading && tools.length === 0) {
    return <div className="h-48 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] animate-pulse" />;
  }

  return (
    <div className="space-y-6">
      {/* ==================== SECTION 1: MCP SERVERS & DISCOVERY ==================== */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <form
          onSubmit={handleCreateMcp}
          className="lg:col-span-5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-3 h-fit"
        >
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-blue-500" />
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Register External MCP Server
            </h2>
          </div>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Remote Model Context Protocol servers require HTTPS URLs, SSRF validation, capability discovery, and explicit admin approval before execution.
          </p>

          <div>
            <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">Server Name</label>
            <input
              type="text"
              required
              value={mcpName}
              onChange={(e) => setMcpName(e.target.value)}
              placeholder="e.g. Linear Engineering MCP"
              className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-3 py-2 text-xs"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              HTTPS Endpoint URL (JSON-RPC 2.0)
            </label>
            <input
              type="url"
              required
              value={mcpEndpoint}
              onChange={(e) => setMcpEndpoint(e.target.value)}
              placeholder="https://mcp.example.com/rpc"
              className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-3 py-2 text-xs font-mono"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">Description</label>
            <input
              type="text"
              value={mcpDesc}
              onChange={(e) => setMcpDesc(e.target.value)}
              placeholder="Capabilities provided by this server"
              className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-3 py-2 text-xs"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">Auth Mode</label>
              <select
                value={mcpAuthType}
                onChange={(e) => setMcpAuthType(e.target.value as typeof mcpAuthType)}
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-2 text-xs"
              >
                <option value="none">None</option>
                <option value="bearer">Bearer Token</option>
                <option value="api_key">API Key Header</option>
                <option value="custom_header">Custom Header</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">Header Name</label>
              <input
                type="text"
                value={mcpAuthHeader}
                onChange={(e) => setMcpAuthHeader(e.target.value)}
                disabled={mcpAuthType === 'none'}
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-2 text-xs font-mono disabled:opacity-50"
              />
            </div>
          </div>

          {mcpAuthType !== 'none' && (
            <div>
              <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                Encrypted Auth Secret
              </label>
              <input
                type="password"
                value={mcpAuthSecret}
                onChange={(e) => setMcpAuthSecret(e.target.value)}
                placeholder="Stored AES-256-GCM encrypted server-side"
                autoComplete="off"
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-3 py-2 text-xs font-mono"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={creatingMcp}
            className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 px-4 py-2 text-xs font-medium text-white"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{creatingMcp ? 'Registering...' : 'Register MCP Server'}</span>
          </button>
        </form>

        <div className="lg:col-span-7 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2">
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              MCP Servers ({mcpServers.length})
            </h2>
          </div>

          <div className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {mcpServers.length === 0 ? (
              <p className="p-6 text-center text-xs text-zinc-500">No external MCP servers registered.</p>
            ) : (
              mcpServers.map((srv) => (
                <div key={srv.id} className="p-4 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-0.5 min-w-0">
                      <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{srv.name}</h3>
                      <p className="font-mono text-[11px] text-zinc-500 break-all">{srv.endpointUrl}</p>
                      <p className="font-mono text-[11px] text-zinc-500">
                        Approval: <strong className="text-zinc-800 dark:text-zinc-200">{srv.approvalStatus}</strong> ·{' '}
                        {srv.isEnabled ? 'Enabled' : 'Disabled'} · {srv.tools.length} discovered tools
                      </p>
                      {srv.lastError && <p className="font-mono text-[11px] text-red-500">{srv.lastError}</p>}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleDiscoverMcp(srv.id)}
                        className="inline-flex items-center gap-1 rounded border border-zinc-300 dark:border-zinc-700 px-2.5 py-1 text-xs hover:bg-zinc-100 dark:hover:bg-zinc-800"
                      >
                        <RefreshCw className="h-3 w-3" />
                        <span>Discover</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void handleApproveMcpServer(
                            srv.id,
                            'approved',
                            srv.approvalStatus === 'approved' ? !srv.isEnabled : true
                          )
                        }
                        className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 px-2.5 py-1 text-xs font-medium"
                      >
                        <CheckCircle2 className="h-3 w-3" />
                        <span>
                          {srv.approvalStatus === 'approved'
                            ? srv.isEnabled
                              ? 'Disable'
                              : 'Enable'
                            : 'Approve & Enable'}
                        </span>
                      </button>
                      {srv.approvalStatus !== 'rejected' && (
                        <button
                          type="button"
                          onClick={() => void handleApproveMcpServer(srv.id, 'rejected', false)}
                          className="inline-flex items-center gap-1 rounded border border-amber-500/40 px-2.5 py-1 text-xs text-amber-600 dark:text-amber-400"
                        >
                          <XCircle className="h-3 w-3" />
                          <span>Reject</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleDeleteMcpServer(srv.id)}
                        className="rounded border border-red-300 dark:border-red-900 px-2 py-1 text-xs text-red-600 dark:text-red-400"
                        aria-label={`Delete MCP server ${srv.name}`}
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>

                  {srv.tools.length > 0 && (
                    <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#09090B] divide-y divide-zinc-200 dark:divide-zinc-800">
                      {srv.tools.map((mt) => (
                        <div key={mt.id} className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="min-w-0">
                            <p className="font-mono text-zinc-900 dark:text-zinc-100">{mt.registeredToolId}</p>
                            <p className="text-[11px] text-zinc-500 truncate">{mt.description}</p>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="font-mono text-[11px] text-zinc-500">{mt.riskLevel}</span>
                            <button
                              type="button"
                              onClick={() => void handleApproveMcpTool(mt.id, !mt.isApproved, true)}
                              className={`rounded border px-2.5 py-1 text-[11px] font-medium ${
                                mt.isApproved
                                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                                  : 'border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300'
                              }`}
                            >
                              {mt.isApproved ? 'Approved' : 'Approve Tool'}
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* ==================== SECTION 2: AGENT TOOL ACL EDITOR ==================== */}
      <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Agent Tool Assignment & ACLs
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
              Leave allowlist empty to inherit workspace permissions, or check explicit tools to restrict a specialist agent.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={selectedAgentId}
              onChange={(e) => {
                const nextId = e.target.value;
                setSelectedAgentId(nextId);
                const ag = agents.find((a) => a.id === nextId);
                setAgentToolDraft(ag?.allowedToolIds || []);
              }}
              className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-3 py-1.5 text-xs"
            >
              {agents.map((ag) => (
                <option key={ag.id} value={ag.id}>
                  {ag.name} ({ag.role})
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={savingAgentAcl || !selectedAgentId}
              onClick={() => void handleSaveAgentAcl()}
              className="rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 px-3.5 py-1.5 text-xs font-medium text-white"
            >
              {savingAgentAcl ? 'Saving...' : 'Save Agent ACL'}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2 max-h-56 overflow-y-auto pr-1">
          {tools.map((t) => {
            const checked = agentToolDraft.includes(t.id);
            return (
              <label
                key={t.id}
                className="flex items-center gap-2 rounded-lg border border-zinc-200 dark:border-zinc-800 px-2.5 py-1.5 text-xs cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-900/50"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(e) => {
                    if (e.target.checked) {
                      setAgentToolDraft((prev) => [...prev, t.id]);
                    } else {
                      setAgentToolDraft((prev) => prev.filter((id) => id !== t.id));
                    }
                  }}
                  className="h-3.5 w-3.5 rounded border-zinc-300 text-blue-600"
                />
                <span className="font-mono text-[11px] truncate text-zinc-800 dark:text-zinc-200">{t.id}</span>
              </label>
            );
          })}
        </div>
      </div>

      {/* ==================== SECTION 3: UNIFIED TOOL REGISTRY GOVERNANCE ==================== */}
      <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] overflow-hidden">
        <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Unified Tool Registry Governance ({filteredTools.length})
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Enable, disable, enforce consent gates, and monitor execution reliability per registered tool.
            </p>
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-zinc-400" />
            <input
              type="search"
              value={toolFilter}
              onChange={(e) => setToolFilter(e.target.value)}
              placeholder="Filter tools..."
              className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 pl-8 pr-3 py-1.5 text-xs"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">Tool</th>
                <th className="px-4 py-2.5 font-medium">Category · Provider</th>
                <th className="px-4 py-2.5 font-medium">Risk · Timeout</th>
                <th className="px-4 py-2.5 font-medium text-right">Telemetry</th>
                <th className="px-4 py-2.5 font-medium text-right">Rate/Min</th>
                <th className="px-4 py-2.5 font-medium text-right">Controls</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
              {filteredTools.map((t) => (
                <tr key={t.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-900/50">
                  <td className="px-4 py-2.5">
                    <p className="font-mono font-medium text-zinc-900 dark:text-zinc-100">{t.id}</p>
                    <p className="text-[11px] text-zinc-500 truncate max-w-xs">{t.name} · v{t.version}</p>
                  </td>
                  <td className="px-4 py-2.5 font-mono text-zinc-600 dark:text-zinc-400">
                    {t.category} · {t.provider}
                  </td>
                  <td className="px-4 py-2.5 font-mono tabular-nums text-zinc-600 dark:text-zinc-400">
                    {t.riskLevel} · {t.timeoutMs}ms
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-zinc-600 dark:text-zinc-400">
                    {t.stats ? `${t.stats.callsCount} calls · ${t.stats.avgLatencyMs}ms` : '0 calls'}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <input
                      type="number"
                      min={1}
                      max={300}
                      defaultValue={t.rateLimitPerMin}
                      onBlur={(e) => {
                        const val = Number(e.target.value);
                        if (val !== t.rateLimitPerMin) void handleUpdateRateLimit(t, val);
                      }}
                      className="w-16 rounded border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2 py-1 text-right text-xs font-mono tabular-nums"
                    />
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <div className="inline-flex items-center gap-1.5 justify-end">
                      <button
                        type="button"
                        onClick={() => void handleToggleToolApproval(t)}
                        className={`rounded border px-2 py-1 text-[11px] font-medium ${
                          t.requiresApproval
                            ? 'border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400'
                            : 'border-zinc-300 dark:border-zinc-700 text-zinc-500'
                        }`}
                      >
                        {t.requiresApproval ? 'Approval Req' : 'Auto Run'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleToggleToolEnabled(t)}
                        className={`rounded border px-2 py-1 text-[11px] font-medium ${
                          t.isEnabled
                            ? 'border-blue-500/40 bg-blue-500/10 text-blue-600 dark:text-blue-400'
                            : 'border-zinc-300 dark:border-zinc-700 text-zinc-500'
                        }`}
                      >
                        {t.isEnabled ? 'Enabled' : 'Disabled'}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* ==================== SECTION 4: GLOBAL TOOL EXECUTION AUDIT LOGS ==================== */}
      <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800">
          <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Global Tool Execution Audit Logs
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">Tool</th>
                <th className="px-4 py-2.5 font-medium">User ID</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 font-medium text-right">Duration</th>
                <th className="px-4 py-2.5 font-medium">Summary</th>
                <th className="px-4 py-2.5 font-medium">Timestamp</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-5 text-center text-zinc-500">
                    No tool audit logs recorded yet.
                  </td>
                </tr>
              ) : (
                logs.map((log) => (
                  <tr key={log.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-900/50">
                    <td className="px-4 py-2.5 font-mono text-zinc-900 dark:text-zinc-100">{log.tool_id}</td>
                    <td className="px-4 py-2.5 font-mono text-zinc-500">{log.user_id.slice(0, 10)}</td>
                    <td className="px-4 py-2.5 font-mono">{log.status}</td>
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
    </div>
  );
}
