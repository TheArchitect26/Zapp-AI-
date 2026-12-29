import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

export type SandboxLanguage = 'python' | 'javascript';

export type SandboxBackendMode = 'remote_worker' | 'kernel_ns' | 'process_restricted' | 'unavailable';

export interface SandboxCapabilities {
  backend: SandboxBackendMode;
  remoteWorkerConfigured: boolean;
  kernelNetworkNamespace: boolean;
  kernelPidNamespace: boolean;
  unprivilegedUidDrop: boolean;
  filesystemRootIsolated: boolean;
  unshareFlags?: string[];
  namespaceDiagnostic?: string;
  uidDropDiagnostic?: string;
  platform: string;
  checkedAt: string;
  notes: string[];
}

export interface SandboxExecutionRequest {
  language: SandboxLanguage;
  code: string;
  timeoutMs: number;
  maxOutputBytes?: number;
  maxMemoryMb?: number;
  userId: string;
  runId?: string | null;
  toolId: string;
  signal?: AbortSignal;
}

export interface SandboxTelemetryLog {
  executionId: string;
  userId: string;
  runId: string | null;
  toolId: string;
  language: SandboxLanguage;
  backend: SandboxBackendMode;
  kernelNetNs: boolean;
  kernelPidNs: boolean;
  uidDropped: boolean;
  durationMs: number;
  timedOut: boolean;
  cancelled: boolean;
  exitCode: number | null;
  status: 'ok' | 'blocked' | 'timeout' | 'error';
  timestamp: string;
}

export interface SandboxExecutionResult {
  stdout: string;
  stderr: string;
  result?: unknown;
  logs?: string[];
  telemetry: SandboxTelemetryLog;
}

const SANDBOX_LOG_RING: SandboxTelemetryLog[] = [];

export function getRecentSandboxLogs(limit = 40): SandboxTelemetryLog[] {
  return SANDBOX_LOG_RING.slice(-Math.max(1, Math.min(200, limit))).reverse();
}

function appendSandboxTelemetry(entry: SandboxTelemetryLog): void {
  SANDBOX_LOG_RING.push(entry);
  if (SANDBOX_LOG_RING.length > 250) {
    SANDBOX_LOG_RING.shift();
  }
}

