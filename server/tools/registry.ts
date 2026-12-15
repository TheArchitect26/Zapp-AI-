import crypto from 'crypto';
import { db } from '../db.ts';
import { executeSandboxedCode } from '../security/sandbox-runner.ts';
import { performLiveWebSearch } from '../ai/web-search.ts';
import { searchDocumentChunksForUser } from '../documents.ts';
import { scrubSensitiveSecretsAndPii } from '../memory-engine.ts';
import { listUserMarketplaceConnections } from '../services/connections.ts';
import { createTask, listTasks, updateTask } from '../tracker.ts';
import { BROWSER_TOOLS } from './adapters/browser.ts';
import { BUSINESS_AUTOMATION_TOOLS } from './adapters/business.ts';
import { CREATIVE_TOOLS } from './adapters/creative.ts';
import { DATA_ANALYTICS_TOOLS } from './adapters/data.ts';
import { DEVELOPMENT_TOOLS } from './adapters/development.ts';
import { PRODUCTIVITY_TOOLS } from './adapters/productivity.ts';
import { getApprovedMcpToolSpecs } from './mcp.ts';
import { assertPolicyChangeAllowed, isMandatoryApprovalRisk } from './risk-policy.ts';
import {
  assertSafeExternalHttpsUrl,
  safeFetchHttps,
  stripHtmlToText,
  wrapUntrustedToolOutput,
} from './security.ts';
import type {
  ConnectorMarketplaceItem,
  ToolDefinitionSpec,
  ToolPolicyRecord,
  UnifiedToolInfo,
} from './types.ts';

// ==================== SAFE RECURSIVE-DESCENT MATH EVALUATOR ====================

type MathToken =
  | { type: 'num'; value: number }
  | { type: 'ident'; value: string }
  | { type: 'op'; value: string }
  | { type: 'paren'; value: '(' | ')' }
  | { type: 'comma' };

function tokenizeMath(expr: string): MathToken[] {
  const tokens: MathToken[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let numStr = '';
      let dotCount = 0;
      while (i < expr.length && /[0-9.]/.test(expr[i])) {
        if (expr[i] === '.') dotCount++;
        if (dotCount > 1) throw new Error('Malformed decimal number.');
        numStr += expr[i++];
      }
      const n = Number(numStr);
      if (!Number.isFinite(n)) throw new Error('Invalid number.');
      tokens.push({ type: 'num', value: n });
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let ident = '';
      while (i < expr.length && /[a-zA-Z0-9_]/.test(expr[i])) {
        ident += expr[i++];
      }
      tokens.push({ type: 'ident', value: ident.toLowerCase() });
      continue;
    }
    if ('+-*/%^'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    if (ch === '(' || ch === ')') {
      tokens.push({ type: 'paren', value: ch });
      i++;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'comma' });
      i++;
      continue;
    }
    throw new Error(`Unsupported character "${ch}" in expression.`);
  }
  return tokens;
}

