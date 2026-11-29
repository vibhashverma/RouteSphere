import { createHmac, timingSafeEqual } from 'node:crypto';
import express, { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { pool } from '../db/pool.js';
import { authenticate, requireRole } from '../lib/auth.js';
import { forbidden, HttpError, notFound, unauthorized } from '../lib/errors.js';
import { queueStats, retryDead } from '../lib/jobs.js';
import { UpstreamError } from '../lib/http.js';
import { body, idParam, pageQuery, query } from '../lib/validate.js';
import { geocode, mockMapsState, mockNotifyState, providerInfo, setFlag } from '../integrations/index.js';
import { tracking } from './tracking.js';

// ---------------- warehouses ----------------
export const warehouseRouter = Router();
warehouseRouter.use(authenticate);
warehouseRouter.get('/', async (_req, res) => {
  res.json({ data: (await pool.query('SELECT id,code,name,address,lat,lng FROM warehouses ORDER BY code')).rows });
});
/** Warehouse dashboard: incoming (created/processing), ready, outgoing (dispatched..). Operators see only their own warehouse. */
warehouseRouter.get('/:id/queue', requireRole('warehouse_operator', 'dispatcher'), async (req, res) => {
  const id = idParam(req);
  if (req.user!.role === 'warehouse_operator' && req.user!.warehouseId !== id) throw notFound('Warehouse not found');
  const r = await pool.query(
    `SELECT id,tracking_number,status,priority,weight_kg,recipient_name,window_end,created_at FROM shipments
     WHERE origin_warehouse_id=$1 AND status IN ('created','processing','ready_for_dispatch','assigned','dispatched','delivery_failed')
     ORDER BY CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, window_end LIMIT 200`, [id]);
  const group = (s: string[]) => r.rows.filter((x) => s.includes(x.status));
  res.json({ data: { incoming: group(['created']), processing: group(['processing']), readyForDispatch: group(['ready_for_dispatch']), outgoing: group(['assigned', 'dispatched']), returns: group(['delivery_failed']) } });
});

// ---------------- notifications ----------------
export const notificationsRouter = Router();
notificationsRouter.use(authenticate);
notificationsRouter.get('/', async (req, res) => {
  const q = query(req, pageQuery.extend({ unread: z.enum(['true', 'false']).optional(), channel: z.enum(['in_app', 'email']).optional() }));
  const args: any[] = [req.user!.id]; let w = 'WHERE user_id=$1';
  if (q.unread === 'true') w += ' AND read_at IS NULL';
  if (q.channel) { args.push(q.channel); w += ` AND channel=$${args.length}`; }
  const total = (await pool.query(`SELECT count(*)::int n FROM notifications ${w}`, args)).rows[0].n;
  const rows = (await pool.query(
    `SELECT id,shipment_id,kind,channel,title,body,status,attempts,created_at,read_at FROM notifications ${w} ORDER BY created_at DESC LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`, args)).rows;
  res.json({ data: rows, meta: { page: q.page, limit: q.limit, total } });
});
notificationsRouter.post('/:id/read', async (req, res) => {
  const r = await pool.query(`UPDATE notifications SET read_at=COALESCE(read_at,now()) WHERE id=$1 AND user_id=$2 RETURNING id`, [idParam(req), req.user!.id]);
  if (!r.rowCount) throw notFound('Notification not found');
  res.status(204).end();
});

// ---------------- admin / ops ----------------
export const adminRouter = Router();
adminRouter.use(authenticate, requireRole('dispatcher', 'fleet_admin'));
adminRouter.get('/jobs', async (req, res) => {
  const status = String(req.query.status ?? 'dead');
  const rows = (await pool.query(`SELECT id,queue,status,attempts,max_attempts,last_error,run_at,created_at FROM jobs WHERE status=$1 ORDER BY id DESC LIMIT 100`, [status])).rows;
  res.json({ data: rows, meta: { stats: await queueStats() } });
});
adminRouter.post('/jobs/:id/retry', async (req, res) => {
  const id = String(req.params.id);
  if (!/^\d+$/.test(id)) throw new HttpError(400, 'BAD_REQUEST', 'Invalid job id');
  if (!(await retryDead(id))) throw notFound('No dead/failed job with that id');
  await pool.query(`UPDATE notifications SET status='pending' WHERE id = (SELECT (payload->>'notificationId')::uuid FROM jobs WHERE id=$1) AND status IN ('dead','failed')`, [id]);
  res.json({ data: { id, status: 'queued' } });
});
adminRouter.get('/audit', async (req, res) => {
  const q = query(req, pageQuery);
  const rows = (await pool.query(`SELECT id,actor_id,action,entity,entity_id,detail,request_id,created_at FROM audit_logs ORDER BY id DESC LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`)).rows;
  res.json({ data: rows });
});
adminRouter.get('/integrations', (_req, res) => { res.json({ data: providerInfo() }); });
/** Fault injection for incident drills (mock providers only; disabled in production). */
adminRouter.post('/integrations/fault', async (req, res) => {
  if (config.env === 'production') throw forbidden('Fault injection is disabled in production');
  const b = body(req, z.object({ notifyOutage: z.boolean().optional(), mapsOutage: z.boolean().optional(), notifyFailNext: z.number().int().min(0).max(20).optional() }));
  if (b.notifyOutage !== undefined) { mockNotifyState.outage = b.notifyOutage; await setFlag('notify.outage', b.notifyOutage); }
  if (b.mapsOutage !== undefined) { mockMapsState.forceOutage = b.mapsOutage; await setFlag('maps.outage', b.mapsOutage); }
  if (b.notifyFailNext !== undefined) mockNotifyState.failNext = b.notifyFailNext;
  res.json({ data: { notifyOutage: mockNotifyState.outage, mapsOutage: mockMapsState.forceOutage, notifyFailNext: mockNotifyState.failNext } });
});

// ---------------- maps ----------------
export const mapsRouter = Router();
mapsRouter.use(authenticate, requireRole('dispatcher', 'customer', 'warehouse_operator'));
mapsRouter.get('/geocode', async (req, res) => {
  const { q } = query(req, z.object({ q: z.string().trim().min(3).max(200) }));
  try {
    res.json({ data: await geocode(q) });
  } catch (e) {
    if (e instanceof UpstreamError && e.status === 429) { res.setHeader('retry-after', '30'); throw new HttpError(429, 'PROVIDER_RATE_LIMITED', 'Geocoding is rate limited. Retry shortly.'); }
    throw new HttpError(503, 'MAPS_UNAVAILABLE', 'Geocoding is temporarily unavailable. You can enter coordinates manually.');
  }
});

// ---------------- analytics ----------------
export const analyticsRouter = Router();
analyticsRouter.use(authenticate, requireRole('dispatcher', 'fleet_admin', 'warehouse_operator'));
analyticsRouter.get('/summary', async (req, res) => {
  const wh = req.user!.role === 'warehouse_operator' ? req.user!.warehouseId : null;
  const sArgs = wh ? [wh] : []; const sw = wh ? 'WHERE origin_warehouse_id=$1' : '';
  const [byStatus, perf, volume, fleet, drivers, maint, pri] = await Promise.all([
    pool.query(`SELECT status, count(*)::int n FROM shipments ${sw} GROUP BY status`, sArgs),
    pool.query(`SELECT count(*)::int delivered, count(*) FILTER (WHERE p.delivered_at <= s.window_end)::int on_time,
                  COALESCE(avg(extract(epoch FROM (p.delivered_at - s.created_at))/3600),0)::float AS avg_hours
                FROM shipments s JOIN proof_of_delivery p ON p.shipment_id=s.id ${wh ? 'WHERE s.origin_warehouse_id=$1' : ''}`, sArgs),
    pool.query(`SELECT to_char(d,'YYYY-MM-DD') AS day, count(s.id)::int n FROM generate_series(current_date-13, current_date, '1 day') d
                LEFT JOIN shipments s ON s.created_at::date = d::date ${wh ? 'AND s.origin_warehouse_id=$1' : ''} GROUP BY d ORDER BY d`, sArgs),
    pool.query(`SELECT status, count(*)::int n FROM vehicles GROUP BY status`),
    pool.query(`SELECT u.name, count(*) FILTER (WHERE a.status='completed')::int delivered, count(*) FILTER (WHERE a.status='active')::int active,
                  count(*) FILTER (WHERE a.status='completed' AND p.delivered_at <= s.window_end)::int on_time
                FROM drivers d JOIN users u ON u.id=d.user_id LEFT JOIN assignments a ON a.driver_id=d.id
                LEFT JOIN shipments s ON s.id=a.shipment_id LEFT JOIN proof_of_delivery p ON p.shipment_id=s.id GROUP BY u.name ORDER BY delivered DESC LIMIT 20`),
    pool.query(`SELECT count(*) FILTER (WHERE status IN ('scheduled','in_progress') AND scheduled_date <= current_date + 14)::int upcoming,
                  count(*) FILTER (WHERE status='scheduled' AND scheduled_date < current_date)::int overdue FROM vehicle_maintenance`),
    pool.query(`SELECT priority, count(*)::int n FROM shipments ${sw} GROUP BY priority`, sArgs),
  ]);
  const st = Object.fromEntries(byStatus.rows.map((r) => [r.status, r.n]));
  const total = byStatus.rows.reduce((a, r) => a + r.n, 0);
  const fl = Object.fromEntries(fleet.rows.map((r) => [r.status, r.n]));
  const fleetTotal = Object.values(fl).reduce((a: number, b) => a + (b as number), 0);
  const p = perf.rows[0];
  res.json({ data: {
    totals: { shipments: total, active: ['dispatched', 'in_transit', 'arrived_at_stop', 'out_for_delivery', 'delayed'].reduce((a, k) => a + (st[k] ?? 0), 0), delivered: st.delivered ?? 0, delayed: st.delayed ?? 0, pendingDispatch: st.ready_for_dispatch ?? 0, failed: st.delivery_failed ?? 0 },
    byStatus: st, byPriority: pri.rows,
    delivery: { delivered: p.delivered, onTime: p.on_time, onTimeRate: p.delivered ? +(p.on_time / p.delivered).toFixed(3) : null, avgHoursToDeliver: +p.avg_hours.toFixed(2) },
    volume: volume.rows,
    fleet: { byStatus: fl, total: fleetTotal, utilization: fleetTotal ? +(((fl.in_service ?? 0) / fleetTotal)).toFixed(3) : 0 },
    drivers: drivers.rows, maintenance: maint.rows[0],
  } });
});
analyticsRouter.get('/tracking', requireRole('dispatcher', 'fleet_admin'), async (req, res) => {
  res.json({ data: await tracking('/v1/reports/fleet', { requestId: req.requestId }) });
});

// ---------------- webhooks ----------------
export const webhookRouter = Router();
/**
 * Inbound carrier webhook. Signature = HMAC-SHA256(secret, `${timestamp}.${rawBody}`), 5-minute replay window,
 * deduplicated by event id. (The "carrier" is a simulation; the verification logic is real.)
 */
webhookRouter.post('/carrier', express.raw({ type: '*/*', limit: '100kb' }), async (req, res) => {
  const ts = String(req.header('x-routesphere-timestamp') ?? '');
  const sig = String(req.header('x-routesphere-signature') ?? '');
  const raw: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
  if (!ts || !sig || Math.abs(Date.now() / 1000 - Number(ts)) > 300) throw unauthorized('Missing or stale webhook signature');
  const expected = createHmac('sha256', config.webhookSecret).update(`${ts}.`).update(raw).digest('hex');
  const a = Buffer.from(expected); const b = Buffer.from(sig);
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw unauthorized('Invalid webhook signature');
  let payload: any;
  try { payload = JSON.parse(raw.toString('utf8')); } catch { throw new HttpError(400, 'BAD_REQUEST', 'Body must be JSON'); }
  const ev = z.object({ id: z.string().min(1).max(100), type: z.string().min(1).max(60), data: z.record(z.string(), z.any()).default({}) }).safeParse(payload);
  if (!ev.success) throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid webhook payload');
  const ins = await pool.query(`INSERT INTO webhook_events(provider,external_id,payload) VALUES ('carrier',$1,$2) ON CONFLICT DO NOTHING RETURNING id`, [ev.data.id, JSON.stringify(ev.data)]);
  res.status(200).json({ data: { received: true, duplicate: !ins.rowCount } });
});
