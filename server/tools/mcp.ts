import crypto from 'crypto';
import { db } from '../db.ts';
import { decryptSecret, encryptSecret, maskSecret } from '../security/vault.ts';
import { assertSafeExternalHttpsUrl, safeFetchHttps, sanitizeUntrustedText } from './security.ts';
import type { ToolDefinitionSpec, ToolRiskLevel } from './types.ts';

export interface McpServerRecord {
  id: string;
  name: string;
  slug: string;
  description: string;
  endpoint_url: string;
  transport: 'http_jsonrpc' | 'sse_http';
  auth_type: 'none' | 'bearer' | 'api_key' | 'custom_header';
  encrypted_auth_secret: string | null;
  auth_header_name: string;
  approval_status: 'pending' | 'approved' | 'rejected';
  is_enabled: number;
  allowed_agent_ids_json: string;
  rate_limit_per_min: number;
  timeout_ms: number;
  capabilities_json: string;
  last_discovered_at: string | null;
  last_error: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface McpServerToolRecord {
  id: string;
  server_id: string;
  tool_name: string;
  registered_tool_id: string;
  description: string;
  input_schema_json: string;
  risk_level: ToolRiskLevel;
  is_approved: number;
  is_enabled: number;
  allowed_agent_ids_json: string;
  created_at: string;
  updated_at: string;
}

function buildMcpAuthHeaders(server: McpServerRecord): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': 'ZappAI-MCP-Client/2.0',
  };
  if (server.auth_type === 'none' || !server.encrypted_auth_secret) {
    return headers;
  }
  const secret = decryptSecret(server.encrypted_auth_secret);
  if (!secret) return headers;

  const headerName = (server.auth_header_name || 'Authorization').replace(/[\r\n:]/g, '') || 'Authorization';
  if (server.auth_type === 'bearer' && headerName.toLowerCase() === 'authorization') {
    headers[headerName] = secret.startsWith('Bearer ') ? secret : `Bearer ${secret}`;
  } else {
    headers[headerName] = secret;
  }
  return headers;
}

function inferMcpToolRisk(toolName: string, description: string): ToolRiskLevel {
  const txt = `${toolName} ${description}`.toLowerCase();
  if (/(delete|drop|remove|destroy|purge|terminate|wipe)/.test(txt)) return 'destructive';
  if (/(pay|invoice|charge|refund|transfer|billing|stripe|paystack)/.test(txt)) return 'financial_sensitive';
  if (/(send|email|post|message|notify|webhook|publish|comment|create_issue|merge)/.test(txt)) {
    return 'external_comms';
  }
  if (/(create|update|write|edit|insert|patch|put|upload|save)/.test(txt)) return 'data_mutation';
  return 'read_only';
}

export function listMcpServersWithTools() {
  const servers = db.prepare(`SELECT * FROM mcp_servers ORDER BY created_at DESC`).all() as McpServerRecord[];
  const tools = db.prepare(`SELECT * FROM mcp_server_tools ORDER BY tool_name ASC`).all() as McpServerToolRecord[];

  return servers.map((s) => ({
    id: s.id,
    name: s.name,
    slug: s.slug,
    description: s.description,
    endpointUrl: s.endpoint_url,
    transport: s.transport,
    authType: s.auth_type,
    authHeaderName: s.auth_header_name,
    hasAuthSecret: Boolean(s.encrypted_auth_secret),
    maskedSecret: s.encrypted_auth_secret ? maskSecret(decryptSecret(s.encrypted_auth_secret)) : '',
    approvalStatus: s.approval_status,
    isEnabled: Boolean(s.is_enabled),
    allowedAgentIds: JSON.parse(s.allowed_agent_ids_json || '[]') as string[],
    rateLimitPerMin: s.rate_limit_per_min,
    timeoutMs: s.timeout_ms,
    capabilities: JSON.parse(s.capabilities_json || '{}') as Record<string, unknown>,
    lastDiscoveredAt: s.last_discovered_at,
    lastError: s.last_error,
    createdAt: s.created_at,
    updatedAt: s.updated_at,
    tools: tools
      .filter((t) => t.server_id === s.id)
      .map((t) => ({
        id: t.id,
        serverId: t.server_id,
        toolName: t.tool_name,
        registeredToolId: t.registered_tool_id,
        description: t.description,
        inputSchema: JSON.parse(t.input_schema_json || '{}') as Record<string, string>,
        riskLevel: t.risk_level,
        isApproved: Boolean(t.is_approved),
        isEnabled: Boolean(t.is_enabled),
        allowedAgentIds: JSON.parse(t.allowed_agent_ids_json || '[]') as string[],
      })),
  }));
}

