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
    while (!signal.stopped && (await runOnce().catch((e) => { log.error('worker error', { err: String(e) }); return false; }))) worked = true;
    if (Date.now() - lastSweep > 30_000) { lastSweep = Date.now(); const n = await detectDelays().catch((e) => { log.error('sweep error', { err: String(e) }); return 0; }); if (n) log.info('delays detected', { n }); }
    if (!worked) await new Promise((r) => setTimeout(r, 1000));
  }
}
