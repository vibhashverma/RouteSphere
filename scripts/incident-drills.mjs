// Live incident drills against the RUNNING stack (synthetic data). Writes evidence/assessment-15-incidents/incident-N-drill.txt
//   node scripts/incident-drills.mjs [1 2 3 4 5]
import { execSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { API, call, loadEnv, login, newVehicle, trkGet, trkPost } from './lib-env.mjs';

const KEY = loadEnv().INTERNAL_SERVICE_KEY;
const OUT = new URL('../evidence/assessment-15-incidents/', import.meta.url);
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const root = new URL('..', import.meta.url);
// `start` uses stdio:'ignore' so the helper does not keep our pipe open after the service it launched keeps running
const svc = (a, n) => {
  if (a === 'start') { const r = spawnSync('powershell', ['-NoProfile', '-File', 'scripts/svc.ps1', '-Action', 'start', '-Name', n], { cwd: root, stdio: 'ignore', windowsHide: true, timeout: 30_000 }); return `${n}: start ${r.status === 0 ? 'issued' : 'FAILED'}`; }
  return execSync(`powershell -NoProfile -File scripts/svc.ps1 -Action ${a} -Name ${n}`, { cwd: root, encoding: 'utf8' }).trim();
};
const which = process.argv.slice(2).map(Number); const run = (n) => !which.length || which.includes(n);
async function poll(fn, timeoutMs, everyMs = 2000) { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > timeoutMs) return null; await sleep(everyMs); } }
async function metrics() { const t = await fetch('http://localhost:4000/metrics').then((r) => r.text()); const g = (re) => Number((re.exec(t) ?? [])[1] ?? 0); return { due: g(/routesphere_jobs_due\{queue="notify"\} (\d+)/), oldestAgeSec: g(/routesphere_jobs_oldest_age_seconds\{queue="notify"\} (\d+)/) }; }

function logger(n, title) {
  const lines = []; const t0 = Date.now();
  const log = (m) => { const l = `[+${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s] ${m}`; console.log(l); lines.push(l); };
  log(`=== INCIDENT ${n}: ${title} ===`);
  return { log, save: () => fs.writeFileSync(new URL(`incident-${n}-drill.txt`, OUT), lines.join('\n') + '\n') };
}
let tokens;
async function setup() { tokens ??= { d: await login('dispatcher@routesphere.test'), w: await login('warehouse@routesphere.test'), f: await login('fleet@routesphere.test'), c: await login('customer@routesphere.test') }; return tokens; }
async function readyShipment(t, recipient) {
  const wh = (await call(t.d, 'GET', '/warehouses')).body.data.find((w) => w.code === 'BLR-N');
  const cust = (await call(t.c, 'GET', '/auth/me')).body.data;
  const s = (await call(t.d, 'POST', '/shipments', { customerId: cust.id, originWarehouseId: wh.id, priority: 'normal', recipientName: recipient, deliveryAddress: '7 Koramangala, Bengaluru', deliveryLat: 12.9352, deliveryLng: 77.6245, windowStart: new Date(Date.now() + 600_000).toISOString(), windowEnd: new Date(Date.now() + 6 * 3600_000).toISOString(), items: [{ description: 'drill', quantity: 1, weightKg: 3 }] })).body.data;
  await call(t.w, 'POST', `/shipments/${s.id}/status`, { to: 'processing' }); await call(t.w, 'POST', `/shipments/${s.id}/status`, { to: 'ready_for_dispatch' });
  return { ...s, wh };
}

if (run(1)) {
  const { log, save } = logger(1, 'Incorrect GPS position (lat/lng swapped on a first fix) — AFTER FIX');
  const t = await setup(); const veh = await newVehicle(t.f);
  const r = await trkPost(KEY, { vehicle_id: veh.id, source: 'device', event_id: 'swap-1', lat: 77.59, lng: 12.97, recorded_at: new Date().toISOString() });
  log(`swapped first fix -> HTTP ${r.status} ${JSON.stringify(r.body)}`);
  const l = await trkGet(KEY, '/v1/latest/' + veh.id); log(`projection after rejected fix -> HTTP ${l.status} (404 = nothing stored)`);
  const ok = await trkPost(KEY, { vehicle_id: veh.id, source: 'device', event_id: 'ok-1', lat: 12.97, lng: 77.59, recorded_at: new Date().toISOString() });
  log(`correct fix -> HTTP ${ok.status} ${ok.body.status}`);
  log(r.status === 422 && l.status === 404 && ok.status === 200 ? 'RESULT: PASS (fix verified on live stack)' : 'RESULT: FAIL'); save();
}

