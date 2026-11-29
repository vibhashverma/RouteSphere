import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { pool, tx } from '../db/pool.js';
import { audit } from '../lib/audit.js';
import { authenticate, requireRole } from '../lib/auth.js';
import { HttpError, notFound, unprocessable } from '../lib/errors.js';
import { httpJson, UpstreamError } from '../lib/http.js';
import { body, idParam, uuid } from '../lib/validate.js';
import { assignShipment } from './dispatch.js';

export const routesRouter = Router();
routesRouter.use(authenticate);

const optimizeSchema = z.object({
  warehouseId: uuid,
  vehicleId: uuid,
  shipmentIds: z.array(uuid).min(1).max(100),
  departAt: z.string().datetime().optional(),
  save: z.boolean().default(true),
});

/** Calls the stateless Python route service. 4xx from it are surfaced as 422; outages as 503 (never a stack trace). */
async function callOptimizer(payload: object, requestId?: string) {
  try {
    return await httpJson<any>(`${config.routeUrl}/v1/optimize`, {
      service: 'route-service', method: 'POST', body: payload, requestId,
      headers: { 'x-internal-key': config.internalKey }, timeoutMs: config.routeTimeoutMs, retries: 1, deadlineMs: config.routeTimeoutMs * 1.5,
      idempotent: true, // optimisation is a pure function: safe to retry (at most once; total wait capped)
    });
  } catch (e) {
    if (e instanceof UpstreamError && e.status && e.status >= 400 && e.status < 500 && e.status !== 429) {
      throw unprocessable('Route service rejected the request', 'ROUTE_INPUT_INVALID', e.body);
    }
    throw new HttpError(503, 'ROUTE_SERVICE_UNAVAILABLE', 'Route optimisation is temporarily unavailable. Please retry.');
  }
}

routesRouter.post('/plans', requireRole('dispatcher'), async (req, res) => {
  const b = body(req, optimizeSchema);
  const wh = (await pool.query('SELECT * FROM warehouses WHERE id=$1', [b.warehouseId])).rows[0];
  const v = (await pool.query('SELECT * FROM vehicles WHERE id=$1', [b.vehicleId])).rows[0];
  if (!wh) throw unprocessable('Unknown warehouse', 'INVALID_WAREHOUSE');
  if (!v) throw unprocessable('Unknown vehicle', 'INVALID_VEHICLE');
  const ships = (await pool.query(`SELECT * FROM shipments WHERE id = ANY($1::uuid[])`, [b.shipmentIds])).rows;
  if (ships.length !== new Set(b.shipmentIds).size) throw unprocessable('One or more shipments do not exist', 'INVALID_SHIPMENT');
  const bad = ships.filter((s) => s.status !== 'ready_for_dispatch');
  if (bad.length) throw unprocessable('All shipments must be ready_for_dispatch', 'SHIPMENT_NOT_READY', bad.map((s) => ({ id: s.id, status: s.status })));
  const departAt = b.departAt ?? new Date().toISOString();

  const result = await callOptimizer({
    depot: { lat: wh.lat, lng: wh.lng },
    vehicle: { capacity_kg: v.capacity_kg, avg_speed_kph: 35 },
    depart_at: departAt,
    stops: ships.map((s) => ({ id: s.id, lat: s.delivery_lat, lng: s.delivery_lng, demand_kg: s.weight_kg, window_start: s.window_start, window_end: s.window_end, service_min: 5 })),
  }, req.requestId);

  if (!b.save) return void res.json({ data: { ...result, saved: false } });
  const plan = await tx(async (c) => {
    const p = (await c.query(
      `INSERT INTO route_plans(vehicle_id,warehouse_id,total_distance_km,total_duration_min,total_load_kg,algorithm,warnings,created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [v.id, wh.id, result.total_distance_km, result.total_duration_min, result.total_load_kg, result.algorithm, JSON.stringify([...(result.warnings ?? []), ...result.unserved.map((u: any) => `${u.id}: ${u.reason}`)]), req.user!.id])).rows[0];
    for (const [i, s] of result.sequence.entries()) {
      await c.query(`INSERT INTO route_stops(route_plan_id,seq,shipment_id,lat,lng,planned_arrival) VALUES ($1,$2,$3,$4,$5,$6)`, [p.id, i + 1, s.id, s.lat, s.lng, s.arrival]);
    }
    await audit(c, req.user!.id, 'route.plan', 'route_plan', p.id, { stops: result.sequence.length }, req.requestId);
    return p;
  });
  res.status(201).json({ data: { ...result, saved: true, planId: plan.id } });
});

routesRouter.get('/plans', requireRole('dispatcher', 'fleet_admin'), async (_req, res) => {
  const r = await pool.query(
    `SELECT p.*, v.plate, (SELECT count(*)::int FROM route_stops s WHERE s.route_plan_id=p.id) AS stops FROM route_plans p JOIN vehicles v ON v.id=p.vehicle_id ORDER BY p.created_at DESC LIMIT 50`);
  res.json({ data: r.rows });
});

routesRouter.get('/plans/:id', requireRole('dispatcher'), async (req, res) => {
  const id = idParam(req);
  const p = (await pool.query('SELECT p.*, v.plate FROM route_plans p JOIN vehicles v ON v.id=p.vehicle_id WHERE p.id=$1', [id])).rows[0];
  if (!p) throw notFound('Route plan not found');
  const stops = (await pool.query(
    `SELECT rs.seq, rs.shipment_id, rs.lat, rs.lng, rs.planned_arrival, s.tracking_number, s.recipient_name, s.weight_kg, s.window_start, s.window_end
     FROM route_stops rs JOIN shipments s ON s.id=rs.shipment_id WHERE rs.route_plan_id=$1 ORDER BY rs.seq`, [id])).rows;
  res.json({ data: { ...p, stops } });
});

/** Assign every shipment on a plan to one driver, atomically (all or nothing). */
routesRouter.post('/plans/:id/assign', requireRole('dispatcher'), async (req, res) => {
  const id = idParam(req);
  const b = body(req, z.object({ driverId: uuid }));
  const out = await tx(async (c) => {
    const p = (await c.query('SELECT * FROM route_plans WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!p) throw notFound('Route plan not found');
    const stops = (await c.query('SELECT shipment_id FROM route_stops WHERE route_plan_id=$1 ORDER BY seq', [id])).rows;
    for (const s of stops) await assignShipment(c, { shipmentId: s.shipment_id, driverId: b.driverId, vehicleId: p.vehicle_id, routePlanId: id, actorId: req.user!.id, requestId: req.requestId });
    await c.query(`UPDATE route_plans SET driver_id=$2, status='active' WHERE id=$1`, [id, b.driverId]);
    return stops.length;
  });
  res.json({ data: { planId: id, assigned: out } });
});

/** Driver: my current route (ordered stops of my active assignments). */
routesRouter.get('/mine', requireRole('driver'), async (req, res) => {
  const r = await pool.query(
    `SELECT s.id, s.tracking_number, s.status, s.recipient_name, s.delivery_address, s.delivery_lat, s.delivery_lng, s.window_start, s.window_end, s.weight_kg, s.priority,
            rs.seq, rs.planned_arrival, a.vehicle_id
     FROM assignments a JOIN drivers d ON d.id=a.driver_id JOIN shipments s ON s.id=a.shipment_id
     LEFT JOIN route_stops rs ON rs.shipment_id=s.id AND rs.route_plan_id=a.route_plan_id
     WHERE d.user_id=$1 AND a.status='active' ORDER BY rs.seq NULLS LAST, s.window_end`, [req.user!.id]);
  res.json({ data: r.rows });
});