export function evaluateSafeArithmetic(expr: string): number {
  const clean = String(expr || '').trim();
  if (!clean || clean.length > 400) {
    throw new Error('Expression must be 1 to 400 characters.');
  }
  const tokens = tokenizeMath(clean);
  if (tokens.length === 0) throw new Error('Empty mathematical expression.');
  let pos = 0;

  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const parseExpression = (): number => parseAddSub();

  const parseAddSub = (): number => {
    let left = parseMulDiv();
    while (peek()?.type === 'op' && (peek() as { value: string }).value.match(/^[+-]$/)) {
      const op = (consume() as { value: string }).value;
      const right = parseMulDiv();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  };

  const parseMulDiv = (): number => {
    let left = parsePower();
    while (peek()?.type === 'op' && ['*', '/', '%'].includes((peek() as { value: string }).value)) {
      const op = (consume() as { value: string }).value;
      const right = parsePower();
      if ((op === '/' || op === '%') && right === 0) {
        throw new Error('Division by zero.');
      }
      left = op === '*' ? left * right : op === '/' ? left / right : left % right;
    }
    return left;
  };

  const parsePower = (): number => {
    const base = parseUnary();
    if (peek()?.type === 'op' && (peek() as { value: string }).value === '^') {
      consume();
      const exp = parsePower();
      return Math.pow(base, exp);
    }
    return base;
  };

  const parseUnary = (): number => {
    if (peek()?.type === 'op' && ['+', '-'].includes((peek() as { value: string }).value)) {
      const op = (consume() as { value: string }).value;
      const val = parseUnary();
      return op === '-' ? -val : val;
    }
    return parsePrimary();
  };

  const parsePrimary = (): number => {
    const tok = peek();
    if (!tok) throw new Error('Unexpected end of expression.');
    if (tok.type === 'num') {
      consume();
      return tok.value;
    }
    if (tok.type === 'paren' && tok.value === '(') {
      consume();
      const val = parseExpression();
      const close = consume();
      if (!close || close.type !== 'paren' || close.value !== ')') {
        throw new Error('Mismatched closing parenthesis.');
      }
      return val;
    }
    if (tok.type === 'ident') {
      consume();
      const name = tok.value;
      if (peek()?.type === 'paren' && (peek() as { value: string }).value === '(') {
        consume();
        const args: number[] = [];
        if (!(peek()?.type === 'paren' && (peek() as { value: string }).value === ')')) {
          args.push(parseExpression());
          while (peek()?.type === 'comma') {
            consume();
            args.push(parseExpression());
          }
        }
        const close = consume();
        if (!close || close.type !== 'paren' || close.value !== ')') {
          throw new Error(`Missing closing parenthesis in ${name}().`);
        }
        switch (name) {
          case 'sqrt':
            if (args.length !== 1 || args[0] < 0) throw new Error('sqrt requires 1 non-negative argument.');
            return Math.sqrt(args[0]);
          case 'abs':
            if (args.length !== 1) throw new Error('abs requires 1 argument.');
            return Math.abs(args[0]);
          case 'round':
            if (args.length !== 1) throw new Error('round requires 1 argument.');
            return Math.round(args[0]);
          case 'floor':
            if (args.length !== 1) throw new Error('floor requires 1 argument.');
            return Math.floor(args[0]);
          case 'ceil':
            if (args.length !== 1) throw new Error('ceil requires 1 argument.');
            return Math.ceil(args[0]);
          case 'ln':
          case 'log':
            if (args.length !== 1 || args[0] <= 0) throw new Error(`${name} requires 1 positive argument.`);
            return name === 'ln' ? Math.log(args[0]) : Math.log10(args[0]);
          case 'min':
            if (args.length < 1) throw new Error('min requires >= 1 argument.');
            return Math.min(...args);
          case 'max':
            if (args.length < 1) throw new Error('max requires >= 1 argument.');
            return Math.max(...args);
          case 'pow':
            if (args.length !== 2) throw new Error('pow requires 2 arguments.');
            return Math.pow(args[0], args[1]);
          default:
            throw new Error(`Unknown math function "${name}".`);
        }
      }
      if (name === 'pi') return Math.PI;
      if (name === 'e') return Math.E;
      throw new Error(`Unknown identifier "${name}".`);
    }
    throw new Error('Invalid expression syntax.');
  };

  const result = parseExpression();
  if (pos < tokens.length) {
    throw new Error('Unexpected trailing tokens in expression.');
  }
  if (!Number.isFinite(result)) {
    throw new Error('Calculation resulted in non-finite value.');
  }
  return Number(result.toFixed(12));
}

// ==================== CSV / JSON DATA ANALYZER ====================

function splitCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

export function analyzeStructuredDataset(rawInput: string): {
  format: 'json' | 'csv';
  rowCount: number;
  columns: string[];
  numericSummary: Record<string, { count: number; min: number; max: number; sum: number; mean: number }>;
  missingCells: number;
} {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) throw new Error('Dataset input is required.');

  let rows: Array<Record<string, unknown>> = [];
  let format: 'json' | 'csv' = 'csv';

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    format = 'json';
    const parsed = JSON.parse(trimmed) as unknown;
    if (Array.isArray(parsed)) {
      rows = parsed.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'));
    } else if (parsed && typeof parsed === 'object') {
      rows = [parsed as Record<string, unknown>];
    }
    if (rows.length === 0) throw new Error('JSON dataset contained no object rows.');
  } else {
    const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length < 2) {
      throw new Error('CSV dataset requires a header row and at least one data row.');
    }
    const delimiter = lines[0].includes(';') && !lines[0].includes(',') ? ';' : ',';
    const headers = splitCsvLine(lines[0], delimiter).map((h, i) => h || `col_${i + 1}`);
    rows = lines.slice(1, 2001).map((line) => {
      const vals = splitCsvLine(line, delimiter);
      const obj: Record<string, unknown> = {};
      headers.forEach((h, idx) => {
        obj[h] = vals[idx] ?? '';
      });
      return obj;
    });
  }

  const colSet = new Set<string>();
  for (const r of rows) {
    Object.keys(r).forEach((k) => colSet.add(k));
  }
  const columns = Array.from(colSet).slice(0, 60);

  let missingCells = 0;
  const numericSummary: Record<string, { count: number; min: number; max: number; sum: number; mean: number }> = {};

  for (const col of columns) {
    const nums: number[] = [];
    for (const r of rows) {
      const val = r[col];
      if (val === undefined || val === null || String(val).trim() === '') {
        missingCells += 1;
        continue;
      }
      const num = typeof val === 'number' ? val : Number(String(val).replace(/[R$€,\s]/g, ''));
      if (Number.isFinite(num) && String(val).trim() !== '') {
        nums.push(num);
      }
    }
    if (nums.length > 0) {
      const sum = nums.reduce((a, b) => a + b, 0);
      numericSummary[col] = {
        count: nums.length,
        min: Math.min(...nums),
        max: Math.max(...nums),
        sum: Number(sum.toFixed(6)),
        mean: Number((sum / nums.length).toFixed(6)),
      };
    }
  }

  return {
    format,
    rowCount: rows.length,
    columns,
    numericSummary,
    missingCells,
  };
}

