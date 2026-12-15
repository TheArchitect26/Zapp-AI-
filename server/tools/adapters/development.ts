import { resolveUserIntegrationCredential } from '../../services/connections.ts';
import { safeFetchHttps } from '../security.ts';
import type { ToolDefinitionSpec, ToolExecutionContext } from '../types.ts';

function resolveGithubToken(ctx: ToolExecutionContext): string | null {
  const res = resolveUserIntegrationCredential(ctx.userId, 'github', ['GITHUB_TOKEN']);
  return res.credentials.accessToken || null;
}

function validateOwnerRepo(args: Record<string, unknown>): { ok: boolean; error?: string } {
  const owner = String(args.owner || '').trim();
  const repo = String(args.repo || '').trim();
  if (!/^[a-zA-Z0-9._-]+$/.test(owner) || !/^[a-zA-Z0-9._-]+$/.test(repo)) {
    return { ok: false, error: 'Valid GitHub owner and repo identifiers are required.' };
  }
  return { ok: true };
}

function githubHeaders(token: string) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'User-Agent': 'ZappAI-GitHubTool/2.0',
  };
}

export const DEVELOPMENT_TOOLS: ToolDefinitionSpec[] = [
  {
    id: 'github_repo',
    name: 'GitHub Repository Inspector',
    version: '2.0.0',
    provider: 'github',
    category: 'development',
    riskLevel: 'read_only',
    description: 'Inspect repository metadata, directory tree, README/file contents, or recent commits.',
    authRequirement: 'user_oauth',
    connectionProviderId: 'github',
    requiredPermissions: ['repo'],
    supportedAgentTypes: ['agent-developer', 'agent-architect', 'agent-researcher', 'agent-auditor'],
    defaultRequiresApproval: false,
    defaultRateLimitPerMin: 20,
    timeoutMs: 12000,
    untrustedOutput: true,
    inputSchema: {
      owner: 'string (required)',
      repo: 'string (required)',
      action: '"summary" | "commits" | "contents" | "issues"',
      path: 'optional file/directory path (for contents)',
    },
    validateArgs: validateOwnerRepo,
    execute: async (ctx, args) => {
      const token = resolveGithubToken(ctx);
      if (!token) {
        return {
          status: 'requires_credentials',
          code: 'GITHUB_TOKEN_MISSING',
          summary: 'Connect GitHub in Integrations or configure GITHUB_TOKEN on the server.',
          error: 'GitHub token missing.',
        };
      }
      const owner = encodeURIComponent(String(args.owner).trim());
      const repo = encodeURIComponent(String(args.repo).trim());
      const action = String(args.action || 'summary');
      let endpoint = `https://api.github.com/repos/${owner}/${repo}`;
      if (action === 'commits') endpoint += '/commits?per_page=10';
      else if (action === 'issues') endpoint += '/issues?state=open&per_page=12';
      else if (action === 'contents') {
        const cleanPath = String(args.path || '').replace(/^\/+/, '');
        endpoint += `/contents/${cleanPath.split('/').map(encodeURIComponent).join('/')}`;
      }
      const res = await safeFetchHttps(endpoint, { headers: githubHeaders(token) }, ctx.signal);
      const data = await res.json();
      return {
        status: res.ok ? 'executed' : 'failed',
        summary: res.ok ? `Fetched GitHub ${action} for ${args.owner}/${args.repo}.` : `GitHub HTTP ${res.status}.`,
        data,
        rawExternalText: JSON.stringify(data, null, 2),
        ...(res.ok ? {} : { error: `GitHub HTTP ${res.status}` }),
      };
    },
  },
  {
    id: 'github_issues',
    name: 'GitHub Issues Manager',
    version: '1.0.0',
    provider: 'github',
    category: 'development',
    riskLevel: 'data_mutation',
    description: 'List open repository issues or create a new GitHub issue (creation requires user approval).',
    authRequirement: 'user_oauth',
    connectionProviderId: 'github',
    requiredPermissions: ['repo'],
    supportedAgentTypes: ['agent-developer', 'agent-architect', 'agent-business'],
    defaultRequiresApproval: false,
    isApprovalRequiredForArgs: (args) => String(args.action || 'list') === 'create',
    defaultRateLimitPerMin: 15,
    timeoutMs: 12000,
    untrustedOutput: true,
    inputSchema: {
      owner: 'string',
      repo: 'string',
      action: '"list" | "create"',
      title: 'issue title (for create)',
      body: 'issue body (for create)',
    },
    validateArgs: (args) => {
      const v = validateOwnerRepo(args);
      if (!v.ok) return v;
      if (String(args.action || 'list') === 'create' && !String(args.title || '').trim()) {
        return { ok: false, error: 'title is required when creating a GitHub issue.' };
      }
      return { ok: true };
    },
    execute: async (ctx, args) => {
      const token = resolveGithubToken(ctx);
      if (!token) {
        return {
          status: 'requires_credentials',
          code: 'GITHUB_TOKEN_MISSING',
          summary: 'Connect GitHub in Integrations before managing issues.',
          error: 'GitHub token missing.',
        };
      }
      const owner = encodeURIComponent(String(args.owner).trim());
      const repo = encodeURIComponent(String(args.repo).trim());
      const action = String(args.action || 'list');
      if (action === 'list') {
        const res = await safeFetchHttps(
          `https://api.github.com/repos/${owner}/${repo}/issues?state=open&per_page=15`,
          { headers: githubHeaders(token) },
          ctx.signal
        );
        const data = await res.json();
        return {
          status: res.ok ? 'executed' : 'failed',
          summary: res.ok ? `Listed open issues on ${args.owner}/${args.repo}.` : `GitHub HTTP ${res.status}`,
          data,
          rawExternalText: JSON.stringify(data, null, 2),
        };
      }
      const res = await safeFetchHttps(
        `https://api.github.com/repos/${owner}/${repo}/issues`,
        {
          method: 'POST',
          headers: { ...githubHeaders(token), 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: String(args.title).slice(0, 200), body: String(args.body || '').slice(0, 4000) }),
        },
        ctx.signal
      );
      const data = (await res.json()) as { number?: number; html_url?: string };
      return {
        status: res.ok ? 'executed' : 'failed',
        summary: res.ok ? `Created GitHub issue #${data.number || '?'}.` : `GitHub HTTP ${res.status}`,
        data,
      };
    },
  },
  {
    id: 'github_prs',
    name: 'GitHub Pull Requests',
    version: '1.0.0',
    provider: 'github',
    category: 'development',
    riskLevel: 'read_only',
    description: 'List open pull requests or inspect changed files for a pull request.',
    authRequirement: 'user_oauth',
    connectionProviderId: 'github',
    supportedAgentTypes: ['agent-developer', 'agent-auditor', 'agent-architect'],
    defaultRequiresApproval: false,
    defaultRateLimitPerMin: 20,
    timeoutMs: 12000,
    untrustedOutput: true,
    inputSchema: {
      owner: 'string',
      repo: 'string',
      action: '"list" | "files"',
      pullNumber: 'number (for files)',
    },
    validateArgs: (args) => {
      const v = validateOwnerRepo(args);
      if (!v.ok) return v;
      if (String(args.action || 'list') === 'files' && !Number.isFinite(Number(args.pullNumber))) {
        return { ok: false, error: 'pullNumber is required for files.' };
      }
      return { ok: true };
    },
    execute: async (ctx, args) => {
      const token = resolveGithubToken(ctx);
      if (!token) {
        return { status: 'requires_credentials', summary: 'Connect GitHub in Integrations first.', error: 'GitHub token missing.' };
      }
      const owner = encodeURIComponent(String(args.owner).trim());
      const repo = encodeURIComponent(String(args.repo).trim());
      const url =
        String(args.action || 'list') === 'files'
          ? `https://api.github.com/repos/${owner}/${repo}/pulls/${Number(args.pullNumber)}/files?per_page=25`
          : `https://api.github.com/repos/${owner}/${repo}/pulls?state=open&per_page=12`;
      const res = await safeFetchHttps(url, { headers: githubHeaders(token) }, ctx.signal);
      const data = await res.json();
      return {
        status: res.ok ? 'executed' : 'failed',
        summary: res.ok ? `Fetched GitHub PR ${args.action || 'list'}.` : `GitHub HTTP ${res.status}`,
        data,
        rawExternalText: JSON.stringify(data, null, 2),
      };
    },
  },
  {
    id: 'github_code_review',
    name: 'GitHub Code & Security Reviewer',
    version: '1.0.0',
    provider: 'github',
    category: 'development',
    riskLevel: 'read_only',
    description: 'Fetch PR changed patches and scan for risky patterns (hardcoded keys, SQL concatenation, eval, unsafe HTML).',
    authRequirement: 'user_oauth',
    connectionProviderId: 'github',
    supportedAgentTypes: ['agent-developer', 'agent-auditor'],
    defaultRequiresApproval: false,
    defaultRateLimitPerMin: 12,
    timeoutMs: 14000,
    untrustedOutput: true,
    inputSchema: { owner: 'string', repo: 'string', pullNumber: 'number (required)' },
    validateArgs: (args) => {
      const v = validateOwnerRepo(args);
      if (!v.ok) return v;
      return Number.isFinite(Number(args.pullNumber)) ? { ok: true } : { ok: false, error: 'pullNumber is required.' };
    },
    execute: async (ctx, args) => {
      const token = resolveGithubToken(ctx);
      if (!token) {
        return { status: 'requires_credentials', summary: 'Connect GitHub in Integrations first.', error: 'GitHub token missing.' };
      }
      const owner = encodeURIComponent(String(args.owner).trim());
      const repo = encodeURIComponent(String(args.repo).trim());
      const res = await safeFetchHttps(
        `https://api.github.com/repos/${owner}/${repo}/pulls/${Number(args.pullNumber)}/files?per_page=20`,
        { headers: githubHeaders(token) },
        ctx.signal
      );
      const files = (await res.json()) as Array<{ filename?: string; patch?: string; additions?: number; deletions?: number }>;
      if (!res.ok || !Array.isArray(files)) {
        return { status: 'failed', summary: `GitHub HTTP ${res.status}.`, error: `GitHub HTTP ${res.status}` };
      }

      const findings: Array<{ file: string; warning: string }> = [];
      for (const f of files) {
        const patch = String(f.patch || '');
        const fname = String(f.filename || 'unknown');
        if (/(?:AIzaSy|sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}|BEGIN RSA PRIVATE KEY)/.test(patch)) {
          findings.push({ file: fname, warning: 'Potential secret/API key pattern detected in diff.' });
        }
        if (/dangerouslySetInnerHTML|\.innerHTML\s*=|\beval\s*\(/.test(patch)) {
          findings.push({ file: fname, warning: 'Potential XSS / unsafe dynamic code pattern in diff.' });
        }
        if (/SELECT\s+.*\$\{.*\}|INSERT\s+.*\$\{.*\}/i.test(patch)) {
          findings.push({ file: fname, warning: 'Potential interpolated SQL query string.' });
        }
      }

      return {
        status: 'executed',
        summary: `Reviewed ${files.length} changed file(s) in PR #${args.pullNumber}: ${findings.length} automated flag(s).`,
        data: {
          pullNumber: Number(args.pullNumber),
          filesReviewed: files.map((f) => ({ filename: f.filename, additions: f.additions, deletions: f.deletions })),
          findings,
        },
        rawExternalText: JSON.stringify(files.map((f) => ({ filename: f.filename, patch: (f.patch || '').slice(0, 1000) })), null, 2),
      };
    },
  },
  {
    id: 'github_ci_status',
    name: 'GitHub Actions CI/CD Monitor',
    version: '1.0.0',
    provider: 'github',
    category: 'development',
    riskLevel: 'read_only',
    description: 'Inspect latest GitHub Actions workflow runs, build status, and conclusion.',
    authRequirement: 'user_oauth',
    connectionProviderId: 'github',
    supportedAgentTypes: ['agent-developer', 'agent-auditor'],
    defaultRequiresApproval: false,
    defaultRateLimitPerMin: 20,
    timeoutMs: 12000,
    untrustedOutput: true,
    inputSchema: { owner: 'string', repo: 'string' },
    validateArgs: validateOwnerRepo,
    execute: async (ctx, args) => {
      const token = resolveGithubToken(ctx);
      if (!token) {
        return { status: 'requires_credentials', summary: 'Connect GitHub in Integrations first.', error: 'GitHub token missing.' };
      }
      const owner = encodeURIComponent(String(args.owner).trim());
      const repo = encodeURIComponent(String(args.repo).trim());
      const res = await safeFetchHttps(
        `https://api.github.com/repos/${owner}/${repo}/actions/runs?per_page=10`,
        { headers: githubHeaders(token) },
        ctx.signal
      );
      const data = (await res.json()) as { workflow_runs?: Array<{ name?: string; status?: string; conclusion?: string; head_branch?: string; created_at?: string; html_url?: string }> };
      const runs = Array.isArray(data.workflow_runs)
        ? data.workflow_runs.map((r) => ({
            name: r.name,
            branch: r.head_branch,
            status: r.status,
            conclusion: r.conclusion,
            createdAt: r.created_at,
            url: r.html_url,
          }))
        : [];
      return {
        status: res.ok ? 'executed' : 'failed',
        summary: res.ok ? `Fetched ${runs.length} recent CI workflow run(s).` : `GitHub Actions HTTP ${res.status}.`,
        data: { runs },
        rawExternalText: JSON.stringify(runs, null, 2),
      };
    },
  },
];
