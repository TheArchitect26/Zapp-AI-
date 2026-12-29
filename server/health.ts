import type { NextFunction, Request, Response } from 'express';
import { runDeepHealthCheck } from './services/deployment.ts';

const LIVENESS_PATHS = new Set(['/health', '/healthz', '/_ah/health']);
const READINESS_PATHS = new Set(['/readyz', '/api/health']);

export function healthCheckMiddleware(req: Request, res: Response, next: NextFunction): void {
  const isLiveness = LIVENESS_PATHS.has(req.path);
  const isReadiness = READINESS_PATHS.has(req.path);
  if ((req.method !== 'GET' && req.method !== 'HEAD') || (!isLiveness && !isReadiness)) {
    next();
    return;
  }

  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'HEAD') {
    if (isLiveness) {
      res.status(200).end();
      return;
    }
    const report = runDeepHealthCheck();
    res.status(report.ok ? 200 : 503).end();
    return;
  }

  if (isLiveness) {
    res.status(200).json({
      ok: true,
      status: 'ok',
      service: 'Zapp AI',
      vendor: 'Musa Connect Yield (MCY)',
    });
    return;
  }

  // Deep readiness check without leaking secrets, env vars, or provider internals to public callers
  const report = runDeepHealthCheck();
  res.status(report.ok ? 200 : 503).json({
    ok: report.ok,
    status: report.status,
    service: report.service,
    vendor: 'Musa Connect Yield (MCY)',
    checkedAt: report.checkedAt,
    uptimeSeconds: report.uptimeSeconds,
    version: report.version,
    checks: {
      database: {
        ok: report.checks.database.ok,
        integrity: report.checks.database.integrity,
      },
      knowledgeNetwork: {
        ok: report.checks.knowledgeNetwork.ok,
        seedStatus: report.checks.knowledgeNetwork.seedStatus,
        connectorsRegistered: report.checks.knowledgeNetwork.connectorsRegistered,
        connectorsSeeded: report.checks.knowledgeNetwork.connectorsSeeded,
        connectorsEnabled: report.checks.knowledgeNetwork.connectorsEnabled,
        connectorsAuthRequired: report.checks.knowledgeNetwork.connectorsAuthRequired,
        connectorsAuthConfigured: report.checks.knowledgeNetwork.connectorsAuthConfigured,
        configErrorsCount: report.checks.knowledgeNetwork.connectorsConfigErrors?.length ?? 0,
      },
      centralAlgorithm: {
        ok: report.checks.centralAlgorithm.ok,
      },
      storage: {
        ok: report.checks.storage.ok,
      },
      aiConfigured: report.checks.aiProviders.ok,
    },
  });
}
