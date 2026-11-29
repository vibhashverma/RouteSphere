import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockMapsState, mockNotifyState } from '../src/integrations/index.js';
import { claim, complete, fail, recoverStuck } from '../src/lib/jobs.js';
import { detectDelays, runOnce } from '../src/worker/handlers.js';
import { as, http, ids, mockUpstream, newShipment, newVehicle, one, pool, readyShipment, setStatus, USERS } from './helpers.js';
import { beforeEach as _be } from 'vitest';
import { resetFleet as _rf } from './helpers.js';
_be(_rf);
import { config } from '../src/config.js';

afterEach(() => { vi.restoreAllMocks(); mockNotifyState.outage = false; mockNotifyState.failNext = 0; mockMapsState.forceOutage = false; mockMapsState.limitPerMin = 60; mockMapsState.callsInWindow = 0; });
const drain = async () => { while (await runOnce()) { /* process all due jobs */ } };

describe('notifications & worker (retry-safe, idempotent)', () => {
  it('status change writes in-app + email notifications; worker delivers email exactly once', async () => {
    mockNotifyState.sent.length = 0;
    const id = await newShipment();
    await drain();
    const rows = (await pool.query(`SELECT channel,status FROM notifications WHERE shipment_id=$1 ORDER BY channel`, [id])).rows;
    expect(rows).toEqual([{ channel: 'email', status: 'sent' }, { channel: 'in_app', status: 'sent' }]);
    const key = (await one(`SELECT idempotency_key k FROM notifications WHERE shipment_id=$1 AND channel='email'`, [id])).k;
    expect(mockNotifyState.sent.filter((m) => m.idempotencyKey === key).length).toBe(1);
  });
  it('transient provider failures are retried with backoff and then succeed', async () => {
    const id = await newShipment();
    mockNotifyState.failNext = 2;
    const job = await one(`SELECT id FROM jobs WHERE payload->>'notificationId' = (SELECT id::text FROM notifications WHERE shipment_id=$1 AND channel='email')`, [id]);
    for (let i = 0; i < 3; i++) {
      await pool.query(`UPDATE jobs SET run_at=now() WHERE id=$1`, [job.id]);
      await drain();
    }
    expect((await one('SELECT status,attempts FROM jobs WHERE id=$1', [job.id]))).toMatchObject({ status: 'done', attempts: 3 });
    expect((await one(`SELECT status FROM notifications WHERE shipment_id=$1 AND channel='email'`, [id])).status).toBe('sent');
  });
  it('provider outage -> job dead-lettered -> controlled retry after recovery (no duplicate send)', async () => {
    mockNotifyState.sent.length = 0;
    const id = await newShipment();
    const job = await one(`SELECT id FROM jobs WHERE payload->>'notificationId' = (SELECT id::text FROM notifications WHERE shipment_id=$1 AND channel='email')`, [id]);
    await pool.query(`UPDATE jobs SET max_attempts=2 WHERE id=$1`, [job.id]);
    const f = await as(USERS.fleet);
    await http().post('/api/v1/admin/integrations/fault').set(f).send({ notifyOutage: true });
    for (let i = 0; i < 2; i++) { await pool.query(`UPDATE jobs SET run_at=now() WHERE id=$1`, [job.id]); await drain(); }
    expect((await one('SELECT status FROM jobs WHERE id=$1', [job.id])).status).toBe('dead');
    expect((await one(`SELECT status FROM notifications WHERE shipment_id=$1 AND channel='email'`, [id])).status).toBe('dead');
    const dead = await http().get('/api/v1/admin/jobs?status=dead').set(f);
    expect(dead.body.data.map((j: any) => String(j.id))).toContain(String(job.id));
    await http().post('/api/v1/admin/integrations/fault').set(f).send({ notifyOutage: false });
    expect((await http().post(`/api/v1/admin/jobs/${job.id}/retry`).set(f)).status).toBe(200);
    await drain();
    expect((await one(`SELECT status FROM notifications WHERE shipment_id=$1 AND channel='email'`, [id])).status).toBe('sent');
    expect(mockNotifyState.sent.length).toBe(1);
    expect((await http().post(`/api/v1/admin/jobs/${job.id}/retry`).set(f)).status).toBe(404); // already done: not retryable twice
  });
  it('jobs orphaned by a crashed worker are recovered; claim is exclusive', async () => {
    await pool.query(`INSERT INTO jobs(queue,payload) VALUES ('t','{}')`);
    const [a, b] = await Promise.all([claim('t'), claim('t')]);
    expect([a, b].filter(Boolean).length).toBe(1);
    await pool.query(`UPDATE jobs SET locked_at = now() - interval '1 hour' WHERE queue='t' AND status='running'`);
    expect(await recoverStuck(300)).toBeGreaterThanOrEqual(1);
    const again = await claim('t');
    expect(again).toBeTruthy(); await complete(again!.id);
    void fail;
  });
  it('customers read their own notifications only', async () => {
    const id = await newShipment({ customer: USERS.customer });
    const mine = await http().get('/api/v1/notifications?channel=in_app&limit=100').set(await as(USERS.customer));
    expect(mine.body.data.some((n: any) => n.shipment_id === id)).toBe(true);
    const theirs = await http().get('/api/v1/notifications?channel=in_app&limit=100').set(await as(USERS.customer2));
    expect(theirs.body.data.some((n: any) => n.shipment_id === id)).toBe(false);
    const nid = mine.body.data.find((n: any) => n.shipment_id === id).id;
    expect((await http().post(`/api/v1/notifications/${nid}/read`).set(await as(USERS.customer2))).status).toBe(404);
    expect((await http().post(`/api/v1/notifications/${nid}/read`).set(await as(USERS.customer))).status).toBe(204);
  });
});