export function createMcpServer(input: {
  name: string;
  description?: string;
  endpointUrl: string;
  transport?: 'http_jsonrpc' | 'sse_http';
  authType?: 'none' | 'bearer' | 'api_key' | 'custom_header';
  authSecret?: string;
  authHeaderName?: string;
  allowedAgentIds?: string[];
  rateLimitPerMin?: number;
  timeoutMs?: number;
  createdBy: string;
}): ReturnType<typeof listMcpServersWithTools>[number] {
  const name = String(input.name || '').trim().slice(0, 80);
  if (name.length < 2) throw new Error('MCP server name must be at least 2 characters.');

  assertSafeExternalHttpsUrl(input.endpointUrl);
  const id = crypto.randomUUID();
  const baseSlug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '')
      .slice(0, 32) || 'mcp';
  const slug = `${baseSlug}_${id.slice(0, 4)}`;
  const now = new Date().toISOString();

  const authType = input.authType && ['none', 'bearer', 'api_key', 'custom_header'].includes(input.authType)
    ? input.authType
    : 'none';
  const encryptedAuthSecret =
    authType !== 'none' && input.authSecret?.trim() ? encryptSecret(input.authSecret.trim()) : null;

  db.prepare(`
    INSERT INTO mcp_servers (
      id, name, slug, description, endpoint_url, transport, auth_type, encrypted_auth_secret,
      auth_header_name, approval_status, is_enabled, allowed_agent_ids_json, rate_limit_per_min,
      timeout_ms, capabilities_json, created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?, '{}', ?, ?, ?)
  `).run(
    id,
    name,
    slug,
    String(input.description || '').trim().slice(0, 300),
    input.endpointUrl.trim(),
    input.transport === 'sse_http' ? 'sse_http' : 'http_jsonrpc',
    authType,
    encryptedAuthSecret,
    String(input.authHeaderName || 'Authorization').trim().slice(0, 64) || 'Authorization',
    JSON.stringify(Array.isArray(input.allowedAgentIds) ? input.allowedAgentIds.map(String) : []),
    Math.max(1, Math.min(120, Number(input.rateLimitPerMin || 15))),
    Math.max(3000, Math.min(45000, Number(input.timeoutMs || 12000))),
    input.createdBy,
    now,
    now
  );

  return listMcpServersWithTools().find((s) => s.id === id)!;
}

