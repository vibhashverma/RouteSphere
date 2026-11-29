import type pg from 'pg';
import { audit } from './audit.js';
import { conflict, forbidden, notFound } from './errors.js';
import { enqueue } from './jobs.js';
import { legalTransition, nextStatuses, type Actor, type ShipmentStatus } from './stateMachine.js';

export interface TransitionInput {
  shipmentId: string;
  to: ShipmentStatus;
  actor: { id: string | null; role: Actor };
  reason?: string | null;
  /** Idempotency reference: applying the same ref twice is a no-op. */
  eventRef?: string | null;
  requestId?: string;
}

const NOTIFY_ON: Partial<Record<ShipmentStatus, { kind: string; title: string }>> = {
  created: { kind: 'shipment.created', title: 'Shipment created' },
  assigned: { kind: 'shipment.assigned', title: 'Driver assigned' },
  dispatched: { kind: 'shipment.dispatched', title: 'Shipment dispatched' },
  in_transit: { kind: 'shipment.in_transit', title: 'Shipment in transit' },
  out_for_delivery: { kind: 'shipment.out_for_delivery', title: 'Out for delivery' },
  delayed: { kind: 'shipment.delayed', title: 'Shipment delayed' },
  delivered: { kind: 'shipment.delivered', title: 'Shipment delivered' },
  delivery_failed: { kind: 'shipment.delivery_failed', title: 'Delivery attempt failed' },
  cancelled: { kind: 'shipment.cancelled', title: 'Shipment cancelled' },
};

/**
 * The single place where shipment status changes. Must be called inside a transaction.
 * Concurrency: row lock (SELECT ... FOR UPDATE) serialises competing transitions; version is bumped.
 */
export async function transitionShipment(c: pg.PoolClient, i: TransitionInput) {
  const r = await c.query('SELECT * FROM shipments WHERE id=$1 FOR UPDATE', [i.shipmentId]);
  const s = r.rows[0];
  if (!s) throw notFound('Shipment not found');

  if (i.eventRef) {
    const dup = await c.query('SELECT 1 FROM shipment_status_history WHERE shipment_id=$1 AND event_ref=$2', [s.id, i.eventRef]);
    if (dup.rowCount) return { shipment: s, replayed: true };
  }
  const legal = legalTransition(s.status, i.to);
  if (!legal) {
    throw conflict(`Cannot move shipment from '${s.status}' to '${i.to}'`, 'INVALID_TRANSITION', {
      from: s.status, to: i.to, allowed: nextStatuses(s.status).map((n) => n.to),
    });
  }
  if (!legal[2].includes(i.actor.role)) throw forbidden(`Role '${i.actor.role}' may not move a shipment from '${s.status}' to '${i.to}'`);

  const u = await c.query(
    `UPDATE shipments SET status=$2, version=version+1, updated_at=now() WHERE id=$1 RETURNING *`, [s.id, i.to]);
  await c.query(
    `INSERT INTO shipment_status_history(shipment_id,from_status,to_status,actor_id,reason,event_ref) VALUES ($1,$2,$3,$4,$5,$6)`,
    [s.id, s.status, i.to, i.actor.id, i.reason ?? null, i.eventRef ?? null]);
  await audit(c, i.actor.id, 'shipment.status', 'shipment', s.id, { from: s.status, to: i.to, reason: i.reason }, i.requestId);
  await notifyShipment(c, u.rows[0], i.to);
  if (['delivered', 'cancelled', 'returned'].includes(i.to)) await settleAssignment(c, s.id, i.to === 'delivered' || i.to === 'returned' ? 'completed' : 'cancelled');
  if (s.status === 'assigned' && i.to === 'ready_for_dispatch') await settleAssignment(c, s.id, 'cancelled');
  return { shipment: u.rows[0], replayed: false };
}

/** Close the active assignment and free the driver/vehicle when nothing else is active for them. */
export async function settleAssignment(c: pg.PoolClient, shipmentId: string, to: 'completed' | 'cancelled') {
  const a = (await c.query(`UPDATE assignments SET status=$2 WHERE shipment_id=$1 AND status='active' RETURNING driver_id,vehicle_id`, [shipmentId, to])).rows[0];
  if (!a) return;
  const left = await c.query(`SELECT 1 FROM assignments WHERE driver_id=$1 AND status='active' LIMIT 1`, [a.driver_id]);
  if (!left.rowCount) await c.query(`UPDATE drivers SET status='available' WHERE id=$1 AND status='on_duty'`, [a.driver_id]);
  const vleft = await c.query(`SELECT 1 FROM assignments WHERE vehicle_id=$1 AND status='active' LIMIT 1`, [a.vehicle_id]);
  if (!vleft.rowCount) await c.query(`UPDATE vehicles SET status='available' WHERE id=$1 AND status='in_service'`, [a.vehicle_id]);
}

/** Transactional outbox: notification rows + email jobs commit atomically with the status change. */
export async function notifyShipment(c: pg.PoolClient, s: any, status: ShipmentStatus) {
  const n = NOTIFY_ON[status];
  if (!n) return;
  const recipients: { id: string; email: string }[] = (await c.query(`SELECT id,email FROM users WHERE id=$1`, [s.customer_id])).rows;
  if (['delayed', 'delivery_failed'].includes(status)) {
    recipients.push(...(await c.query(`SELECT id,email FROM users WHERE role='dispatcher' AND active`)).rows);
  }
  const body = `Shipment ${s.tracking_number}: ${n.title}.`;
  for (const u of recipients) {
    const key = `${n.kind}:${s.id}:${u.id}`;
    // in-app: delivered immediately (written in this transaction)
    await c.query(
      `INSERT INTO notifications(user_id,shipment_id,kind,channel,title,body,status,idempotency_key)
       VALUES ($1,$2,$3,'in_app',$4,$5,'sent',$6) ON CONFLICT (idempotency_key) DO NOTHING`,
      [u.id, s.id, n.kind, n.title, body, key + ':app']);
    // email: asynchronous, retried by the worker
    const e = await c.query(
      `INSERT INTO notifications(user_id,shipment_id,kind,channel,title,body,status,idempotency_key)
       VALUES ($1,$2,$3,'email',$4,$5,'pending',$6) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
      [u.id, s.id, n.kind, n.title, body, key + ':email']);
    if (e.rowCount) await enqueue(c, 'notify', { notificationId: e.rows[0].id }, `notify:${e.rows[0].id}`);
  }
}
