import type { Role } from './api';

export const NAV: Record<Role, { href: string; label: string }[]> = {
  dispatcher: [
    { href: '/dashboard', label: 'Dashboard' }, { href: '/dispatch', label: 'Dispatch' }, { href: '/shipments', label: 'Shipments' },
    { href: '/routes', label: 'Route planning' }, { href: '/fleet', label: 'Fleet' }, { href: '/analytics', label: 'Analytics' }, { href: '/notifications', label: 'Notifications' },
  ],
  fleet_admin: [
    { href: '/dashboard', label: 'Dashboard' }, { href: '/fleet', label: 'Fleet' }, { href: '/analytics', label: 'Analytics' }, { href: '/notifications', label: 'Notifications' },
  ],
  warehouse_operator: [
    { href: '/dashboard', label: 'Dashboard' }, { href: '/warehouse', label: 'Warehouse' }, { href: '/shipments', label: 'Shipments' }, { href: '/notifications', label: 'Notifications' },
  ],
  driver: [{ href: '/driver', label: 'My deliveries' }, { href: '/notifications', label: 'Notifications' }],
  customer: [{ href: '/track', label: 'My shipments' }, { href: '/notifications', label: 'Notifications' }],
};
export const HOME: Record<Role, string> = { dispatcher: '/dashboard', fleet_admin: '/dashboard', warehouse_operator: '/dashboard', driver: '/driver', customer: '/track' };
export const ROLE_LABEL: Record<Role, string> = { dispatcher: 'Dispatcher', fleet_admin: 'Fleet administrator', warehouse_operator: 'Warehouse operator', driver: 'Driver', customer: 'Customer' };

export const STATUS_LABEL: Record<string, string> = {
  created: 'Created', processing: 'Processing', ready_for_dispatch: 'Ready for dispatch', assigned: 'Assigned', dispatched: 'Dispatched', in_transit: 'In transit',
  arrived_at_stop: 'Arrived at stop', out_for_delivery: 'Out for delivery', delivered: 'Delivered', delivery_failed: 'Delivery failed', delayed: 'Delayed', cancelled: 'Cancelled', returned: 'Returned',
};
export const STATUS_TONE: Record<string, string> = {
  created: 'bg-slate-100 text-slate-700', processing: 'bg-amber-100 text-amber-800', ready_for_dispatch: 'bg-indigo-100 text-indigo-800', assigned: 'bg-sky-100 text-sky-800',
  dispatched: 'bg-blue-100 text-blue-800', in_transit: 'bg-blue-100 text-blue-800', arrived_at_stop: 'bg-teal-100 text-teal-800', out_for_delivery: 'bg-cyan-100 text-cyan-800',
  delivered: 'bg-green-100 text-green-800', delivery_failed: 'bg-red-100 text-red-800', delayed: 'bg-orange-100 text-orange-800', cancelled: 'bg-slate-200 text-slate-600', returned: 'bg-purple-100 text-purple-800',
};
