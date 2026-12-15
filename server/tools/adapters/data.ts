import zlib from 'node:zlib';
import { executeSandboxedCode, FORBIDDEN_PYTHON_RE } from '../../security/sandbox-runner.ts';
import { runTenantEphemeralSqlQuery } from '../../security/tenant-db.ts';
import type { ToolDefinitionSpec } from '../types.ts';

// Pure Node.js zlib OOXML (.xlsx) zip reader without external npm dependencies
function extractZipEntries(buf: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  let eocdOffset = -1;
  for (let i = Math.max(0, buf.length - 65557); i <= buf.length - 22; i++) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) throw new Error('Invalid OOXML .xlsx zip archive.');
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const totalEntries = buf.readUInt16LE(eocdOffset + 10);

  let ptr = cdOffset;
  for (let idx = 0; idx < totalEntries && ptr + 46 <= buf.length; idx++) {
    if (buf.readUInt32LE(ptr) !== 0x02014b50) break;
    const compMethod = buf.readUInt16LE(ptr + 10);
    const compSize = buf.readUInt32LE(ptr + 20);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localHeaderOffset = buf.readUInt32LE(ptr + 42);
    const fileName = buf.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');
    ptr += 46 + nameLen + extraLen + commentLen;

    if (localHeaderOffset + 30 > buf.length || buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue;
    const lhNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lhExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const compressed = buf.subarray(dataStart, dataStart + compSize);
    if (compMethod === 0) {
      entries.set(fileName, compressed);
    } else if (compMethod === 8) {
      entries.set(fileName, zlib.inflateRawSync(compressed));
    }
  }
  return entries;
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function parseXlsxBuffer(buf: Buffer): Array<Array<string>> {
  const entries = extractZipEntries(buf);
  const sharedStringsXml = entries.get('xl/sharedStrings.xml')?.toString('utf8') || '';
  const sharedStrings: string[] = [];
  if (sharedStringsXml) {
    const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/gi;
    let siMatch: RegExpExecArray | null;
    while ((siMatch = siRe.exec(sharedStringsXml)) !== null) {
      const parts: string[] = [];
      const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/gi;
      let tMatch: RegExpExecArray | null;
      while ((tMatch = tRe.exec(siMatch[1])) !== null) {
        parts.push(decodeXmlEntities(tMatch[1]));
      }
      sharedStrings.push(parts.join(''));
    }
  }

  const sheetKey =
    entries.get('xl/worksheets/sheet1.xml')
      ? 'xl/worksheets/sheet1.xml'
      : Array.from(entries.keys()).find((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k));
  if (!sheetKey) throw new Error('No worksheet found inside Excel workbook.');
  const sheetXml = entries.get(sheetKey)!.toString('utf8');

  const rows: Array<Array<string>> = [];
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/gi;
  let rMatch: RegExpExecArray | null;
  while ((rMatch = rowRe.exec(sheetXml)) !== null && rows.length < 500) {
    const rowCells: string[] = [];
    const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>/gi;
    let cMatch: RegExpExecArray | null;
    while ((cMatch = cellRe.exec(rMatch[1])) !== null) {
      const attrs = cMatch[1] || '';
      const inner = cMatch[2] || '';
      const typeMatch = attrs.match(/\bt=["']([^"']+)["']/i);
      const cellType = typeMatch?.[1] || '';
      if (cellType === 'inlineStr') {
        const isMatch = inner.match(/<t\b[^>]*>([\s\S]*?)<\/t>/i);
        rowCells.push(decodeXmlEntities(isMatch?.[1] || ''));
      } else {
        const vMatch = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/i);
        const rawVal = decodeXmlEntities(vMatch?.[1] || '');
        if (cellType === 's') {
          rowCells.push(sharedStrings[Number(rawVal)] ?? rawVal);
        } else {
          rowCells.push(rawVal);
        }
      }
    }
    if (rowCells.length > 0) rows.push(rowCells);
  }
  return rows;
}

const ALLOWED_SQL_TABLES = new Set([
  'conversations',
  'documents',
  'project_tasks',
  'user_memories',
  'projects',
  'orchestration_runs',
  'tool_execution_logs',
]);

