import { describe, expect, it } from 'vitest';
import { as, assign, http, ids, newShipment, newVehicle, one, readyShipment, setStatus, USERS } from './helpers.js';
import { beforeEach as _be } from 'vitest';
import { resetFleet as _rf } from './helpers.js';
_be(_rf);

const asg = async (shipmentId: string, driverEmail: string, vehicleId: string) =>
  http().post('/api/v1/dispatch/assign').set(await as(USERS.dispatcher)).send({ shipmentId, driverId: await ids.driver(driverEmail), vehicleId });

describe('assignment', () => {
  it('assigns, moves to assigned, marks driver/vehicle busy; repeat is idempotent', async () => {
    const s = await readyShipment(); const v = await newVehicle(500);
    const a = await asg(s, USERS.driver1, v);
    expect(a.status).toBe(201);
    expect((await one('SELECT status FROM shipments WHERE id=$1', [s])).status).toBe('assigned');
    expect((await one('SELECT status FROM vehicles WHERE id=$1', [v])).status).toBe('in_service');
    const again = await asg(s, USERS.driver1, v);
    expect(again.status).toBe(200); expect(again.body.meta.replayed).toBe(true);
  });
  it('rejects assignment unless ready_for_dispatch', async () => {
    const s = await newShipment(); const v = await newVehicle(500);
    const r = await asg(s, USERS.driver1, v);
    expect(r.status).toBe(409);
  });
  it('rejects a second, different assignment', async () => {
    const s = await readyShipment(); const v1 = await newVehicle(500); const v2 = await newVehicle(500);
    await asg(s, USERS.driver1, v1);
    const r = await asg(s, USERS.driver2, v2);
    expect(r.status).toBe(409); expect(r.body.error.code).toBe('ALREADY_ASSIGNED');
  });
  it('rejects expired licence, maintenance vehicle, unknown ids', async () => {
    const s = await readyShipment(); const v = await newVehicle(500);
    expect((await asg(s, USERS.expired, v)).body.error.code).toBe('LICENSE_EXPIRED');
    const veh = await one(`INSERT INTO vehicles(plate,type,capacity_kg,status) VALUES ('MAINT'||floor(random()*1e6)::text,'van',500,'maintenance') RETURNING id`);
    expect((await asg(s, USERS.driver1, veh.id)).body.error.code).toBe('VEHICLE_UNAVAILABLE');
    const r = await http().post('/api/v1/dispatch/assign').set(await as(USERS.dispatcher)).send({ shipmentId: s, driverId: await ids.driver(USERS.driver1), vehicleId: '00000000-0000-4000-8000-000000000000' });
    expect(r.status).toBe(404);
  });
  it('enforces vehicle capacity', async () => {
    const s = await readyShipment({ weight: 60 }); const v = await newVehicle(50);
    const r = await asg(s, USERS.driver1, v);
    expect(r.status).toBe(422); expect(r.body.error.code).toBe('CAPACITY_EXCEEDED');
    expect(r.body.error.details.capacityKg).toBe(50);
  });
  it('only dispatchers may assign', async () => {
    const s = await readyShipment(); const v = await newVehicle(500);
    for (const who of [USERS.warehouse, USERS.driver1, USERS.customer, USERS.fleet]) {
      const r = await http().post('/api/v1/dispatch/assign').set(await as(who)).send({ shipmentId: s, driverId: await ids.driver(USERS.driver1), vehicleId: v });
      expect(r.status).toBe(403);
    }
  });
});

