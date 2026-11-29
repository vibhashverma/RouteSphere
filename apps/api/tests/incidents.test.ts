/**
 * Regression tests for the incident drills (docs/incidents/*.md). Each block names the incident it guards.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../src/config.js';
import { mockNotifyState, setFlag } from '../src/integrations/index.js';
import { httpJson } from '../src/lib/http.js';
import { backlog } from '../src/lib/jobs.js';
import { detectSilentVehicles, runBatch, runOnce } from '../src/worker/handlers.js';
import { as, http as api, ids, mockUpstream, newShipment, newVehicle, one, pool, readyShipment, resetFleet, setStatus, USERS } from './helpers.js';

beforeEach(resetFleet);
afterEach(async () => { vi.restoreAllMocks(); await setFlag('notify.outage', false); mockNotifyState.sent.length = 0; });

async function moving(driver: string) {
  const s = await readyShipment(); const v = await newVehicle(500);
  await api().post('/api/v1/dispatch/assign').set(await as(USERS.dispatcher)).send({ shipmentId: s, driverId: await ids.driver(driver), vehicleId: v });
  await api().post('/api/v1/dispatch/dispatch').set(await as(USERS.dispatcher)).send({ shipmentId: s });
  await setStatus(s, driver, 'in_transit');
  return { s, v };
}

describe('INCIDENT 2 — delayed tracking (silent vehicle) is detected and alerted', () => {
  it('raises one alert per dispatcher for a stale vehicle, de-duplicated across sweeps', async () => {
    const { v } = await moving(USERS.driver1);
    mockUpstream(() => ({ body: { items: [{ vehicle_id: v, age_sec: 3600 }] } }));
    const first = await detectSilentVehicles(); const second = await detectSilentVehicles();
    expect(first).toBe(2); expect(second).toBe(0);
    expect((await one(`SELECT count(*)::int n FROM notifications WHERE kind='tracking.silent' AND body LIKE '%' || (SELECT plate FROM vehicles WHERE id=$1) || '%'`, [v])).n).toBe(2);
  });
  it('treats a vehicle with NO fix at all as silent, and a fresh fix as healthy', async () => {
    const a = await moving(USERS.driver2); const b = await moving(USERS.driver3);
    mockUpstream(() => ({ body: { items: [{ vehicle_id: b.v, age_sec: 20 }] } }));
    await detectSilentVehicles();
    const plate = (id: string) => one('SELECT plate FROM vehicles WHERE id=$1', [id]).then((r) => r.plate);
    expect((await one(`SELECT count(*)::int n FROM notifications WHERE kind='tracking.silent' AND body LIKE $1`, [`%${await plate(a.v)}%`])).n).toBe(2);
    expect((await one(`SELECT count(*)::int n FROM notifications WHERE kind='tracking.silent' AND body LIKE $1`, [`%${await plate(b.v)}%`])).n).toBe(0);
    expect(a.s).toBeTruthy();
  });
  it('an unreachable tracking service does not crash the sweep or raise false alarms', async () => {
    await moving(USERS.driver1);
    mockUpstream(() => { throw new Error('ECONNREFUSED'); });
    await expect(detectSilentVehicles(new Date(Date.now() + 7 * 3600_000))).resolves.toBe(0);
  });
});

describe('INCIDENT 3 — route calculation failure: a HUNG dependency must not hold the request open', () => {
  let server: http.Server; let port: number; const saved = { url: config.routeUrl, t: config.routeTimeoutMs };
  beforeEach(async () => {
    server = http.createServer(() => { /* accept the connection, never answer */ });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r)); port = (server.address() as AddressInfo).port;
    config.routeUrl = `http://127.0.0.1:${port}`; config.routeTimeoutMs = 300;
  });
  afterEach(async () => { config.routeUrl = saved.url; config.routeTimeoutMs = saved.t; server.closeAllConnections(); await new Promise((r) => server.close(r)); });

  it('plan request fails fast with 503 (bounded by timeout x 1.5), not timeout x attempts', async () => {
    const s = await readyShipment(); const v = await newVehicle(500);
    const t0 = Date.now();
    const r = await api().post('/api/v1/routes/plans').set(await as(USERS.dispatcher)).send({ warehouseId: await ids.warehouseN(), vehicleId: v, shipmentIds: [s] });
    const ms = Date.now() - t0;
    expect(r.status).toBe(503); expect(r.body.error.code).toBe('ROUTE_SERVICE_UNAVAILABLE');
    expect(ms).toBeLessThan(1200);
    expect(JSON.stringify(r.body)).not.toContain('127.0.0.1');
  });
  it('httpJson honours deadlineMs across retries', async () => {
    const t0 = Date.now();
    await expect(httpJson(`http://127.0.0.1:${port}/x`, { service: 'x', timeoutMs: 200, retries: 5, idempotent: true, deadlineMs: 500 })).rejects.toBeTruthy();
    expect(Date.now() - t0).toBeLessThan(1200);
  });
});

