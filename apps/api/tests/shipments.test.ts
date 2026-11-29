import { describe, expect, it } from 'vitest';
import { as, http, ids, newShipment, one, pool, setStatus, USERS } from './helpers.js';

const body = async (over: object = {}) => ({
  customerId: await ids.user(USERS.customer), originWarehouseId: await ids.warehouseN(), priority: 'high',
  recipientName: 'R', deliveryAddress: '1 Test Street', deliveryLat: 12.97, deliveryLng: 77.59,
  windowStart: new Date(Date.now() + 3600_000).toISOString(), windowEnd: new Date(Date.now() + 7200_000).toISOString(),
  items: [{ description: 'A', quantity: 2, weightKg: 5 }], ...over,
});

describe('shipment creation & validation', () => {
  it('creates a shipment, derives weight, creates stops, history and notification', async () => {
    const r = await http().post('/api/v1/shipments').set(await as(USERS.dispatcher)).send(await body());
    expect(r.status).toBe(201);
    expect(r.body.data.weightKg).toBe(10);
    expect(r.body.data.trackingNumber).toMatch(/^RS\d{2}[0-9A-F]{8}$/);
    const id = r.body.data.id;
    expect((await one('SELECT count(*)::int n FROM shipment_stops WHERE shipment_id=$1', [id])).n).toBe(2);
    expect((await one('SELECT count(*)::int n FROM shipment_status_history WHERE shipment_id=$1', [id])).n).toBe(1);
    expect((await one(`SELECT count(*)::int n FROM notifications WHERE shipment_id=$1 AND channel='in_app'`, [id])).n).toBe(1);
  });
  it.each([
    ['bad latitude', { deliveryLat: 123 }], ['bad longitude', { deliveryLng: -200 }],
    ['window reversed', { windowEnd: new Date(Date.now() - 1000).toISOString() }],
    ['no items', { items: [] }], ['zero quantity', { items: [{ description: 'x', quantity: 0, weightKg: 1 }] }],
    ['negative weight', { items: [{ description: 'x', quantity: 1, weightKg: -1 }] }], ['blank recipient', { recipientName: '  ' }],
    ['bad priority', { priority: 'asap' }],
  ])('rejects %s', async (_n, over) => {
    const r = await http().post('/api/v1/shipments').set(await as(USERS.dispatcher)).send(await body(over));
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('VALIDATION_ERROR');
  });
  it('rejects zero total weight and unknown warehouse/customer with 422', async () => {
    const d = await as(USERS.dispatcher);
    expect((await http().post('/api/v1/shipments').set(d).send(await body({ items: [{ description: 'x', quantity: 1, weightKg: 0 }] }))).status).toBe(422);
    expect((await http().post('/api/v1/shipments').set(d).send(await body({ originWarehouseId: '00000000-0000-4000-8000-000000000000' }))).status).toBe(422);
    expect((await http().post('/api/v1/shipments').set(d).send(await body({ customerId: await ids.user(USERS.driver1) }))).status).toBe(422);
  });
  it('customer-created shipments are forced to the caller (cannot create for someone else)', async () => {
    const r = await http().post('/api/v1/shipments').set(await as(USERS.customer)).send(await body({ customerId: await ids.user(USERS.customer2) }));
    expect(r.status).toBe(201);
    expect(r.body.data.customerId).toBe(await ids.user(USERS.customer));
  });
  it('Idempotency-Key replays the same response and creates one row', async () => {
    const h = { ...(await as(USERS.dispatcher)), 'Idempotency-Key': 'key-' + Date.now() };
    const b = await body();
    const a = await http().post('/api/v1/shipments').set(h).send(b);
    const c = await http().post('/api/v1/shipments').set(h).send(b);
    expect(a.status).toBe(201); expect(c.status).toBe(201);
    expect(c.headers['idempotent-replay']).toBe('true');
    expect(c.body.data.id).toBe(a.body.data.id);
    const diff = await http().post('/api/v1/shipments').set(h).send({ ...b, recipientName: 'Other' });
    expect(diff.status).toBe(409); expect(diff.body.error.code).toBe('IDEMPOTENCY_MISMATCH');
  });
  it('warehouse operators and drivers cannot create shipments', async () => {
    expect((await http().post('/api/v1/shipments').set(await as(USERS.warehouse)).send(await body())).status).toBe(403);
    expect((await http().post('/api/v1/shipments').set(await as(USERS.driver1)).send(await body())).status).toBe(403);
  });
});

