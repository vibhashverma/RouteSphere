import type { Role } from './auth.js';

export type ShipmentStatus =
  | 'created' | 'processing' | 'ready_for_dispatch' | 'assigned' | 'dispatched' | 'in_transit'
  | 'arrived_at_stop' | 'out_for_delivery' | 'delivered' | 'delivery_failed' | 'delayed' | 'cancelled' | 'returned';
export type Actor = Role | 'system';

// [from, to, roles allowed to perform the transition]
const T: [ShipmentStatus, ShipmentStatus, Actor[]][] = [
  ['created', 'processing', ['warehouse_operator', 'dispatcher']],
  ['created', 'cancelled', ['dispatcher']],
  ['processing', 'ready_for_dispatch', ['warehouse_operator', 'dispatcher']],
  ['processing', 'cancelled', ['dispatcher']],
  ['ready_for_dispatch', 'assigned', ['dispatcher']],
  ['ready_for_dispatch', 'cancelled', ['dispatcher']],
  ['assigned', 'dispatched', ['dispatcher']],
  ['assigned', 'ready_for_dispatch', ['dispatcher']],
  ['assigned', 'cancelled', ['dispatcher']],
  ['dispatched', 'in_transit', ['driver', 'system']],
  ['dispatched', 'delayed', ['system', 'dispatcher']],
  ['in_transit', 'arrived_at_stop', ['driver']],
  ['in_transit', 'out_for_delivery', ['driver']],
  ['in_transit', 'delayed', ['system', 'dispatcher']],
  ['delayed', 'in_transit', ['driver', 'dispatcher', 'system']],
  ['delayed', 'out_for_delivery', ['driver']],
  ['delayed', 'arrived_at_stop', ['driver']],
  ['delayed', 'delivery_failed', ['driver', 'dispatcher']],
  ['arrived_at_stop', 'out_for_delivery', ['driver']],
  ['arrived_at_stop', 'delivered', ['driver']],
  ['arrived_at_stop', 'delivery_failed', ['driver']],
  ['out_for_delivery', 'delivered', ['driver']],
  ['out_for_delivery', 'delivery_failed', ['driver']],
  ['out_for_delivery', 'delayed', ['system', 'dispatcher']],
  ['delivery_failed', 'returned', ['dispatcher']],
  ['delivery_failed', 'ready_for_dispatch', ['dispatcher']],
];

export const TERMINAL: ShipmentStatus[] = ['delivered', 'cancelled', 'returned'];
export const ACTIVE_TRACKED: ShipmentStatus[] = ['dispatched', 'in_transit', 'arrived_at_stop', 'out_for_delivery', 'delayed'];

export function legalTransition(from: ShipmentStatus, to: ShipmentStatus) {
  return T.find(([f, t]) => f === from && t === to);
}
export function nextStatuses(from: ShipmentStatus) {
  return T.filter(([f]) => f === from).map(([, t, r]) => ({ to: t, roles: r }));
}
export const allTransitions = () => T.map(([from, to, roles]) => ({ from, to, roles }));
