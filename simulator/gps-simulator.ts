/**
 * Synthetic GPS simulator. Logs in as demo drivers and moves their assigned vehicles toward each delivery
 * stop, posting events through the PUBLIC API exactly like a real device would (so authorization applies).
 *
 *   npx tsx gps-simulator.ts [--api http://localhost:4000] [--interval 2000] [--speed 8] [--chaos]
 *        [--seed 42] [--auto-status] [--drivers driver1@routesphere.test,driver2@...] [--once]
 *
 *  --speed N      movement multiplier on a 40 km/h base (capped at 150 km/h: the tracking service rejects >200 km/h as impossible)
 *  --chaos        deliberately re-sends duplicates and delivers some events late/out-of-order
 *  --auto-status  also performs driver actions: dispatched->in_transit->arrived_at_stop->delivered (with proof)
 *  --seed N       deterministic pseudo-randomness for chaos (repeatable runs)
 * All data is synthetic. Nothing here talks to real devices.
 */
const arg = (n: string, d?: string) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : (process.argv[i + 1]?.startsWith('--') || process.argv[i + 1] === undefined ? 'true' : process.argv[i + 1]); };
const API = arg('api', 'http://localhost:4000')! + '/api/v1';
const INTERVAL = Number(arg('interval', '2000'));
const SPEED = Number(arg('speed', '8'));
const CHAOS = arg('chaos') === 'true';
const AUTO = arg('auto-status') === 'true';
const ONCE = arg('once') === 'true';
const PASSWORD = process.env.DEMO_PASSWORD ?? 'Passw0rd!demo';
const DRIVERS = (arg('drivers') ?? 'driver1@routesphere.test,driver2@routesphere.test,driver3@routesphere.test,driver4@routesphere.test').split(',');

function rng(seed: number) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const rand = rng(Number(arg('seed', String(Date.now() % 100000))));

const R = 6371.0088;
const toRad = (d: number) => (d * Math.PI) / 180;
const km = (a: [number, number], b: [number, number]) => { const dp = toRad(b[0] - a[0]), dl = toRad(b[1] - a[1]); const h = Math.sin(dp / 2) ** 2 + Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dl / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };

interface DriverState { email: string; token?: string; refresh?: string; pos?: [number, number]; seq: number; held: any[]; key: string; log: string[] }
const states = new Map<string, DriverState>();

async function call(method: string, path: string, token: string | undefined, body?: unknown) {
  const res = await fetch(API + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function login(s: DriverState) {
  const r = await call('POST', '/auth/login', undefined, { email: s.email, password: PASSWORD });
  if (r.status !== 200) throw new Error(`login ${s.email}: ${r.status}`);
  s.token = r.body.data.accessToken; s.refresh = r.body.data.refreshToken;
}

const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

async function tick(s: DriverState, warehouses: Map<string, [number, number]>) {
  let r = await call('GET', '/routes/mine', s.token);
  if (r.status === 401) { await login(s); r = await call('GET', '/routes/mine', s.token); }
  if (r.status !== 200) return;
  const jobs: any[] = r.body.data.filter((j: any) => ['dispatched', 'in_transit', 'arrived_at_stop', 'out_for_delivery', 'delayed'].includes(j.status));
  if (!jobs.length) return;
  const job = jobs[0];
  const target: [number, number] = [job.delivery_lat, job.delivery_lng];

  if (!s.pos) { // resume from the last known position, else start at the origin warehouse
    const loc = await call('GET', `/tracking/shipments/${job.id}/location`, s.token);
    if (loc.body?.data) s.pos = [loc.body.data.lat, loc.body.data.lng];
    else { const sh = await call('GET', `/shipments/${job.id}`, s.token); s.pos = warehouses.get(sh.body.data.originWarehouseId) ?? [12.97, 77.59]; }
  }
  if (AUTO && job.status === 'dispatched') await call('POST', `/shipments/${job.id}/status`, s.token, { to: 'in_transit', eventRef: `sim-it-${job.id}` });

  const remaining = km(s.pos, target);
  // The tracking service rejects implied speeds > 200 km/h, so even in fast demo mode the vehicle is capped at a plausible 150 km/h.
  const cruiseKph = Math.min(40 * SPEED, 150);
  const stepKm = (cruiseKph * INTERVAL) / 3_600_000;
  if (remaining <= Math.max(stepKm, 0.05)) {
    s.pos = target;
    if (AUTO) {
      if (job.status !== 'arrived_at_stop') await call('POST', `/shipments/${job.id}/status`, s.token, { to: 'arrived_at_stop', eventRef: `sim-arr-${job.id}` });
      const pod = await call('POST', `/shipments/${job.id}/pod`, s.token, { recipientName: job.recipient_name, notes: 'Simulated delivery', lat: target[0], lng: target[1], photoBase64: PNG_1PX, photoMime: 'image/png' });
      console.log(`[${s.email}] delivered ${job.tracking_number} (${pod.status})`);
    }
  } else {
    const f = stepKm / remaining;
    s.pos = [s.pos[0] + (target[0] - s.pos[0]) * f, s.pos[1] + (target[1] - s.pos[1]) * f];
  }
  const ev = { eventId: `${s.key}-${Date.now()}-${s.seq++}`, shipmentId: job.id, lat: +s.pos[0].toFixed(6), lng: +s.pos[1].toFixed(6), speedKph: +(cruiseKph * (0.9 + rand() * 0.1)).toFixed(1), recordedAt: new Date().toISOString(), source: 'simulator' };

  const send = async (e: any, label = '') => { const out = await call('POST', '/tracking/events', s.token, e); console.log(`[${s.email}] ${label}${e.eventId} -> ${out.status} ${out.body?.data?.status ?? out.body?.error?.code ?? ''}${out.body?.data?.late ? ' (late, projection kept)' : ''}`); };
  if (CHAOS && rand() < 0.25) { s.held.push(ev); console.log(`[${s.email}] CHAOS: holding ${ev.eventId} back (will arrive out of order)`); return; }
  await send(ev);
  if (CHAOS && rand() < 0.3) await send(ev, 'CHAOS duplicate ');
  while (CHAOS && s.held.length && rand() < 0.7) await send(s.held.shift(), 'CHAOS late ');
}

async function main() {
  const wh = await call('GET', '/warehouses', (await call('POST', '/auth/login', undefined, { email: DRIVERS[0], password: PASSWORD })).body.data.accessToken);
  const warehouses = new Map<string, [number, number]>((wh.body.data as any[]).map((w) => [w.id, [w.lat, w.lng]]));
  for (const email of DRIVERS) { const s: DriverState = { email, seq: 0, held: [], key: email.split('@')[0], log: [] }; await login(s); states.set(email, s); }
  console.log(`GPS simulator: ${DRIVERS.length} drivers, interval ${INTERVAL}ms, speed x${SPEED}${CHAOS ? ', CHAOS ON' : ''}${AUTO ? ', auto-status' : ''}`);
  let stop = false; process.on('SIGINT', () => { stop = true; });
  do { await Promise.all([...states.values()].map((s) => tick(s, warehouses).catch((e) => console.error(`[${s.email}]`, e.message)))); if (ONCE) break; await new Promise((r) => setTimeout(r, INTERVAL)); } while (!stop);
}
main().catch((e) => { console.error(e); process.exit(1); });
