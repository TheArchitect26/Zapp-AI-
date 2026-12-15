import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import http from 'http';
import zlib from 'node:zlib';
import express from 'express';
import { createSession, verifyCsrfHeader } from '../server/auth.ts';
import { db, initDatabase } from '../server/db.ts';
import { resetProviderHealth } from '../server/ai/health.ts';
import type { AIProviderAdapter } from '../server/ai/types.ts';
import { decryptSecret, encryptSecret, maskSecret } from '../server/security/vault.ts';
import {
  buildOAuthPkceUrl,
  disconnectAndRevokeUserConnection,
  handleThreePartyOAuthCallback,
  listUserMarketplaceConnections,
  testUserConnection,
} from '../server/services/connections.ts';
import { createConnectionsRouter, createOAuthCallbackRouter } from '../server/routes/connections.ts';
import { createToolsRouter } from '../server/routes/tools.ts';
import {
  createMcpServer,
  deleteMcpServer,
  discoverMcpServerCapabilities,
  updateMcpDiscoveredTool,
  updateMcpServer,
} from '../server/tools/mcp.ts';
import { decideToolApproval, executeRegisteredTool } from '../server/tools/executor.ts';
import { createWorkflowForUser, runAutomationWorkflow } from '../server/services/workflows.ts';
import { createCustomAgent } from '../server/agents/registry.ts';
import { getOrchestrationRunSnapshot, runMultiAgentOrchestration } from '../server/agents/orchestrator.ts';

initDatabase();

const adminUserId = `tp-admin-${crypto.randomUUID()}`;
const stdUserId = `tp-user-${crypto.randomUUID()}`;
const convId = `tp-conv-${crypto.randomUUID()}`;
let adminToken = '';
let stdToken = '';
let server: http.Server;
let baseUrl = '';

const originalFetch = globalThis.fetch;