describe('concurrency', () => {
  it('two concurrent assignments of ONE shipment: exactly one succeeds', async () => {
    const s = await readyShipment(); const v1 = await newVehicle(500); const v2 = await newVehicle(500);
    const res = await Promise.all([asg(s, USERS.driver1, v1), asg(s, USERS.driver2, v2)]);
    expect(res.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await one(`SELECT count(*)::int n FROM assignments WHERE shipment_id=$1 AND status='active'`, [s])).n).toBe(1);
  });
  it('concurrent assignments cannot overfill a vehicle', async () => {
    const v = await newVehicle(100);
    const s = await Promise.all([readyShipment({ weight: 60 }), readyShipment({ weight: 60 }), readyShipment({ weight: 60 })]);
    const res = await Promise.all(s.map((id) => asg(id, USERS.driver3, v)));
    expect(res.filter((r) => r.status === 201).length).toBe(1);
    expect(res.filter((r) => r.status === 422).length).toBe(2);
    const load = await one(`SELECT sum(s.weight_kg) kg FROM assignments a JOIN shipments s ON s.id=a.shipment_id WHERE a.vehicle_id=$1 AND a.status='active'`, [v]);
    expect(Number(load.kg)).toBeLessThanOrEqual(100);
  });
  it('database enforces one active assignment even if application code is bypassed', async () => {
    const s = await readyShipment(); const v = await newVehicle(500);
    await asg(s, USERS.driver1, v);
    const dup = one(`INSERT INTO assignments(shipment_id,driver_id,vehicle_id) VALUES ($1,$2,$3)`, [s, await ids.driver(USERS.driver2), v]);
    await expect(dup).rejects.toMatchObject({ code: '23505' });
  });
});

describe('dispatch, unassign and delivery flow', () => {
  it('unassign frees the vehicle and returns the shipment to ready_for_dispatch', async () => {
    const s = await readyShipment(); const v = await newVehicle(500);
    await asg(s, USERS.driver1, v);
    const r = await http().post('/api/v1/dispatch/unassign').set(await as(USERS.dispatcher)).send({ shipmentId: s });
    expect(r.status).toBe(200);
    expect((await one('SELECT status FROM vehicles WHERE id=$1', [v])).status).toBe('available');
    expect((await one(`SELECT count(*)::int n FROM assignments WHERE shipment_id=$1 AND status='active'`, [s])).n).toBe(0);
  });
  it('dispatch is idempotent; cannot dispatch unassigned shipments', async () => {
    const s = await readyShipment(); const v = await newVehicle(500);
    const d = await as(USERS.dispatcher);
    expect((await http().post('/api/v1/dispatch/dispatch').set(d).send({ shipmentId: s })).status).toBe(409);
    await asg(s, USERS.driver1, v);
    const a = await http().post('/api/v1/dispatch/dispatch').set(d).send({ shipmentId: s });
    const b = await http().post('/api/v1/dispatch/dispatch').set(d).send({ shipmentId: s });
    expect(a.body.meta.replayed).toBe(false); expect(b.body.meta.replayed).toBe(true);
  });
  it('driver sees and progresses only their own assigned shipment', async () => {
    const s = await readyShipment(); const other = await readyShipment(); const v = await newVehicle(500); const v2 = await newVehicle(500);
    await asg(s, USERS.driver1, v); await asg(other, USERS.driver2, v2);
    await http().post('/api/v1/dispatch/dispatch').set(await as(USERS.dispatcher)).send({ shipmentId: s });
    const d1 = await as(USERS.driver1);
    expect((await http().get(`/api/v1/shipments/${s}`).set(d1)).status).toBe(200);
    expect((await http().get(`/api/v1/shipments/${other}`).set(d1)).status).toBe(404);            // other driver's job
    expect((await http().post(`/api/v1/shipments/${other}/status`).set(d1).send({ to: 'in_transit' })).status).toBe(404);
    const list = await http().get('/api/v1/shipments?limit=100').set(d1);
    expect(list.body.data.map((x: any) => x.id)).toContain(s);
    expect(list.body.data.map((x: any) => x.id)).not.toContain(other);
    expect((await http().post(`/api/v1/shipments/${s}/status`).set(d1).send({ to: 'in_transit' })).status).toBe(200);
    // drivers cannot cancel (no such transition => 409), perform dispatcher-only transitions (403), or jump states
    expect((await http().post(`/api/v1/shipments/${s}/status`).set(d1).send({ to: 'cancelled' })).status).toBe(409);
    expect((await http().post(`/api/v1/shipments/${s}/status`).set(d1).send({ to: 'delayed' })).status).toBe(403);
    expect((await http().post(`/api/v1/shipments/${s}/status`).set(d1).send({ to: 'dispatched' })).status).toBe(409);
  });
});