describe('delayed shipment detection', () => {
  async function moving(driver = USERS.driver1) {
    const s = await readyShipment(); const v = await newVehicle(500);
    await http().post('/api/v1/dispatch/assign').set(await as(USERS.dispatcher)).send({ shipmentId: s, driverId: await ids.driver(driver), vehicleId: v });
    await http().post('/api/v1/dispatch/dispatch').set(await as(USERS.dispatcher)).send({ shipmentId: s });
    await setStatus(s, driver, 'in_transit');
    return s;
  }
  it('window passed -> delayed once (idempotent across sweeps), customer + dispatchers notified', async () => {
    const s = await moving();
    await pool.query(`UPDATE shipments SET window_start = now() - interval '2 hours', window_end = now() - interval '1 minute' WHERE id=$1`, [s]);
    mockUpstream(() => ({ body: {} }));
    await detectDelays(); await detectDelays();
    expect((await one('SELECT status FROM shipments WHERE id=$1', [s])).status).toBe('delayed');
    expect((await one(`SELECT count(*)::int n FROM shipment_status_history WHERE shipment_id=$1 AND to_status='delayed'`, [s])).n).toBe(1);
    expect((await one(`SELECT count(*)::int n FROM notifications WHERE shipment_id=$1 AND kind='shipment.delayed' AND channel='in_app'`, [s])).n).toBe(3); // customer + 2 dispatchers
  });
  it('ETA later than window end -> delayed; tracking outage does not break the sweep', async () => {
    const s = await moving();
    mockUpstream(() => ({ body: { late: true, eta: '2099-01-01T00:00:00Z' } }));
    await detectDelays();
    expect((await one('SELECT status FROM shipments WHERE id=$1', [s])).status).toBe('delayed');
    const s2 = await moving(USERS.driver2);
    mockUpstream(() => { throw new Error('tracking down'); });
    await expect(detectDelays()).resolves.not.toThrow();
    expect((await one('SELECT status FROM shipments WHERE id=$1', [s2])).status).toBe('in_transit');
  });
});

