import { randomUUID } from 'node:crypto';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { config } from './config.js';
import { pool } from './db/pool.js';
import { HttpError } from './lib/errors.js';
import { log } from './lib/logger.js';
import { backlog, queueStats } from './lib/jobs.js';
import { authRouter } from './modules/auth.js';
import { docsRouter } from './modules/docs.js';
import { dispatchRouter } from './modules/dispatch.js';
import { fleetRouter } from './modules/fleet.js';
import { adminRouter, analyticsRouter, mapsRouter, notificationsRouter, warehouseRouter, webhookRouter } from './modules/misc.js';
import { podRouter } from './modules/pod.js';
import { routesRouter } from './modules/routes.js';
import { shipmentsRouter } from './modules/shipments.js';
import { trackingRouter } from './modules/tracking.js';

/** Single source of truth for what is mounted under /api/v1 (also read by the docs contract test). */
export const routeMounts: [string, express.Router[]][] = [
  ['/auth', [authRouter]], ['/shipments', [shipmentsRouter, podRouter]], ['/dispatch', [dispatchRouter]], ['/fleet', [fleetRouter]],
  ['/routes', [routesRouter]], ['/tracking', [trackingRouter]], ['/warehouses', [warehouseRouter]], ['/notifications', [notificationsRouter]],
  ['/analytics', [analyticsRouter]], ['/maps', [mapsRouter]], ['/admin', [adminRouter]],
];
export { webhookRouter };

const counters = new Map<string, { n: number; ms: number }>();

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(cors({ origin: config.corsOrigin.split(','), exposedHeaders: ['x-request-id', 'idempotent-replay'] }));

  // request id + structured access log + metrics
  app.use((req: Request, res: Response, next: NextFunction) => {
    const rid = String(req.header('x-request-id') ?? '').slice(0, 64) || randomUUID();
    req.requestId = rid;
    res.setHeader('x-request-id', rid);
    const t = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - t) / 1e6;
      const route = `${req.method} ${req.route?.path ?? req.baseUrl ?? 'unmatched'} ${Math.floor(res.statusCode / 100)}xx`;
      const c = counters.get(route) ?? { n: 0, ms: 0 }; c.n++; c.ms += ms; counters.set(route, c);
      log.info('request', { requestId: rid, method: req.method, path: req.originalUrl.split('?')[0], status: res.statusCode, ms: +ms.toFixed(1), userId: req.user?.id });
    });
    next();
  });

  // webhooks need the raw body, POD uploads need a larger JSON limit; everything else is small JSON.
  app.use('/api/v1/webhooks', webhookRouter);
  const json = express.json({ limit: '100kb' });
  app.use((req, res, next) => (/\/pod$/.test(req.path) ? next() : json(req, res, next)));

  app.get('/health', (_req, res) => { res.json({ status: 'ok' }); });
  app.get('/ready', async (_req, res) => {
    try { await pool.query('SELECT 1'); res.json({ status: 'ready', db: 'up' }); }
    catch { res.status(503).json({ status: 'not_ready', db: 'down' }); }
  });
  app.get('/metrics', async (_req, res) => {
    const lines = ['# TYPE routesphere_http_requests_total counter'];
    for (const [k, v] of counters) lines.push(`routesphere_http_requests_total{route="${k}"} ${v.n}`, `routesphere_http_request_ms_sum{route="${k}"} ${v.ms.toFixed(1)}`);
    try {
      for (const q of await queueStats()) lines.push(`routesphere_jobs{queue="${q.queue}",status="${q.status}"} ${q.n}`);
      for (const b of await backlog()) lines.push(`routesphere_jobs_due{queue="${b.queue}"} ${b.due}`, `routesphere_jobs_oldest_age_seconds{queue="${b.queue}"} ${b.oldest_age_sec}`);
    } catch { /* db down */ }
    res.type('text/plain').send(lines.join('\n') + '\n');
  });

  const v1 = express.Router();
  for (const [prefix, routers] of routeMounts) v1.use(prefix, ...routers);
  v1.use(docsRouter);
  app.use('/api/v1', v1);

  app.use((req, _res, next) => next(new HttpError(404, 'NOT_FOUND', `No route ${req.method} ${req.path}`)));

  app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
    const rid = req.requestId;
    if (err instanceof HttpError) {
      return void res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details, requestId: rid } });
    }
    if (err?.type === 'entity.parse.failed') return void res.status(400).json({ error: { code: 'BAD_JSON', message: 'Malformed JSON body', requestId: rid } });
    if (err?.type === 'entity.too.large') return void res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body too large', requestId: rid } });
    if (err?.code === '22P02') return void res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'Malformed identifier', requestId: rid } });
    // Unknown: log full detail server-side only, return a generic message.
    log.error('unhandled', { requestId: rid, err: String(err?.stack ?? err) });
    res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong. Quote the request id to support.', requestId: rid } });
  });
  return app;
}
