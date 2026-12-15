import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

/**
 * Zapp AI Dedicated Disposable Sandbox Worker
 * Runs completely decoupled from the main application container:
 * - Zero database mounts, zero AI/OAuth/payment secrets in process.env
 * - Meant to run with Docker network_mode: "none" + shared Unix socket volume,
 *   read_only rootfs, cap_drop: ALL, pids_limit: 32, and UID 65534 (nobody).
 */

const SOCKET_PATH = process.env.SANDBOX_SOCKET_PATH?.trim() || '';
const WORKER_HOST = process.env.SANDBOX_HOST?.trim() || '127.0.0.1';
const WORKER_PORT = Number(process.env.SANDBOX_PORT || 4099);

function getWorkerToken(): string {
  return process.env.SANDBOX_WORKER_TOKEN?.trim() || '';
}

const SEEN_NONCES = new Map<string, number>();

function verifyHmacRequest(bodyJson: string, headers: http.IncomingHttpHeaders): { ok: boolean; reason?: string } {
  const workerToken = getWorkerToken();
  if (!workerToken || workerToken.length < 16) {
    return { ok: false, reason: 'Worker authentication token is not configured.' };
  }
  const authHeader = String(headers.authorization || '');
  const expectedBearer = `Bearer ${workerToken}`;
  if (
    authHeader.length !== expectedBearer.length ||
    !crypto.timingSafeEqual(Buffer.from(authHeader), Buffer.from(expectedBearer))
  ) {
    return { ok: false, reason: 'Invalid worker bearer token.' };
  }

  const ts = String(headers['x-sandbox-timestamp'] || '');
  const nonce = String(headers['x-sandbox-nonce'] || '');
  const sig = String(headers['x-sandbox-signature'] || '');
  const tsNum = Number(ts);
  if (!ts || !nonce || !sig || !Number.isFinite(tsNum) || Math.abs(Date.now() - tsNum) > 60_000) {
    return { ok: false, reason: 'Expired or missing request signature timestamp.' };
  }

  const now = Date.now();
  if (SEEN_NONCES.size > 500) {
    for (const [k, exp] of SEEN_NONCES.entries()) {
      if (exp <= now) SEEN_NONCES.delete(k);
    }
  }
  if (SEEN_NONCES.has(nonce)) {
    return { ok: false, reason: 'Replay nonce rejected.' };
  }
  SEEN_NONCES.set(nonce, now + 65_000);

  const expectedSig = crypto.createHmac('sha256', workerToken).update(`${ts}.${nonce}.${bodyJson}`).digest('hex');
  if (
    sig.length !== expectedSig.length ||
    !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))
  ) {
    return { ok: false, reason: 'HMAC signature mismatch.' };
  }
  return { ok: true };
}