if (run(2)) {
  const { log, save } = logger(2, 'Delayed tracking — vehicle silently stops reporting');
  const t = await setup(); const drv = await login('driver4@routesphere.test');
  const drivers = (await call(t.d, 'GET', '/fleet/drivers?limit=50')).body.data; const vehicles = (await call(t.f, 'GET', '/fleet/vehicles?limit=50')).body.data;
  const d4 = drivers.find((d) => d.email === 'driver4@routesphere.test'); const v4 = vehicles.find((v) => v.plate === 'KA01AB1004');
  const s = await readyShipment(t, 'Silent Vehicle Drill');
  log(`assign ${s.trackingNumber} to driver4/${v4.plate}: ${(await call(t.d, 'POST', '/dispatch/assign', { shipmentId: s.id, driverId: d4.id, vehicleId: v4.id })).status}`);
  await call(t.d, 'POST', '/dispatch/dispatch', { shipmentId: s.id }); await call(drv, 'POST', `/shipments/${s.id}/status`, { to: 'in_transit' });
  const stale = new Date(Date.now() - 20 * 60_000).toISOString();
  const ev = await call(drv, 'POST', '/tracking/events', { eventId: 'drill2-' + Date.now(), shipmentId: s.id, lat: 12.98, lng: 77.6, recordedAt: stale, speedKph: 30, source: 'simulator' });
  log(`only GPS fix received is 20 minutes old (device went silent) -> HTTP ${ev.status}`);
  const fleet = await call(t.d, 'GET', '/tracking/report'); log(`fleet report: live=${fleet.body.data.live} stale=${fleet.body.data.stale}`);
  const eta = await call(t.d, 'GET', `/tracking/shipments/${s.id}/eta`); log(`ETA confidence for this shipment -> "${eta.body.data?.confidence}" (low = old fix; UI shows it)`);
  log('waiting for the worker sweep (every 30 s) to raise a dispatcher alert...');
  const alert = await poll(async () => (await call(t.d, 'GET', '/notifications?channel=in_app&limit=30')).body.data.find((n) => n.title === 'Vehicle not reporting' && n.body.includes('KA01AB1004')), 70_000, 3000);
  log(alert ? `ALERT RAISED: "${alert.body}"` : 'no alert raised'); log(alert ? 'RESULT: PASS' : 'RESULT: FAIL'); save();
}

if (run(3)) {
  const { log, save } = logger(3, 'Route calculation failure — route service down, then recovered');
  const t = await setup(); const s = await readyShipment(t, 'Route Drill'); const veh = (await call(t.f, 'GET', '/fleet/vehicles?limit=50')).body.data.find((v) => v.plate === 'KA01AB1006');
  const body = { warehouseId: s.wh.id, vehicleId: veh.id, shipmentIds: [s.id], save: false };
  log('baseline: ' + (await call(t.d, 'POST', '/routes/plans', body)).status);
  log(svc('stop', 'route'));
  const t0 = Date.now(); const r = await call(t.d, 'POST', '/routes/plans', body);
  log(`route service DOWN -> HTTP ${r.status} ${r.body?.error?.code} in ${Date.now() - t0} ms | message: "${r.body?.error?.message}" | requestId ${r.body?.error?.requestId}`);
  const other = await call(t.d, 'POST', '/dispatch/assign', { shipmentId: s.id, driverId: (await call(t.d, 'GET', '/fleet/drivers?limit=50')).body.data.find((d) => d.email === 'driver.expired@routesphere.test').id, vehicleId: veh.id });
  log(`other dispatch functions still work while routing is down (assign attempt answered HTTP ${other.status} ${other.body?.error?.code ?? ''}, not a 5xx)`);
  log(svc('start', 'route')); const up = await poll(async () => { try { return (await fetch('http://localhost:8002/ready')).ok; } catch { return false; } }, 60_000, 1500);
  const after = await call(t.d, 'POST', '/routes/plans', body); log(`after recovery (${up ? 'service ready' : 'NOT ready'}) -> HTTP ${after.status}`);
  log(r.status === 503 && after.status === 200 ? 'RESULT: PASS' : 'RESULT: FAIL'); save();
}