export const DATA_ANALYTICS_TOOLS: ToolDefinitionSpec[] = [
  {
    id: 'spreadsheet_parse',
    name: 'CSV & Excel (.xlsx) Parser',
    version: '1.0.0',
    provider: 'zapp-data',
    category: 'data',
    riskLevel: 'read_only',
    description: 'Parse base64-encoded .xlsx Excel workbooks or raw CSV/TSV text into structured JSON rows and column summaries.',
    authRequirement: 'none',
    requiredPermissions: [],
    supportedAgentTypes: ['agent-analyst', 'agent-business', 'agent-researcher'],
    defaultRequiresApproval: false,
    defaultRateLimitPerMin: 25,
    timeoutMs: 10000,
    inputSchema: {
      xlsxBase64: 'optional base64 string of .xlsx file',
      csvText: 'optional raw CSV/TSV string',
      maxRows: 'optional max rows to return (default 100)',
    },
    validateArgs: (args) => {
      if (!args.xlsxBase64 && !args.csvText) {
        return { ok: false, error: 'Either xlsxBase64 or csvText is required.' };
      }
      return { ok: true };
    },
    execute: async (_ctx, args) => {
      const maxRows = Math.max(1, Math.min(300, Number(args.maxRows || 100)));
      if (args.xlsxBase64) {
        const cleanB64 = String(args.xlsxBase64).replace(/^data:[^;]+;base64,/, '').trim();
        const buf = Buffer.from(cleanB64, 'base64');
        const matrix = parseXlsxBuffer(buf);
        if (matrix.length === 0) {
          return { status: 'failed', summary: 'Excel workbook sheet is empty.', error: 'Empty sheet.' };
        }
        const headers = matrix[0].map((h, i) => h || `col_${i + 1}`);
        const objects = matrix.slice(1, 1 + maxRows).map((r) => {
          const obj: Record<string, string> = {};
          headers.forEach((h, i) => {
            obj[h] = r[i] ?? '';
          });
          return obj;
        });
        return {
          status: 'executed',
          summary: `Parsed Excel workbook: ${matrix.length - 1} data row(s), ${headers.length} column(s).`,
          data: { format: 'xlsx', columns: headers, totalRows: matrix.length - 1, rows: objects },
        };
      }

      const lines = String(args.csvText || '')
        .split(/\r?\n/)
        .filter((l) => l.trim().length > 0);
      if (lines.length < 2) return { status: 'failed', summary: 'CSV needs header + at least 1 row.', error: 'Insufficient CSV rows.' };
      const delim = lines[0].includes('\t') ? '\t' : lines[0].includes(';') && !lines[0].includes(',') ? ';' : ',';
      const headers = lines[0].split(delim).map((s) => s.trim().replace(/^"|"$/g, ''));
      const objects = lines.slice(1, 1 + maxRows).map((line) => {
        const vals = line.split(delim).map((s) => s.trim().replace(/^"|"$/g, ''));
        const obj: Record<string, string> = {};
        headers.forEach((h, i) => {
          obj[h] = vals[i] ?? '';
        });
        return obj;
      });
      return {
        status: 'executed',
        summary: `Parsed CSV: ${lines.length - 1} data row(s), ${headers.length} column(s).`,
        data: { format: 'csv', columns: headers, totalRows: lines.length - 1, rows: objects },
      };
    },
  },
  {
    id: 'workspace_sql_query',
    name: 'Workspace SQL Query (Read-Only)',
    version: '1.0.0',
    provider: 'zapp-sqlite',
    category: 'data',
    riskLevel: 'read_only',
    description: 'Run safe SELECT queries over your own Zapp AI workspace data (project_tasks, conversations, documents, user_memories, orchestration_runs).',
    authRequirement: 'none',
    requiredPermissions: ['project_documents'],
    supportedAgentTypes: ['agent-analyst', 'agent-developer', 'agent-business'],
    defaultRequiresApproval: false,
    defaultRateLimitPerMin: 25,
    timeoutMs: 6000,
    inputSchema: {
      table: 'conversations | documents | project_tasks | user_memories | projects | orchestration_runs | tool_execution_logs',
      whereStatus: 'optional status filter',
      limit: 'optional row limit (1-100)',
      orderBy: 'optional sort column (created_at | updated_at)',
    },
    validateArgs: (args) => {
      const table = String(args.table || '').trim();
      if (!ALLOWED_SQL_TABLES.has(table)) {
        return {
          ok: false,
          error: `table must be one of: ${Array.from(ALLOWED_SQL_TABLES).join(', ')}`,
        };
      }
      if (args.rawSql) {
        const raw = String(args.rawSql).trim();
        if (!/^SELECT\s+/i.test(raw) || /(;|--|\bINSERT\b|\bUPDATE\b|\bDELETE\b|\bDROP\b|\bALTER\b|\bPRAGMA\b|\bATTACH\b)/i.test(raw)) {
          return { ok: false, error: 'Only single read-only SELECT statements are permitted.' };
        }
      }
      return { ok: true };
    },
    execute: async (ctx, args) => {
      const table = String(args.table).trim();
      const result = runTenantEphemeralSqlQuery({
        userId: ctx.userId,
        table,
        whereStatus: args.whereStatus ? String(args.whereStatus) : undefined,
        limit: args.limit ? Number(args.limit) : 25,
        rawSql: args.rawSql ? String(args.rawSql) : undefined,
      });
      return {
        status: 'executed',
        summary: `Queried ${result.rowCount} user-scoped row(s) from isolated ${table} workspace view.`,
        data: result,
      };
    },
  },
  {
    id: 'python_eval',
    name: 'Python 3.11 Compute Sandbox',
    version: '1.0.0',
    provider: 'zapp-python',
    category: 'compute',
    riskLevel: 'low_risk_reversible',
    description: 'Run Python 3.11 data, statistics, financial, and math scripts inside an AST-restricted, kernel network-isolated sandbox (remote worker container or Linux unshare --net + UID 65534).',
    authRequirement: 'none',
    supportedAgentTypes: ['agent-analyst', 'agent-developer', 'agent-business'],
    defaultRequiresApproval: false,
    defaultRateLimitPerMin: 15,
    timeoutMs: 5000,
    inputSchema: {
      code: 'Python 3 script (allowed stdlib: math, statistics, json, datetime, re, collections, itertools, decimal, fractions, random)',
    },
    validateArgs: (args) => {
      const code = String(args.code || '').trim();
      if (!code || code.length > 4000) {
        return { ok: false, error: 'Python code must be 1 to 4000 characters.' };
      }
      if (FORBIDDEN_PYTHON_RE.test(code)) {
        return { ok: false, error: 'Restricted module, attribute, or builtin blocked by Python sandbox policy.' };
      }
      return { ok: true };
    },
    execute: async (ctx, args) => {
      const userCode = String(args.code || '').trim();
      const outcome = await executeSandboxedCode({
        language: 'python',
        code: userCode,
        timeoutMs: 3000,
        maxMemoryMb: 256,
        userId: ctx.userId,
        runId: ctx.runId,
        toolId: 'python_eval',
        signal: ctx.signal,
      });
      return {
        status: 'executed',
        summary: `Python 3.11 sandbox (${outcome.telemetry.backend}) completed (${outcome.stdout.trim().split('\n').filter(Boolean).length} output lines).`,
        data: {
          stdout: outcome.stdout.trim().slice(0, 8000),
          stderr: outcome.stderr.trim().slice(0, 2000),
          isolation: outcome.telemetry.backend,
          kernelNetNs: outcome.telemetry.kernelNetNs,
        },
      };
    },
  },
  {
    id: 'chart_report',
    name: 'Interactive Chart & Report Builder',
    version: '1.0.0',
    provider: 'zapp-visual',
    category: 'data',
    riskLevel: 'read_only',
    description: 'Generate Zapp Visual chart & KPI scorecard blocks from labeled numeric series.',
    authRequirement: 'none',
    requiredPermissions: ['visual_blocks'],
    supportedAgentTypes: ['agent-analyst', 'agent-business', 'agent-writer'],
    defaultRequiresApproval: false,
    defaultRateLimitPerMin: 40,
    timeoutMs: 3000,
    requiredWorkspacePermission: 'visual_blocks',
    inputSchema: {
      title: 'chart title (string)',
      chartType: '"bar" | "line" | "donut"',
      labels: 'string[]',
      values: 'number[]',
      unit: 'optional currency or unit prefix/suffix (e.g. "ZAR")',
    },
    validateArgs: (args) => {
      if (!String(args.title || '').trim()) return { ok: false, error: 'title is required.' };
      if (!Array.isArray(args.labels) || !Array.isArray(args.values) || args.labels.length === 0) {
        return { ok: false, error: 'labels and values arrays are required.' };
      }
      return { ok: true };
    },
    execute: async (_ctx, args) => {
      const labels = (args.labels as unknown[]).map(String).slice(0, 24);
      const values = (args.values as unknown[]).slice(0, labels.length).map((v) => Number(v) || 0);
      const total = values.reduce((a, b) => a + b, 0);
      const block = {
        type: 'chart',
        chartType: ['bar', 'line', 'donut'].includes(String(args.chartType)) ? String(args.chartType) : 'bar',
        title: String(args.title).slice(0, 120),
        unit: String(args.unit || ''),
        data: labels.map((label, i) => ({ label, value: values[i] })),
        summaryMetrics: {
          total: Number(total.toFixed(2)),
          average: Number((total / values.length).toFixed(2)),
          max: Math.max(...values),
          min: Math.min(...values),
        },
      };
      return {
        status: 'executed',
        summary: `Built ${block.chartType} visual report "${block.title}" (${labels.length} points).`,
        data: block,
      };
    },
  },
];