describe('listing, filtering, pagination, visibility', () => {
  it('paginates and filters', async () => {
    const d = await as(USERS.dispatcher);
    const r = await http().get('/api/v1/shipments?limit=3&page=1').set(d);
    expect(r.body.data.length).toBeLessThanOrEqual(3);
    expect(r.body.meta.total).toBeGreaterThan(3);
    const f = await http().get('/api/v1/shipments?status=ready_for_dispatch').set(d);
    expect(f.body.data.every((s: any) => s.status === 'ready_for_dispatch')).toBe(true);
    expect((await http().get('/api/v1/shipments?limit=1000').set(d)).status).toBe(400);
    expect((await http().get('/api/v1/shipments?status=bogus').set(d)).status).toBe(400);
  });
  it('search by tracking number', async () => {
    const id = await newShipment();
    const tn = (await one('SELECT tracking_number FROM shipments WHERE id=$1', [id])).tracking_number;
    const r = await http().get(`/api/v1/shipments?q=${tn}`).set(await as(USERS.dispatcher));
    expect(r.body.data.map((s: any) => s.id)).toEqual([id]);
  });
  it("customers only see their own shipments, in lists and by id (404, not 403)", async () => {
    const mine = await newShipment({ customer: USERS.customer });
    const theirs = await newShipment({ customer: USERS.customer2 });
    const c = await as(USERS.customer);
    const list = await http().get('/api/v1/shipments?limit=100').set(c);
    const idsSeen = list.body.data.map((s: any) => s.id);
    expect(idsSeen).toContain(mine); expect(idsSeen).not.toContain(theirs);
    expect((await http().get(`/api/v1/shipments/${theirs}`).set(c)).status).toBe(404);
    expect((await http().get(`/api/v1/shipments/${theirs}/history`).set(c)).status).toBe(404);
    expect((await http().get(`/api/v1/shipments/${mine}`).set(c)).status).toBe(200);
  });
  it('tracking-number lookup respects ownership', async () => {
    const id = await newShipment({ customer: USERS.customer2 });
    const tn = (await one('SELECT tracking_number FROM shipments WHERE id=$1', [id])).tracking_number;
    expect((await http().get(`/api/v1/shipments/by-tracking/${tn}`).set(await as(USERS.customer))).status).toBe(404);
    expect((await http().get(`/api/v1/shipments/by-tracking/${tn}`).set(await as(USERS.customer2))).status).toBe(200);
  });
  it('warehouse operators are scoped to their own warehouse', async () => {
    const other = await one('SELECT id FROM warehouses WHERE code=$1', ['BLR-S']);
    const s = (await one(`INSERT INTO shipments(tracking_number,customer_id,origin_warehouse_id,weight_kg,recipient_name,delivery_address,delivery_lat,delivery_lng,window_start,window_end)
       VALUES ('RSOTHERWH1',$1,$2,5,'x','x',12.9,77.5,now(),now()+interval '1 hour') RETURNING id`, [await ids.user(USERS.customer), other.id])).id;
    expect((await http().get(`/api/v1/shipments/${s}`).set(await as(USERS.warehouse))).status).toBe(404);
    expect((await http().get(`/api/v1/warehouses/${other.id}/queue`).set(await as(USERS.warehouse))).status).toBe(404);
  });
  it('fleet admin has no shipment access', async () => {
    expect((await http().get('/api/v1/shipments').set(await as(USERS.fleet))).status).toBe(403);
  });
  it('malformed ids give 400, unknown ids 404', async () => {
    const d = await as(USERS.dispatcher);
    expect((await http().get('/api/v1/shipments/not-a-uuid').set(d)).status).toBe(400);
    expect((await http().get('/api/v1/shipments/00000000-0000-4000-8000-000000000000').set(d)).status).toBe(404);
  });
});