// ==================== CORE BUILT-IN TOOLS ====================

const CORE_BUILTIN_TOOLS: ToolDefinitionSpec[] = [
  {
    id: 'web_search',
    name: 'Live Web Search',
    version: '1.1.0',
    provider: 'zapp-search',
    category: 'research',
    riskLevel: 'read_only',
    description: 'Search live web sources, South African news, exchange rates, and forecasts with citations.',
    authRequirement: 'none',
    requiredPermissions: ['web_research'],
    supportedAgentTypes: ['agent-researcher', 'agent-architect', 'agent-business', 'agent-analyst'],
    defaultRequiresApproval: false,
    defaultRateLimitPerMin: 25,
    timeoutMs: 12000,
    requiredWorkspacePermission: 'web_research',
    untrustedOutput: true,
    inputSchema: { query: 'string (required)' },
    outputSchema: { executed: 'boolean', citations: 'Citation[]', providersUsed: 'string[]' },
    validateArgs: (args) => {
      const q = String(args.query || '').trim();
      return q.length >= 2 ? { ok: true } : { ok: false, error: 'query must be at least 2 characters.' };
    },
    execute: async (ctx, args) => {
      const res = await performLiveWebSearch(String(args.query), ctx.signal);
      if (!res.executed) {
        return {
          status: 'executed',
          summary: 'No live web search results found for that query.',
          data: { executed: false, citations: [], providersUsed: res.providersUsed },
        };
      }
      return {
        status: 'executed',
        summary: `Retrieved ${res.citations.length} live citation(s) via ${res.providersUsed.join(', ')}.`,
        data: { executed: true, citations: res.citations, providersUsed: res.providersUsed },
        rawExternalText: res.contextBlock,
      };
    },
  },
  {
    id: 'web_fetch',
    name: 'Verified HTTPS Page Reader',
    version: '1.1.0',
    provider: 'zapp-fetch',
    category: 'research',
    riskLevel: 'read_only',
    description: 'Fetch and extract clean text from a public HTTPS webpage with SSRF & injection guards.',
    authRequirement: 'none',
    requiredPermissions: ['web_research'],
    supportedAgentTypes: ['agent-researcher', 'agent-developer', 'agent-architect', 'agent-business'],
    defaultRequiresApproval: false,
    defaultRateLimitPerMin: 15,
    timeoutMs: 10000,
    requiredWorkspacePermission: 'web_research',
    untrustedOutput: true,
    inputSchema: { url: 'https://... string (required)' },
    outputSchema: { status: 'number', url: 'string', excerpt: 'string' },
    validateArgs: (args) => {
      try {
        assertSafeExternalHttpsUrl(String(args.url || ''));
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Invalid HTTPS URL.' };
      }
    },
    execute: async (ctx, args) => {
      const rawUrl = String(args.url || '');
      const res = await safeFetchHttps(
        rawUrl,
        {
          method: 'GET',
          headers: {
            Accept: 'text/html,application/json,text/plain;q=0.9',
            'User-Agent': 'ZappAI-VerifiedFetcher/1.1',
          },
        },
        ctx.signal,
        8000
      );
      const bodyText = await res.text();
      const contentType = res.headers.get('content-type') || '';
      const cleaned = contentType.includes('html') ? stripHtmlToText(bodyText) : bodyText.trim();
      const truncated = cleaned.slice(0, 10000);
      return {
        status: res.ok ? 'executed' : 'failed',
        summary: `Fetched ${res.status} (${truncated.length} chars) from ${new URL(rawUrl).hostname}.`,
        data: { status: res.status, url: rawUrl, textLength: truncated.length, excerpt: truncated.slice(0, 2500) },
        rawExternalText: truncated,
        ...(res.ok ? {} : { error: `HTTP ${res.status}` }),
      };
    },
  },
  {
    id: 'math_eval',
    name: 'Deterministic Calculator',
    version: '1.0.0',
    provider: 'zapp-compute',
    category: 'compute',
    riskLevel: 'read_only',
    description: 'Evaluate financial formulas, percentages, tax ratios, and scientific expressions deterministically.',
    authRequirement: 'none',
    supportedAgentTypes: ['agent-analyst', 'agent-business', 'agent-developer', 'agent-architect'],
    defaultRequiresApproval: false,
    defaultRateLimitPerMin: 60,
    timeoutMs: 2000,
    inputSchema: { expression: 'string (e.g. "(150000 * 0.15) + 2500")' },
    outputSchema: { expression: 'string', result: 'number' },
    validateArgs: (args) => {
      const expr = String(args.expression || '').trim();
      return expr.length > 0 && expr.length <= 400
        ? { ok: true }
        : { ok: false, error: 'expression must be 1 to 400 characters.' };
    },
    execute: async (_ctx, args) => {
      const expression = String(args.expression || '').trim();
      const result = evaluateSafeArithmetic(expression);
      return {
        status: 'executed',
        summary: `${expression} = ${result}`,
        data: { expression, result },
      };
    },
  },
  {
    id: 'js_sandbox',
    name: 'Isolated JS Compute Sandbox',
    version: '1.0.0',
    provider: 'zapp-compute',
    category: 'compute',
    riskLevel: 'low_risk_reversible',
    description: 'Execute short pure JavaScript calculations in a zero-network, kernel-isolated sandbox worker with timeout & memory limits.',
    authRequirement: 'none',
    supportedAgentTypes: ['agent-developer', 'agent-analyst'],
    defaultRequiresApproval: false,
    defaultRateLimitPerMin: 20,
    timeoutMs: 3000,
    inputSchema: { code: 'string (pure JS expression/statements)' },
    validateArgs: (args) => {
      const code = String(args.code || '').trim();
      if (!code || code.length > 4000) {
        return { ok: false, error: 'code must be 1 to 4000 characters.' };
      }
      return { ok: true };
    },
    execute: async (ctx, args) => {
      const code = String(args.code || '').trim();
      const outcome = await executeSandboxedCode({
        language: 'javascript',
        code,
        timeoutMs: 1800,
        maxMemoryMb: 64,
        userId: ctx.userId,
        runId: ctx.runId,
        toolId: 'js_sandbox',
        signal: ctx.signal,
      });
      return {
        status: 'executed',
        summary: `Sandbox (${outcome.telemetry.backend}) executed cleanly (${outcome.logs?.length || 0} log line(s)).`,
        data: {
          result: outcome.result,
          logs: outcome.logs || [],
          isolation: outcome.telemetry.backend,
          kernelNetNs: outcome.telemetry.kernelNetNs,
        },
      };
    },
  },
  {
    id: 'data_analyze',
    name: 'CSV & JSON Dataset Analyzer',
    version: '1.0.0',
    provider: 'zapp-data',
    category: 'compute',
    riskLevel: 'read_only',
    description: 'Compute row counts, column schema, missing cells, and numeric min/max/sum/mean stats.',
    authRequirement: 'none',
    supportedAgentTypes: ['agent-analyst', 'agent-business', 'agent-researcher'],
    defaultRequiresApproval: false,
    defaultRateLimitPerMin: 30,
    timeoutMs: 5000,
    inputSchema: { data: 'CSV string or JSON array/object' },
    validateArgs: (args) => {
      const data = String(args.data || '').trim();
      return data.length > 0 && data.length <= 250000
        ? { ok: true }
        : { ok: false, error: 'data must be non-empty and under 250KB.' };
    },
    execute: async (_ctx, args) => {
      const stats = analyzeStructuredDataset(String(args.data || ''));
      return {
        status: 'executed',
        summary: `Analyzed ${stats.format.toUpperCase()} dataset: ${stats.rowCount} rows, ${stats.columns.length} columns.`,
        data: stats,
      };
    },
  },
  {
    id: 'doc_rag_search',
    name: 'Document Knowledge Search (RAG)',
    version: '1.0.0',
    provider: 'zapp-knowledge',
    category: 'knowledge',
    riskLevel: 'read_only',
    description: 'Retrieve relevant chunked excerpts from your uploaded PDF, DOCX, CSV, and text files.',
    authRequirement: 'none',
    requiredPermissions: ['project_documents'],
    supportedAgentTypes: ['agent-researcher', 'agent-analyst', 'agent-business', 'agent-architect'],
    defaultRequiresApproval: false,
    defaultRateLimitPerMin: 40,
    timeoutMs: 4000,
    requiredWorkspacePermission: 'project_documents',
    inputSchema: { query: 'string (required)', projectId: 'optional string', limit: 'optional number (1-10)' },
    validateArgs: (args) => {
      const q = String(args.query || '').trim();
      return q.length >= 2 ? { ok: true } : { ok: false, error: 'query must be at least 2 characters.' };
    },
    execute: async (ctx, args) => {
      const matches = searchDocumentChunksForUser({
        userId: ctx.userId,
        query: String(args.query || ''),
        projectId: args.projectId ? String(args.projectId) : null,
        docIds: Array.isArray(args.docIds) ? args.docIds.map(String) : undefined,
        limit: args.limit ? Number(args.limit) : 5,
      });
      return {
        status: 'executed',
        summary: `Found ${matches.length} relevant document chunk(s).`,
        data: { matches },
      };
    },
  },
  {
    id: 'memory_store',
    name: 'Adaptive User Memory',
    version: '1.0.0',
    provider: 'zapp-memory',
    category: 'workspace',
    riskLevel: 'data_mutation',
    description: 'Read, add (with automatic PII/secret redaction), or remove user preferences in memory.',
    authRequirement: 'none',
    requiredPermissions: ['memory_read'],
    supportedAgentTypes: ['agent-architect', 'agent-business', 'agent-writer'],
    defaultRequiresApproval: false,
    defaultRateLimitPerMin: 30,
    timeoutMs: 3000,
    requiredWorkspacePermission: 'memory_read',
    inputSchema: {
      action: '"list" | "add" | "delete"',
      content: 'string (for add)',
      category: 'optional string',
      memoryId: 'string (for delete)',
    },
    validateArgs: (args) => {
      const action = String(args.action || 'list');
      if (!['list', 'add', 'delete'].includes(action)) {
        return { ok: false, error: 'action must be list, add, or delete.' };
      }
      if (action === 'add' && String(args.content || '').trim().length < 3) {
        return { ok: false, error: 'content must be at least 3 characters for add.' };
      }
      if (action === 'delete' && !String(args.memoryId || '').trim()) {
        return { ok: false, error: 'memoryId is required for delete.' };
      }
      return { ok: true };
    },
    execute: async (ctx, args) => {
      const action = String(args.action || 'list');
      if (action === 'list') {
        const items = db
          .prepare(`SELECT id, category, content, created_at FROM user_memories WHERE user_id = ? ORDER BY created_at DESC LIMIT 40`)
          .all(ctx.userId);
        return { status: 'executed', summary: `Listed ${items.length} user memories.`, data: { memories: items } };
      }
      if (action === 'add') {
        const scrubbed = scrubSensitiveSecretsAndPii(String(args.content || ''));
        if (scrubbed.length < 3) {
          return { status: 'failed', summary: 'Memory content was empty after sanitization.', error: 'Invalid memory content.' };
        }
        const id = crypto.randomUUID();
        const now = new Date().toISOString();
        const category = String(args.category || 'context').slice(0, 40);
        db.prepare(
          `INSERT INTO user_memories (id, user_id, category, content, mention_count, confidence, last_seen_at, updated_at, created_at)
           VALUES (?, ?, ?, ?, 1, 0.9, ?, ?, ?)`
        ).run(id, ctx.userId, category, scrubbed, now, now, now);
        return {
          status: 'executed',
          summary: 'Saved sanitized memory entry.',
          data: { id, category, content: scrubbed, created_at: now },
        };
      }
      const del = db
        .prepare(`DELETE FROM user_memories WHERE id = ? AND user_id = ?`)
        .run(String(args.memoryId), ctx.userId);
      return {
        status: 'executed',
        summary: del.changes > 0 ? 'Deleted memory entry.' : 'Memory entry not found.',
        data: { deleted: del.changes > 0 },
      };
    },
  },
  {
    id: 'task_manager',
    name: 'Project Checklist & Task Tracker',
    version: '1.0.0',
    provider: 'zapp-tracker',
    category: 'workspace',
    riskLevel: 'data_mutation',
    description: 'Inspect, add, or mark tasks complete in the POPIA-minimised project tracker.',
    authRequirement: 'none',
    requiredPermissions: ['project_tracker'],
    supportedAgentTypes: ['agent-architect', 'agent-business', 'agent-developer'],
    defaultRequiresApproval: false,
    defaultRateLimitPerMin: 40,
    timeoutMs: 3000,
    requiredWorkspacePermission: 'project_tracker',
    inputSchema: {
      action: '"list" | "create" | "complete"',
      title: 'string (for create)',
      taskId: 'string (for complete)',
      projectId: 'optional string',
    },
    validateArgs: (args) => {
      const action = String(args.action || 'list');
      if (!['list', 'create', 'complete'].includes(action)) {
        return { ok: false, error: 'action must be list, create, or complete.' };
      }
      if (action === 'create' && String(args.title || '').trim().length < 2) {
        return { ok: false, error: 'title must be at least 2 characters.' };
      }
      if (action === 'complete' && !String(args.taskId || '').trim()) {
        return { ok: false, error: 'taskId is required for complete.' };
      }
      return { ok: true };
    },
    execute: async (ctx, args) => {
      const action = String(args.action || 'list');
      if (action === 'list') {
        const tasks = listTasks({
          userId: ctx.userId,
          projectId: args.projectId ? String(args.projectId) : null,
        });
        return { status: 'executed', summary: `Retrieved ${tasks.length} tracker task(s).`, data: { tasks } };
      }
      if (action === 'create') {
        const task = createTask({
          userId: ctx.userId,
          projectId: args.projectId ? String(args.projectId) : null,
          conversationId: ctx.conversationId || null,
          title: String(args.title || ''),
          ownerLabel: args.ownerLabel ? String(args.ownerLabel) : null,
          dueDate: args.dueDate ? String(args.dueDate) : null,
        });
        return { status: 'executed', summary: `Created task "${task.title}".`, data: { task } };
      }
      const task = updateTask(ctx.userId, String(args.taskId), { status: 'done' });
      return { status: 'executed', summary: `Marked "${task.title}" done.`, data: { task } };
    },
  },
  {
    id: 'http_webhook_call',
    name: 'External HTTPS Webhook Dispatch',
    version: '1.1.0',
    provider: 'zapp-http',
    category: 'integrations',
    riskLevel: 'external_comms',
    description: 'Send a JSON payload to a verified public HTTPS webhook endpoint (approval required).',
    authRequirement: 'none',
    defaultRequiresApproval: true,
    defaultRateLimitPerMin: 10,
    timeoutMs: 12000,
    untrustedOutput: true,
    inputSchema: { url: 'https://... string', method: '"POST" | "GET"', payload: 'optional JSON object' },
    validateArgs: (args) => {
      try {
        assertSafeExternalHttpsUrl(String(args.url || ''));
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Invalid HTTPS URL.' };
      }
      const method = String(args.method || 'POST').toUpperCase();
      if (method !== 'POST' && method !== 'GET') {
        return { ok: false, error: 'method must be GET or POST.' };
      }
      return { ok: true };
    },
    execute: async (ctx, args) => {
      const targetUrl = String(args.url || '');
      const method = String(args.method || 'POST').toUpperCase();
      const res = await safeFetchHttps(
        targetUrl,
        {
          method,
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/plain',
            'User-Agent': 'ZappAI-WebhookTool/1.1',
          },
          body: method === 'POST' ? JSON.stringify(args.payload || {}) : undefined,
        },
        ctx.signal
      );
      const text = await res.text();
      return {
        status: res.ok ? 'executed' : 'failed',
        summary: `Webhook ${method} returned HTTP ${res.status}.`,
        data: { status: res.status, excerpt: text.slice(0, 2000) },
        rawExternalText: text,
        ...(res.ok ? {} : { error: `HTTP ${res.status}` }),
      };
    },
  },
  {
    id: 'mcp_tool_call',
    name: 'MCP Remote Tool Bridge',
    version: '1.1.0',
    provider: 'zapp-mcp',
    category: 'integrations',
    riskLevel: 'external_comms',
    description: 'Invoke a Model Context Protocol (MCP) JSON-RPC tool on a verified HTTPS server (approval required).',
    authRequirement: 'mcp_server',
    defaultRequiresApproval: true,
    defaultRateLimitPerMin: 10,
    timeoutMs: 14000,
    untrustedOutput: true,
    inputSchema: {
      serverUrl: 'https://... string',
      method: '"tools/list" | "tools/call"',
      toolName: 'string (for tools/call)',
      arguments: 'optional JSON object',
    },
    validateArgs: (args) => {
      try {
        assertSafeExternalHttpsUrl(String(args.serverUrl || ''));
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Invalid MCP server HTTPS URL.' };
      }
      const method = String(args.method || 'tools/call');
      if (method !== 'tools/call' && method !== 'tools/list') {
        return { ok: false, error: 'method must be tools/list or tools/call.' };
      }
      if (method === 'tools/call' && !String(args.toolName || '').trim()) {
        return { ok: false, error: 'toolName is required for tools/call.' };
      }
      return { ok: true };
    },
    execute: async (ctx, args) => {
      const serverUrl = String(args.serverUrl || '');
      const method = String(args.method || 'tools/call');
      const rpcBody =
        method === 'tools/list'
          ? { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }
          : {
              jsonrpc: '2.0',
              id: 1,
              method: 'tools/call',
              params: {
                name: String(args.toolName || ''),
                arguments:
                  args.arguments && typeof args.arguments === 'object' ? args.arguments : {},
              },
            };

      const res = await safeFetchHttps(
        serverUrl,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'User-Agent': 'ZappAI-MCP-Client/1.1',
          },
          body: JSON.stringify(rpcBody),
        },
        ctx.signal
      );
      const rawText = await res.text();
      let parsed: unknown = rawText;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        // leave as string
      }
      return {
        status: res.ok ? 'executed' : 'failed',
        summary: `MCP ${method} returned HTTP ${res.status}.`,
        data: parsed,
        rawExternalText: typeof parsed === 'string' ? parsed : JSON.stringify(parsed, null, 2),
        ...(res.ok ? {} : { error: `MCP HTTP ${res.status}` }),
      };
    },
  },
];