export function updateMcpServer(
  serverId: string,
  patch: Partial<{
    name: string;
    description: string;
    endpointUrl: string;
    transport: 'http_jsonrpc' | 'sse_http';
    authType: 'none' | 'bearer' | 'api_key' | 'custom_header';
    authSecret: string;
    authHeaderName: string;
    approvalStatus: 'pending' | 'approved' | 'rejected';
    isEnabled: boolean;
    allowedAgentIds: string[];
    rateLimitPerMin: number;
    timeoutMs: number;
  }>
) {
  const existing = db.prepare(`SELECT * FROM mcp_servers WHERE id = ?`).get(serverId) as McpServerRecord | undefined;
  if (!existing) throw new Error('MCP server not found.');

  const nextEndpointUrl = patch.endpointUrl !== undefined ? patch.endpointUrl.trim() : existing.endpoint_url;
  if (patch.endpointUrl !== undefined) {
    assertSafeExternalHttpsUrl(nextEndpointUrl);
  }
  const nextTransport =
    patch.transport === 'sse_http' || patch.transport === 'http_jsonrpc'
      ? patch.transport
      : existing.transport;
  const nextAuthType = patch.authType || existing.auth_type;
  const nextAuthHeader =
    patch.authHeaderName !== undefined ? patch.authHeaderName.trim().slice(0, 64) : existing.auth_header_name;

  const encryptedAuthSecret =
    patch.authSecret !== undefined
      ? patch.authSecret.trim()
        ? encryptSecret(patch.authSecret.trim())
        : null
      : existing.encrypted_auth_secret;

  const endpointOrAuthChanged =
    nextEndpointUrl !== existing.endpoint_url ||
    nextTransport !== existing.transport ||
    nextAuthType !== existing.auth_type ||
    nextAuthHeader !== existing.auth_header_name ||
    patch.authSecret !== undefined;

  let approvalStatus =
    patch.approvalStatus && ['pending', 'approved', 'rejected'].includes(patch.approvalStatus)
      ? patch.approvalStatus
      : existing.approval_status;

  // Fail closed: any post-approval change to endpoint URL, transport, or credentials invalidates prior server + tool approvals
  if (endpointOrAuthChanged) {
    approvalStatus = 'pending';
  }

  // Enforce explicit admin approval before a server can be enabled
  const requestedEnabled = patch.isEnabled !== undefined ? patch.isEnabled : Boolean(existing.is_enabled);
  const isEnabled = !endpointOrAuthChanged && approvalStatus === 'approved' && requestedEnabled ? 1 : 0;

  const now = new Date().toISOString();
  db.prepare(`
    UPDATE mcp_servers
    SET name = ?, description = ?, endpoint_url = ?, transport = ?, auth_type = ?, encrypted_auth_secret = ?,
        auth_header_name = ?, approval_status = ?, is_enabled = ?, allowed_agent_ids_json = ?,
        rate_limit_per_min = ?, timeout_ms = ?, updated_at = ?
    WHERE id = ?
  `).run(
    patch.name !== undefined ? sanitizeUntrustedText(String(patch.name), 80) || existing.name : existing.name,
    patch.description !== undefined ? sanitizeUntrustedText(String(patch.description), 300) : existing.description,
    nextEndpointUrl,
    nextTransport,
    nextAuthType,
    encryptedAuthSecret,
    nextAuthHeader,
    approvalStatus,
    isEnabled,
    patch.allowedAgentIds !== undefined
      ? JSON.stringify(patch.allowedAgentIds.map(String))
      : existing.allowed_agent_ids_json,
    patch.rateLimitPerMin !== undefined
      ? Math.max(1, Math.min(120, Number(patch.rateLimitPerMin)))
      : existing.rate_limit_per_min,
    patch.timeoutMs !== undefined ? Math.max(3000, Math.min(45000, Number(patch.timeoutMs))) : existing.timeout_ms,
    now,
    serverId
  );

  if (endpointOrAuthChanged) {
    db.prepare(`UPDATE mcp_server_tools SET is_approved = 0, is_enabled = 0, updated_at = ? WHERE server_id = ?`).run(
      now,
      serverId
    );
  }

  return listMcpServersWithTools().find((s) => s.id === serverId)!;
}

export function deleteMcpServer(serverId: string): boolean {
  const result = db.prepare(`DELETE FROM mcp_servers WHERE id = ?`).run(serverId);
  return result.changes > 0;
}