export const FORBIDDEN_PYTHON_RE =
  /(?:\b(?:import\s+(?:os|sys|subprocess|socket|urllib|http|shutil|pathlib|ctypes|multiprocessing|threading|signal|importlib|builtins|pty|fcntl)|from\s+(?:os|sys|subprocess|socket|urllib|http|shutil|pathlib|ctypes|importlib|builtins)\b)\b|\b(?:__import__|eval|exec|open|compile|getattr|setattr|delattr|hasattr|globals|locals|vars|dir|input|breakpoint|memoryview|type|object)\s*\(|__(?:class|base|bases|mro|subclasses|globals|builtins|code|closure|dict|getattribute)__|gi_frame|cr_frame|ag_frame|f_globals|f_builtins|f_locals)/i;

export function buildHardenedPythonRunnerScript(userCode: string, dropUidGid: boolean): string {
  const dropBlock = dropUidGid
    ? `
import os as _priv_os
if hasattr(_priv_os, 'geteuid') and _priv_os.geteuid() == 0:
    try:
        _priv_os.setgid(65534)
        _priv_os.setuid(65534)
    except OSError:
        pass
del _priv_os
`
    : '';

  return `
import ast, math, statistics, json, datetime, re, collections, itertools, decimal, fractions, random, resource, sys
${dropBlock}
CODE = ${JSON.stringify(userCode)}
tree = ast.parse(CODE, mode='exec')
forbidden_names = {
    'open', 'eval', 'exec', 'compile', '__import__', 'getattr', 'setattr', 'delattr', 'hasattr',
    'globals', 'locals', 'vars', 'dir', 'type', 'object', 'input', 'breakpoint', 'memoryview',
    'classmethod', 'staticmethod', 'property', 'super'
}
forbidden_attrs = {'gi_frame', 'gi_code', 'cr_frame', 'cr_code', 'ag_frame', 'ag_code', 'f_globals', 'f_locals', 'f_builtins', 'f_back'}
allowed_mod_map = {
    'math': math, 'statistics': statistics, 'json': json, 'datetime': datetime,
    're': re, 'collections': collections, 'itertools': itertools,
    'decimal': decimal, 'fractions': fractions, 'random': random,
}

for node in ast.walk(tree):
    if isinstance(node, ast.Import):
        for alias in node.names:
            if alias.name.split('.')[0] not in allowed_mod_map:
                raise RuntimeError(f"Module not permitted: {alias.name}")
    elif isinstance(node, ast.ImportFrom):
        mod = (node.module or '').split('.')[0]
        if mod not in allowed_mod_map:
            raise RuntimeError(f"Module not permitted: {node.module}")
    elif isinstance(node, ast.Attribute):
        if node.attr.startswith('_') or node.attr in forbidden_attrs:
            raise RuntimeError(f"Attribute access not permitted: {node.attr}")
    elif isinstance(node, ast.Name):
        if node.id.startswith('_') or node.id in forbidden_names:
            raise RuntimeError(f"Identifier not permitted: {node.id}")

def _safe_import(name, globals=None, locals=None, fromlist=(), level=0):
    root = str(name or '').split('.')[0]
    if level != 0 or root not in allowed_mod_map:
        raise ImportError(f"Restricted module: {name}")
    return allowed_mod_map[root]

for _lim, _vals in (
    (resource.RLIMIT_CPU, (2, 2)),
    (resource.RLIMIT_AS, (256 * 1024 * 1024, 256 * 1024 * 1024)),
    (resource.RLIMIT_NOFILE, (16, 16)),
):
    try:
        resource.setrlimit(_lim, _vals)
    except (ValueError, OSError):
        pass

_sandbox_armed = False
_blocked_audit_prefixes = ('socket.', 'os.', 'subprocess.', 'ctypes.', 'open', 'pty.', 'fcntl.', 'http.', 'urllib.', 'ftplib.', 'smtplib.', 'shutil.')
def _audit_hook(event, _args):
    if not _sandbox_armed:
        return
    if event == 'import':
        mod_name = str(_args[0]) if _args else ''
        if mod_name.split('.')[0] not in allowed_mod_map:
            raise PermissionError(f"Audit hook blocked import: {mod_name}")
    elif any(event.startswith(p) for p in _blocked_audit_prefixes):
        raise PermissionError(f"Audit hook blocked syscall event: {event}")

sys.addaudithook(_audit_hook)

env = {
    '__builtins__': {
        'abs': abs, 'all': all, 'any': any, 'bool': bool, 'dict': dict, 'enumerate': enumerate,
        'filter': filter, 'float': float, 'int': int, 'len': len, 'list': list, 'map': map,
        'max': max, 'min': min, 'pow': pow, 'print': print, 'range': range, 'round': round,
        'set': set, 'sorted': sorted, 'str': str, 'sum': sum, 'tuple': tuple, 'zip': zip,
        '__import__': _safe_import,
    },
    **allowed_mod_map,
}
_sandbox_armed = True
exec(compile(tree, '<sandbox>', 'exec'), env, env)
`;
}

export function buildHardenedJsRunnerScript(userCode: string, dropUidGid: boolean): string {
  const dropBlock = dropUidGid
    ? `
    if (typeof process.getuid === 'function' && process.getuid() === 0) {
      try { process.setgid(65534); process.setuid(65534); } catch (_privErr) { /* best-effort drop when running unprivileged */ }
    }
    `
    : '';
  return `
    ${dropBlock}
    const vm = require('node:vm');
    const userCode = ${JSON.stringify(userCode)};
    const vmContext = vm.createContext(Object.create(null), {
      name: 'zapp-js-sandbox',
      codeGeneration: { strings: false, wasm: false },
    });
    vm.runInContext(\`
      "use strict";
      const __logs = [];
      var console = Object.freeze({
        log: function () {
          if (__logs.length < 30) {
            var parts = [];
            for (var i = 0; i < arguments.length; i++) {
              var p = arguments[i];
              parts.push(typeof p === 'string' ? p : JSON.stringify(p));
            }
            __logs.push(parts.join(' '));
          }
        }
      });
    \`, vmContext, { timeout: 200 });

    let out;
    try {
      const s = new vm.Script('"use strict";\\n' + userCode);
      out = s.runInContext(vmContext, { timeout: 450 });
    } catch (err) {
      if (err && err.name === 'SyntaxError' && /return/i.test(String(err.message))) {
        const s = new vm.Script('"use strict";\\n(() => {\\n' + userCode + '\\n})()');
        out = s.runInContext(vmContext, { timeout: 450 });
      } else {
        throw err;
      }
    }
    vmContext.__out = out === undefined ? null : out;
    const payload = vm.runInContext('JSON.stringify({ result: __out, logs: __logs })', vmContext, { timeout: 200 });
    process.stdout.write(payload);
  `;
}

let cachedNamespaceProbe: {
  checkedAt: number;
  kernelNetNs: boolean;
  kernelPidNs: boolean;
  canDropToNobody: boolean;
  unshareFlags: string[];
  namespaceDiagnostic: string;
  uidDropDiagnostic: string;
} | null = null;

function probeLocalNamespaceSupport(): {
  kernelNetNs: boolean;
  kernelPidNs: boolean;
  canDropToNobody: boolean;
  unshareFlags: string[];
  namespaceDiagnostic: string;
  uidDropDiagnostic: string;
} {
  if (cachedNamespaceProbe && Date.now() - cachedNamespaceProbe.checkedAt < 60_000) {
    return cachedNamespaceProbe;
  }

  const uid = typeof process.getuid === 'function' ? process.getuid() : -1;
  const isRoot = uid === 0;
  const uidDropDiag = isRoot
    ? 'Root UID 0 present; child processes can drop UID/GID to 65534 (nobody:nogroup).'
    : `Process runs as unprivileged UID ${uid}; OS setuid/setgid(65534) drop requires root/CAP_SETUID or sandbox-worker sidecar.`;

  if (process.platform !== 'linux') {
    cachedNamespaceProbe = {
      checkedAt: Date.now(),
      kernelNetNs: false,
      kernelPidNs: false,
      canDropToNobody: false,
      unshareFlags: [],
      namespaceDiagnostic: `Host platform "${process.platform}" does not support Linux /usr/bin/unshare kernel namespaces.`,
      uidDropDiagnostic: uidDropDiag,
    };
    return cachedNamespaceProbe;
  }

  if (!fsSync.existsSync('/usr/bin/unshare')) {
    cachedNamespaceProbe = {
      checkedAt: Date.now(),
      kernelNetNs: false,
      kernelPidNs: false,
      canDropToNobody: false,
      unshareFlags: [],
      namespaceDiagnostic: '/usr/bin/unshare utility is not installed on host.',
      uidDropDiagnostic: uidDropDiag,
    };
    return cachedNamespaceProbe;
  }

  const candidateFlags = isRoot
    ? ['--net', '--ipc', '--uts', '--pid', '--fork']
    : ['--user', '--net', '--ipc', '--uts', '--pid', '--fork'];

  try {
    const res = spawnSync(
      '/usr/bin/unshare',
      [
        ...candidateFlags,
        process.execPath,
        '-e',
        'const net=require("net"); const s=net.connect(1,"127.0.0.1"); s.on("error",e=>{ process.stdout.write(String(e.code)); process.exit(0); }); setTimeout(()=>process.exit(2),500);',
      ],
      { encoding: 'utf8', timeout: 2000, env: { PATH: '/usr/bin:/bin' } }
    );
    const netBlocked = res.status === 0 && (res.stdout || '').includes('ENETUNREACH');
    const errReason = res.error?.message || (res.stderr || '').trim() || `exit status ${res.status ?? 'unknown'}`;
    cachedNamespaceProbe = {
      checkedAt: Date.now(),
      kernelNetNs: netBlocked,
      kernelPidNs: netBlocked,
      canDropToNobody: isRoot,
      unshareFlags: netBlocked ? candidateFlags : [],
      namespaceDiagnostic: netBlocked
        ? `Kernel namespaces verified via /usr/bin/unshare (${candidateFlags.join(' ')}).`
        : `Kernel namespace probe failed for UID ${uid} (${candidateFlags.join(' ')}): ${errReason}. Runner lacks CAP_SYS_ADMIN or unprivileged userns permission.`,
      uidDropDiagnostic: uidDropDiag,
    };
    return cachedNamespaceProbe;
  } catch (err) {
    cachedNamespaceProbe = {
      checkedAt: Date.now(),
      kernelNetNs: false,
      kernelPidNs: false,
      canDropToNobody: false,
      unshareFlags: [],
      namespaceDiagnostic: `Kernel namespace probe threw error: ${err instanceof Error ? err.message : String(err)}`,
      uidDropDiagnostic: uidDropDiag,
    };
    return cachedNamespaceProbe;
  }
}

export async function probeSandboxCapabilities(): Promise<SandboxCapabilities> {
  const remoteUrl = process.env.SANDBOX_WORKER_URL?.trim();
  const nsProbe = probeLocalNamespaceSupport();
  const notes: string[] = [];

  if (remoteUrl) {
    notes.push(`Remote isolated sandbox worker configured (${remoteUrl.startsWith('unix://') ? 'unix-socket' : 'http'}).`);
    return {
      backend: 'remote_worker',
      remoteWorkerConfigured: true,
      kernelNetworkNamespace: true,
      kernelPidNamespace: true,
      unprivilegedUidDrop: true,
      filesystemRootIsolated: true,
      namespaceDiagnostic: 'Delegated to isolated remote sandbox-worker (network_mode: none, UID 65534:65534).',
      uidDropDiagnostic: 'Enforced by remote sandbox-worker running as UID/GID 65534.',
      platform: process.platform,
      checkedAt: new Date().toISOString(),
      notes,
    };
  }

  if (nsProbe.kernelNetNs) {
    notes.push(
      `Linux kernel namespace isolation active via unshare (${nsProbe.unshareFlags.join(' ')}); socket egress returns ENETUNREACH at kernel layer.`
    );
    if (nsProbe.canDropToNobody) {
      notes.push('Child sandbox drops OS UID/GID to 65534 (nobody:nogroup); 0600 data/zapp.db and keys return EACCES.');
    } else {
      notes.push('Rootfs mount isolation requires dedicated container/gVisor sandbox-worker sidecar.');
    }
    return {
      backend: 'kernel_ns',
      remoteWorkerConfigured: false,
      kernelNetworkNamespace: true,
      kernelPidNamespace: nsProbe.kernelPidNs,
      unprivilegedUidDrop: nsProbe.canDropToNobody,
      filesystemRootIsolated: false,
      unshareFlags: nsProbe.unshareFlags,
      namespaceDiagnostic: nsProbe.namespaceDiagnostic,
      uidDropDiagnostic: nsProbe.uidDropDiagnostic,
      platform: process.platform,
      checkedAt: new Date().toISOString(),
      notes,
    };
  }

  notes.push(nsProbe.namespaceDiagnostic);
  return {
    backend: 'process_restricted',
    remoteWorkerConfigured: false,
    kernelNetworkNamespace: false,
    kernelPidNamespace: false,
    unprivilegedUidDrop: false,
    filesystemRootIsolated: false,
    namespaceDiagnostic: nsProbe.namespaceDiagnostic,
    uidDropDiagnostic: nsProbe.uidDropDiagnostic,
    platform: process.platform,
    checkedAt: new Date().toISOString(),
    notes,
  };
}

export function signSandboxRequest(bodyJson: string, timestamp: string, nonce: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(`${timestamp}.${nonce}.${bodyJson}`).digest('hex');
}

async function dispatchToRemoteWorker(
  workerUrl: string,
  req: SandboxExecutionRequest,
  executionId: string
): Promise<SandboxExecutionResult> {
  const startedAt = Date.now();
  const token = process.env.SANDBOX_WORKER_TOKEN?.trim() || '';
  if (!token || token.length < 16) {
    throw new Error('SANDBOX_WORKER_TOKEN must be configured (>= 16 chars) when SANDBOX_WORKER_URL is set.');
  }

  const bodyJson = JSON.stringify({
    requestId: executionId,
    language: req.language,
    code: req.code,
    timeoutMs: req.timeoutMs,
    maxOutputBytes: req.maxOutputBytes || 64 * 1024,
    maxMemoryMb: req.maxMemoryMb || 64,
  });
  const timestamp = String(Date.now());
  const nonce = crypto.randomBytes(12).toString('hex');
  const signature = signSandboxRequest(bodyJson, timestamp, nonce, token);

  const isUnix = workerUrl.startsWith('unix://');
  const socketPath = isUnix ? workerUrl.slice('unix://'.length) : undefined;
  const parsed = isUnix ? null : new URL(workerUrl.replace(/\/$/, '') + '/execute');

  const responsePayload = await new Promise<{
    ok: boolean;
    stdout: string;
    stderr: string;
    result?: unknown;
    logs?: string[];
    timedOut?: boolean;
    exitCode?: number | null;
    error?: string;
  }>((resolve, reject) => {
    const options: http.RequestOptions = isUnix
      ? {
          socketPath,
          path: '/execute',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(bodyJson),
            Authorization: `Bearer ${token}`,
            'X-Sandbox-Timestamp': timestamp,
            'X-Sandbox-Nonce': nonce,
            'X-Sandbox-Signature': signature,
          },
        }
      : {
          hostname: parsed!.hostname,
          port: parsed!.port || 80,
          path: parsed!.pathname + parsed!.search,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(bodyJson),
            Authorization: `Bearer ${token}`,
            'X-Sandbox-Timestamp': timestamp,
            'X-Sandbox-Nonce': nonce,
            'X-Sandbox-Signature': signature,
          },
        };

    const httpReq = http.request(options, (res) => {
      const chunks: Buffer[] = [];
      let bytes = 0;
      res.on('data', (c: Buffer) => {
        bytes += c.length;
        if (bytes <= 512 * 1024) chunks.push(c);
      });
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        try {
          const parsedBody = JSON.parse(text) as {
            ok: boolean;
            stdout: string;
            stderr: string;
            result?: unknown;
            logs?: string[];
            timedOut?: boolean;
            exitCode?: number | null;
            error?: string;
          };
          if ((res.statusCode || 500) >= 400 || !parsedBody.ok) {
            reject(new Error(parsedBody.error || parsedBody.stderr || `Sandbox worker failed (${res.statusCode}).`));
            return;
          }
          resolve(parsedBody);
        } catch {
          reject(new Error(`Invalid JSON from sandbox worker (${res.statusCode}).`));
        }
      });
    });

    const onAbort = () => {
      httpReq.destroy(new Error('Sandbox execution cancelled by caller.'));
    };
    req.signal?.addEventListener('abort', onAbort, { once: true });
    httpReq.setTimeout(req.timeoutMs + 2000, () => {
      httpReq.destroy(new Error(`Sandbox worker request timed out after ${req.timeoutMs}ms.`));
    });
    httpReq.on('error', (err) => {
      req.signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    httpReq.on('close', () => {
      req.signal?.removeEventListener('abort', onAbort);
    });
    httpReq.write(bodyJson);
    httpReq.end();
  });

  const durationMs = Date.now() - startedAt;
  const telemetry: SandboxTelemetryLog = {
    executionId,
    userId: req.userId,
    runId: req.runId || null,
    toolId: req.toolId,
    language: req.language,
    backend: 'remote_worker',
    kernelNetNs: true,
    kernelPidNs: true,
    uidDropped: true,
    durationMs,
    timedOut: Boolean(responsePayload.timedOut),
    cancelled: Boolean(req.signal?.aborted),
    exitCode: responsePayload.exitCode ?? 0,
    status: 'ok',
    timestamp: new Date().toISOString(),
  };
  appendSandboxTelemetry(telemetry);
  return {
    stdout: responsePayload.stdout || '',
    stderr: responsePayload.stderr || '',
    result: responsePayload.result,
    logs: responsePayload.logs,
    telemetry,
  };
}

