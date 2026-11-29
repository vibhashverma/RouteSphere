import type pg from 'pg';
import { Router } from 'express';
import { z } from 'zod';
import { pool, tx } from '../db/pool.js';
import { audit } from '../lib/audit.js';
import { authenticate, requireRole } from '../lib/auth.js';
import { conflict, notFound, unprocessable } from '../lib/errors.js';
import { transitionShipment } from '../lib/shipmentService.js';
import { body, uuid } from '../lib/validate.js';

export const dispatchRouter = Router();
dispatchRouter.use(authenticate, requireRole('dispatcher'));

export interface AssignInput { shipmentId: string; driverId: string; vehicleId: string; routePlanId?: string | null; actorId: string; requestId?: string }

/**
 * Assign a shipment to a driver + vehicle.
 * Concurrency design (documented in DECISIONS.md):
 *  - lock order: vehicle -> driver -> shipment (consistent, so no deadlocks)
 *  - capacity check happens while the vehicle row is locked, so two concurrent assignments cannot both fit
 *  - a partial unique index guarantees one ACTIVE assignment per shipment even if app logic is bypassed
 *  - re-sending the identical request is idempotent (returns the existing assignment)
 */
export async function assignShipment(c: pg.PoolClient, i: AssignInput) {
  const v = (await c.query('SELECT * FROM vehicles WHERE id=$1 FOR UPDATE', [i.vehicleId])).rows[0];
  if (!v) throw notFound('Vehicle not found');
  const d = (await c.query('SELECT * FROM drivers WHERE id=$1 FOR UPDATE', [i.driverId])).rows[0];
  if (!d) throw notFound('Driver not found');
  const s = (await c.query('SELECT * FROM shipments WHERE id=$1 FOR UPDATE', [i.shipmentId])).rows[0];
  if (!s) throw notFound('Shipment not found');

  const existing = (await c.query(`SELECT * FROM assignments WHERE shipment_id=$1 AND status='active'`, [s.id])).rows[0];
  if (existing) {
    if (existing.driver_id === d.id && existing.vehicle_id === v.id) return { assignment: existing, replayed: true };
    throw conflict('Shipment already has an active assignment', 'ALREADY_ASSIGNED');
  }
  if (s.status !== 'ready_for_dispatch') throw conflict(`Shipment must be 'ready_for_dispatch' to assign (is '${s.status}')`, 'INVALID_TRANSITION');
  if (!['available', 'in_service'].includes(v.status)) throw unprocessable(`Vehicle is not assignable (status: ${v.status})`, 'VEHICLE_UNAVAILABLE');
  if (d.status === 'off_duty') throw unprocessable('Driver is off duty', 'DRIVER_UNAVAILABLE');
  if (new Date(d.license_expiry) < new Date()) throw unprocessable('Driver licence has expired', 'LICENSE_EXPIRED');

  // A driver works one vehicle at a time and a vehicle has one driver at a time (both rows are locked above).
  if ((await c.query(`SELECT 1 FROM assignments WHERE driver_id=$1 AND status='active' AND vehicle_id<>$2 LIMIT 1`, [d.id, v.id])).rowCount) {
    throw conflict('Driver already has active assignments on another vehicle', 'DRIVER_BUSY');
  }
  if ((await c.query(`SELECT 1 FROM assignments WHERE vehicle_id=$1 AND status='active' AND driver_id<>$2 LIMIT 1`, [v.id, d.id])).rowCount) {
    throw conflict('Vehicle is already assigned to another driver', 'VEHICLE_HAS_OTHER_DRIVER');
  }
  const load = (await c.query(
    `SELECT COALESCE(sum(s.weight_kg),0) AS kg FROM assignments a JOIN shipments s ON s.id=a.shipment_id WHERE a.vehicle_id=$1 AND a.status='active'`, [v.id])).rows[0].kg;
  if (Number(load) + Number(s.weight_kg) > Number(v.capacity_kg)) {
    throw unprocessable(`Vehicle capacity exceeded (${Number(load) + Number(s.weight_kg)} kg > ${v.capacity_kg} kg)`, 'CAPACITY_EXCEEDED',
      { currentLoadKg: Number(load), shipmentKg: Number(s.weight_kg), capacityKg: Number(v.capacity_kg) });
  }
  const a = (await c.query(
    `INSERT INTO assignments(shipment_id,driver_id,vehicle_id,route_plan_id,assigned_by) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [s.id, d.id, v.id, i.routePlanId ?? null, i.actorId])).rows[0];
  await c.query(`UPDATE vehicles SET status='in_service' WHERE id=$1`, [v.id]);
  await c.query(`UPDATE drivers SET status='on_duty', vehicle_id=$2 WHERE id=$1`, [d.id, v.id]);
  await transitionShipment(c, { shipmentId: s.id, to: 'assigned', actor: { id: i.actorId, role: 'dispatcher' }, reason: 'Assigned to driver', requestId: i.requestId });
  await audit(c, i.actorId, 'dispatch.assign', 'shipment', s.id, { driverId: d.id, vehicleId: v.id }, i.requestId);
  return { assignment: a, replayed: false };
}

dispatchRouter.post('/assign', async (req, res) => {
  const b = body(req, z.object({ shipmentId: uuid, driverId: uuid, vehicleId: uuid, routePlanId: uuid.optional() }));
  try {
    const out = await tx((c) => assignShipment(c, { ...b, actorId: req.user!.id, requestId: req.requestId }));
    res.status(out.replayed ? 200 : 201).json({ data: out.assignment, meta: { replayed: out.replayed } });
  } catch (e: any) {
    // Unique-index backstop for a race that slipped past row locks.
    if (e?.code === '23505') throw conflict('Shipment already has an active assignment', 'ALREADY_ASSIGNED');
    throw e;
  }
});

dispatchRouter.post('/unassign', async (req, res) => {
  const b = body(req, z.object({ shipmentId: uuid, reason: z.string().max(300).optional() }));
  const out = await tx((c) => transitionShipment(c, { shipmentId: b.shipmentId, to: 'ready_for_dispatch', actor: { id: req.user!.id, role: 'dispatcher' }, reason: b.reason ?? 'Unassigned', requestId: req.requestId }));
  res.json({ data: { id: out.shipment.id, status: out.shipment.status } });
});

/** assigned -> dispatched. Idempotent: dispatching an already dispatched shipment returns 200 with replayed. */
dispatchRouter.post('/dispatch', async (req, res) => {
  const b = body(req, z.object({ shipmentId: uuid }));
  const out = await tx(async (c) => {
    const cur = (await c.query('SELECT status FROM shipments WHERE id=$1 FOR UPDATE', [b.shipmentId])).rows[0];
    if (!cur) throw notFound('Shipment not found');
    if (cur.status === 'dispatched') return { shipment: (await c.query('SELECT * FROM shipments WHERE id=$1', [b.shipmentId])).rows[0], replayed: true };
    return transitionShipment(c, { shipmentId: b.shipmentId, to: 'dispatched', actor: { id: req.user!.id, role: 'dispatcher' }, reason: 'Dispatched', requestId: req.requestId });
  });
  res.json({ data: { id: out.shipment.id, status: out.shipment.status }, meta: { replayed: out.replayed } });
});

dispatchRouter.get('/board', async (_req, res) => {
  const r = await pool.query(
    `SELECT s.status, count(*)::int AS n FROM shipments s GROUP BY s.status`);
  const avail = await pool.query(
    `SELECT (SELECT count(*) FROM drivers WHERE status='available')::int AS drivers_available,
            (SELECT count(*) FROM vehicles WHERE status='available')::int AS vehicles_available`);
  res.json({ data: { byStatus: r.rows, ...avail.rows[0] } });
});