describe('integrations (all mocks)', () => {
  it('geocoding is deterministic; reports provider as mock; validates input', async () => {
    const d = await as(USERS.dispatcher);
    const a = await http().get('/api/v1/maps/geocode?q=Some%20Unknown%20Street%2042').set(d);
    const b = await http().get('/api/v1/maps/geocode?q=Some%20Unknown%20Street%2042').set(d);
    expect(a.body.data).toEqual(b.body.data); expect(a.body.data.mock).toBe(true);
    expect((await http().get('/api/v1/maps/geocode?q=MG%20Road').set(d)).body.data.confidence).toBe(0.9);
    expect((await http().get('/api/v1/maps/geocode?q=a').set(d)).status).toBe(400);
  });
  it('provider rate limit -> 429 with Retry-After; provider outage -> 503 safe message', async () => {
    const d = await as(USERS.dispatcher);
    mockMapsState.limitPerMin = 1; mockMapsState.callsInWindow = 0;
    await http().get('/api/v1/maps/geocode?q=Rate%20Limit%20Street%201').set(d);
    const r = await http().get('/api/v1/maps/geocode?q=Rate%20Limit%20Street%202').set(d);
    expect(r.status).toBe(429); expect(r.headers['retry-after']).toBe('30');
    mockMapsState.forceOutage = true;
    const o = await http().get('/api/v1/maps/geocode?q=Outage%20Street%203').set(d);
    expect(o.status).toBe(503); expect(JSON.stringify(o.body)).not.toMatch(/simulated|upstream/i);
  });
  const sign = (raw: string, ts = String(Math.floor(Date.now() / 1000)), secret = config.webhookSecret) => ({
    'x-routesphere-timestamp': ts, 'x-routesphere-signature': createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex'), 'content-type': 'application/json',
  });
  it('webhook: valid signature accepted, duplicate event ignored', async () => {
    const raw = JSON.stringify({ id: 'evt-' + Date.now(), type: 'label.printed', data: { x: 1 } });
    const a = await http().post('/api/v1/webhooks/carrier').set(sign(raw)).send(raw);
    expect(a.status).toBe(200); expect(a.body.data.duplicate).toBe(false);
    const b = await http().post('/api/v1/webhooks/carrier').set(sign(raw)).send(raw);
    expect(b.body.data.duplicate).toBe(true);
  });
  it('webhook: bad signature, tampered body, stale timestamp, missing headers -> 401; bad payload -> 400', async () => {
    const raw = JSON.stringify({ id: 'evt-x', type: 't' });
    expect((await http().post('/api/v1/webhooks/carrier').set(sign(raw, undefined, 'wrong-secret')).send(raw)).status).toBe(401);
    expect((await http().post('/api/v1/webhooks/carrier').set(sign(raw)).send(raw.replace('evt-x', 'evt-y'))).status).toBe(401);
    expect((await http().post('/api/v1/webhooks/carrier').set(sign(raw, String(Math.floor(Date.now() / 1000) - 3600))).send(raw)).status).toBe(401);
    expect((await http().post('/api/v1/webhooks/carrier').set('content-type', 'application/json').send(raw)).status).toBe(401);
    const bad = '{"nope":1}';
    expect((await http().post('/api/v1/webhooks/carrier').set(sign(bad)).send(bad)).status).toBe(400);
  });
  it('integration info labels every provider as a mock', async () => {
    const r = await http().get('/api/v1/admin/integrations').set(await as(USERS.dispatcher));
    expect(r.body.data.maps.real).toBe(false); expect(r.body.data.notifications.real).toBe(false); expect(r.body.data.shippingLabels.real).toBe(false);
  });
});