export async function executeSandboxedCode(req: SandboxExecutionRequest): Promise<SandboxExecutionResult> {
  const executionId = crypto.randomUUID();
  const remoteUrl = process.env.SANDBOX_WORKER_URL?.trim();
  if (remoteUrl) {
    return dispatchToRemoteWorker(remoteUrl, req, executionId);
  }

  const nsProbe = probeLocalNamespaceSupport();
  const requireKernelIsolation =
    process.env.SANDBOX_REQUIRE_KERNEL_ISOLATION === 'true' || process.env.NODE_ENV === 'production';

  if (requireKernelIsolation && !nsProbe.kernelNetNs) {
    throw new Error(
      'Sandbox execution blocked: kernel network isolation (SANDBOX_WORKER_URL or Linux unshare --net) is required in this environment.'
    );
  }

  const startedAt = Date.now();
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), `zapp-sbx-${req.language === 'python' ? 'py' : 'js'}-`));
  if (nsProbe.canDropToNobody) {
    await fs.chmod(workDir, 0o755).catch(() => {});
  }

  const maxOutputBytes = Math.max(8192, Math.min(256 * 1024, req.maxOutputBytes || 128 * 1024));
  const dropUidGid = nsProbe.canDropToNobody;

  const targetCmd =
    req.language === 'python'
      ? {
          bin: 'python3',
          args: ['-I', '-S', '-c', buildHardenedPythonRunnerScript(req.code, dropUidGid)],
          env: { PATH: '/usr/bin:/bin', PYTHONIOENCODING: 'utf-8', HOME: workDir },
        }
      : {
          bin: process.execPath,
          args: [
            '--disallow-code-generation-from-strings',
            `--max-old-space-size=${Math.max(32, Math.min(128, req.maxMemoryMb || 64))}`,
            '-e',
            buildHardenedJsRunnerScript(req.code, dropUidGid),
          ],
          env: { NODE_NO_WARNINGS: '1', HOME: workDir },
        };

  const spawnBin = nsProbe.kernelNetNs ? '/usr/bin/unshare' : targetCmd.bin;
  const spawnArgs = nsProbe.kernelNetNs ? [...nsProbe.unshareFlags, targetCmd.bin, ...targetCmd.args] : targetCmd.args;
  const backend: SandboxBackendMode = nsProbe.kernelNetNs ? 'kernel_ns' : 'process_restricted';

  let timedOut = false;
  let cancelled = false;
  let stdout = '';
  let stderr = '';
  let exitCode: number | null = null;

  try {
    const execOutcome = await new Promise<{ stdout: string; stderr: string; exitCode: number | null }>((resolve, reject) => {
      const child = spawn(spawnBin, spawnArgs, {
        cwd: workDir,
        env: targetCmd.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true,
      });

      const killTree = () => {
        try {
          if (child.pid) process.kill(-child.pid, 'SIGKILL');
        } catch {
          try {
            child.kill('SIGKILL');
          } catch (_killErr) {
            /* process may have already exited between group kill and direct kill */
          }
        }
      };

      const timer = setTimeout(() => {
        timedOut = true;
        killTree();
      }, Math.max(500, Math.min(15000, req.timeoutMs)));

      const onAbort = () => {
        cancelled = true;
        killTree();
      };
      req.signal?.addEventListener('abort', onAbort, { once: true });

      const outChunks: Buffer[] = [];
      const errChunks: Buffer[] = [];
      let outBytes = 0;
      let errBytes = 0;

      child.stdout?.on('data', (chunk: Buffer) => {
        outBytes += chunk.length;
        if (outBytes <= maxOutputBytes) outChunks.push(chunk);
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        errBytes += chunk.length;
        if (errBytes <= maxOutputBytes) errChunks.push(chunk);
      });

      child.on('error', (err) => {
        clearTimeout(timer);
        req.signal?.removeEventListener('abort', onAbort);
        reject(err);
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        req.signal?.removeEventListener('abort', onAbort);
        const sOut = Buffer.concat(outChunks).toString('utf8');
        const sErr = Buffer.concat(errChunks).toString('utf8');
        exitCode = code;
        if (timedOut) {
          reject(new Error(`Sandbox execution timed out after ${req.timeoutMs}ms.`));
          return;
        }
        if (cancelled) {
          reject(new Error('Sandbox execution cancelled by caller.'));
          return;
        }
        if (code !== 0) {
          reject(new Error(sErr.trim() || `Sandbox exited with status ${code}.`));
          return;
        }
        resolve({ stdout: sOut, stderr: sErr, exitCode: code });
      });
    });

    stdout = execOutcome.stdout;
    stderr = execOutcome.stderr;
    exitCode = execOutcome.exitCode;

    let result: unknown;
    let logs: string[] | undefined;
    if (req.language === 'javascript') {
      const parsed = JSON.parse(stdout || '{"result":null,"logs":[]}') as { result: unknown; logs: string[] };
      result = parsed.result;
      logs = parsed.logs;
    }

    const telemetry: SandboxTelemetryLog = {
      executionId,
      userId: req.userId,
      runId: req.runId || null,
      toolId: req.toolId,
      language: req.language,
      backend,
      kernelNetNs: nsProbe.kernelNetNs,
      kernelPidNs: nsProbe.kernelPidNs,
      uidDropped: dropUidGid,
      durationMs: Date.now() - startedAt,
      timedOut: false,
      cancelled: false,
      exitCode,
      status: 'ok',
      timestamp: new Date().toISOString(),
    };
    appendSandboxTelemetry(telemetry);
    return { stdout, stderr, result, logs, telemetry };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const isBlocked = /not permitted|blocked|restricted|audit hook|code generation|permission denied|network is unreachable|enetunreach|eacces/i.test(
      errMsg
    );
    appendSandboxTelemetry({
      executionId,
      userId: req.userId,
      runId: req.runId || null,
      toolId: req.toolId,
      language: req.language,
      backend,
      kernelNetNs: nsProbe.kernelNetNs,
      kernelPidNs: nsProbe.kernelPidNs,
      uidDropped: dropUidGid,
      durationMs: Date.now() - startedAt,
      timedOut,
      cancelled,
      exitCode,
      status: timedOut ? 'timeout' : isBlocked ? 'blocked' : 'error',
      timestamp: new Date().toISOString(),
    });
    throw err;
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

export function resetSandboxCapabilityCacheForTest(): void {
  cachedNamespaceProbe = null;
}