describe('INCIDENT 4 — queue backlog is visible and drains with bounded parallelism, exactly-once sends', () => {
  async function seedBacklog(n: number, ageSec: number) {
    const uid = await ids.user(USERS.customer);
    for (let i = 0; i < n; i++) {
      const k = `backlog-test:${Date.now()}:${i}`;
      const nid = (await one(`INSERT INTO notifications(user_id,kind,channel,title,body,status,idempotency_key) VALUES ($1,'t','email','Backlog test','b','pending',$2) RETURNING id`, [uid, k])).id;
      await pool.query(`INSERT INTO jobs(queue,payload,run_at) VALUES ('notify',$1, now() - ($2 || ' seconds')::interval)`, [JSON.stringify({ notificationId: nid }), String(ageSec)]);
    }
  }
  it('reports queue depth and oldest-job age in /metrics, then drains to zero with no duplicate sends', async () => {
    while (await runOnce()) { /* clear leftovers from earlier tests */ }
    mockNotifyState.sent.length = 0; // ignore emails sent while draining leftovers
    await seedBacklog(40, 120);
    const b = (await backlog()).find((x) => x.queue === 'notify')!;
    expect(b.due).toBe(40); expect(b.oldest_age_sec).toBeGreaterThanOrEqual(119);
    const m = (await api().get('/metrics')).text;
    expect(m).toMatch(/routesphere_jobs_due\{queue="notify"\} 40/);
    expect(m).toMatch(/routesphere_jobs_oldest_age_seconds\{queue="notify"\} 1[2-9]\d/);
    const t0 = Date.now();
    expect(await runBatch(5)).toBe(40);
    const keys = mockNotifyState.sent.map((x) => x.idempotencyKey);
    expect(new Set(keys).size).toBe(keys.length); expect(keys.length).toBe(40);
    expect(((await backlog()).find((x) => x.queue === 'notify')?.due ?? 0)).toBe(0);
    expect(Date.now() - t0).toBeLessThan(15000);
  });
  it('during a provider outage the backlog grows visibly but nothing is lost; recovery drains it', async () => {
    while (await runOnce()) { /* clear */ }
    await seedBacklog(10, 5);
    await setFlag('notify.outage', true);                 // shared DB flag => also honoured by a separate worker process
    await runBatch(5);
    expect((await one(`SELECT count(*)::int n FROM jobs WHERE queue='notify' AND status='queued' AND attempts=1`)).n).toBe(10); // retried later with backoff
    expect(mockNotifyState.sent.length).toBe(0);
    await setFlag('notify.outage', false);
    await pool.query(`UPDATE jobs SET run_at=now() WHERE queue='notify' AND status='queued'`);
    expect(await runBatch(5)).toBe(10);
    expect(mockNotifyState.sent.length).toBe(10);
  });
});

describe('INCIDENT 5 — notification outage: core flow unaffected, email degraded then recovered', () => {
  it('shipment creation + in-app alerts succeed while the email provider is down; failed emails are retried after recovery', async () => {
    while (await runOnce()) { /* clear */ }
    await setFlag('notify.outage', true);
    const id = await newShipment();
    await runBatch(2);
    const rows = (await pool.query(`SELECT channel,status FROM notifications WHERE shipment_id=$1 ORDER BY channel`, [id])).rows;
    expect(rows).toEqual([{ channel: 'email', status: 'failed' }, { channel: 'in_app', status: 'sent' }]);   // customer still sees the in-app update
    expect((await api().get(`/api/v1/shipments/${id}`).set(await as(USERS.customer))).status).toBe(200);
    await setFlag('notify.outage', false);
    await pool.query(`UPDATE jobs SET run_at=now() WHERE status='queued'`);
    await runBatch(2);
    expect((await one(`SELECT status FROM notifications WHERE shipment_id=$1 AND channel='email'`, [id])).status).toBe('sent');
  });
});
