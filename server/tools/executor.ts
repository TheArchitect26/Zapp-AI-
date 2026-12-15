import crypto from 'crypto';
import { db } from '../db.ts';
import {
  ensureToolPoliciesSeeded,
  getToolSpec,
  wrapUntrustedToolOutput,
} from './registry.ts';
import { redactSecretsInText } from './security.ts';
import { evaluateToolApprovalRequirement } from './risk-policy.ts';
import { getSetting } from '../db.ts';
import { checkAndConsumeDailyQuota } from '../services/beta-control.ts';
import { recordSecurityEvent } from '../services/security-events.ts';
import type {
  ToolApprovalRecord,
  ToolExecutionContext,
  ToolExecutionOutcome,
  ToolPolicyRecord,
  ToolRiskLevel,
} from './types.ts';

function logToolExecution(params: {
  ctx: ToolExecutionContext;
  toolId: string;
  riskLevel: ToolRiskLevel;
  status: 'success' | 'denied' | 'pending_approval' | 'error' | 'blocked';
  summary: string;
  durationMs: number;
}): void {
  const safeSummary = redactSecretsInText(params.summary).slice(0, 400);
  db.prepare(`
    INSERT INTO tool_execution_logs (
      id, user_id, conversation_id, run_id, agent_id, tool_id, risk_level, status, summary, duration_ms, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(),
    params.ctx.userId,
    params.ctx.conversationId || null,
    params.ctx.runId || null,
    params.ctx.agentId || null,
    params.toolId,
    params.riskLevel,
    params.status,
    safeSummary,
    Math.max(0, Math.round(params.durationMs)),
    new Date().toISOString()
  );
}

function normalizeForCanonicalJson(val: unknown): unknown {
  if (Array.isArray(val)) {
    return val.map((item) => (item === undefined ? null : normalizeForCanonicalJson(item)));
  }
  if (val && typeof val === 'object') {
    const record = val as Record<string, unknown>;
    const ordered: Record<string, unknown> = {};
    for (const k of Object.keys(record).sort()) {
      if (record[k] !== undefined) {
        ordered[k] = normalizeForCanonicalJson(record[k]);
      }
    }
    return ordered;
  }
  return val;
}

function stableArgsJson(args: Record<string, unknown>): string {
  return JSON.stringify(normalizeForCanonicalJson(args || {}));
}

export function computeApprovalActionHash(params: {
  userId: string;
  workspaceId?: string | null;
  workspaceTaskId?: string | null;
  toolId: string;
  canonicalArgsJson: string;
}): string {
  return crypto
    .createHash('sha256')
    .update(
      `${params.userId}|${params.workspaceId || ''}|${params.workspaceTaskId || ''}|${params.toolId}|${params.canonicalArgsJson}`
    )
    .digest('hex');
}

export async function executeRegisteredTool(
  ctx: ToolExecutionContext,
  toolId: string,
  rawArgs: Record<string, unknown> = {}
): Promise<ToolExecutionOutcome> {
  const startedAt = Date.now();
  ensureToolPoliciesSeeded();

  const spec = getToolSpec(toolId);
  if (!spec) {
    return {
      toolId,
      riskLevel: 'read_only',
      status: 'blocked',
      code: 'TOOL_NOT_FOUND',
      summary: `Unknown tool "${toolId}".`,
      error: `Tool "${toolId}" is not registered.`,
      durationMs: Date.now() - startedAt,
    };
  }

  // Global emergency kill switch & beta code-execution guard
  if (getSetting('global_tools_kill_switch', 'false') === 'true') {
    const durationMs = Date.now() - startedAt;
    logToolExecution({
      ctx,
      toolId,
      riskLevel: spec.riskLevel,
      status: 'blocked',
      summary: 'Blocked by global emergency tool kill switch.',
      durationMs,
    });
    return {
      toolId,
      riskLevel: spec.riskLevel,
      status: 'blocked',
      code: 'GLOBAL_KILL_SWITCH',
      summary: 'Tool execution is temporarily paused by administrator kill switch.',
      error: 'Tool execution paused.',
      durationMs,
    };
  }

  const quota = checkAndConsumeDailyQuota({
    userId: ctx.userId,
    userRole: ctx.userRole,
    kind: toolId === 'python_eval' || toolId === 'js_sandbox' ? 'sandbox' : 'tool',
    estimatedCostUsd: 0.0005,
  });
  if (!quota.allowed) {
    const durationMs = Date.now() - startedAt;
    logToolExecution({
      ctx,
      toolId,
      riskLevel: spec.riskLevel,
      status: 'blocked',
      summary: quota.reason || 'Tool execution blocked by governance quota or kill switch.',
      durationMs,
    });
    return {
      toolId,
      riskLevel: spec.riskLevel,
      status: 'blocked',
      code: quota.code || 'BETA_QUOTA_EXCEEDED',
      summary: quota.reason || 'Tool execution temporarily restricted by governance policy.',
      error: quota.reason || 'Tool execution restricted.',
      durationMs,
    };
  }

  const codeExecMode = getSetting('beta_code_exec_mode', 'sandboxed');
  if (codeExecMode === 'disabled' && (toolId === 'python_eval' || toolId === 'js_sandbox')) {
    const durationMs = Date.now() - startedAt;
    logToolExecution({
      ctx,
      toolId,
      riskLevel: spec.riskLevel,
      status: 'blocked',
      summary: 'Code execution is disabled by beta governance policy.',
      durationMs,
    });
    return {
      toolId,
      riskLevel: spec.riskLevel,
      status: 'blocked',
      code: 'BETA_CODE_EXEC_DISABLED',
      summary: `Code execution tool "${spec.name}" is disabled under current beta policy.`,
      error: 'Code execution disabled by beta policy.',
      durationMs,
    };
  }

  const policy = db
    .prepare(`SELECT * FROM tool_policies WHERE tool_id = ?`)
    .get(toolId) as ToolPolicyRecord | undefined;

  if (policy && !policy.is_enabled) {
    const durationMs = Date.now() - startedAt;
    logToolExecution({
      ctx,
      toolId,
      riskLevel: spec.riskLevel,
      status: 'blocked',
      summary: 'Blocked because tool is disabled by admin policy.',
      durationMs,
    });
    return {
      toolId,
      riskLevel: spec.riskLevel,
      status: 'blocked',
      code: 'TOOL_DISABLED',
      summary: `Tool "${spec.name}" is currently disabled.`,
      error: 'Tool is disabled by policy.',
      durationMs,
    };
  }

  // 1. Role RBAC check
  let allowedRoles: string[] = ['admin', 'user'];
  if (policy?.allowed_roles_json) {
    try {
      const parsed = JSON.parse(policy.allowed_roles_json) as unknown[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        allowedRoles = parsed.map(String);
      }
    } catch {
      allowedRoles = ['admin'];
    }
  }
  if (!allowedRoles.includes(ctx.userRole)) {
    const durationMs = Date.now() - startedAt;
    logToolExecution({
      ctx,
      toolId,
      riskLevel: spec.riskLevel,
      status: 'denied',
      summary: `Role "${ctx.userRole}" is not permitted to invoke ${toolId}.`,
      durationMs,
    });
    return {
      toolId,
      riskLevel: spec.riskLevel,
      status: 'denied',
      code: 'ROLE_DENIED',
      summary: `Your account role cannot execute "${spec.name}".`,
      error: 'Permission denied for role.',
      durationMs,
    };
  }

  // 2. Workspace permission check
  if (
    ctx.workspaceToolPermissions &&
    spec.requiredWorkspacePermission &&
    !ctx.workspaceToolPermissions.includes(spec.requiredWorkspacePermission)
  ) {
    const durationMs = Date.now() - startedAt;
    logToolExecution({
      ctx,
      toolId,
      riskLevel: spec.riskLevel,
      status: 'denied',
      summary: `Workspace denies permission "${spec.requiredWorkspacePermission}".`,
      durationMs,
    });
    return {
      toolId,
      riskLevel: spec.riskLevel,
      status: 'denied',
      code: 'WORKSPACE_TOOL_DENIED',
      summary: `Current workspace does not grant "${spec.requiredWorkspacePermission}".`,
      error: 'Workspace tool permission denied.',
      durationMs,
    };
  }

  // 3. Agent ACL check (agent_definitions.allowed_tool_ids_json + MCP supportedAgentTypes)
  if (ctx.agentId) {
    if (
      spec.isMcp &&
      Array.isArray(spec.supportedAgentTypes) &&
      spec.supportedAgentTypes.length > 0 &&
      !spec.supportedAgentTypes.includes(ctx.agentId)
    ) {
      const durationMs = Date.now() - startedAt;
      logToolExecution({
        ctx,
        toolId,
        riskLevel: spec.riskLevel,
        status: 'denied',
        summary: `MCP tool "${toolId}" is not assigned to agent "${ctx.agentId}".`,
        durationMs,
      });
      return {
        toolId,
        riskLevel: spec.riskLevel,
        status: 'denied',
        code: 'MCP_AGENT_ACL_DENIED',
        summary: `Agent "${ctx.agentId}" is not assigned to MCP tool "${spec.name}".`,
        error: 'MCP agent assignment denied.',
        durationMs,
      };
    }

    const agentRow = db
      .prepare(`SELECT allowed_tool_ids_json FROM agent_definitions WHERE id = ?`)
      .get(ctx.agentId) as { allowed_tool_ids_json?: string | null } | undefined;
    if (agentRow?.allowed_tool_ids_json) {
      try {
        const acl = JSON.parse(agentRow.allowed_tool_ids_json) as unknown[];
        if (!Array.isArray(acl)) {
          throw new Error('ACL is not an array.');
        }
        if (acl.length > 0 && !acl.map(String).includes(toolId)) {
          const durationMs = Date.now() - startedAt;
          logToolExecution({
            ctx,
            toolId,
            riskLevel: spec.riskLevel,
            status: 'denied',
            summary: `Agent "${ctx.agentId}" ACL does not permit "${toolId}".`,
            durationMs,
          });
          return {
            toolId,
            riskLevel: spec.riskLevel,
            status: 'denied',
            code: 'AGENT_TOOL_ACL_DENIED',
            summary: `Agent "${ctx.agentId}" is not authorized to invoke "${spec.name}".`,
            error: 'Agent ACL permission denied.',
            durationMs,
          };
        }
      } catch {
        const durationMs = Date.now() - startedAt;
        logToolExecution({
          ctx,
          toolId,
          riskLevel: spec.riskLevel,
          status: 'denied',
          summary: `Agent "${ctx.agentId}" has malformed ACL policy; failing closed.`,
          durationMs,
        });
        return {
          toolId,
          riskLevel: spec.riskLevel,
          status: 'denied',
          code: 'AGENT_TOOL_ACL_INVALID',
          summary: `Agent "${ctx.agentId}" tool access control policy is invalid.`,
          error: 'Agent ACL permission denied.',
          durationMs,
        };
      }
    }
  }

  // 4. Per-user sliding-window tool rate limit
  const rateLimit = policy ? Number(policy.rate_limit_per_min) : spec.defaultRateLimitPerMin;
  const oneMinAgo = new Date(Date.now() - 60_000).toISOString();
  const recentRow = db
    .prepare(
      `SELECT COUNT(*) AS c FROM tool_execution_logs
       WHERE user_id = ? AND tool_id = ? AND status IN ('success', 'pending_approval') AND created_at >= ?`
    )
    .get(ctx.userId, toolId, oneMinAgo) as { c: number };
  if (recentRow.c >= rateLimit) {
    const durationMs = Date.now() - startedAt;
    logToolExecution({
      ctx,
      toolId,
      riskLevel: spec.riskLevel,
      status: 'blocked',
      summary: `Rate limit reached (${rateLimit}/min).`,
      durationMs,
    });
    return {
      toolId,
      riskLevel: spec.riskLevel,
      status: 'blocked',
      code: 'TOOL_RATE_LIMITED',
      summary: `Rate limit reached for "${spec.name}" (${rateLimit}/min).`,
      error: 'Too many tool calls.',
      durationMs,
    };
  }

  // 5. Security & schema validation BEFORE approval queueing
  const validation = spec.validateArgs(rawArgs);
  if (!validation.ok) {
    const durationMs = Date.now() - startedAt;
    logToolExecution({
      ctx,
      toolId,
      riskLevel: spec.riskLevel,
      status: 'blocked',
      summary: validation.error || 'Argument validation blocked execution.',
      durationMs,
    });
    return {
      toolId,
      riskLevel: spec.riskLevel,
      status: 'blocked',
      code: 'INVALID_OR_UNSAFE_ARGS',
      summary: validation.error || 'Tool arguments failed security validation.',
      error: validation.error || 'Invalid or unsafe tool arguments.',
      durationMs,
    };
  }

  // 6. Centralized Risk Policy & Human-Only Single-Use Atomic Approval Gate
  const riskEval = evaluateToolApprovalRequirement({
    spec,
    policy,
    rawArgs,
    ctx,
    codeExecApprovalOnly: codeExecMode === 'approval_only',
  });
  if (riskEval.category === 'infrastructure_sensitive' && ctx.agentId) {
    const durationMs = Date.now() - startedAt;
    recordSecurityEvent({
      severity: 'high',
      eventType: 'agent_escalation_blocked',
      userId: ctx.userId,
      resourceType: 'tool',
      resourceId: toolId,
      details: { agentId: ctx.agentId, reason: riskEval.reason },
    });
    logToolExecution({
      ctx,
      toolId,
      riskLevel: riskEval.effectiveRiskLevel,
      status: 'denied',
      summary: riskEval.reason || 'Autonomous agent blocked from infrastructure-sensitive operation.',
      durationMs,
    });
    return {
      toolId,
      riskLevel: riskEval.effectiveRiskLevel,
      status: 'denied',
      code: 'AGENT_ESCALATION_BLOCKED',
      summary: 'Autonomous agents cannot perform infrastructure or security policy changes.',
      error: 'Agent escalation blocked.',
      durationMs,
    };
  }

  const requiresApproval = riskEval.requiresApproval;
  const canonicalArgs = stableArgsJson(rawArgs);
  const expectedActionHash = computeApprovalActionHash({
    userId: ctx.userId,
    workspaceId: ctx.workspaceId,
    workspaceTaskId: ctx.workspaceTaskId,
    toolId,
    canonicalArgsJson: canonicalArgs,
  });

  if (requiresApproval) {
    let approved = false;
    if (ctx.approvalId) {
      const approvalRow = db
        .prepare(`SELECT * FROM tool_approvals WHERE id = ? AND user_id = ?`)
        .get(ctx.approvalId, ctx.userId) as ToolApprovalRecord | undefined;

      // Ensure human user decided this approval (anti-self-escalation: decided_by must match userId, never an agent id)
      const decidedByHuman = Boolean(
        approvalRow?.decided_by &&
          approvalRow.decided_by === ctx.userId &&
          !approvalRow.decided_by.startsWith('agent-')
      );

      if (approvalRow) {
        const expectedWs = ctx.workspaceId || null;
        const expectedTask = ctx.workspaceTaskId || null;
        const workspaceMatches = (approvalRow.workspace_id || null) === expectedWs;
        const taskMatches = (approvalRow.workspace_task_id || null) === expectedTask;
        const hashMatches = !approvalRow.action_hash || approvalRow.action_hash === expectedActionHash;
        const ageMs = Date.now() - new Date(approvalRow.created_at).getTime();
        if (ageMs > 30 * 60 * 1000 && (approvalRow.status === 'pending' || approvalRow.status === 'approved')) {
          db.prepare(`UPDATE tool_approvals SET status = 'expired' WHERE id = ? AND user_id = ? AND status IN ('pending', 'approved')`).run(
            approvalRow.id,
            ctx.userId
          );
        } else if (
          approvalRow.status === 'approved' &&
          decidedByHuman &&
          !approvalRow.consumed_at &&
          approvalRow.tool_id === toolId &&
          approvalRow.args_json === canonicalArgs &&
          workspaceMatches &&
          taskMatches &&
          hashMatches &&
          ageMs <= 30 * 60 * 1000
        ) {
          const claimResult = db
            .prepare(
              `UPDATE tool_approvals
               SET consumed_at = ?
               WHERE id = ? AND user_id = ? AND status = 'approved' AND consumed_at IS NULL
                 AND tool_id = ? AND args_json = ?
                 AND COALESCE(workspace_id, '') = ?
                 AND COALESCE(workspace_task_id, '') = ?
                 AND COALESCE(action_hash, '') = COALESCE(?, COALESCE(action_hash, ''))`
            )
            .run(
              new Date().toISOString(),
              approvalRow.id,
              ctx.userId,
              toolId,
              canonicalArgs,
              expectedWs || '',
              expectedTask || '',
              expectedActionHash
            );
          if (claimResult.changes === 1) {
            approved = true;
          }
        }
      }

      if (!approved) {
        const durationMs = Date.now() - startedAt;
        recordSecurityEvent({
          severity: 'warning',
          eventType: 'approval_mismatch_or_replay',
          userId: ctx.userId,
          resourceType: 'tool_approval',
          resourceId: ctx.approvalId,
          details: { toolId, agentId: ctx.agentId || null },
        });
        logToolExecution({
          ctx,
          toolId,
          riskLevel: riskEval.effectiveRiskLevel,
          status: 'denied',
          summary: 'Provided approval token is invalid, expired, already consumed, or does not match tool arguments.',
          durationMs,
        });
        return {
          toolId,
          riskLevel: riskEval.effectiveRiskLevel,
          status: 'denied',
          code: 'APPROVAL_MISMATCH',
          summary: 'Approval record invalid, expired, or already used.',
          error: 'Approval validation failed.',
          durationMs,
        };
      }
    }

    if (!approved) {
      const approvalId = crypto.randomUUID();
      const now = new Date().toISOString();
      const reason =
        riskEval.reason ||
        `Tool "${spec.name}" (${riskEval.effectiveRiskLevel}) requires explicit user approval before execution.`;
      db.prepare(`
        INSERT INTO tool_approvals (
          id, user_id, conversation_id, run_id, agent_id, workspace_id, workspace_task_id, action_hash,
          tool_id, args_json, risk_level, reason, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
      `).run(
        approvalId,
        ctx.userId,
        ctx.conversationId || null,
        ctx.runId || null,
        ctx.agentId || null,
        ctx.workspaceId || null,
        ctx.workspaceTaskId || null,
        expectedActionHash,
        toolId,
        canonicalArgs,
        riskEval.effectiveRiskLevel,
        reason,
        now
      );
      const durationMs = Date.now() - startedAt;
      logToolExecution({
        ctx,
        toolId,
        riskLevel: riskEval.effectiveRiskLevel,
        status: 'pending_approval',
        summary: `Paused for user approval (${approvalId}).`,
        durationMs,
      });
      return {
        toolId,
        riskLevel: riskEval.effectiveRiskLevel,
        status: 'pending_approval',
        approvalId,
        code: 'APPROVAL_REQUIRED',
        summary: reason,
        durationMs,
      };
    }
  }

  // 7. Execute tool safely with timeout policy guard
  const timeoutMs = Math.max(1500, Math.min(60000, Number(policy?.timeout_ms || spec.timeoutMs || 15000)));
  const timeoutController = new AbortController();
  const onParentAbort = () => timeoutController.abort();
  ctx.signal?.addEventListener('abort', onParentAbort, { once: true });

  let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
  try {
    const execPromise = spec.execute({ ...ctx, signal: timeoutController.signal }, rawArgs);
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timeoutHandle = setTimeout(() => {
        timeoutController.abort();
        reject(new Error(`Tool "${spec.name}" timed out after ${timeoutMs}ms.`));
      }, timeoutMs);
    });

    const execResult = await Promise.race([execPromise, timeoutPromise]);
    const durationMs = Date.now() - startedAt;

    if (execResult.status === 'requires_credentials') {
      logToolExecution({
        ctx,
        toolId,
        riskLevel: spec.riskLevel,
        status: 'blocked',
        summary: execResult.summary,
        durationMs,
      });
      return {
        toolId,
        riskLevel: spec.riskLevel,
        status: 'requires_credentials',
        code: execResult.code || 'REQUIRES_CREDENTIALS',
        summary: execResult.summary,
        error: execResult.error,
        durationMs,
      };
    }

    if (execResult.status === 'failed') {
      logToolExecution({
        ctx,
        toolId,
        riskLevel: spec.riskLevel,
        status: 'error',
        summary: execResult.summary,
        durationMs,
      });
      return {
        toolId,
        riskLevel: spec.riskLevel,
        status: 'failed',
        code: execResult.code || 'TOOL_EXECUTION_FAILED',
        summary: execResult.summary,
        data: execResult.data,
        error: execResult.error,
        durationMs,
      };
    }

    const wrappedOutput =
      spec.untrustedOutput && execResult.rawExternalText
        ? wrapUntrustedToolOutput(spec.id, execResult.rawExternalText)
        : undefined;

    logToolExecution({
      ctx,
      toolId,
      riskLevel: spec.riskLevel,
      status: 'success',
      summary: execResult.summary,
      durationMs,
    });

    return {
      toolId,
      riskLevel: spec.riskLevel,
      status: 'executed',
      summary: execResult.summary,
      data: execResult.data,
      wrappedOutput,
      durationMs,
    };
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    const rawMsg = err instanceof Error ? err.message : 'Tool execution error.';
    const msg = redactSecretsInText(rawMsg);
    const isBlockedSecurity = /blocked|ssrf|private|loopback|https|not permitted|restricted/i.test(msg);
    const isTimeout = /timed out|timeout/i.test(msg);
    logToolExecution({
      ctx,
      toolId,
      riskLevel: spec.riskLevel,
      status: isBlockedSecurity ? 'blocked' : 'error',
      summary: msg,
      durationMs,
    });
    return {
      toolId,
      riskLevel: spec.riskLevel,
      status: isBlockedSecurity ? 'blocked' : 'failed',
      code: isBlockedSecurity ? 'SECURITY_BLOCKED' : isTimeout ? 'TOOL_TIMEOUT' : 'TOOL_ERROR',
      summary: msg,
      error: msg,
      durationMs,
    };
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
    ctx.signal?.removeEventListener('abort', onParentAbort);
  }
}

export function listUserToolApprovals(userId: string): Array<ToolApprovalRecord & { args: Record<string, unknown> }> {
  const rows = db
    .prepare(`SELECT * FROM tool_approvals WHERE user_id = ? ORDER BY created_at DESC LIMIT 40`)
    .all(userId) as ToolApprovalRecord[];
  return rows.map((r) => {
    let args: Record<string, unknown> = {};
    try {
      args = JSON.parse(r.args_json) as Record<string, unknown>;
    } catch {
      args = {};
    }
    return { ...r, args };
  });
}

export async function decideToolApproval(params: {
  userId: string;
  actorRole: 'admin' | 'user';
  approvalId: string;
  decision: 'approved' | 'denied';
  note?: string;
  executeOnApprove?: boolean;
  googleWorkspaceToken?: string;
}): Promise<{
  approval: ToolApprovalRecord;
  execution?: ToolExecutionOutcome;
}> {
  const row = db
    .prepare(`SELECT * FROM tool_approvals WHERE id = ? AND user_id = ?`)
    .get(params.approvalId, params.userId) as ToolApprovalRecord | undefined;

  if (!row) {
    throw new Error('Approval request not found.');
  }
  if (row.status !== 'pending') {
    throw new Error(`Approval request already finalized (${row.status}).`);
  }
  const ageMs = Date.now() - new Date(row.created_at).getTime();
  if (ageMs > 30 * 60 * 1000) {
    db.prepare(`UPDATE tool_approvals SET status = 'expired' WHERE id = ? AND status = 'pending'`).run(row.id);
    throw new Error('Approval request expired.');
  }

  const now = new Date().toISOString();
  const upd = db.prepare(`
    UPDATE tool_approvals
    SET status = ?, decision_note = ?, decided_by = ?, decided_at = ?
    WHERE id = ? AND user_id = ? AND status = 'pending'
  `).run(params.decision, params.note || null, params.userId, now, row.id, params.userId);
  if (upd.changes !== 1) {
    throw new Error('Approval request was already decided.');
  }

  let execution: ToolExecutionOutcome | undefined;
  if (params.decision === 'approved' && params.executeOnApprove !== false) {
    const parsedArgs = JSON.parse(row.args_json || '{}') as Record<string, unknown>;
    execution = await executeRegisteredTool(
      {
        userId: params.userId,
        userRole: params.actorRole,
        conversationId: row.conversation_id,
        runId: row.run_id,
        agentId: row.agent_id,
        workspaceId: row.workspace_id || null,
        workspaceTaskId: row.workspace_task_id || null,
        approvalId: row.id,
        googleWorkspaceToken: params.googleWorkspaceToken,
      },
      row.tool_id,
      parsedArgs
    );
    db.prepare(`UPDATE tool_approvals SET result_json = ? WHERE id = ?`).run(
      JSON.stringify({ status: execution.status, summary: execution.summary }),
      row.id
    );
  }

  const updated = db
    .prepare(`SELECT * FROM tool_approvals WHERE id = ? AND user_id = ?`)
    .get(row.id, params.userId) as ToolApprovalRecord;
  return { approval: updated, execution };
}

export function listToolExecutionLogs(params: { userId?: string; limit?: number }): Array<Record<string, unknown>> {
  const limit = Math.max(1, Math.min(100, Number(params.limit || 40)));
  if (params.userId) {
    return db
      .prepare(`SELECT * FROM tool_execution_logs WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`)
      .all(params.userId, limit) as Array<Record<string, unknown>>;
  }
  return db
    .prepare(
      `SELECT l.*, u.email AS user_email
       FROM tool_execution_logs l
       LEFT JOIN users u ON u.id = l.user_id
       ORDER BY l.created_at DESC LIMIT ?`
    )
    .all(limit) as Array<Record<string, unknown>>;
}