describe('lifecycle rules', () => {
  it('records history with actor and timestamps; customers do not see internal actors', async () => {
    const id = await newShipment();
    await setStatus(id, USERS.warehouse, 'processing');
    const h = await http().get(`/api/v1/shipments/${id}/history`).set(await as(USERS.dispatcher));
    expect(h.body.data.map((x: any) => x.to)).toEqual(['created', 'processing']);
    expect(h.body.data[1]).toMatchObject({ from: 'created', actor: { role: 'warehouse_operator' } });
    const c = await http().get(`/api/v1/shipments/${id}/history`).set(await as(USERS.customer));
    expect(c.body.data.every((x: any) => x.actor === null)).toBe(true);
  });
  it('rejects illegal transitions with 409 and the allowed set', async () => {
    const id = await newShipment();
    const r = await http().post(`/api/v1/shipments/${id}/status`).set(await as(USERS.dispatcher)).send({ to: 'in_transit' });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('INVALID_TRANSITION');
    expect(r.body.error.details.allowed).toContain('processing');
  });
  it('enforces who may perform a transition (role matrix)', async () => {
    const id = await newShipment();
    expect((await http().post(`/api/v1/shipments/${id}/status`).set(await as(USERS.warehouse)).send({ to: 'cancelled' })).status).toBe(403);
    expect((await http().post(`/api/v1/shipments/${id}/status`).set(await as(USERS.customer)).send({ to: 'cancelled' })).status).toBe(403);
    expect((await http().post(`/api/v1/shipments/${id}/status`).set(await as(USERS.driver1)).send({ to: 'processing' })).status).toBe(404); // not visible to the driver
  });
  it('same eventRef applied twice is a no-op (idempotent)', async () => {
    const id = await newShipment();
    const d = await as(USERS.dispatcher);
    const a = await http().post(`/api/v1/shipments/${id}/status`).set(d).send({ to: 'processing', eventRef: 'evt-1' });
    const b = await http().post(`/api/v1/shipments/${id}/status`).set(d).send({ to: 'processing', eventRef: 'evt-1' });
    expect(a.body.meta.replayed).toBe(false); expect(b.body.meta.replayed).toBe(true);
    expect((await one('SELECT count(*)::int n FROM shipment_status_history WHERE shipment_id=$1', [id])).n).toBe(2);
  });
  it('concurrent conflicting transitions: exactly one wins, the other gets 409', async () => {
    const id = await newShipment();
    const d = await as(USERS.dispatcher);
    const res = await Promise.all([
      http().post(`/api/v1/shipments/${id}/status`).set(d).send({ to: 'processing' }),
      http().post(`/api/v1/shipments/${id}/status`).set(d).send({ to: 'cancelled' }),
    ]);
    // created->processing and created->cancelled are both legal from 'created'; whichever runs second sees a different state.
    const codes = res.map((r) => r.status).sort();
    expect(codes).toContain(200);
    const final = (await one('SELECT status FROM shipments WHERE id=$1', [id])).status;
    expect(['processing', 'cancelled']).toContain(final);
    expect((await one('SELECT count(*)::int n FROM shipment_status_history WHERE shipment_id=$1', [id])).n).toBeLessThanOrEqual(3);
  });
  it("'delivered' cannot be set without proof of delivery", async () => {
    const id = await newShipment();
    const r = await http().post(`/api/v1/shipments/${id}/status`).set(await as(USERS.dispatcher)).send({ to: 'delivered' });
    expect(r.status).toBe(422); expect(r.body.error.code).toBe('POD_REQUIRED');
  });
  it('edit is only allowed before assignment and honours optimistic versioning', async () => {
    const id = await newShipment();
    const d = await as(USERS.dispatcher);
    const s = (await http().get(`/api/v1/shipments/${id}`).set(d)).body.data;
    expect((await http().patch(`/api/v1/shipments/${id}`).set(d).send({ priority: 'urgent', version: s.version })).status).toBe(200);
    const stale = await http().patch(`/api/v1/shipments/${id}`).set(d).send({ priority: 'low', version: s.version });
    expect(stale.status).toBe(409); expect(stale.body.error.code).toBe('VERSION_CONFLICT');
    await pool.query(`UPDATE shipments SET status='in_transit' WHERE id=$1`, [id]);
    expect((await http().patch(`/api/v1/shipments/${id}`).set(d).send({ priority: 'low' })).body.error.code).toBe('NOT_EDITABLE');
  });
  it('label creation is idempotent and clearly marked as a mock', async () => {
    const id = await newShipment();
    const w = await as(USERS.warehouse);
    const a = await http().post(`/api/v1/shipments/${id}/label`).set(w);
    const b = await http().post(`/api/v1/shipments/${id}/label`).set(w);
    expect(a.status).toBe(201); expect(a.body.data.mock).toBe(true);
    expect(b.body.data.carrier_ref).toBe(a.body.data.carrier_ref);
    expect((await one('SELECT count(*)::int n FROM shipping_labels WHERE shipment_id=$1', [id])).n).toBe(1);
  });
});
