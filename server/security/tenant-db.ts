import Database from 'better-sqlite3';
import path from 'node:path';
import { db } from '../db.ts';

export const TENANT_SCOPED_TABLES = new Set([
  'conversations',
  'messages',
  'projects',
  'project_tasks',
  'documents',
  'document_chunks',
  'user_memories',
  'user_persona_profiles',
  'tool_approvals',
  'tool_execution_logs',
  'integration_connections',
  'browser_sessions',
  'automation_workflows',
  'automation_workflow_runs',
  'orchestration_runs',
  'agent_executions',
  'shared_context_entries',
  'sessions',
  'payment_transactions',
  'credit_ledger',
  'user_credits',
  'user_subscriptions',
  'whatsapp_links',
  'whatsapp_messages',
  'daily_usage_quotas',
] as const);

export type TenantScopedTable =
  | 'conversations'
  | 'messages'
  | 'projects'
  | 'project_tasks'
  | 'documents'
  | 'document_chunks'
  | 'user_memories'
  | 'user_persona_profiles'
  | 'tool_approvals'
  | 'tool_execution_logs'
  | 'integration_connections'
  | 'browser_sessions'
  | 'automation_workflows'
  | 'automation_workflow_runs'
  | 'orchestration_runs'
  | 'agent_executions'
  | 'shared_context_entries'
  | 'sessions'
  | 'payment_transactions'
  | 'credit_ledger'
  | 'user_credits'
  | 'user_subscriptions'
  | 'whatsapp_links'
  | 'whatsapp_messages'
  | 'daily_usage_quotas';

const SAFE_COLUMN_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export function assertTenantUserId(userId: string): string {
  const clean = String(userId || '').trim();
  if (!clean || clean.length > 128 || /[*%;'"\\]/.test(clean)) {
    throw new Error('Invalid tenant user identifier.');
  }
  return clean;
}

function assertTenantTable(table: TenantScopedTable): TenantScopedTable {
  if (!TENANT_SCOPED_TABLES.has(table)) {
    throw new Error(`Table "${table}" is not in the tenant-scoped table allowlist.`);
  }
  return table;
}

export function selectTenantRowById<T = Record<string, unknown>>(
  table: TenantScopedTable,
  id: string,
  userId: string
): T | undefined {
  const tbl = assertTenantTable(table);
  const uid = assertTenantUserId(userId);
  return db.prepare(`SELECT * FROM ${tbl} WHERE id = ? AND user_id = ?`).get(id, uid) as T | undefined;
}

export function selectTenantRows<T = Record<string, unknown>>(
  table: TenantScopedTable,
  userId: string,
  orderByCol = 'created_at',
  limit = 100
): T[] {
  const tbl = assertTenantTable(table);
  const uid = assertTenantUserId(userId);
  const safeOrder = SAFE_COLUMN_RE.test(orderByCol) ? orderByCol : 'created_at';
  const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));
  return db
    .prepare(`SELECT * FROM ${tbl} WHERE user_id = ? ORDER BY ${safeOrder} DESC LIMIT ?`)
    .all(uid, safeLimit) as T[];
}

export function deleteTenantRowById(table: TenantScopedTable, id: string, userId: string): boolean {
  const tbl = assertTenantTable(table);
  const uid = assertTenantUserId(userId);
  const r = db.prepare(`DELETE FROM ${tbl} WHERE id = ? AND user_id = ?`).run(id, uid);
  return r.changes > 0;
}

export function assertResourceOwnership<T = Record<string, unknown>>(
  table: TenantScopedTable,
  resourceId: string,
  userId: string,
  label = 'Resource'
): T {
  const row = selectTenantRowById<T>(table, resourceId, userId);
  if (!row) {
    throw new Error(`${label} not found or access denied.`);
  }
  return row;
}

export function confineUserFilePath(baseRootDir: string, userId: string, fileNameOrRelPath: string): string {
  const cleanUser = assertTenantUserId(userId).replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!cleanUser || cleanUser === '.' || cleanUser === '..') {
    throw new Error('Invalid user directory scope.');
  }
  const resolvedRoot = path.resolve(baseRootDir);
  const userDir = path.resolve(resolvedRoot, cleanUser);
  if (!userDir.startsWith(resolvedRoot + path.sep)) {
    throw new Error('Tenant upload root traversal rejected.');
  }
  const target = path.resolve(userDir, fileNameOrRelPath);
  if (!target.startsWith(userDir + path.sep)) {
    throw new Error('File path traversal outside user scope rejected.');
  }
  return target;
}

export interface EphemeralSqlTableSchema {
  columns: Array<{ name: string; type: 'TEXT' | 'INTEGER' | 'REAL' }>;
  orderCol: string;
}