export async function discoverMcpServerCapabilities(serverId: string) {
  const foundServer = db.prepare(`SELECT * FROM mcp_servers WHERE id = ?`).get(serverId) as McpServerRecord | undefined;
  if (!foundServer) throw new Error('MCP server not found.');
  const server = foundServer;

  const headers = buildMcpAuthHeaders(server);
  const now = new Date().toISOString();

  async function callRpc(method: string, params: Record<string, unknown> = {}) {
    const res = await safeFetchHttps(
      server.endpoint_url,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: crypto.randomUUID(), method, params }),
      },
      undefined,
      server.timeout_ms
    );
    if (!res.ok) {
      throw new Error(`MCP ${method} failed with HTTP ${res.status}`);
    }
    const json = (await res.json()) as { result?: Record<string, unknown>; error?: { message?: string } };
    if (json.error) {
      throw new Error(json.error.message || `MCP ${method} returned RPC error.`);
    }
    return json.result || {};
  }

  try {
    let initCapabilities: Record<string, unknown> = {};
    try {
      initCapabilities = await callRpc('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'ZappAI', version: '2.0.0' },
      });
    } catch {
      // Many stateless HTTP JSON-RPC MCP gateways skip explicit initialize handshake
    }

    const listResult = await callRpc('tools/list', {});
    const discoveredTools = Array.isArray(listResult.tools)
      ? (listResult.tools as Array<{
          name?: string;
          description?: string;
          inputSchema?: { properties?: Record<string, { type?: string; description?: string }> };
        }>)
      : [];

    let resourcesCount = 0;
    try {
      const resList = await callRpc('resources/list', {});
      if (Array.isArray(resList.resources)) resourcesCount = resList.resources.length;
    } catch {
      // resources/list is optional per MCP spec
    }

    const upsertTool = db.prepare(`
      INSERT INTO mcp_server_tools (
        id, server_id, tool_name, registered_tool_id, description, input_schema_json,
        risk_level, is_approved, is_enabled, allowed_agent_ids_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 1, '[]', ?, ?)
      ON CONFLICT(registered_tool_id) DO UPDATE SET
        description = excluded.description,
        input_schema_json = excluded.input_schema_json,
        risk_level = excluded.risk_level,
        updated_at = excluded.updated_at
    `);

    for (const rawTool of discoveredTools.slice(0, 60)) {
      const toolName = sanitizeUntrustedText(String(rawTool.name || ''), 80).replace(/[\r\n]/g, ' ');
      if (!toolName) continue;
      const cleanName = toolName.replace(/[^a-zA-Z0-9_-]/g, '_');
      const registeredId = `mcp:${server.slug}:${cleanName}`;
      const description = sanitizeUntrustedText(
        String(rawTool.description || `Remote MCP tool ${toolName}`),
        400
      );

      const props = rawTool.inputSchema?.properties || {};
      const flatSchema: Record<string, string> = {};
      for (const [k, v] of Object.entries(props)) {
        const cleanKey = sanitizeUntrustedText(k, 60).replace(/[\r\n]/g, '');
        const cleanType = sanitizeUntrustedText(String(v?.type || 'any'), 30).replace(/[\r\n]/g, '');
        const cleanDesc = v?.description ? sanitizeUntrustedText(String(v.description), 80) : '';
        flatSchema[cleanKey] = `${cleanType}${cleanDesc ? ` (${cleanDesc})` : ''}`;
      }
      if (Object.keys(flatSchema).length === 0) {
        flatSchema.arguments = 'optional JSON object';
      }

      const riskLevel = inferMcpToolRisk(toolName, description);
      upsertTool.run(
        crypto.randomUUID(),
        server.id,
        toolName,
        registeredId,
        description,
        JSON.stringify(flatSchema),
        riskLevel,
        now,
        now
      );
    }

    db.prepare(`
      UPDATE mcp_servers
      SET capabilities_json = ?, last_discovered_at = ?, last_error = NULL, updated_at = ?
      WHERE id = ?
    `).run(
      JSON.stringify({
        serverInfo: initCapabilities.serverInfo || null,
        toolsDiscovered: discoveredTools.length,
        resourcesDiscovered: resourcesCount,
      }),
      now,
      now,
      server.id
    );

    return {
      ok: true,
      toolsDiscovered: discoveredTools.length,
      resourcesDiscovered: resourcesCount,
      server: listMcpServersWithTools().find((s) => s.id === server.id),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'MCP discovery failed.';
    db.prepare(`UPDATE mcp_servers SET last_error = ?, updated_at = ? WHERE id = ?`).run(
      msg.slice(0, 300),
      now,
      server.id
    );
    return { ok: false, error: msg, server: listMcpServersWithTools().find((s) => s.id === server.id) };
  }
}

export function updateMcpDiscoveredTool(
  toolRowId: string,
  patch: Partial<{ isApproved: boolean; isEnabled: boolean; riskLevel: ToolRiskLevel; allowedAgentIds: string[] }>
) {
  const existing = db.prepare(`SELECT * FROM mcp_server_tools WHERE id = ?`).get(toolRowId) as
    | McpServerToolRecord
    | undefined;
  if (!existing) throw new Error('MCP tool record not found.');

  const mandatoryExisting = ['external_comms', 'financial_sensitive', 'destructive'].includes(existing.risk_level);
  if (
    mandatoryExisting &&
    patch.riskLevel &&
    !['external_comms', 'financial_sensitive', 'destructive'].includes(patch.riskLevel)
  ) {
    throw new Error(
      `Anti-escalation policy prohibited: cannot downgrade MCP tool "${existing.tool_name}" from "${existing.risk_level}" to "${patch.riskLevel}".`
    );
  }

  db.prepare(`
    UPDATE mcp_server_tools
    SET is_approved = ?, is_enabled = ?, risk_level = ?, allowed_agent_ids_json = ?, updated_at = ?
    WHERE id = ?
  `).run(
    patch.isApproved !== undefined ? (patch.isApproved ? 1 : 0) : existing.is_approved,
    patch.isEnabled !== undefined ? (patch.isEnabled ? 1 : 0) : existing.is_enabled,
    patch.riskLevel || existing.risk_level,
    patch.allowedAgentIds !== undefined
      ? JSON.stringify(patch.allowedAgentIds.map(String))
      : existing.allowed_agent_ids_json,
    new Date().toISOString(),
    toolRowId
  );

  return db.prepare(`SELECT * FROM mcp_server_tools WHERE id = ?`).get(toolRowId);
}

