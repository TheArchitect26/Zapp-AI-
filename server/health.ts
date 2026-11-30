import type { NextFunction, Request, Response } from 'express';

const HEALTH_CHECK_PATHS = new Set([
  '/health',
  '/healthz',
  '/readyz',
  '/_ah/health',
  '/api/health',
]);

export function healthCheckMiddleware(req: Request, res: Response, next: NextFunction): void {
  if ((req.method !== 'GET' && req.method !== 'HEAD') || !HEALTH_CHECK_PATHS.has(req.path)) {
    next();
    return;
  }

  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'HEAD') {
    res.status(200).end();
    return;
  }

  res.status(200).json({
    ok: true,
    status: 'ok',
    service: 'Zapp AI',
    vendor: 'Musa Connect Yield (MCY)',
  });
}
