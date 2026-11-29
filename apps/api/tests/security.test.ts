import { afterEach, describe, expect, it, vi } from 'vitest';
import { as, assign, http, ids, mockUpstream, newVehicle, one, pool, readyShipment, setStatus, USERS } from './helpers.js';
import { beforeEach as _be } from 'vitest';
import { resetFleet as _rf } from './helpers.js';
_be(_rf);

afterEach(() => vi.restoreAllMocks());
const ALL = Object.values(USERS);
const roleOf = (email: string) => (email.startsWith('dispatcher') ? 'dispatcher' : email.startsWith('fleet') ? 'fleet' : email.startsWith('warehouse') ? 'warehouse' : email.startsWith('customer') ? 'customer' : 'driver');

describe('RBAC matrix (server-side)', () => {
  const m: [string, string, string[]][] = [
    ['GET', '/api/v1/fleet/vehicles', ['dispatcher', 'fleet']],
    ['GET', '/api/v1/fleet/drivers', ['dispatcher', 'fleet']],
    ['GET', '/api/v1/fleet/maintenance', ['dispatcher', 'fleet']],
    ['GET', '/api/v1/analytics/summary', ['dispatcher', 'fleet', 'warehouse']],
    ['GET', '/api/v1/admin/jobs', ['dispatcher', 'fleet']],
    ['GET', '/api/v1/admin/audit', ['dispatcher', 'fleet']],
    ['GET', '/api/v1/routes/plans', ['dispatcher', 'fleet']],
    ['GET', '/api/v1/tracking/vehicles/latest', ['dispatcher', 'fleet']],
    ['GET', '/api/v1/tracking/report', ['dispatcher', 'fleet']],
    ['GET', '/api/v1/dispatch/board', ['dispatcher']],
    ['GET', '/api/v1/routes/mine', ['driver']],
    ['GET', '/api/v1/maps/geocode?q=MG%20Road', ['dispatcher', 'customer', 'warehouse']],
  ];
  for (const [method, path, allowed] of m) {
    it(`${method} ${path} -> only ${allowed.join('/')}`, async () => {
      mockUpstream(() => ({ body: { items: [], vehicles_reporting: 0 } }));
      for (const email of ALL) {
        if (email === USERS.warehouse2 || email === USERS.customer2 || email === USERS.driver2 || email === USERS.driver3 || email === USERS.expired) continue;
        const r = await http().get(path).set(await as(email));
        const ok = allowed.includes(roleOf(email));
        if (ok) expect(r.status, `${email} should be allowed`).not.toBe(403);
        else expect(r.status, `${email} should be denied`).toBe(403);
      }
      expect((await http().get(path)).status).toBe(401);
    });
  }
});

describe('GPS submission authorization', () => {
  const ev = (o: object = {}) => ({ eventId: 'ev-' + Math.random().toString(36).slice(2), lat: 12.97, lng: 77.59, recordedAt: new Date().toISOString(), ...o });

  it('driver without an active assignment cannot submit GPS', async () => {
    const f = mockUpstream(() => ({ body: {} }));
    const r = await http().post('/api/v1/tracking/events').set(await as(USERS.expired)).send(ev());
    expect(r.status).toBe(403);
    expect(f).not.toHaveBeenCalled();
  });
  it('non-drivers cannot submit GPS (dispatchers cannot forge driver positions)', async () => {
    const f = mockUpstream(() => ({ body: {} }));
    for (const u of [USERS.dispatcher, USERS.customer, USERS.warehouse, USERS.fleet]) {
      expect((await http().post('/api/v1/tracking/events').set(await as(u)).send(ev())).status).toBe(403);
    }
    expect(f).not.toHaveBeenCalled();
  });
  it('driver may only submit for the vehicle/shipment they are assigned to; vehicle id comes from the server', async () => {
    const s = await readyShipment(); const v = await newVehicle(500); const other = await readyShipment(); const v2 = await newVehicle(500);
    await http().post('/api/v1/dispatch/assign').set(await as(USERS.dispatcher)).send({ shipmentId: s, driverId: await ids.driver(USERS.driver1), vehicleId: v });
    await http().post('/api/v1/dispatch/assign').set(await as(USERS.dispatcher)).send({ shipmentId: other, driverId: await ids.driver(USERS.driver2), vehicleId: v2 });
    const d1 = await as(USERS.driver1);
    const calls: any[] = [];
    mockUpstream((url, init) => { calls.push({ url, init }); return { body: { status: 'accepted', projection_updated: true } }; });
    expect((await http().post('/api/v1/tracking/events').set(d1).send(ev({ vehicleId: v2 }))).status).toBe(403);   // someone else's vehicle
    expect((await http().post('/api/v1/tracking/events').set(d1).send(ev({ shipmentId: other }))).status).toBe(403); // someone else's shipment
    expect(calls.length).toBe(0);
    const ok = await http().post('/api/v1/tracking/events').set(d1).send(ev({ shipmentId: s }));
    expect(ok.status).toBe(202);
    const sent = JSON.parse(calls[0].init.body);
    expect(sent.vehicle_id).toBe(v);
    expect(calls[0].init.headers['x-internal-key']).toBeTruthy();
  });
  it('validates coordinates before reaching the tracking service', async () => {
    const f = mockUpstream(() => ({ body: {} }));
    for (const bad of [{ lat: 91 }, { lng: 181 }, { lat: 'x' }, { speedKph: -1 }, { recordedAt: 'yesterday' }, { eventId: '' }]) {
      expect((await http().post('/api/v1/tracking/events').set(await as(USERS.driver1)).send(ev(bad))).status).toBe(400);
    }
    expect(f).not.toHaveBeenCalled();
  });
  it('maps tracking-service rejections to safe 422 and outages to 503 (no internals leaked)', async () => {
    const s = await readyShipment(); const v = await newVehicle(500);
    await assign(s, USERS.driver3, (await one('SELECT plate FROM vehicles WHERE id=$1', [v])).plate);
    mockUpstream(() => ({ status: 422, body: { detail: { code: 'implausible_jump', message: 'movement implies speed > 200 km/h' } } }));
    const r = await http().post('/api/v1/tracking/events').set(await as(USERS.driver3)).send(ev());
    expect(r.status).toBe(422); expect(r.body.error.code).toBe('implausible_jump');
    vi.restoreAllMocks();
    mockUpstream(() => ({ status: 500, body: { detail: 'Traceback (most recent call last) secret' } }));
    const down = await http().post('/api/v1/tracking/events').set(await as(USERS.driver3)).send(ev());
    expect(down.status).toBe(503);
    expect(JSON.stringify(down.body)).not.toMatch(/Traceback|secret/);
  });
});