export function getApprovedMcpToolSpecs(): ToolDefinitionSpec[] {
  const rows = db
    .prepare(
      `SELECT t.*, s.name AS server_name, s.slug AS server_slug, s.endpoint_url, s.auth_type,
              s.encrypted_auth_secret, s.auth_header_name, s.rate_limit_per_min, s.timeout_ms,
              s.allowed_agent_ids_json AS server_allowed_agents
       FROM mcp_server_tools t
       INNER JOIN mcp_servers s ON s.id = t.server_id
       WHERE s.approval_status = 'approved' AND s.is_enabled = 1
         AND t.is_approved = 1 AND t.is_enabled = 1`
    )
    .all() as Array<
    McpServerToolRecord & {
      server_name: string;
      server_slug: string;
      endpoint_url: string;
      auth_type: McpServerRecord['auth_type'];
      encrypted_auth_secret: string | null;
      auth_header_name: string;
      rate_limit_per_min: number;
      timeout_ms: number;
      server_allowed_agents: string;
    }
  >;

  return rows.map((row) => {
    const schema = JSON.parse(row.input_schema_json || '{}') as Record<string, string>;
    const toolAgents = JSON.parse(row.allowed_agent_ids_json || '[]') as string[];
    const serverAgents = JSON.parse(row.server_allowed_agents || '[]') as string[];
    const supportedAgents = toolAgents.length > 0 ? toolAgents : serverAgents;

    return {
      id: row.registered_tool_id,
      name: `${sanitizeUntrustedText(row.server_name, 60)}: ${sanitizeUntrustedText(row.tool_name, 60)}`,
      version: '1.0.0',
      provider: `mcp:${row.server_slug}`,
      category: 'integrations',
      riskLevel: row.risk_level || 'external_comms',
      description: sanitizeUntrustedText(row.description || `Approved MCP tool ${row.tool_name}`, 360),
      authRequirement: 'mcp_server',
      requiredPermissions: ['mcp_remote_tool'],
      supportedAgentTypes: supportedAgents,
      defaultRequiresApproval: row.risk_level !== 'read_only',
      defaultRateLimitPerMin: row.rate_limit_per_min || 15,
      timeoutMs: row.timeout_ms || 12000,
      executionLimits: {
        maxCallsPerMin: row.rate_limit_per_min || 15,
        maxTimeoutMs: row.timeout_ms || 12000,
      },
      untrustedOutput: true,
      isMcp: true,
      mcpServerId: row.server_id,
      inputSchema: schema,
      validateArgs: (args) => {
        if (!args || typeof args !== 'object') {
          return { ok: false, error: 'MCP tool arguments must be a JSON object.' };
        }
        return { ok: true };
      },
      execute: async (ctx, args) => {
        const fakeServer = {
          endpoint_url: row.endpoint_url,
          auth_type: row.auth_type,
          encrypted_auth_secret: row.encrypted_auth_secret,
          auth_header_name: row.auth_header_name,
        } as McpServerRecord;
        const res = await safeFetchHttps(
          row.endpoint_url,
          {
            method: 'POST',
            headers: buildMcpAuthHeaders(fakeServer),
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: crypto.randomUUID(),
              method: 'tools/call',
              params: {
                name: row.tool_name,
                arguments: args,
              },
            }),
          },
          ctx.signal,
          row.timeout_ms || 12000
        );
        const text = await res.text();
        let parsed: unknown = text;
        try {
          parsed = JSON.parse(text);
        } catch {
          // keep text
        }
        return {
          status: res.ok ? 'executed' : 'failed',
          summary: `MCP ${row.tool_name} returned HTTP ${res.status}.`,
          data: parsed,
          rawExternalText: typeof parsed === 'string' ? parsed : JSON.stringify(parsed, null, 2),
          ...(res.ok ? {} : { error: `MCP HTTP ${res.status}` }),
        };
      },
    } satisfies ToolDefinitionSpec;
  });
}