export const WORKSPACE_EPHEMERAL_SQL_SCHEMAS: Record<string, EphemeralSqlTableSchema> = {
  conversations: {
    columns: [
      { name: 'id', type: 'TEXT' },
      { name: 'title', type: 'TEXT' },
      { name: 'preset', type: 'TEXT' },
      { name: 'orchestration_mode', type: 'TEXT' },
      { name: 'updated_at', type: 'TEXT' },
      { name: 'created_at', type: 'TEXT' },
    ],
    orderCol: 'created_at',
  },
  documents: {
    columns: [
      { name: 'id', type: 'TEXT' },
      { name: 'filename', type: 'TEXT' },
      { name: 'mime_type', type: 'TEXT' },
      { name: 'size_bytes', type: 'INTEGER' },
      { name: 'project_id', type: 'TEXT' },
      { name: 'created_at', type: 'TEXT' },
    ],
    orderCol: 'created_at',
  },
  project_tasks: {
    columns: [
      { name: 'id', type: 'TEXT' },
      { name: 'title', type: 'TEXT' },
      { name: 'status', type: 'TEXT' },
      { name: 'owner_label', type: 'TEXT' },
      { name: 'due_date', type: 'TEXT' },
      { name: 'created_at', type: 'TEXT' },
    ],
    orderCol: 'created_at',
  },
  user_memories: {
    columns: [
      { name: 'id', type: 'TEXT' },
      { name: 'category', type: 'TEXT' },
      { name: 'content', type: 'TEXT' },
      { name: 'confidence', type: 'REAL' },
      { name: 'created_at', type: 'TEXT' },
    ],
    orderCol: 'created_at',
  },
  projects: {
    columns: [
      { name: 'id', type: 'TEXT' },
      { name: 'name', type: 'TEXT' },
      { name: 'category', type: 'TEXT' },
      { name: 'created_at', type: 'TEXT' },
      { name: 'updated_at', type: 'TEXT' },
    ],
    orderCol: 'created_at',
  },
  orchestration_runs: {
    columns: [
      { name: 'id', type: 'TEXT' },
      { name: 'workspace_id', type: 'TEXT' },
      { name: 'requested_mode', type: 'TEXT' },
      { name: 'effective_mode', type: 'TEXT' },
      { name: 'status', type: 'TEXT' },
      { name: 'duration_ms', type: 'INTEGER' },
      { name: 'started_at', type: 'TEXT' },
    ],
    orderCol: 'started_at',
  },
  tool_execution_logs: {
    columns: [
      { name: 'id', type: 'TEXT' },
      { name: 'tool_id', type: 'TEXT' },
      { name: 'risk_level', type: 'TEXT' },
      { name: 'status', type: 'TEXT' },
      { name: 'summary', type: 'TEXT' },
      { name: 'duration_ms', type: 'INTEGER' },
      { name: 'created_at', type: 'TEXT' },
    ],
    orderCol: 'created_at',
  },
};

/**
 * Executes workspace_sql_query against an ephemeral per-tenant in-memory SQLite DB
 * populated ONLY with ctx.userId's allowlisted columns — zero other tenants or credentials exist in memory.
 */
export function runTenantEphemeralSqlQuery(params: {
  userId: string;
  table: string;
  whereStatus?: string;
  limit?: number;
  rawSql?: string;
}): { table: string; rowCount: number; rows: Array<Record<string, unknown>>; engineIsolation: 'ephemeral_single_tenant_memory_db' } {
  const uid = assertTenantUserId(params.userId);
  const schema = WORKSPACE_EPHEMERAL_SQL_SCHEMAS[params.table];
  if (!schema) {
    throw new Error(`Unsupported workspace SQL table "${params.table}".`);
  }

  const colNames = schema.columns.map((c) => c.name);
  const sourceRows = db
    .prepare(
      `SELECT ${colNames.join(', ')} FROM ${params.table} WHERE user_id = ? ORDER BY ${schema.orderCol} DESC LIMIT 250`
    )
    .all(uid) as Array<Record<string, unknown>>;

  const memDb = new Database(':memory:');
  try {
    const ddl = schema.columns.map((c) => `${c.name} ${c.type}`).join(', ');
    memDb.exec(`CREATE TABLE ${params.table} (${ddl});`);

    const placeholders = colNames.map(() => '?').join(', ');
    const insertStmt = memDb.prepare(`INSERT INTO ${params.table} (${colNames.join(', ')}) VALUES (${placeholders})`);
    const insertAll = memDb.transaction((rows: Array<Record<string, unknown>>) => {
      for (const r of rows) {
        insertStmt.run(...colNames.map((c) => r[c] ?? null));
      }
    });
    insertAll(sourceRows);

    const limit = Math.max(1, Math.min(100, Number(params.limit || 25)));
    if (params.rawSql) {
      const cleanRaw = params.rawSql.trim().replace(/;+$/, '');
      if (
        !/^SELECT\s+/i.test(cleanRaw) ||
        /(;|--|\b(INSERT|UPDATE|DELETE|DROP|ALTER|PRAGMA|ATTACH|DETACH|CREATE|VACUUM|REPLACE|SQLITE_MASTER|SQLITE_SCHEMA|USERS|SESSIONS)\b)/i.test(
          cleanRaw
        )
      ) {
        throw new Error('Only single read-only SELECT statements over your workspace table are permitted.');
      }
      const rows = memDb.prepare(`${cleanRaw} LIMIT ?`).all(limit) as Array<Record<string, unknown>>;
      return {
        table: params.table,
        rowCount: rows.length,
        rows: rows.slice(0, limit),
        engineIsolation: 'ephemeral_single_tenant_memory_db',
      };
    }

    if (params.whereStatus && colNames.includes('status')) {
      const rows = memDb
        .prepare(`SELECT ${colNames.join(', ')} FROM ${params.table} WHERE status = ? ORDER BY ${schema.orderCol} DESC LIMIT ?`)
        .all(String(params.whereStatus), limit) as Array<Record<string, unknown>>;
      return {
        table: params.table,
        rowCount: rows.length,
        rows,
        engineIsolation: 'ephemeral_single_tenant_memory_db',
      };
    }

    const rows = memDb
      .prepare(`SELECT ${colNames.join(', ')} FROM ${params.table} ORDER BY ${schema.orderCol} DESC LIMIT ?`)
      .all(limit) as Array<Record<string, unknown>>;
    return {
      table: params.table,
      rowCount: rows.length,
      rows,
      engineIsolation: 'ephemeral_single_tenant_memory_db',
    };
  } finally {
    memDb.close();
  }
}
