import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { pool, tx } from '../db/pool.js';
import { audit } from '../lib/audit.js';
import { canSeeShipment, isAssignedDriver, visibleShipment } from '../lib/access.js';
import { authenticate, requireRole } from '../lib/auth.js';
import { forbidden, notFound, conflict, unprocessable } from '../lib/errors.js';
import { releaseKey, replayIfSeen, storeResponse } from '../lib/idempotency.js';
import { transitionShipment, notifyShipment } from '../lib/shipmentService.js';
import { allTransitions, nextStatuses } from '../lib/stateMachine.js';
import { body, idParam, lat, lng, pageQuery, query, uuid } from '../lib/validate.js';
import { mockLabels } from '../integrations/index.js';

export const shipmentsRouter = Router();
shipmentsRouter.use(authenticate);

const STATUSES = ['created','processing','ready_for_dispatch','assigned','dispatched','in_transit','arrived_at_stop','out_for_delivery','delivered','delivery_failed','delayed','cancelled','returned'] as const;

const createSchema = z.object({
  customerId: uuid.optional(),
  originWarehouseId: uuid,
  priority: z.enum(['low', 'normal', 'high', 'urgent']).default('normal'),
  recipientName: z.string().trim().min(1).max(120),
  deliveryAddress: z.string().trim().min(3).max(300),
  deliveryLat: lat,
  deliveryLng: lng,
  windowStart: z.string().datetime(),
  windowEnd: z.string().datetime(),
  items: z.array(z.object({
    description: z.string().trim().min(1).max(200),
    quantity: z.number().int().min(1).max(10000),
    weightKg: z.number().min(0).max(50000),
  })).min(1).max(100),
}).refine((v) => new Date(v.windowEnd) > new Date(v.windowStart), { message: 'windowEnd must be after windowStart', path: ['windowEnd'] });

const trackingNo = () => 'RS' + new Date().getFullYear().toString().slice(2) + randomBytes(4).toString('hex').toUpperCase();

export const shipmentDto = (s: any) => ({
  id: s.id, trackingNumber: s.tracking_number, status: s.status, priority: s.priority, weightKg: s.weight_kg,
  recipientName: s.recipient_name, deliveryAddress: s.delivery_address, deliveryLat: s.delivery_lat, deliveryLng: s.delivery_lng,
  windowStart: s.window_start, windowEnd: s.window_end, customerId: s.customer_id, originWarehouseId: s.origin_warehouse_id,
  version: s.version, createdAt: s.created_at, updatedAt: s.updated_at,
});

shipmentsRouter.get('/transitions', (_req, res) => { res.json({ data: allTransitions() }); });