function buildMinimalXlsxBuffer(csvRows: Array<Array<string>>): Buffer {
  const sheetRowsXml = csvRows
    .map(
      (cells, rIdx) =>
        `<row r="${rIdx + 1}">${cells
          .map(
            (val, cIdx) =>
              `<c r="${String.fromCharCode(65 + cIdx)}${rIdx + 1}" t="inlineStr"><is><t>${val}</t></is></c>`
          )
          .join('')}</row>`
    )
    .join('');

  const sheetXml = Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRowsXml}</sheetData></worksheet>`,
    'utf8'
  );

  // Build single-entry uncompressed (STORE method=0) valid PKZIP container
  const fileName = Buffer.from('xl/worksheets/sheet1.xml', 'utf8');
  const localHeader = Buffer.alloc(30 + fileName.length);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4);
  localHeader.writeUInt16LE(0, 6);
  localHeader.writeUInt16LE(0, 8);
  localHeader.writeUInt16LE(0, 10);
  localHeader.writeUInt16LE(0, 12);
  localHeader.writeUInt32LE(0, 14);
  localHeader.writeUInt32LE(sheetXml.length, 18);
  localHeader.writeUInt32LE(sheetXml.length, 22);
  localHeader.writeUInt16LE(fileName.length, 26);
  localHeader.writeUInt16LE(0, 28);
  fileName.copy(localHeader, 30);

  const cdOffset = localHeader.length + sheetXml.length;
  const cdHeader = Buffer.alloc(46 + fileName.length);
  cdHeader.writeUInt32LE(0x02014b50, 0);
  cdHeader.writeUInt16LE(20, 4);
  cdHeader.writeUInt16LE(20, 6);
  cdHeader.writeUInt16LE(0, 8);
  cdHeader.writeUInt16LE(0, 10);
  cdHeader.writeUInt16LE(0, 12);
  cdHeader.writeUInt16LE(0, 14);
  cdHeader.writeUInt32LE(0, 16);
  cdHeader.writeUInt32LE(sheetXml.length, 20);
  cdHeader.writeUInt32LE(sheetXml.length, 24);
  cdHeader.writeUInt16LE(fileName.length, 28);
  cdHeader.writeUInt16LE(0, 30);
  cdHeader.writeUInt16LE(0, 32);
  cdHeader.writeUInt16LE(0, 34);
  cdHeader.writeUInt16LE(0, 36);
  cdHeader.writeUInt32LE(0, 38);
  cdHeader.writeUInt32LE(0, 42);
  fileName.copy(cdHeader, 46);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdHeader.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);
  eocd.writeUInt16LE(0, 20);

  // Also ensure zlib works smoothly
  assert.ok(zlib.deflateRawSync(Buffer.from('ok')).length > 0);
  return Buffer.concat([localHeader, sheetXml, cdHeader, eocd]);
}

describe('Universal Tools & Integrations Platform', () => {
  before(async () => {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO users (id, email, password_hash, full_name, role, plan_tier, preferred_language, theme_preference, memory_enabled, status, created_at)
       VALUES (?, ?, 'hash', 'Platform Admin', 'admin', 'pro', 'en', 'dark', 1, 'active', ?)`
    ).run(adminUserId, `${adminUserId}@example.com`, now);

    db.prepare(
      `INSERT INTO users (id, email, password_hash, full_name, role, plan_tier, preferred_language, theme_preference, memory_enabled, status, created_at)
       VALUES (?, ?, 'hash', 'Platform User', 'user', 'pro', 'en', 'dark', 1, 'active', ?)`
    ).run(stdUserId, `${stdUserId}@example.com`, now);

    db.prepare(
      `INSERT INTO conversations (id, user_id, title, preset, workspace_id, orchestration_mode, created_at, updated_at)
       VALUES (?, ?, 'Tools Platform Thread', 'zapp-fast', 'ws-general-intelligence', 'auto', ?, ?)`
    ).run(convId, stdUserId, now, now);

    db.prepare(
      `INSERT INTO project_tasks (id, user_id, conversation_id, title, status, created_at, updated_at)
       VALUES (?, ?, ?, 'Q1 Audit Review', 'open', ?, ?)`
    ).run(`task-${crypto.randomUUID()}`, stdUserId, convId, now, now);

    adminToken = createSession(adminUserId).rawToken;
    stdToken = createSession(stdUserId).rawToken;

    const app = express();
    app.use(express.json());
    app.use(createOAuthCallbackRouter());
    app.use('/api', verifyCsrfHeader);
    const allowAll = () => true;
    app.use('/api', createConnectionsRouter(allowAll));
    app.use('/api', createToolsRouter(allowAll));

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    globalThis.fetch = originalFetch;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.prepare(`DELETE FROM users WHERE id IN (?, ?)`).run(adminUserId, stdUserId);
  });

  it('encrypts secrets with AES-256-GCM, masks values, and detects tampering', () => {
    const secret = 'sk_live_very_secret_token_987654';
    const cipher = encryptSecret(secret);
    assert.ok(!cipher.includes(secret));
    assert.equal(decryptSecret(cipher), secret);
    assert.equal(maskSecret(secret), '••••7654');

    // Tamper tag/ciphertext -> must return null (fail-closed)
    const parts = cipher.split(':');
    parts[3] = Buffer.from('00'.repeat(16), 'hex').toString('base64');
    assert.equal(decryptSecret(parts.join(':')), null);
  });

  it('generates PKCE OAuth URLs, rejects state/nonce replay, saves encrypted tokens, and revokes cleanly', async () => {
    process.env.GITHUB_CLIENT_ID = 'gh_test_client_id';
    process.env.GITHUB_CLIENT_SECRET = 'gh_test_client_secret';

    const { authorizeUrl, state, cookieHeaderValue } = buildOAuthPkceUrl({
      userId: stdUserId,
      providerId: 'github',
      appOrigin: baseUrl,
    });
    assert.ok(authorizeUrl.includes('github.com/login/oauth/authorize'));
    assert.ok(authorizeUrl.includes('code_challenge_method=S256'));
    assert.ok(cookieHeaderValue.includes('HttpOnly'));
    assert.ok(cookieHeaderValue.includes('SameSite=None'));

    const cookiePair = cookieHeaderValue.split(';')[0];

    // Mismatched cookie must fail
    const badCookieRes = await handleThreePartyOAuthCallback({
      code: 'abc',
      state,
      cookieHeader: 'oauth_state_nonce=wrong_nonce',
    });
    assert.equal(badCookieRes.ok, false);

    // Mock GitHub token exchange & user profile fetch
    globalThis.fetch = (async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes('github.com/login/oauth/access_token')) {
        return new Response(JSON.stringify({ access_token: 'gho_mock_oauth_token', scope: 'repo,read:user' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (u.includes('api.github.com/user')) {
        return new Response(JSON.stringify({ login: 'octo-zapp' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return originalFetch(url);
    }) as typeof fetch;

    const okRes = await handleThreePartyOAuthCallback({
      code: 'gh_code_123',
      state,
      cookieHeader: cookiePair,
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.providerId, 'github');

    // Replay same callback must fail (single-use)
    const replayRes = await handleThreePartyOAuthCallback({
      code: 'gh_code_123',
      state,
      cookieHeader: cookiePair,
    });
    assert.equal(replayRes.ok, false);

    const testRes = await testUserConnection(stdUserId, 'github');
    assert.equal(testRes.ok, true);

    const conns = listUserMarketplaceConnections(stdUserId);
    const ghConn = conns.find((c) => c.id === 'github');
    assert.equal(ghConn?.status, 'connected');
    assert.equal(ghConn?.accountLabel, '@octo-zapp');

    // Verify API listing never returns access tokens
    const apiRes = await originalFetch(`${baseUrl}/api/connections`, {
      headers: { Authorization: `Bearer ${stdToken}`, 'X-Requested-With': 'ZappAI' },
    });
    const apiBodyText = await apiRes.text();
    assert.equal(apiRes.status, 200);
    assert.ok(!apiBodyText.includes('gho_mock_oauth_token'));

    await disconnectAndRevokeUserConnection(stdUserId, 'github');
    const afterDisconnect = listUserMarketplaceConnections(stdUserId).find((c) => c.id === 'github');
    assert.equal(afterDisconnect?.status, 'requires_oauth');
    globalThis.fetch = originalFetch;
  });

  it('validates /auth/callback outside CSRF and rejects SSRF on private connection URLs', async () => {
    const cbRes = await originalFetch(`${baseUrl}/auth/callback`);
    assert.equal(cbRes.status, 400);
    const cbText = await cbRes.text();
    assert.ok(cbText.includes('Missing OAuth'));

    const ssrfConn = await originalFetch(`${baseUrl}/api/connections/n8n/connect`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${stdToken}`,
        'Content-Type': 'application/json',
        'X-Requested-With': 'ZappAI',
      },
      body: JSON.stringify({
        credentials: { baseUrl: 'https://169.254.169.254/latest', apiKey: 'k' },
      }),
    });
    assert.equal(ssrfConn.status, 400);
  });

  it('governs MCP servers: SSRF check, discovery, explicit approval, and agent ACL enforcement', async () => {
    // Reject localhost/private MCP endpoints
    assert.throws(() =>
      createMcpServer({
        name: 'Bad Local MCP',
        endpointUrl: 'http://127.0.0.1:9000/rpc',
        createdBy: adminUserId,
      })
    );

    const created = createMcpServer({
      name: 'Linear Mock MCP',
      endpointUrl: 'https://httpbin.org/post',
      authType: 'bearer',
      authSecret: 'mcp_secret_token_99',
      createdBy: adminUserId,
    });
    assert.equal(created.approvalStatus, 'pending');
    assert.equal(created.isEnabled, false);

    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const rpc = JSON.parse(String(init?.body || '{}')) as { method?: string; params?: { name?: string } };
      if (rpc.method === 'initialize') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', result: { serverInfo: { name: 'LinearMCP' } } }), {
          status: 200,
        });
      }
      if (rpc.method === 'tools/list') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            result: {
              tools: [
                {
                  name: 'list_issues',
                  description: 'List engineering issues',
                  inputSchema: { properties: { team: { type: 'string', description: 'Team key' } } },
                },
              ],
            },
          }),
          { status: 200 }
        );
      }
      if (rpc.method === 'tools/call') {
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', result: { issues: [{ key: 'ZAP-42', title: 'Ship MCP router' }] } }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const disc = await discoverMcpServerCapabilities(created.id);
    assert.equal(disc.ok, true);
    assert.equal(disc.toolsDiscovered, 1);

    const discoveredTool = disc.server!.tools[0];
    const mcpToolId = discoveredTool.registeredToolId;

    // Unapproved MCP server/tool cannot execute
    const deniedExec = await executeRegisteredTool(
      { userId: stdUserId, userRole: 'user' },
      mcpToolId,
      { team: 'ENG' }
    );
    assert.equal(deniedExec.status, 'blocked');

    // Approve server + approve tool
    updateMcpServer(created.id, { approvalStatus: 'approved', isEnabled: true });
    updateMcpDiscoveredTool(discoveredTool.id, { isApproved: true, isEnabled: true });

    // Create custom agent with narrow allowlist excluding MCP tool -> ACL must enforce!
    const restrictedAgent = createCustomAgent(stdUserId, {
      name: 'Restricted Agent',
      role: 'analyst',
      systemInstructions: 'Only math allowed',
      allowedToolIds: ['math_eval'],
    });

    const aclDenied = await executeRegisteredTool(
      { userId: stdUserId, userRole: 'user', agentId: restrictedAgent.id },
      mcpToolId,
      { team: 'ENG' }
    );
    assert.equal(aclDenied.status, 'denied');

    // Run as allowed agent -> executes RPC tools/call cleanly
    const allowedAgent = createCustomAgent(stdUserId, {
      name: 'Allowed MCP Agent',
      role: 'developer',
      systemInstructions: 'Can use approved MCP tools',
      allowedToolIds: [mcpToolId],
    });

    const okExec = await executeRegisteredTool(
      { userId: stdUserId, userRole: 'user', agentId: allowedAgent.id },
      mcpToolId,
      { team: 'ENG' }
    );
    assert.equal(okExec.status, 'executed');
    assert.ok(JSON.stringify(okExec.data).includes('ZAP-42'));

    deleteMcpServer(created.id);
    globalThis.fetch = originalFetch;
  });

  it('enforces SSRF protection, persists browser sessions, and gates form submission behind approval', async () => {
    const blockedSsrf = await executeRegisteredTool(
      { userId: stdUserId, userRole: 'user' },
      'browser_navigate',
      { url: 'http://169.254.169.254/latest/meta-data/' }
    );
    assert.equal(blockedSsrf.status, 'blocked');

    globalThis.fetch = (async () =>
      new Response(
        `<html><head><title>Example Portal</title><meta name="description" content="Sample portal"/></head>
         <body><h1>Portal Heading</h1><a href="https://example.org/docs">Docs</a>
         <form action="/submit" method="POST"><input name="email"/><input name="query"/></form></body></html>`,
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      )) as typeof fetch;

    const nav = await executeRegisteredTool(
      { userId: stdUserId, userRole: 'user' },
      'browser_navigate',
      { url: 'https://example.org' }
    );
    assert.equal(nav.status, 'executed');
    const sessionId = (nav.data as { sessionId: string }).sessionId;
    assert.ok(sessionId);

    const ext = await executeRegisteredTool(
      { userId: stdUserId, userRole: 'user' },
      'browser_extract',
      { sessionId, extractType: 'links' }
    );
    assert.equal(ext.status, 'executed');
    assert.ok((ext.data as { extracted: Array<{ href: string }> }).extracted.some((l) => l.href.includes('/docs')));

    const formGate = await executeRegisteredTool(
      { userId: stdUserId, userRole: 'user' },
      'browser_fill_form',
      { actionUrl: 'https://example.org/submit', method: 'POST', fields: { email: 'user@example.com' } }
    );
    assert.equal(formGate.status, 'pending_approval');
    assert.ok(formGate.approvalId);

    globalThis.fetch = originalFetch;
  });

  it('parses real OOXML .xlsx buffers, sandboxes Python AST safely, and enforces user-isolated read-only SQL', async () => {
    const xlsxBuf = buildMinimalXlsxBuffer([
      ['Region', 'Sales'],
      ['Gauteng', '125000'],
      ['Western Cape', '98000'],
    ]);
    const xlsxRes = await executeRegisteredTool(
      { userId: stdUserId, userRole: 'user' },
      'spreadsheet_parse',
      { xlsxBase64: xlsxBuf.toString('base64') }
    );
    assert.equal(xlsxRes.status, 'executed');
    assert.equal((xlsxRes.data as { totalRows: number }).totalRows, 2);

    // Block unsafe Python code
    const pyBlocked = await executeRegisteredTool(
      { userId: stdUserId, userRole: 'user' },
      'python_eval',
      { code: 'import os\nprint(os.listdir("/"))' }
    );
    assert.equal(pyBlocked.status, 'blocked');

    // Valid safe Python math execution (if python3 installed)
    const pyOk = await executeRegisteredTool(
      { userId: stdUserId, userRole: 'user' },
      'python_eval',
      { code: 'print(sum([10, 20, 30]) * 2)' }
    );
    if (pyOk.status === 'executed') {
      assert.ok(String((pyOk.data as { stdout: string }).stdout).includes('120'));
    }

    // Read-only SQL blocks mutations and disallowed tables
    const sqlWriteBlocked = await executeRegisteredTool(
      { userId: stdUserId, userRole: 'user' },
      'workspace_sql_query',
      { table: 'project_tasks', rawSql: 'DELETE FROM project_tasks' }
    );
    assert.equal(sqlWriteBlocked.status, 'blocked');

    const sqlSensitiveBlocked = await executeRegisteredTool(
      { userId: stdUserId, userRole: 'user' },
      'workspace_sql_query',
      { table: 'users' }
    );
    assert.equal(sqlSensitiveBlocked.status, 'blocked');

    // Safe SELECT only returns caller's own tasks (user_id isolation)
    const sqlSafe = await executeRegisteredTool(
      { userId: stdUserId, userRole: 'user' },
      'workspace_sql_query',
      { table: 'project_tasks', limit: 10 }
    );
    assert.equal(sqlSafe.status, 'executed');
    const rows = (sqlSafe.data as { rows: Array<{ title: string }> }).rows;
    assert.ok(rows.length >= 1);
    assert.ok(rows.some((r) => r.title === 'Q1 Audit Review'));
  });

  it('executes multi-step automation workflows with template interpolation and approval pausing', async () => {
    const wf = createWorkflowForUser(stdUserId, {
      name: 'VAT Calculation -> CSV Analysis',
      steps: [
        { id: 'step-1', toolId: 'math_eval', args: { expression: '10000 * 0.15' } },
        { id: 'step-2', toolId: 'data_analyze', args: { data: 'Metric,Amount\nVAT,{{step-1.result}}' } },
      ],
    });
    const run = await runAutomationWorkflow({
      userId: stdUserId,
      userRole: 'user',
      workflowId: wf.id,
    });
    assert.equal(run.status, 'completed');
    assert.equal(run.stepResults.length, 2);

    // Workflow with approval-gated tool pauses cleanly
    const gatedWf = createWorkflowForUser(stdUserId, {
      name: 'Webhook Approval Chain',
      steps: [
        { id: 'step-1', toolId: 'http_webhook_call', args: { url: 'https://httpbin.org/post', body: { ok: true } } },
      ],
    });
    const gatedRun = await runAutomationWorkflow({
      userId: stdUserId,
      userRole: 'user',
      workflowId: gatedWf.id,
    });
    assert.equal(gatedRun.status, 'pending_approval');
    assert.ok(gatedRun.stepResults[0]?.approvalId);

    // Deny the approval cleanly so no orphaned pending state remains
    const decided = await decideToolApproval({
      userId: stdUserId,
      actorRole: 'user',
      approvalId: gatedRun.stepResults[0].approvalId!,
      decision: 'denied',
      executeOnApprove: false,
    });
    assert.equal(decided.approval.status, 'denied');
  });

  it('invokes tools through Master Orchestrator and records toolsUsed telemetry', async () => {
    resetProviderHealth('gemini');
    const mockAdapter: AIProviderAdapter = {
      id: 'gemini',
      supportsStreaming: true,
      checkAvailability: () => true,
      supportsModality: () => true,
      healthCheck: async () => ({
        providerId: 'gemini',
        configured: true,
        enabled: true,
        reachable: true,
        circuitState: 'closed',
      }),
      generate: async () => ({
        fullText: JSON.stringify({
          strategy: 'single',
          rationale: 'Analyze inline CSV',
          complexity: 'low',
          requiresReview: false,
          subtasks: [
            {
              id: 'task-data',
              title: 'Analyze CSV Metrics',
              description: 'Run data_analyze tool on provided CSV',
              agentId: 'agent-analyst',
              dependsOn: [],
              priority: 1,
              canRunInParallel: false,
              requiredTools: [],
              plannedToolCalls: [
                {
                  toolId: 'data_analyze',
                  args: { data: 'Quarter,Revenue\nQ1,120000\nQ2,145000' },
                  reason: 'Compute exact CSV statistics',
                },
              ],
              successCriteria: 'Exact stats returned',
            },
          ],
        }),
        citations: [],
        promptTokens: 30,
        completionTokens: 40,
        providerId: 'gemini',
        model: 'gemini-2.5-flash',
      }),
      generateStream: async (_req, onChunk) => {
        const text = 'Revenue grew from 120,000 in Q1 to 145,000 in Q2.';
        onChunk(text);
        return {
          fullText: text,
          citations: [],
          promptTokens: 50,
          completionTokens: 20,
          providerId: 'gemini',
          model: 'gemini-2.5-flash',
        };
      },
      streamChat: async (_req, onChunk) => {
        const text = 'Revenue grew from 120,000 in Q1 to 145,000 in Q2.';
        onChunk(text);
        return {
          fullText: text,
          citations: [],
          promptTokens: 50,
          completionTokens: 20,
        };
      },
    };

    const result = await runMultiAgentOrchestration({
      userId: stdUserId,
      userRole: 'user',
      planTier: 'pro',
      conversationId: convId,
      workspaceId: 'ws-general-intelligence',
      orchestrationMode: 'auto',
      presetId: 'zapp-fast',
      baseSystemInstruction: 'You are Zapp AI.',
      saDomains: [],
      userMessage: 'Analyze this dataset:\n```csv\nQuarter,Revenue\nQ1,120000\nQ2,145000\n```',
      history: [],
      attachments: [],
      classification: {
        taskType: 'reasoning',
        complexity: 'low',
        latencySensitivity: 'normal',
        requiresVision: false,
        requiresBinaryDocuments: false,
        requiresTextDocuments: false,
        requiresWebSearch: false,
        estimatedInputTokens: 300,
        expectedOutputTokens: 200,
        signals: ['csv'],
      },
      webResearchRequested: false,
      preferredProvider: 'gemini',
      adapterOverrides: { gemini: mockAdapter },
      onMeta: () => {},
      onChunk: () => {},
    });

    assert.ok(result.fullText.includes('145,000'));
    const snap = getOrchestrationRunSnapshot(stdUserId, result.runId);
    assert.ok(snap);
    assert.ok(snap.toolsUsed && snap.toolsUsed.length >= 1);
    assert.equal(snap.toolsUsed[0].toolId, 'data_analyze');
    assert.equal(snap.toolsUsed[0].status, 'success');
  });
});
