// End-to-end flow against the RUNNING stack (real API + tracking + route services). Synthetic data only.
//   node scripts/demo-flow.mjs [--api http://localhost:4000] [--shipments 3] [--dispatch]
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : (process.argv[i + 1] ?? 'true'); };
const API = arg('api', 'http://localhost:4000') + '/api/v1';
const N = Number(arg('shipments', '3'));
const PW = 'Passw0rd!demo';
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); if (!ok) process.exitCode = 1; };

async function call(method, path, token, body, headers = {}) {
  const r = await fetch(API + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); return { status: r.status, body: t ? JSON.parse(t) : null };
}
const login = async (email) => (await call('POST', '/auth/login', null, { email, password: PW })).body.data.accessToken;

const disp = await login('dispatcher@routesphere.test');
const wh = await login('warehouse@routesphere.test');
const fleet = await login('fleet@routesphere.test');
const cust = await login('customer@routesphere.test');

const warehouses = (await call('GET', '/warehouses', disp)).body.data;
const north = warehouses.find((w) => w.code === 'BLR-N');
const customerId = (await call('GET', '/auth/me', cust)).body.data.id;
const vehicles = (await call('GET', '/fleet/vehicles?limit=50', fleet)).body.data;
const drivers = (await call('GET', '/fleet/drivers?limit=50', disp)).body.data;
const veh = vehicles.find((v) => v.plate === 'KA01AB1001');
const drv = drivers.find((d) => d.email === 'driver1@routesphere.test');

// release anything left over from previous runs so the demo is repeatable
const stops = [['Indiranagar', 12.9784, 77.6408], ['MG Road', 12.9756, 77.6068], ['Koramangala', 12.9352, 77.6245], ['Jayanagar', 12.9308, 77.5838]];
const ids = [];
for (let i = 0; i < N; i++) {
  const [name, lat, lng] = stops[i % stops.length];
  const c = await call('POST', '/shipments', disp, {
    customerId, originWarehouseId: north.id, priority: i === 0 ? 'urgent' : 'normal', recipientName: `Demo Recipient ${i + 1}`,
    deliveryAddress: `${20 + i} ${name}, Bengaluru`, deliveryLat: lat, deliveryLng: lng,
    windowStart: new Date(Date.now() + 600_000).toISOString(), windowEnd: new Date(Date.now() + 6 * 3600_000).toISOString(),
    items: [{ description: 'Demo carton', quantity: 2, weightKg: 12 }],
  }, { 'Idempotency-Key': `demo-${Date.now()}-${i}` });
  check(`create shipment ${i + 1}`, c.status === 201, c.body?.data?.trackingNumber);
  ids.push(c.body.data.id);
}
for (const id of ids) {
  check('warehouse: processing', (await call('POST', `/shipments/${id}/status`, wh, { to: 'processing' })).status === 200);
  check('warehouse: ready_for_dispatch', (await call('POST', `/shipments/${id}/status`, wh, { to: 'ready_for_dispatch' })).status === 200);
}
const plan = await call('POST', '/routes/plans', disp, { warehouseId: north.id, vehicleId: veh.id, shipmentIds: ids });
check('route optimisation via Python service', plan.status === 201 && plan.body.data.sequence.length === N, plan.body?.data && `${plan.body.data.total_distance_km} km, ${plan.body.data.algorithm}`);
const asg = await call('POST', `/routes/plans/${plan.body.data.planId}/assign`, disp, { driverId: drv.id });
check('assign whole route to driver (atomic)', asg.status === 200, JSON.stringify(asg.body.data ?? asg.body.error));
if (arg('dispatch', 'true') !== 'false') {
  for (const id of ids) check('dispatch', (await call('POST', '/dispatch/dispatch', disp, { shipmentId: id })).status === 200);
}
console.log('\nShipment ids:', ids.join(','));
console.log(`${results.filter((r) => r.ok).length}/${results.length} checks passed`);
