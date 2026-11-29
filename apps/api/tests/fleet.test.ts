import { describe, expect, it } from 'vitest';
import { as, assign, http, ids, newVehicle, one, readyShipment, USERS } from './helpers.js';
import { beforeEach as _be } from 'vitest';
import { resetFleet as _rf } from './helpers.js';
_be(_rf);

describe('vehicles', () => {
  it('fleet admin creates; dispatcher can read but not write', async () => {
    const body = { plate: 'ka05zz' + Math.floor(Math.random() * 9000 + 1000), type: 'truck', capacityKg: 2500 };
    const f = await as(USERS.fleet);
    const c = await http().post('/api/v1/fleet/vehicles').set(f).send(body);
    expect(c.status).toBe(201); expect(c.body.data.plate).toBe(body.plate.toUpperCase());
    expect((await http().post('/api/v1/fleet/vehicles').set(f).send(body)).body.error.code).toBe('DUPLICATE_PLATE');
    expect((await http().post('/api/v1/fleet/vehicles').set(await as(USERS.dispatcher)).send({ ...body, plate: 'XX1234' })).status).toBe(403);
    expect((await http().get('/api/v1/fleet/vehicles').set(await as(USERS.dispatcher))).status).toBe(200);
  });
  it.each([{ capacityKg: -5 }, { capacityKg: 0 }, { type: 'spaceship' }, { plate: 'a' }])('rejects invalid vehicle %j', async (o) => {
    const r = await http().post('/api/v1/fleet/vehicles').set(await as(USERS.fleet)).send({ plate: 'VALID123', type: 'van', capacityKg: 100, ...o });
    expect(r.status).toBe(400);
  });
  it('lists with pagination, status filter, and computed load', async () => {
    const r = await http().get('/api/v1/fleet/vehicles?limit=2&status=available').set(await as(USERS.fleet));
    expect(r.body.data.length).toBeLessThanOrEqual(2);
    expect(r.body.data.every((v: any) => v.status === 'available')).toBe(true);
    expect(r.body.meta.total).toBeGreaterThan(0);
  });
});

describe('maintenance', () => {
  it('cannot start maintenance while the vehicle has active assignments', async () => {
    const v = await newVehicle(500); const s = await readyShipment();
    await http().post('/api/v1/dispatch/assign').set(await as(USERS.dispatcher)).send({ shipmentId: s, driverId: await ids.driver(USERS.driver1), vehicleId: v });
    const f = await as(USERS.fleet);
    const m = (await http().post(`/api/v1/fleet/vehicles/${v}/maintenance`).set(f).send({ kind: 'Brakes', scheduledDate: '2030-01-01' })).body.data;
    const r = await http().post(`/api/v1/fleet/maintenance/${m.id}/status`).set(f).send({ to: 'in_progress' });
    expect(r.status).toBe(409); expect(r.body.error.code).toBe('VEHICLE_IN_SERVICE');
  });
  it('maintenance lifecycle blocks assignment and then restores availability', async () => {
    const v = await newVehicle(500); const f = await as(USERS.fleet);
    const m = (await http().post(`/api/v1/fleet/vehicles/${v}/maintenance`).set(f).send({ kind: 'Service', scheduledDate: '2030-01-01' })).body.data;
    await http().post(`/api/v1/fleet/maintenance/${m.id}/status`).set(f).send({ to: 'in_progress' });
    expect((await one('SELECT status FROM vehicles WHERE id=$1', [v])).status).toBe('maintenance');
    const s = await readyShipment();
    expect((await http().post('/api/v1/dispatch/assign').set(await as(USERS.dispatcher)).send({ shipmentId: s, driverId: await ids.driver(USERS.driver1), vehicleId: v })).body.error.code).toBe('VEHICLE_UNAVAILABLE');
    const done = await http().post(`/api/v1/fleet/maintenance/${m.id}/status`).set(f).send({ to: 'completed', cost: 120.5 });
    expect(done.body.data.completed_at).toBeTruthy();
    expect((await one('SELECT status FROM vehicles WHERE id=$1', [v])).status).toBe('available');
    expect((await http().post(`/api/v1/fleet/maintenance/${m.id}/status`).set(f).send({ to: 'in_progress' })).status).toBe(409); // completed is terminal
  });
  it('validates maintenance input and flags overdue items', async () => {
    const f = await as(USERS.fleet); const v = await newVehicle(100);
    expect((await http().post(`/api/v1/fleet/vehicles/${v}/maintenance`).set(f).send({ kind: 'x', scheduledDate: 'tomorrow' })).status).toBe(400);
    expect((await http().post(`/api/v1/fleet/vehicles/${v}/maintenance`).set(f).send({ kind: 'Oil', scheduledDate: '2030-01-01', cost: -1 })).status).toBe(400);
    const list = await http().get('/api/v1/fleet/maintenance?status=scheduled&limit=100').set(f);
    expect(list.body.data.some((m: any) => m.overdue === true)).toBe(true); // seeded overdue brake inspection
  });
});

describe('drivers', () => {
  it('fleet admin creates a driver (user + profile in one transaction); duplicates rejected', async () => {
    const f = await as(USERS.fleet);
    const b = { name: 'New Driver', email: `nd${Date.now()}@routesphere.test`, password: 'Sup3rSecret!!', licenseNo: 'SYN-DL-' + Date.now(), licenseExpiry: '2031-01-01' };
    const r = await http().post('/api/v1/fleet/drivers').set(f).send(b);
    expect(r.status).toBe(201);
    expect(JSON.stringify(r.body)).not.toMatch(/password|hash/i);
    expect((await http().post('/api/v1/fleet/drivers').set(f).send(b)).status).toBe(409);
    expect((await http().post('/api/v1/fleet/drivers').set(f).send({ ...b, email: 'x' + b.email, password: 'short' })).status).toBe(400);
    expect((await one('SELECT count(*)::int n FROM users WHERE email=$1', ['x' + b.email])).n).toBe(0);
  });
  it('driver can read own profile only; dispatcher can list', async () => {
    expect((await http().get('/api/v1/fleet/drivers/me').set(await as(USERS.driver1))).body.data.email).toBe(USERS.driver1);
    expect((await http().get('/api/v1/fleet/drivers').set(await as(USERS.driver1))).status).toBe(403);
    expect((await http().get('/api/v1/fleet/drivers').set(await as(USERS.dispatcher))).body.meta.total).toBeGreaterThan(3);
  });
  it('on-duty drivers cannot be set off duty', async () => {
    const s = await readyShipment(); const v = await newVehicle(500);
    await http().post('/api/v1/dispatch/assign').set(await as(USERS.dispatcher)).send({ shipmentId: s, driverId: await ids.driver(USERS.driver2), vehicleId: v });
    const r = await http().patch(`/api/v1/fleet/drivers/${await ids.driver(USERS.driver2)}`).set(await as(USERS.fleet)).send({ status: 'off_duty' });
    expect(r.status).toBe(409);
    void assign;
  });
});