shipmentsRouter.post('/', requireRole('dispatcher', 'customer'), async (req, res) => {
  const idem = await replayIfSeen(req, res);
  if (idem.replayed) return;
  try {
    const b = body(req, createSchema);
    const user = req.user!;
    const customerId = user.role === 'customer' ? user.id : b.customerId;
    if (!customerId) throw unprocessable('customerId is required for dispatchers', 'CUSTOMER_REQUIRED');
    const out = await tx(async (c) => {
      const cu = await c.query(`SELECT 1 FROM users WHERE id=$1 AND role='customer'`, [customerId]);
      if (!cu.rowCount) throw unprocessable('customerId does not reference a customer', 'INVALID_CUSTOMER');
      const wh = (await c.query(`SELECT * FROM warehouses WHERE id=$1`, [b.originWarehouseId])).rows[0];
      if (!wh) throw unprocessable('Unknown origin warehouse', 'INVALID_WAREHOUSE');
      const weight = b.items.reduce((a, i) => a + i.weightKg * i.quantity, 0);
      if (weight <= 0) throw unprocessable('Total weight must be greater than zero', 'INVALID_WEIGHT');
      const s = (await c.query(
        `INSERT INTO shipments(tracking_number,customer_id,origin_warehouse_id,priority,weight_kg,recipient_name,delivery_address,delivery_lat,delivery_lng,window_start,window_end,created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
        [trackingNo(), customerId, wh.id, b.priority, weight, b.recipientName, b.deliveryAddress, b.deliveryLat, b.deliveryLng, b.windowStart, b.windowEnd, user.id])).rows[0];
      for (const it of b.items) await c.query(`INSERT INTO shipment_items(shipment_id,description,quantity,weight_kg) VALUES ($1,$2,$3,$4)`, [s.id, it.description, it.quantity, it.weightKg]);
      await c.query(`INSERT INTO shipment_stops(shipment_id,seq,kind,address,lat,lng) VALUES ($1,1,'pickup',$2,$3,$4),($1,2,'delivery',$5,$6,$7)`,
        [s.id, wh.address, wh.lat, wh.lng, b.deliveryAddress, b.deliveryLat, b.deliveryLng]);
      await c.query(`INSERT INTO shipment_status_history(shipment_id,from_status,to_status,actor_id,reason) VALUES ($1,NULL,'created',$2,'Shipment created')`, [s.id, user.id]);
      await audit(c, user.id, 'shipment.create', 'shipment', s.id, { tracking: s.tracking_number }, req.requestId);
      await notifyShipment(c, s, 'created');
      return s;
    });
    const resp = { data: shipmentDto(out) };
    await storeResponse(req, idem.key, 201, resp);
    res.status(201).json(resp);
  } catch (e) {
    await releaseKey(req, idem.key);
    throw e;
  }
});

shipmentsRouter.get('/', async (req, res) => {
  const user = req.user!;
  const q = query(req, pageQuery.extend({
    status: z.enum(STATUSES).optional(),
    priority: z.enum(['low', 'normal', 'high', 'urgent']).optional(),
    q: z.string().max(100).optional(),
    warehouseId: uuid.optional(),
  }));
  const where: string[] = []; const args: any[] = [];
  const add = (sql: string, v: any) => { args.push(v); where.push(sql.replace('?', '$' + args.length)); };
  if (user.role === 'customer') add('s.customer_id = ?', user.id);
  else if (user.role === 'warehouse_operator') add('s.origin_warehouse_id = ?', user.warehouseId);
  else if (user.role === 'driver') add(`s.id IN (SELECT a.shipment_id FROM assignments a JOIN drivers d ON d.id=a.driver_id WHERE d.user_id = ? AND a.status<>'cancelled')`, user.id);
  else if (user.role !== 'dispatcher') throw forbidden();
  if (q.status) add('s.status = ?', q.status);
  if (q.priority) add('s.priority = ?', q.priority);
  if (q.warehouseId) add('s.origin_warehouse_id = ?', q.warehouseId);
  if (q.q) { args.push(`%${q.q}%`); where.push(`(s.tracking_number ILIKE $${args.length} OR s.recipient_name ILIKE $${args.length})`); }
  const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const total = (await pool.query(`SELECT count(*)::int n FROM shipments s ${w}`, args)).rows[0].n;
  const rows = (await pool.query(
    `SELECT s.*, u.name AS customer_name FROM shipments s JOIN users u ON u.id=s.customer_id ${w}
     ORDER BY s.created_at DESC LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`, args)).rows;
  res.json({ data: rows.map((r) => ({ ...shipmentDto(r), customerName: r.customer_name })), meta: { page: q.page, limit: q.limit, total } });
});

shipmentsRouter.get('/by-tracking/:tn', async (req, res) => {
  const r = await pool.query(`SELECT * FROM shipments WHERE tracking_number=$1`, [String(req.params.tn).toUpperCase().slice(0, 40)]);
  const s = r.rows[0];
  if (!s || !(await canSeeShipment(pool, req.user!, s))) throw notFound('Shipment not found');
  res.json({ data: shipmentDto(s) });
});

shipmentsRouter.get('/:id', async (req, res) => {
  const s = await visibleShipment(pool, req.user!, idParam(req));
  const [items, stops, asg] = await Promise.all([
    pool.query('SELECT id,description,quantity,weight_kg FROM shipment_items WHERE shipment_id=$1', [s.id]),
    pool.query('SELECT seq,kind,address,lat,lng,status,arrived_at FROM shipment_stops WHERE shipment_id=$1 ORDER BY seq', [s.id]),
    pool.query(`SELECT a.id,a.driver_id,a.vehicle_id,a.route_plan_id,u.name AS driver_name,v.plate FROM assignments a
                JOIN drivers d ON d.id=a.driver_id JOIN users u ON u.id=d.user_id JOIN vehicles v ON v.id=a.vehicle_id
                WHERE a.shipment_id=$1 AND a.status<>'cancelled' ORDER BY a.created_at DESC LIMIT 1`, [s.id]),
  ]);
  const role = req.user!.role;
  // customers do not see driver identity
  const assignment = asg.rows[0] && role !== 'customer' ? asg.rows[0] : asg.rows[0] ? { vehiclePlate: asg.rows[0].plate } : null;
  res.json({ data: { ...shipmentDto(s), items: items.rows, stops: stops.rows, assignment, allowedNext: nextStatuses(s.status).filter((n) => n.roles.includes(role as any)).map((n) => n.to) } });
});

shipmentsRouter.patch('/:id', requireRole('dispatcher'), async (req, res) => {
  const b = body(req, z.object({
    priority: z.enum(['low', 'normal', 'high', 'urgent']).optional(),
    recipientName: z.string().trim().min(1).max(120).optional(),
    deliveryAddress: z.string().trim().min(3).max(300).optional(),
    deliveryLat: lat.optional(), deliveryLng: lng.optional(),
    windowStart: z.string().datetime().optional(), windowEnd: z.string().datetime().optional(),
    version: z.number().int().optional(),
  }));
  const id = idParam(req);
  const out = await tx(async (c) => {
    const s = (await c.query('SELECT * FROM shipments WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!s) throw notFound('Shipment not found');
    if (!['created', 'processing', 'ready_for_dispatch'].includes(s.status)) throw conflict(`Shipment cannot be edited in status '${s.status}'`, 'NOT_EDITABLE');
    if (b.version !== undefined && b.version !== s.version) throw conflict('Shipment was modified by someone else', 'VERSION_CONFLICT');
    const m = { ...s, recipient_name: b.recipientName ?? s.recipient_name, delivery_address: b.deliveryAddress ?? s.delivery_address,
      delivery_lat: b.deliveryLat ?? s.delivery_lat, delivery_lng: b.deliveryLng ?? s.delivery_lng,
      window_start: b.windowStart ?? s.window_start, window_end: b.windowEnd ?? s.window_end, priority: b.priority ?? s.priority };
    if (new Date(m.window_end) <= new Date(m.window_start)) throw unprocessable('windowEnd must be after windowStart', 'INVALID_WINDOW');
    const u = (await c.query(
      `UPDATE shipments SET recipient_name=$2,delivery_address=$3,delivery_lat=$4,delivery_lng=$5,window_start=$6,window_end=$7,priority=$8,version=version+1,updated_at=now() WHERE id=$1 RETURNING *`,
      [id, m.recipient_name, m.delivery_address, m.delivery_lat, m.delivery_lng, m.window_start, m.window_end, m.priority])).rows[0];
    await c.query(`UPDATE shipment_stops SET address=$2,lat=$3,lng=$4 WHERE shipment_id=$1 AND kind='delivery'`, [id, m.delivery_address, m.delivery_lat, m.delivery_lng]);
    await audit(c, req.user!.id, 'shipment.update', 'shipment', id, b, req.requestId);
    return u;
  });
  res.json({ data: shipmentDto(out) });
});

shipmentsRouter.get('/:id/history', async (req, res) => {
  const s = await visibleShipment(pool, req.user!, idParam(req));
  const r = await pool.query(
    `SELECT h.id,h.from_status,h.to_status,h.reason,h.created_at,h.event_ref,u.name AS actor_name,u.role AS actor_role
     FROM shipment_status_history h LEFT JOIN users u ON u.id=h.actor_id WHERE h.shipment_id=$1 ORDER BY h.id`, [s.id]);
  const customer = req.user!.role === 'customer';
  res.json({ data: r.rows.map((h) => ({
    id: h.id, from: h.from_status, to: h.to_status, reason: h.reason, at: h.created_at,
    // customers see the timeline but not who inside the company acted
    actor: customer ? null : h.actor_name ? { name: h.actor_name, role: h.actor_role } : { name: 'system', role: 'system' },
    eventRef: customer ? undefined : h.event_ref,
  })) });
});

shipmentsRouter.post('/:id/status', requireRole('dispatcher', 'driver', 'warehouse_operator'), async (req, res) => {
  const b = body(req, z.object({ to: z.enum(STATUSES), reason: z.string().max(300).optional(), eventRef: z.string().max(100).optional() }));
  const id = idParam(req);
  const user = req.user!;
  if (b.to === 'delivered') throw unprocessable('Use POST /shipments/:id/pod to complete a delivery with proof', 'POD_REQUIRED');
  const out = await tx(async (c) => {
    await visibleShipment(c, user, id, true); // 404 when not visible
    if (user.role === 'driver' && !(await isAssignedDriver(c, user.id, id, true))) throw forbidden('You are not assigned to this shipment');
    return transitionShipment(c, { shipmentId: id, to: b.to, actor: { id: user.id, role: user.role }, reason: b.reason, eventRef: b.eventRef, requestId: req.requestId });
  });
  res.status(out.replayed ? 200 : 200).json({ data: shipmentDto(out.shipment), meta: { replayed: out.replayed } });
});

shipmentsRouter.post('/:id/label', requireRole('dispatcher', 'warehouse_operator'), async (req, res) => {
  const s = await visibleShipment(pool, req.user!, idParam(req));
  const existing = await pool.query('SELECT * FROM shipping_labels WHERE shipment_id=$1', [s.id]);
  if (existing.rowCount) return void res.json({ data: { ...existing.rows[0], mock: true }, meta: { replayed: true } });
  const l = await mockLabels.createLabel({ trackingNumber: s.tracking_number, idempotencyKey: `label:${s.id}` });
  const ins = await pool.query(
    `INSERT INTO shipping_labels(shipment_id,provider,carrier_ref,label_url) VALUES ($1,'mock',$2,$3)
     ON CONFLICT (shipment_id) DO UPDATE SET provider=shipping_labels.provider RETURNING *`, [s.id, l.carrierRef, l.labelUrl]);
  res.status(201).json({ data: { ...ins.rows[0], mock: true } });
});
