import type { Db } from '../db/pool.js';
import type { AuthUser } from './auth.js';
import { notFound } from './errors.js';

/**
 * Resource-level authorization for shipments. Returns the row if visible to the user, otherwise 404
 * (we do not reveal the existence of resources the caller cannot see).
 *
 *  dispatcher          -> all shipments
 *  warehouse_operator  -> shipments originating at their warehouse
 *  customer            -> shipments they own
 *  driver              -> shipments with a non-cancelled assignment to them
 *  fleet_admin         -> none (fleet scope only)
 */
export async function visibleShipment(db: Db, user: AuthUser, id: string, lock = false) {
  const r = await db.query(`SELECT * FROM shipments WHERE id=$1 ${lock ? 'FOR UPDATE' : ''}`, [id]);
  const s = r.rows[0];
  if (!s || !(await canSeeShipment(db, user, s))) throw notFound('Shipment not found');
  return s;
}

export async function canSeeShipment(db: Db, user: AuthUser, s: { id: string; customer_id: string; origin_warehouse_id: string }) {
  switch (user.role) {
    case 'dispatcher': return true;
    case 'customer': return s.customer_id === user.id;
    case 'warehouse_operator': return !!user.warehouseId && s.origin_warehouse_id === user.warehouseId;
    case 'driver': return isAssignedDriver(db, user.id, s.id);
    default: return false;
  }
}

export async function isAssignedDriver(db: Db, userId: string, shipmentId: string, activeOnly = false) {
  const r = await db.query(
    `SELECT 1 FROM assignments a JOIN drivers d ON d.id=a.driver_id
     WHERE a.shipment_id=$1 AND d.user_id=$2 AND ${activeOnly ? "a.status='active'" : "a.status<>'cancelled'"} LIMIT 1`,
    [shipmentId, userId]);
  return (r.rowCount ?? 0) > 0;
}

export async function driverOf(db: Db, userId: string) {
  const r = await db.query(`SELECT * FROM drivers WHERE user_id=$1`, [userId]);
  return r.rows[0] as { id: string; vehicle_id: string | null; status: string; license_expiry: string } | undefined;
}