describe('location privacy', () => {
  async function liveShipment() {
    const s = await readyShipment(); const v = await newVehicle(500);
    await http().post('/api/v1/dispatch/assign').set(await as(USERS.dispatcher)).send({ shipmentId: s, driverId: await ids.driver(USERS.driver1), vehicleId: v });
    await http().post('/api/v1/dispatch/dispatch').set(await as(USERS.dispatcher)).send({ shipmentId: s });
    return s;
  }
  const latest = { vehicle_id: 'x', lat: 12.9, lng: 77.5, speed_kph: 42, recorded_at: new Date().toISOString() };

  it('customer sees only the latest point (no speed), and only while the shipment is live', async () => {
    const s = await liveShipment();
    mockUpstream(() => ({ body: latest }));
    const r = await http().get(`/api/v1/tracking/shipments/${s}/location`).set(await as(USERS.customer));
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ lat: 12.9, lng: 77.5 });
    expect(r.body.data.speedKph).toBeUndefined();
    const dsp = await http().get(`/api/v1/tracking/shipments/${s}/location`).set(await as(USERS.dispatcher));
    expect(dsp.body.data.speedKph).toBe(42);
    await pool.query(`UPDATE shipments SET status='delivered' WHERE id=$1`, [s]);
    const after = await http().get(`/api/v1/tracking/shipments/${s}/location`).set(await as(USERS.customer));
    expect(after.body.data).toBeNull(); // no location after delivery
  });
  it("another customer cannot see a shipment's location (404)", async () => {
    const s = await liveShipment();
    mockUpstream(() => ({ body: latest }));
    expect((await http().get(`/api/v1/tracking/shipments/${s}/location`).set(await as(USERS.customer2))).status).toBe(404);
    expect((await http().get(`/api/v1/tracking/shipments/${s}/eta`).set(await as(USERS.customer2))).status).toBe(404);
  });
  it('raw GPS history is restricted to dispatcher/fleet admin (never customers, drivers, warehouse)', async () => {
    const s = await liveShipment();
    const f = mockUpstream(() => ({ body: { items: [{ lat: 1, lng: 2 }] } }));
    for (const u of [USERS.customer, USERS.driver1, USERS.warehouse]) {
      expect((await http().get(`/api/v1/tracking/shipments/${s}/history`).set(await as(u))).status).toBe(403);
      expect((await http().get(`/api/v1/tracking/vehicles/${await ids.vehicle('KA01AB1001')}/history`).set(await as(u))).status).toBe(403);
    }
    expect(f).not.toHaveBeenCalled();
    expect((await http().get(`/api/v1/tracking/shipments/${s}/history`).set(await as(USERS.dispatcher))).status).toBe(200);
    expect((await http().get(`/api/v1/tracking/shipments/${s}/history`).set(await as(USERS.fleet))).status).toBe(200);
  });
  it('customer-visible shipment payload hides driver identity', async () => {
    const s = await liveShipment();
    const r = await http().get(`/api/v1/shipments/${s}`).set(await as(USERS.customer));
    expect(JSON.stringify(r.body)).not.toMatch(/driver_id|driver_name|Ravi/);
    const d = await http().get(`/api/v1/shipments/${s}`).set(await as(USERS.dispatcher));
    expect(d.body.data.assignment.driver_name).toBeTruthy();
  });
  it('tracking outage returns 503 with a safe message, not a stack trace', async () => {
    const s = await liveShipment();
    mockUpstream(() => { throw new TypeError('fetch failed ECONNREFUSED 127.0.0.1:8001'); });
    const r = await http().get(`/api/v1/tracking/shipments/${s}/location`).set(await as(USERS.dispatcher));
    expect(r.status).toBe(503);
    expect(JSON.stringify(r.body)).not.toMatch(/ECONNREFUSED|127\.0\.0\.1/);
  });
});

describe('input hardening', () => {
  it('SQL-injection-style input is treated as data', async () => {
    const r = await http().get(`/api/v1/shipments?q=${encodeURIComponent("'; DROP TABLE shipments; --")}`).set(await as(USERS.dispatcher));
    expect(r.status).toBe(200);
    expect((await one('SELECT count(*)::int n FROM shipments')).n).toBeGreaterThan(0);
  });
  it('rejects oversized JSON bodies', async () => {
    const r = await http().post('/api/v1/auth/login').send({ email: 'a@b.co', password: 'x'.repeat(200_000) });
    expect(r.status).toBe(413);
  });
  it('audit log records status changes with request id', async () => {
    const s = await readyShipment();
    const a = await one(`SELECT request_id, actor_id FROM audit_logs WHERE entity='shipment' AND entity_id=$1 AND action='shipment.status' ORDER BY id DESC LIMIT 1`, [s]);
    expect(a.request_id).toBeTruthy(); expect(a.actor_id).toBeTruthy();
    void setStatus;
  });
});