function buildPythonWrapper(userCode: string): string {
  return `
import ast, math, statistics, json, datetime, re, collections, itertools, decimal, fractions, random, resource, sys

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

function buildJsWrapper(userCode: string): string {
  return `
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

async function runIsolatedTask(params: {
  requestId: string;
  language: 'python' | 'javascript';
  code: string;
  timeoutMs: number;
  maxMemoryMb: number;
  maxOutputBytes: number;
  signal: AbortSignal;
}) {
  const startedAt = Date.now();
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'zapp-wrk-'));

  const cmd =
    params.language === 'python'
      ? {
          bin: 'python3',
          args: ['-I', '-S', '-c', buildPythonWrapper(params.code)],
          env: { PATH: '/usr/bin:/bin', PYTHONIOENCODING: 'utf-8', HOME: workDir },
        }
      : {
          bin: process.execPath,
          args: [
            '--disallow-code-generation-from-strings',
            `--max-old-space-size=${Math.max(32, Math.min(128, params.maxMemoryMb || 64))}`,
            '-e',
            buildJsWrapper(params.code),
          ],
          env: { NODE_NO_WARNINGS: '1', HOME: workDir },
        };

  let timedOut = false;
  try {
    const out = await new Promise<{ stdout: string; stderr: string; exitCode: number | null }>((resolve, reject) => {
      const child = spawn(cmd.bin, cmd.args, {
        cwd: workDir,
        env: cmd.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true,
      });

      const killTree = () => {
        try {
          if (child.pid) process.kill(-child.pid, 'SIGKILL');
        } catch {
          try {
            child.kill('SIGKILL');
          } catch {}
        }
      };

      const timer = setTimeout(() => {
        timedOut = true;
        killTree();
      }, Math.max(500, Math.min(10000, params.timeoutMs)));

      const onAbort = () => killTree();
      params.signal.addEventListener('abort', onAbort, { once: true });

      const outChunks: Buffer[] = [];
      const errChunks: Buffer[] = [];
      let totalBytes = 0;

      child.stdout?.on('data', (c: Buffer) => {
        totalBytes += c.length;
        if (totalBytes <= params.maxOutputBytes) outChunks.push(c);
      });
      child.stderr?.on('data', (c: Buffer) => {
        totalBytes += c.length;
        if (totalBytes <= params.maxOutputBytes) errChunks.push(c);
      });

      child.on('error', (err) => {
        clearTimeout(timer);
        params.signal.removeEventListener('abort', onAbort);
        reject(err);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        params.signal.removeEventListener('abort', onAbort);
        const stdout = Buffer.concat(outChunks).toString('utf8');
        const stderr = Buffer.concat(errChunks).toString('utf8');
        if (timedOut) {
          reject(new Error(`Execution timed out after ${params.timeoutMs}ms.`));
          return;
        }
        if (code !== 0) {
          reject(new Error(stderr.trim() || `Sandbox process exited with code ${code}.`));
          return;
        }
        resolve({ stdout, stderr, exitCode: code });
      });
    });

    console.log(
      JSON.stringify({
        event: 'sandbox_exec',
        requestId: params.requestId,
        language: params.language,
        durationMs: Date.now() - startedAt,
        status: 'ok',
      })
    );

    if (params.language === 'javascript') {
      const parsed = JSON.parse(out.stdout || '{"result":null,"logs":[]}') as { result: unknown; logs: string[] };
      return { ok: true, stdout: out.stdout, stderr: out.stderr, result: parsed.result, logs: parsed.logs, exitCode: 0 };
    }
    return { ok: true, stdout: out.stdout, stderr: out.stderr, exitCode: 0 };
  } catch (err) {
    console.log(
      JSON.stringify({
        event: 'sandbox_exec',
        requestId: params.requestId,
        language: params.language,
        durationMs: Date.now() - startedAt,
        timedOut,
        status: timedOut ? 'timeout' : 'blocked_or_error',
      })
    );
    return {
      ok: false,
      timedOut,
      stdout: '',
      stderr: '',
      error: err instanceof Error ? err.message : 'Execution failed.',
    };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

export function createSandboxWorkerHttpServer() {
  return http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: 'zapp-sandbox-worker' }));
      return;
    }

    if (req.method !== 'POST' || req.url !== '/execute') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Not found' }));
      return;
    }

    const chunks: Buffer[] = [];
    let bodyBytes = 0;
    req.on('data', (c: Buffer) => {
      bodyBytes += c.length;
      if (bodyBytes <= 64 * 1024) chunks.push(c);
    });
    req.on('end', async () => {
      const bodyJson = Buffer.concat(chunks).toString('utf8');
      const auth = verifyHmacRequest(bodyJson, req.headers);
      if (!auth.ok) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: auth.reason }));
        return;
      }

      let payload: {
        requestId?: string;
        language?: string;
        code?: string;
        timeoutMs?: number;
        maxMemoryMb?: number;
        maxOutputBytes?: number;
      };
      try {
        payload = JSON.parse(bodyJson);
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Malformed JSON body.' }));
        return;
      }

      if (payload.language !== 'python' && payload.language !== 'javascript') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unsupported sandbox language.' }));
        return;
      }
      const code = String(payload.code || '');
      if (!code.trim() || code.length > 4000) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Code must be 1 to 4000 characters.' }));
        return;
      }

      const abortController = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) abortController.abort();
      });

      const result = await runIsolatedTask({
        requestId: String(payload.requestId || crypto.randomUUID()),
        language: payload.language,
        code,
        timeoutMs: Number(payload.timeoutMs || 3000),
        maxMemoryMb: Number(payload.maxMemoryMb || 64),
        maxOutputBytes: Number(payload.maxOutputBytes || 64 * 1024),
        signal: abortController.signal,
      });

      res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    });
  });
}

const entryArg = (process.argv[1] || '').replace(/\\/g, '/');
const isEntrypoint =
  entryArg.endsWith('sandbox-worker/server.ts') ||
  entryArg === '/worker/server.ts' ||
  (process.cwd() === '/worker' && entryArg.endsWith('/server.ts'));
if (isEntrypoint) {
  if (!getWorkerToken() || getWorkerToken().length < 16) {
    console.error(JSON.stringify({ level: 'fatal', msg: 'SANDBOX_WORKER_TOKEN (>= 16 chars) is required.' }));
    process.exit(1);
  }
  const srv = createSandboxWorkerHttpServer();
  if (SOCKET_PATH) {
    try {
      fsSync.rmSync(SOCKET_PATH, { force: true });
    } catch {}
    srv.listen(SOCKET_PATH, () => {
      try {
        fsSync.chmodSync(SOCKET_PATH, 0o660);
      } catch {}
      console.log(JSON.stringify({ event: 'worker_ready', transport: 'unix', socketPath: SOCKET_PATH }));
    });
  } else {
    srv.listen(WORKER_PORT, WORKER_HOST, () => {
      console.log(JSON.stringify({ event: 'worker_ready', transport: 'http', host: WORKER_HOST, port: WORKER_PORT }));
    });
  }
}