describe('proof of delivery', () => {
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]).toString('base64');
  async function inTransit(driver = USERS.driver1) {
    const s = await readyShipment(); const v = await newVehicle(500);
    await asg(s, driver, v);
    await http().post('/api/v1/dispatch/dispatch').set(await as(USERS.dispatcher)).send({ shipmentId: s });
    await setStatus(s, driver, 'in_transit'); await setStatus(s, driver, 'out_for_delivery');
    return s;
  }
  it('stores proof + delivers atomically, frees resources, is idempotent, and protects the file', async () => {
    const s = await inTransit();
    const d = await as(USERS.driver1);
    const r = await http().post(`/api/v1/shipments/${s}/pod`).set(d).send({ recipientName: 'Synthetic Person', lat: 12.97, lng: 77.59, photoBase64: PNG, photoMime: 'image/png' });
    expect(r.status).toBe(201);
    expect((await one('SELECT status FROM shipments WHERE id=$1', [s])).status).toBe('delivered');
    expect((await one(`SELECT status FROM assignments WHERE shipment_id=$1`, [s])).status).toBe('completed');
    const again = await http().post(`/api/v1/shipments/${s}/pod`).set(d).send({ recipientName: 'Synthetic Person' });
    expect(again.status).toBe(200); expect(again.body.meta.replayed).toBe(true);
    // file access: owner customer ok, other customer 404, anonymous 401
    const ok = await http().get(`/api/v1/shipments/${s}/pod/photo`).set(await as(USERS.customer));
    expect(ok.status).toBe(200); expect(ok.headers['content-type']).toBe('image/png'); expect(ok.headers['cache-control']).toContain('no-store');
    expect((await http().get(`/api/v1/shipments/${s}/pod/photo`).set(await as(USERS.customer2))).status).toBe(404);
    expect((await http().get(`/api/v1/shipments/${s}/pod/photo`)).status).toBe(401);
  });
  it('rejects wrong content type (magic bytes), oversize, and missing mime', async () => {
    const s = await inTransit(USERS.driver2);
    const d = await as(USERS.driver2);
    const fake = Buffer.from('<?php echo 1; ?>').toString('base64');
    expect((await http().post(`/api/v1/shipments/${s}/pod`).set(d).send({ recipientName: 'x', photoBase64: fake, photoMime: 'image/png' })).body.error.code).toBe('PHOTO_TYPE_MISMATCH');
    expect((await http().post(`/api/v1/shipments/${s}/pod`).set(d).send({ recipientName: 'x', photoBase64: PNG })).status).toBe(422);
    const huge = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(2.2 * 1024 * 1024)]).toString('base64');
    expect((await http().post(`/api/v1/shipments/${s}/pod`).set(d).send({ recipientName: 'x', photoBase64: huge, photoMime: 'image/png' })).status).toBe(400);
    expect((await one('SELECT status FROM shipments WHERE id=$1', [s])).status).toBe('out_for_delivery'); // nothing partially applied
    expect((await one('SELECT count(*)::int n FROM proof_of_delivery WHERE shipment_id=$1', [s])).n).toBe(0);
  });
  it('only the assigned driver may submit proof', async () => {
    const s = await inTransit(USERS.driver3);
    expect((await http().post(`/api/v1/shipments/${s}/pod`).set(await as(USERS.driver1)).send({ recipientName: 'x' })).status).toBe(404);
    expect((await http().post(`/api/v1/shipments/${s}/pod`).set(await as(USERS.dispatcher)).send({ recipientName: 'x' })).status).toBe(403);
  });
  it('cannot deliver from a non-deliverable state', async () => {
    const s = await readyShipment(); const v = await newVehicle(500);
    await asg(s, USERS.driver1, v);
    const r = await http().post(`/api/v1/shipments/${s}/pod`).set(await as(USERS.driver1)).send({ recipientName: 'x' });
    expect(r.status).toBe(409);
    expect((await one('SELECT count(*)::int n FROM proof_of_delivery WHERE shipment_id=$1', [s])).n).toBe(0);
  });
});
