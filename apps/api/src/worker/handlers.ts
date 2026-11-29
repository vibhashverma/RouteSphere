import { pool, tx } from '../db/pool.js';
import { notifier } from '../integrations/index.js';
import { claim, complete, fail, recoverStuck, type Job } from '../lib/jobs.js';
import { log } from '../lib/logger.js';
import { transitionShipment } from '../lib/shipmentService.js';
import { config } from '../config.js';
import { httpJson } from '../lib/http.js';

/** notify job: send email via provider. Retry-safe: skips already-sent rows, passes an idempotency key to the provider. */
export async function handleNotify(job: Job) {
  const n = (await pool.query(`SELECT n.*, u.email FROM notifications n JOIN users u ON u.id=n.user_id WHERE n.id=$1`, [job.payload.notificationId])).rows[0];
  if (!n || n.status === 'sent') return;
  await pool.query('UPDATE notifications SET attempts=attempts+1 WHERE id=$1', [n.id]);
  try {
    await notifier.send({ to: n.email, subject: n.title, body: n.body, idempotencyKey: n.idempotency_key });
    await pool.query(`UPDATE notifications SET status='sent', last_error=NULL WHERE id=$1`, [n.id]);
  } catch (e) {
    await pool.query(`UPDATE notifications SET status=$2, last_error=$3 WHERE id=$1`, [n.id, job.attempts >= job.max_attempts ? 'dead' : 'failed', String((e as Error).message).slice(0, 300)]);
    throw e;
  }
}

/**
 * Delayed shipment detection.
 *  1) hard rule: delivery window already passed while still moving
 *  2) soft rule: tracking-service ETA is later than the window end
 * Transitions use eventRef so repeated sweeps / worker restarts are idempotent.
 */
export async function detectDelays(now = new Date()) {
  const rows = (await pool.query(
    `SELECT s.id, s.window_end, s.delivery_lat, s.delivery_lng, a.vehicle_id FROM shipments s LEFT JOIN assignments a ON a.shipment_id=s.id AND a.status='active'
     WHERE s.status IN ('dispatched','in_transit','out_for_delivery') LIMIT 500`)).rows;
  let delayed = 0;
  for (const s of rows) {
    let late = new Date(s.window_end) < now; let why = 'Delivery window has passed';
    if (!late && s.vehicle_id) {
      try {
        const eta = await httpJson<any>(`${config.trackingUrl}/v1/eta`, { service: 'tracking-service', method: 'POST', idempotent: true, timeoutMs: 2000, retries: 0, headers: { 'x-internal-key': config.internalKey },
          body: { shipment_id: s.id, vehicle_id: s.vehicle_id, stops: [{ lat: s.delivery_lat, lng: s.delivery_lng }], window_end: s.window_end } });
        if (eta?.late) { late = true; why = `ETA ${eta.eta} is after window end`; }
      } catch { /* tracking outage must not stop the sweep */ }
    }
    if (!late) continue;
    try {
      const r = await tx((c) => transitionShipment(c, { shipmentId: s.id, to: 'delayed', actor: { id: null, role: 'system' }, reason: why, eventRef: `delay:${s.id}` }));
      if (!r.replayed) delayed++;
    } catch (e: any) { if (e.code !== 'INVALID_TRANSITION') log.warn('delay transition failed', { id: s.id, err: String(e.message) }); }
  }
  return delayed;
}

/**
 * Tracking-silence detection (added after INCIDENT 2 "delayed tracking"): a vehicle that is carrying live shipments but
 * has not reported for `silentAfterSec` raises an in-app alert for dispatchers, de-duplicated per vehicle per hour.
 */
export async function detectSilentVehicles(now = new Date(), silentAfterSec = 600) {
  const active = (await pool.query(
    `SELECT DISTINCT a.vehicle_id, v.plate FROM assignments a JOIN vehicles v ON v.id=a.vehicle_id JOIN shipments s ON s.id=a.shipment_id
     WHERE a.status='active' AND s.status IN ('dispatched','in_transit','out_for_delivery','arrived_at_stop','delayed')`)).rows;
  if (!active.length) return 0;
  let latest: any;
  try {
    latest = await httpJson<any>(`${config.trackingUrl}/v1/latest`, { service: 'tracking-service', timeoutMs: 2000, retries: 0, headers: { 'x-internal-key': config.internalKey } });
  } catch (e) { log.warn('silence sweep: tracking service unreachable', { err: String((e as Error).message) }); return 0; }
  const dispatchers = (await pool.query(`SELECT id FROM users WHERE role='dispatcher' AND active`)).rows;
  const hour = Math.floor(now.getTime() / 3_600_000);
  let raised = 0;
  for (const v of active) {
    const fix = latest.items.find((i: any) => i.vehicle_id === v.vehicle_id);
    if (fix && fix.age_sec <= silentAfterSec) continue;
    const why = fix ? `last fix ${Math.round(fix.age_sec / 60)} min ago` : 'no GPS fix received';
    for (const d of dispatchers) {
      const r = await pool.query(
        `INSERT INTO notifications(user_id,kind,channel,title,body,status,idempotency_key) VALUES ($1,'tracking.silent','in_app',$2,$3,'sent',$4) ON CONFLICT (idempotency_key) DO NOTHING`,
        [d.id, 'Vehicle not reporting', `Vehicle ${v.plate} is carrying live shipments but ${why}.`, `tracking.silent:${v.vehicle_id}:${hour}:${d.id}`]);
      raised += r.rowCount ?? 0;
    }
  }
  return raised;
}

/** Drain the queue with bounded parallelism (added after INCIDENT 4: a single sequential consumer could not keep up). */
export async function runBatch(concurrency = 5, queue = 'notify') {
  let total = 0;
  for (;;) {
    const done = (await Promise.all(Array.from({ length: concurrency }, () => runOnce(queue)))).filter(Boolean).length;
    total += done;
    if (done === 0) return total;
  }
}

export async function runOnce(queue = 'notify') {
  const job = await claim(queue);
  if (!job) return false;
  try { await handleNotify(job); await complete(job.id); }
  catch (e) { const r = await fail(job, e); log.warn('job failed', { id: job.id, outcome: r, err: String((e as Error).message) }); }
  return true;
}

export async function workerLoop(signal: { stopped: boolean }) {
  let lastSweep = 0;
  while (!signal.stopped) {
    await recoverStuck().catch(() => {});
    let worked = false;
    if ((await runBatch().catch((e) => { log.error('worker error', { err: String(e) }); return 0; })) > 0) worked = true;
    if (Date.now() - lastSweep > 30_000) { lastSweep = Date.now(); const n = await detectDelays().catch((e) => { log.error('sweep error', { err: String(e) }); return 0; }); if (n) log.info('delays detected', { n });
      const q = await detectSilentVehicles().catch((e) => { log.error('silence sweep error', { err: String(e) }); return 0; }); if (q) log.info('silent vehicle alerts', { n: q }); }
    if (!worked) await new Promise((r) => setTimeout(r, 1000));
  }
}