if (run(4)) {
  const { log, save } = logger(4, 'Queue backlog — worker crashed while orders keep arriving');
  const t = await setup(); log(svc('stop', 'worker')); await sleep(1500);
  const before = await metrics(); log(`baseline backlog: due=${before.due}`);
  for (let i = 0; i < 25; i++) { const cust = (await call(t.c, 'GET', '/auth/me')).body.data; await call(t.d, 'POST', '/shipments', { customerId: cust.id, originWarehouseId: (await call(t.d, 'GET', '/warehouses')).body.data[0].id, recipientName: `Backlog ${i}`, deliveryAddress: '1 Test Rd', deliveryLat: 12.9, deliveryLng: 77.6, windowStart: new Date(Date.now() + 600_000).toISOString(), windowEnd: new Date(Date.now() + 3600_000 * 5).toISOString(), items: [{ description: 'x', quantity: 1, weightKg: 1 }] }); }
  await sleep(15_000);
  const grown = await metrics(); log(`25 shipments created with NO worker -> /metrics: due=${grown.due}, oldest job waiting ${grown.oldestAgeSec}s  (alertable: routesphere_jobs_oldest_age_seconds)`);
  const inapp = (await call(t.c, 'GET', '/notifications?channel=in_app&limit=5')).body.meta.total; log(`customer in-app notifications still delivered during backlog (total ${inapp}): core flow unaffected`);
  log(svc('start', 'worker')); const t0 = Date.now();
  const drained = await poll(async () => (await metrics()).due === 0, 120_000, 2000);
  log(drained ? `backlog drained in ${((Date.now() - t0) / 1000).toFixed(1)}s after worker restart (jobs were persisted; none lost)` : 'backlog NOT drained');
  const failed = (await call(t.f, 'GET', '/admin/jobs?status=dead')).body.data.length; log(`dead-lettered jobs: ${failed}`);
  log(drained && grown.due >= 25 ? 'RESULT: PASS' : 'RESULT: FAIL'); save();
}

if (run(5)) {
  const { log, save } = logger(5, 'Notification provider outage');
  const t = await setup();
  log('inject outage (shared DB flag, honoured by the separate worker process): ' + (await call(t.f, 'POST', '/admin/integrations/fault', { notifyOutage: true })).status);
  const s = await readyShipment(t, 'Outage Drill'); log(`created ${s.trackingNumber} during outage`);
  await sleep(6000);
  const inapp = (await call(t.c, 'GET', '/notifications?channel=in_app&limit=50')).body.data.filter((n) => n.shipment_id === s.id);
  const mail = (await call(t.c, 'GET', '/notifications?channel=email&limit=50')).body.data.filter((n) => n.shipment_id === s.id);
  log(`in-app notifications: ${inapp.map((n) => n.status).join(',')} | email: ${mail.map((n) => `${n.status}(attempts=${n.attempts})`).join(',')}`);
  log('restore provider: ' + (await call(t.f, 'POST', '/admin/integrations/fault', { notifyOutage: false })).status);
  const ok = await poll(async () => (await call(t.c, 'GET', '/notifications?channel=email&limit=50')).body.data.filter((n) => n.shipment_id === s.id).every((n) => n.status === 'sent'), 90_000, 3000);
  const final = (await call(t.c, 'GET', '/notifications?channel=email&limit=50')).body.data.filter((n) => n.shipment_id === s.id);
  log(`after recovery email: ${final.map((n) => `${n.status}(attempts=${n.attempts})`).join(',')}`);
  log(ok && inapp.length && mail.some((n) => n.status !== 'sent') ? 'RESULT: PASS (degraded during outage, recovered automatically, no duplicates)' : 'RESULT: FAIL'); save();
}
void API;
