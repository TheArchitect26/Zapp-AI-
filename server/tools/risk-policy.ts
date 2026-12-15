import type { ToolDefinitionSpec, ToolExecutionContext, ToolPolicyRecord, ToolRiskLevel } from './types.ts';

export type SensitiveActionCategory =
  | 'read_only'
  | 'low_risk_reversible'
  | 'data_mutation'
  | 'external_comms'
  | 'financial_sensitive'
  | 'destructive'
  | 'infrastructure_sensitive';

export interface RiskClassRule {
  category: SensitiveActionCategory;
  label: string;
  description: string;
  requiresHumanApproval: boolean;
  canDowngradeApprovalPolicy: boolean;
  agentsAllowedWithoutPreApproval: boolean;
}

export const RISK_CLASSIFICATION_MATRIX: Record<SensitiveActionCategory, RiskClassRule> = {
  read_only: {
    category: 'read_only',
    label: 'Read-Only Retrieval & Analysis',
    description: 'Non-mutating reads over user-scoped data, search queries, and SSRF-validated public HTTPS pages.',
    requiresHumanApproval: false,
    canDowngradeApprovalPolicy: true,
    agentsAllowedWithoutPreApproval: true,
  },
  low_risk_reversible: {
    category: 'low_risk_reversible',
    label: 'Low-Risk Reversible Compute',
    description: 'Isolated sandbox calculations, chart specs, CSV parsing, and reversible local drafting.',
    requiresHumanApproval: false,
    canDowngradeApprovalPolicy: true,
    agentsAllowedWithoutPreApproval: true,
  },
  data_mutation: {
    category: 'data_mutation',
    label: 'Workspace & External Record Mutation',
    description: 'Creates or modifies project tasks, memory records, issues, cards, calendar events, or CRM drafts.',
    requiresHumanApproval: false,
    canDowngradeApprovalPolicy: true,
    agentsAllowedWithoutPreApproval: true,
  },
  external_comms: {
    category: 'external_comms',
    label: 'External Communications & Dispatches',
    description: 'Sends emails, chat messages, webhooks, web forms, or mutating remote MCP calls outside Zapp AI.',
    requiresHumanApproval: true,
    canDowngradeApprovalPolicy: false,
    agentsAllowedWithoutPreApproval: false,
  },
  financial_sensitive: {
    category: 'financial_sensitive',
    label: 'Financial, Billing & Accounting Operations',
    description: 'Invoice extraction, billing updates, financial ledger mutations, or payment gateway actions.',
    requiresHumanApproval: true,
    canDowngradeApprovalPolicy: false,
    agentsAllowedWithoutPreApproval: false,
  },
  destructive: {
    category: 'destructive',
    label: 'Destructive or Irreversible Deletion',
    description: 'Deletes external records, terminates workflows, purges resources, or performs non-reversible mutations.',
    requiresHumanApproval: true,
    canDowngradeApprovalPolicy: false,
    agentsAllowedWithoutPreApproval: false,
  },
  infrastructure_sensitive: {
    category: 'infrastructure_sensitive',
    label: 'Infrastructure, Security Policy & Governance',
    description: 'Modifies tool policies, agent ACLs, MCP trust state, system settings, kill switches, or database backups.',
    requiresHumanApproval: true,
    canDowngradeApprovalPolicy: false,
    agentsAllowedWithoutPreApproval: false,
  },
};

export const MANDATORY_APPROVAL_RISK_LEVELS = new Set<ToolRiskLevel>([
  'external_comms',
  'financial_sensitive',
  'destructive',
]);

export const INFRASTRUCTURE_SENSITIVE_KEYWORDS =
  /\b(tool_polic|agent_definition|mcp_server|system_setting|kill_switch|backup|restore|chmod|sudo|ssh|iptables|firewall)\b/i;

export function isMandatoryApprovalRisk(riskLevel: ToolRiskLevel): boolean {
  return MANDATORY_APPROVAL_RISK_LEVELS.has(riskLevel);
}

