import request from 'supertest';
import { vi } from 'vitest';
import { createApp } from '../src/app.js';
import { pool } from '../src/db/pool.js';
import { resetLoginLimiter } from '../src/modules/auth.js';
import { DEMO_PASSWORD } from '../src/db/seed.js';

export const app = createApp();
export const http = () => request(app);
export { pool, resetLoginLimiter };

const cache = new Map<string, string>();
export async function tok(email: string) {
  if (cache.has(email)) return cache.get(email)!;
  const r = await http().post('/api/v1/auth/login').send({ email, password: DEMO_PASSWORD });
  if (r.status !== 200) throw new Error('login failed for ' + email + ': ' + JSON.stringify(r.body));
  cache.set(email, r.body.data.accessToken);
  return r.body.data.accessToken as string;
}
export const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
export const as = async (email: string) => bearer(await tok(email));

export const USERS = {
  dispatcher: 'dispatcher@routesphere.test', fleet: 'fleet@routesphere.test', warehouse: 'warehouse@routesphere.test',
  warehouse2: 'warehouse2@routesphere.test', customer: 'customer@routesphere.test', customer2: 'customer2@routesphere.test',
  driver1: 'driver1@routesphere.test', driver2: 'driver2@routesphere.test', driver3: 'driver3@routesphere.test', expired: 'driver.expired@routesphere.test',
};

export async function one<T = any>(sql: string, args: any[] = []) { return (await pool.query(sql, args)).rows[0] as T; }
export const ids = {
  warehouseN: () => one('SELECT id FROM warehouses WHERE code=$1', ['BLR-N']).then((r) => r.id as string),
  user: (email: string) => one('SELECT id FROM users WHERE email=$1', [email]).then((r) => r.id as string),
  driver: (email: string) => one('SELECT d.id FROM drivers d JOIN users u ON u.id=d.user_id WHERE u.email=$1', [email]).then((r) => r.id as string),
  vehicle: (plate: string) => one('SELECT id FROM vehicles WHERE plate=$1', [plate]).then((r) => r.id as string),
};

export async function newShipment(opts: { weight?: number; customer?: string; priority?: string; windowEndHours?: number } = {}) {
  const d = await as(USERS.dispatcher);
  const now = Date.now();
  const r = await http().post('/api/v1/shipments').set(d).send({
    customerId: await ids.user(opts.customer ?? USERS.customer), originWarehouseId: await ids.warehouseN(),
    priority: opts.priority ?? 'normal', recipientName: 'Test Recipient', deliveryAddress: '12 MG Road, Bengaluru',
    deliveryLat: 12.9756, deliveryLng: 77.6068,
    windowStart: new Date(now + 3600_000).toISOString(), windowEnd: new Date(now + (opts.windowEndHours ?? 8) * 3600_000).toISOString(),
    items: [{ description: 'Box', quantity: 1, weightKg: opts.weight ?? 10 }],
  });
  if (r.status !== 201) throw new Error('create failed ' + JSON.stringify(r.body));
  return r.body.data.id as string;
}
export async function setStatus(id: string, who: string, to: string, expect = 200) {
  const r = await http().post(`/api/v1/shipments/${id}/status`).set(await as(who)).send({ to });
  if (r.status !== expect) throw new Error(`status ${to} expected ${expect} got ${r.status} ${JSON.stringify(r.body)}`);
  return r;
}
export async function readyShipment(opts: Parameters<typeof newShipment>[0] = {}) {
  const id = await newShipment(opts);
  await setStatus(id, USERS.warehouse, 'processing');
  await setStatus(id, USERS.warehouse, 'ready_for_dispatch');
  return id;
}
export async function assign(shipmentId: string, driverEmail: string, plate: string) {
  return http().post('/api/v1/dispatch/assign').set(await as(USERS.dispatcher)).send({
    shipmentId, driverId: await ids.driver(driverEmail), vehicleId: await ids.vehicle(plate),
  });
}
/** A vehicle with an exact capacity, created through the API (fleet admin). */
let plateN = 0;
export async function newVehicle(capacityKg: number) {
  const r = await http().post('/api/v1/fleet/vehicles').set(await as(USERS.fleet)).send({ plate: `TST${Date.now().toString(36)}${plateN++}`.toUpperCase(), type: 'van', capacityKg });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  return r.body.data.id as string;
}

/** A fresh driver (no active assignments), created through the API. Returns the login email. */
let drvN = 0;
export async function newDriver() {
  const email = `td${Date.now().toString(36)}${drvN++}@routesphere.test`;
  const r = await http().post('/api/v1/fleet/drivers').set(await as(USERS.fleet)).send({ name: 'Temp Driver', email, password: DEMO_PASSWORD, licenseNo: `SYN-${email}`.slice(0, 30), licenseExpiry: '2031-01-01' });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  return email;
}

/** Replace global fetch for upstream (tracking/route/notify) calls. */
export function mockUpstream(handler: (url: string, init: any) => { status?: number; body: any } | Promise<{ status?: number; body: any }>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: any, init: any) => {
    const out = await handler(String(url), init);
    return new Response(JSON.stringify(out.body), { status: out.status ?? 200, headers: { 'content-type': 'application/json' } });
  });
}

/** Release leftover active assignments so each test starts with free drivers/vehicles. */
export async function resetFleet() {
  await pool.query(`UPDATE assignments SET status='cancelled' WHERE status='active'`);
  await pool.query(`UPDATE drivers SET status='available' WHERE status='on_duty'`);
  await pool.query(`UPDATE vehicles SET status='available' WHERE status='in_service'`);
}