export const UNIFIED_TOOLS: ToolDefinitionSpec[] = [
  ...CORE_BUILTIN_TOOLS,
  ...PRODUCTIVITY_TOOLS,
  ...DEVELOPMENT_TOOLS,
  ...BROWSER_TOOLS,
  ...DATA_ANALYTICS_TOOLS,
  ...CREATIVE_TOOLS,
  ...BUSINESS_AUTOMATION_TOOLS,
];

export function getAllActiveToolSpecs(): ToolDefinitionSpec[] {
  return [...UNIFIED_TOOLS, ...getApprovedMcpToolSpecs()];
}

export function getToolSpec(toolId: string): ToolDefinitionSpec | undefined {
  return getAllActiveToolSpecs().find((t) => t.id === toolId);
}

export function ensureToolPoliciesSeeded(): void {
  const now = new Date().toISOString();
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO tool_policies (
      tool_id, is_enabled, requires_approval, allowed_roles_json, rate_limit_per_min, version, timeout_ms, updated_at
    ) VALUES (?, 1, ?, '["admin","user"]', ?, ?, ?, ?)
  `);
  for (const spec of getAllActiveToolSpecs()) {
    stmt.run(
      spec.id,
      spec.defaultRequiresApproval ? 1 : 0,
      spec.defaultRateLimitPerMin,
      spec.version || '1.0.0',
      spec.timeoutMs || 15000,
      now
    );
  }
}

export function listToolPoliciesAndSpecs(): UnifiedToolInfo[] {
  ensureToolPoliciesSeeded();
  const rows = db.prepare(`SELECT * FROM tool_policies`).all() as ToolPolicyRecord[];
  const byId = new Map(rows.map((r) => [r.tool_id, r]));

  const statRows = db
    .prepare(
      `SELECT tool_id,
              COUNT(*) AS calls_count,
              SUM(CASE WHEN status IN ('error', 'blocked', 'denied') THEN 1 ELSE 0 END) AS fail_count,
              COALESCE(AVG(duration_ms), 0) AS avg_latency_ms
       FROM tool_execution_logs
       GROUP BY tool_id`
    )
    .all() as Array<{ tool_id: string; calls_count: number; fail_count: number; avg_latency_ms: number }>;
  const statsByTool = new Map(statRows.map((s) => [s.tool_id, s]));

  return getAllActiveToolSpecs().map((spec) => {
    const policy = byId.get(spec.id);
    let allowedRoles: Array<'admin' | 'user'> = ['admin', 'user'];
    if (policy?.allowed_roles_json) {
      try {
        const parsed = JSON.parse(policy.allowed_roles_json) as unknown[];
        const clean = parsed.filter((r): r is 'admin' | 'user' => r === 'admin' || r === 'user');
        if (clean.length > 0) allowedRoles = clean;
      } catch {
        // default
      }
    }
    const stat = statsByTool.get(spec.id);
    const callsCount = Number(stat?.calls_count || 0);
    const failCount = Number(stat?.fail_count || 0);
    const timeoutMs = policy?.timeout_ms ? Number(policy.timeout_ms) : spec.timeoutMs;
    const rateLimit = policy ? Number(policy.rate_limit_per_min) : spec.defaultRateLimitPerMin;

    return {
      id: spec.id,
      name: spec.name,
      version: policy?.version || spec.version || '1.0.0',
      provider: spec.provider,
      category: spec.category,
      riskLevel: spec.riskLevel,
      description: spec.description,
      authRequirement: spec.authRequirement,
      connectionProviderId: spec.connectionProviderId,
      requiredPermissions: spec.requiredPermissions || [],
      supportedAgentTypes: spec.supportedAgentTypes || [],
      timeoutMs,
      executionLimits: {
        maxCallsPerMin: rateLimit,
        maxTimeoutMs: timeoutMs,
      },
      inputSchema: spec.inputSchema,
      outputSchema: spec.outputSchema,
      requiredWorkspacePermission: spec.requiredWorkspacePermission,
      isEnabled: policy ? Boolean(policy.is_enabled) : true,
      requiresApproval: policy ? Boolean(policy.requires_approval) : spec.defaultRequiresApproval,
      allowedRoles,
      rateLimitPerMin: rateLimit,
      isMcp: spec.isMcp,
      mcpServerId: spec.mcpServerId,
      stats: {
        callsCount,
        errorRate: callsCount > 0 ? Number(((failCount / callsCount) * 100).toFixed(1)) : 0,
        avgLatencyMs: Math.round(Number(stat?.avg_latency_ms || 0)),
      },
      updatedAt: policy?.updated_at || new Date().toISOString(),
    };
  });
}

export function updateToolPolicy(
  toolId: string,
  patch: {
    isEnabled?: boolean;
    requiresApproval?: boolean;
    allowedRoles?: Array<'admin' | 'user'>;
    rateLimitPerMin?: number;
    timeoutMs?: number;
    updatedBy?: string;
    actorAgentId?: string | null;
  }
): UnifiedToolInfo {
  ensureToolPoliciesSeeded();
  const spec = getToolSpec(toolId);
  if (!spec) {
    throw new Error('Tool not found in unified registry.');
  }
  assertPolicyChangeAllowed({
    toolId,
    specRiskLevel: spec.riskLevel,
    nextRequiresApproval: patch.requiresApproval,
    actorAgentId: patch.actorAgentId,
  });

  const existing = db.prepare(`SELECT * FROM tool_policies WHERE tool_id = ?`).get(toolId) as ToolPolicyRecord;

  const isEnabled = patch.isEnabled !== undefined ? (patch.isEnabled ? 1 : 0) : existing.is_enabled;
  const effectiveMandatoryApproval = isMandatoryApprovalRisk(spec.riskLevel);
  const requiresApproval = effectiveMandatoryApproval
    ? 1
    : patch.requiresApproval !== undefined
    ? patch.requiresApproval
      ? 1
      : 0
    : existing.requires_approval;

  let allowedRolesJson = existing.allowed_roles_json;
  if (Array.isArray(patch.allowedRoles) && patch.allowedRoles.length > 0) {
    const clean = Array.from(
      new Set(patch.allowedRoles.filter((r): r is 'admin' | 'user' => r === 'admin' || r === 'user'))
    );
    if (clean.length > 0) allowedRolesJson = JSON.stringify(clean);
  }

  const rateLimit =
    patch.rateLimitPerMin !== undefined && Number.isFinite(Number(patch.rateLimitPerMin))
      ? Math.max(1, Math.min(300, Math.round(Number(patch.rateLimitPerMin))))
      : existing.rate_limit_per_min;

  const timeoutMs =
    patch.timeoutMs !== undefined && Number.isFinite(Number(patch.timeoutMs))
      ? Math.max(1000, Math.min(60000, Math.round(Number(patch.timeoutMs))))
      : existing.timeout_ms || spec.timeoutMs;

  db.prepare(`
    UPDATE tool_policies
    SET is_enabled = ?, requires_approval = ?, allowed_roles_json = ?, rate_limit_per_min = ?, timeout_ms = ?, updated_by = ?, updated_at = ?
    WHERE tool_id = ?
  `).run(
    isEnabled,
    requiresApproval,
    allowedRolesJson,
    rateLimit,
    timeoutMs,
    patch.updatedBy || existing.updated_by || null,
    new Date().toISOString(),
    toolId
  );

  return listToolPoliciesAndSpecs().find((t) => t.id === toolId)!;
}

export function getConnectorMarketplaceCatalog(userId?: string): ConnectorMarketplaceItem[] {
  if (userId) {
    return listUserMarketplaceConnections(userId).map((c) => ({
      id: c.id,
      name: c.name,
      category: c.category,
      description: c.description,
      authMode: c.authMode,
      status: c.status,
      oauthConfigured: c.oauthConfigured,
      accountLabel: c.accountLabel,
      grantedScopes: c.grantedScopes,
      requiredScopes: c.requiredScopes,
      expiresAt: c.expiresAt,
      lastTestedAt: c.lastTestedAt,
      lastError: c.lastError,
      requiredEnvVars: c.requiredEnvVars,
      credentialFields: c.credentialFields,
      toolIds: c.toolIds,
      setupNote: c.setupNote,
    }));
  }

  const hooksRow = db
    .prepare(`SELECT COUNT(*) AS c FROM integration_hooks WHERE is_enabled = 1`)
    .get() as { c: number } | undefined;

  return listUserMarketplaceConnections('__anon__').map((c) => {
    if (c.id === 'mcp_governance' && Number(hooksRow?.c || 0) > 0) {
      return { ...c, setupNote: `${c.setupNote} (${Number(hooksRow?.c || 0)} integration hook(s) enabled).` };
    }
    return {
      id: c.id,
      name: c.name,
      category: c.category,
      description: c.description,
      authMode: c.authMode,
      status: c.status,
      oauthConfigured: c.oauthConfigured,
      requiredScopes: c.requiredScopes,
      requiredEnvVars: c.requiredEnvVars,
      credentialFields: c.credentialFields,
      toolIds: c.toolIds,
      setupNote: c.setupNote,
    };
  });
}

export { wrapUntrustedToolOutput };