export function classifyEffectiveToolRisk(
  spec: ToolDefinitionSpec,
  rawArgs: Record<string, unknown> = {}
): {
  category: SensitiveActionCategory;
  effectiveRiskLevel: ToolRiskLevel;
  mandatoryApproval: boolean;
  reason?: string;
} {
  let effectiveRisk: ToolRiskLevel = spec.riskLevel;
  let reason: string | undefined;

  // Dynamic escalation based on dangerous argument intent
  const action = String(rawArgs.action || rawArgs.operation || rawArgs.method || '').toLowerCase();
  if (
    effectiveRisk !== 'destructive' &&
    /\b(delete|drop|purge|wipe|truncate|destroy|terminate|revoke_all)\b/i.test(action) &&
    spec.id !== 'memory_manager'
  ) {
    effectiveRisk = 'destructive';
    reason = `Dynamic escalation: destructive action "${action}" requires explicit human approval.`;
  }

  // Mass outbound comms (e.g., > 3 recipients in one request) escalate to external_comms mandatory gate
  const recipients = rawArgs.to || rawArgs.recipients || rawArgs.cc;
  if (Array.isArray(recipients) && recipients.length > 3) {
    effectiveRisk = 'external_comms';
    reason = 'Dynamic escalation: multi-recipient external dispatch requires explicit human approval.';
  }

  // Check if tool or arguments touch infrastructure-sensitive targets
  const argsPreview = JSON.stringify(rawArgs || {}).slice(0, 1000);
  if (INFRASTRUCTURE_SENSITIVE_KEYWORDS.test(spec.id) || INFRASTRUCTURE_SENSITIVE_KEYWORDS.test(argsPreview)) {
    return {
      category: 'infrastructure_sensitive',
      effectiveRiskLevel: 'destructive',
      mandatoryApproval: true,
      reason: reason || 'Infrastructure-sensitive operation cannot execute without privileged human control.',
    };
  }

  const mandatoryApproval =
    isMandatoryApprovalRisk(effectiveRisk) || Boolean(spec.isApprovalRequiredForArgs?.(rawArgs));

  const category: SensitiveActionCategory =
    effectiveRisk in RISK_CLASSIFICATION_MATRIX ? (effectiveRisk as SensitiveActionCategory) : 'external_comms';

  return {
    category,
    effectiveRiskLevel: effectiveRisk,
    mandatoryApproval,
    reason,
  };
}

/**
 * Anti-Self-Escalation Policy Guard:
 * 1. Autonomous agents may NEVER modify tool approval requirements or lower tool risk policies.
 * 2. Even administrators cannot disable mandatory human approval for external_comms,
 *    financial_sensitive, or destructive tools.
 */
export function assertPolicyChangeAllowed(params: {
  toolId: string;
  specRiskLevel: ToolRiskLevel;
  nextRequiresApproval?: boolean;
  actorAgentId?: string | null;
}): void {
  if (params.actorAgentId) {
    throw new Error(
      `Anti-escalation policy blocked agent "${params.actorAgentId}" from modifying security policy for "${params.toolId}".`
    );
  }
  if (params.nextRequiresApproval === false && isMandatoryApprovalRisk(params.specRiskLevel)) {
    throw new Error(
      `Anti-escalation policy prohibited: tool "${params.toolId}" (${params.specRiskLevel}) requires mandatory human approval and cannot be downgraded.`
    );
  }
}

export function evaluateToolApprovalRequirement(params: {
  spec: ToolDefinitionSpec;
  policy?: ToolPolicyRecord;
  rawArgs: Record<string, unknown>;
  ctx: ToolExecutionContext;
  codeExecApprovalOnly?: boolean;
}): {
  requiresApproval: boolean;
  mandatoryApproval: boolean;
  category: SensitiveActionCategory;
  effectiveRiskLevel: ToolRiskLevel;
  reason?: string;
} {
  const classified = classifyEffectiveToolRisk(params.spec, params.rawArgs);
  const policyRequires = params.policy
    ? Boolean(params.policy.requires_approval)
    : params.spec.defaultRequiresApproval;

  let codeExecForced = false;
  let codeReason: string | undefined;
  if (
    params.codeExecApprovalOnly &&
    (params.spec.id === 'python_eval' || params.spec.id === 'js_sandbox')
  ) {
    codeExecForced = true;
    codeReason = 'Beta policy requires explicit human approval before executing code in sandbox.';
  }

  const requiresApproval = classified.mandatoryApproval || policyRequires || codeExecForced;

  return {
    requiresApproval,
    mandatoryApproval: classified.mandatoryApproval,
    category: classified.category,
    effectiveRiskLevel: classified.effectiveRiskLevel,
    reason: classified.reason || codeReason,
  };
}