describe('route planning (route service mocked at the HTTP boundary)', () => {
  const canned = (ids_: string[]) => ({ sequence: ids_.map((id, i) => ({ id, lat: 12.97 + i * 0.01, lng: 77.59, arrival: new Date().toISOString() })), unserved: [], total_distance_km: 12.3, total_duration_min: 45, total_load_kg: 20, algorithm: 'mock-algo', warnings: [] });
  const body = async (shipmentIds: string[], vehicleId: string) => ({ warehouseId: await ids.warehouseN(), vehicleId, shipmentIds });

  it('plans, persists, and assigns a whole route atomically', async () => {
    const [a, b] = [await readyShipment(), await readyShipment()]; const v = await newVehicle(500);
    mockUpstream(() => ({ body: canned([a, b]) }));
    const d = await as(USERS.dispatcher);
    const p = await http().post('/api/v1/routes/plans').set(d).send(await body([a, b], v));
    expect(p.status).toBe(201);
    expect((await one('SELECT count(*)::int n FROM route_stops WHERE route_plan_id=$1', [p.body.data.planId])).n).toBe(2);
    const asg = await http().post(`/api/v1/routes/plans/${p.body.data.planId}/assign`).set(d).send({ driverId: await ids.driver(USERS.driver1) });
    expect(asg.body.data.assigned).toBe(2);
    expect((await one(`SELECT count(*)::int n FROM shipments WHERE id = ANY($1) AND status='assigned'`, [[a, b]])).n).toBe(2);
  });
  it('route assignment is all-or-nothing when capacity is exceeded', async () => {
    const [a, b] = [await readyShipment({ weight: 60 }), await readyShipment({ weight: 60 })]; const v = await newVehicle(100);
    mockUpstream(() => ({ body: canned([a, b]) }));
    const d = await as(USERS.dispatcher);
    const p = await http().post('/api/v1/routes/plans').set(d).send(await body([a, b], v));
    const asg = await http().post(`/api/v1/routes/plans/${p.body.data.planId}/assign`).set(d).send({ driverId: await ids.driver(USERS.driver2) });
    expect(asg.status).toBe(422);
    expect((await one(`SELECT count(*)::int n FROM assignments WHERE shipment_id = ANY($1)`, [[a, b]])).n).toBe(0);
    expect((await one(`SELECT count(*)::int n FROM shipments WHERE id = ANY($1) AND status='ready_for_dispatch'`, [[a, b]])).n).toBe(2);
  });
  it('route-service outage -> retried then 503; input rejection -> 422; nothing persisted', async () => {
    const a = await readyShipment(); const v = await newVehicle(500); const d = await as(USERS.dispatcher);
    const before = (await one('SELECT count(*)::int n FROM route_plans')).n;
    let calls = 0;
    mockUpstream(() => { calls++; return { status: 503, body: { detail: 'down' } }; });
    const r = await http().post('/api/v1/routes/plans').set(d).send(await body([a], v));
    expect(r.status).toBe(503); expect(r.body.error.code).toBe('ROUTE_SERVICE_UNAVAILABLE'); expect(calls).toBe(2); // 1 try + 1 retry (bounded after INCIDENT 3)
    vi.restoreAllMocks();
    mockUpstream(() => ({ status: 422, body: { detail: [{ msg: 'bad' }] } }));
    expect((await http().post('/api/v1/routes/plans').set(d).send(await body([a], v))).status).toBe(422);
    expect((await one('SELECT count(*)::int n FROM route_plans')).n).toBe(before);
  });
  it('rejects shipments that are not ready, unknown shipments, and non-dispatchers', async () => {
    const created = await newShipment(); const v = await newVehicle(500); const d = await as(USERS.dispatcher);
    mockUpstream(() => ({ body: canned([created]) }));
    expect((await http().post('/api/v1/routes/plans').set(d).send(await body([created], v))).body.error.code).toBe('SHIPMENT_NOT_READY');
    expect((await http().post('/api/v1/routes/plans').set(d).send(await body(['00000000-0000-4000-8000-000000000000'], v))).body.error.code).toBe('INVALID_SHIPMENT');
    expect((await http().post('/api/v1/routes/plans').set(await as(USERS.fleet)).send(await body([created], v))).status).toBe(403);
  });
});
