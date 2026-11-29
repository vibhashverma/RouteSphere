import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { pool } from '../db/pool.js';
import { visibleShipment, driverOf } from '../lib/access.js';
import { authenticate, requireRole } from '../lib/auth.js';
import { forbidden, HttpError, notFound } from '../lib/errors.js';
import { httpJson, UpstreamError } from '../lib/http.js';
import { body, idParam, lat, lng, uuid } from '../lib/validate.js';

export const trackingRouter = Router();
trackingRouter.use(authenticate);

/**
 * Express is the only public entry point; the tracking service is internal and trusts a shared key.
 * All authorization happens HERE (who may submit / see which vehicle or shipment).
 */
export async function tracking<T = any>(path: string, o: { method?: string; body?: unknown; requestId?: string; idempotent?: boolean } = {}) {
  try {
    return await httpJson<T>(`${config.trackingUrl}${path}`, {
      service: 'tracking-service', method: o.method, body: o.body, requestId: o.requestId,
      headers: { 'x-internal-key': config.internalKey }, timeoutMs: 3000, idempotent: o.idempotent,
    });
  } catch (e) {
    if (e instanceof UpstreamError && e.status && e.status >= 400 && e.status < 500 && e.status !== 429) {
      throw new HttpError(e.status === 404 ? 404 : 422, (e.body as any)?.detail?.code ?? 'TRACKING_REJECTED', (e.body as any)?.detail?.message ?? 'Tracking service rejected the request', (e.body as any)?.detail);
    }
    throw new HttpError(503, 'TRACKING_UNAVAILABLE', 'Tracking is temporarily unavailable. Please retry.');
  }
}

const eventSchema = z.object({
  eventId: z.string().min(1).max(100),
  vehicleId: uuid.optional(),
  shipmentId: uuid.optional(),
  lat, lng,
  speedKph: z.number().min(0).max(300).optional(),
  recordedAt: z.string().datetime(),
  source: z.enum(['device', 'simulator']).default('device'),
});

/** Driver submits GPS for the vehicle they are currently assigned to. Dispatchers may not forge driver GPS. */
trackingRouter.post('/events', requireRole('driver'), async (req, res) => {
  const b = body(req, eventSchema);
  const d = await driverOf(pool, req.user!.id);
  if (!d) throw forbidden('No driver profile');
  const active = (await pool.query(`SELECT vehicle_id FROM assignments WHERE driver_id=$1 AND status='active' LIMIT 1`, [d.id])).rows[0];
  const vehicleId = active?.vehicle_id;
  if (!vehicleId) throw forbidden('You have no active assignment; GPS submission is not permitted');
  if (b.vehicleId && b.vehicleId !== vehicleId) throw forbidden('You may only submit GPS for your assigned vehicle');
  if (b.shipmentId) {
    const ok = await pool.query(`SELECT 1 FROM assignments WHERE driver_id=$1 AND shipment_id=$2 AND status='active'`, [d.id, b.shipmentId]);
    if (!ok.rowCount) throw forbidden('You are not assigned to that shipment');
  }
  const out = await tracking('/v1/events', {
    method: 'POST', requestId: req.requestId, idempotent: true, // event_id makes ingestion idempotent => safe to retry
    body: { event_id: b.eventId, vehicle_id: vehicleId, driver_id: d.id, shipment_id: b.shipmentId ?? null, lat: b.lat, lng: b.lng, speed_kph: b.speedKph ?? null, recorded_at: b.recordedAt, source: b.source },
  });
  res.status(out.status === 'duplicate' ? 200 : 202).json({ data: out });
});

/** Fleet-wide latest positions (dispatch map). */
trackingRouter.get('/vehicles/latest', requireRole('dispatcher', 'fleet_admin'), async (req, res) => {
  const out = await tracking<any>('/v1/latest', { requestId: req.requestId });
  const v = (await pool.query(`SELECT id,plate,type,status FROM vehicles`)).rows;
  const m = new Map(v.map((x) => [x.id, x]));
  res.json({ data: out.items.map((i: any) => ({ ...i, vehicle: m.get(i.vehicle_id) ?? null })) });
});

async function vehicleForShipment(shipmentId: string) {
  const r = await pool.query(`SELECT vehicle_id FROM assignments WHERE shipment_id=$1 AND status IN ('active','completed') ORDER BY created_at DESC LIMIT 1`, [shipmentId]);
  return r.rows[0]?.vehicle_id as string | undefined;
}

/** Latest location of a shipment's vehicle. Customers get ONLY the latest point and only while in motion. */
trackingRouter.get('/shipments/:id/location', async (req, res) => {
  const s = await visibleShipment(pool, req.user!, idParam(req));
  const vid = await vehicleForShipment(s.id);
  const live = ['dispatched', 'in_transit', 'arrived_at_stop', 'out_for_delivery', 'delayed'].includes(s.status);
  if (!vid || (req.user!.role === 'customer' && !live)) return void res.json({ data: null, meta: { reason: 'no live location available' } });
  const out = await tracking<any>(`/v1/latest/${vid}`, { requestId: req.requestId }).catch((e) => { if (e.status === 404) return null; throw e; });
  res.json({ data: out && { lat: out.lat, lng: out.lng, recordedAt: out.recorded_at, speedKph: req.user!.role === 'customer' ? undefined : out.speed_kph } });
});

/** Raw GPS history is sensitive (driver movement). Dispatcher / fleet admin only. */
trackingRouter.get('/shipments/:id/history', requireRole('dispatcher', 'fleet_admin'), async (req, res) => {
  const id = idParam(req);
  const exists = await pool.query('SELECT 1 FROM shipments WHERE id=$1', [id]);
  if (!exists.rowCount) throw notFound('Shipment not found');
  const limit = Math.min(Number(req.query.limit ?? 500) || 500, 2000);
  const out = await tracking<any>(`/v1/history?shipment_id=${id}&limit=${limit}`, { requestId: req.requestId });
  res.json({ data: out.items });
});

trackingRouter.get('/vehicles/:id/history', requireRole('dispatcher', 'fleet_admin'), async (req, res) => {
  const id = idParam(req);
  const limit = Math.min(Number(req.query.limit ?? 500) || 500, 2000);
  const out = await tracking<any>(`/v1/history?vehicle_id=${id}&limit=${limit}`, { requestId: req.requestId });
  res.json({ data: out.items });
});

trackingRouter.get('/shipments/:id/eta', async (req, res) => {
  const s = await visibleShipment(pool, req.user!, idParam(req));
  const vid = await vehicleForShipment(s.id);
  if (!vid) return void res.json({ data: null, meta: { reason: 'shipment not assigned' } });
  const out = await tracking<any>('/v1/eta', {
    method: 'POST', requestId: req.requestId, idempotent: true,
    body: { shipment_id: s.id, vehicle_id: vid, stops: [{ lat: s.delivery_lat, lng: s.delivery_lng }], window_end: s.window_end },
  }).catch((e) => { if (e.status === 404 || e.status === 422) return null; throw e; });
  res.json({ data: out, meta: { note: 'Estimate from straight-line distance and recent speed; no live traffic data.' } });
});

trackingRouter.get('/report', requireRole('dispatcher', 'fleet_admin'), async (req, res) => {
  res.json({ data: await tracking('/v1/reports/fleet', { requestId: req.requestId }) });
});
