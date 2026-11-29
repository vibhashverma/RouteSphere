import { describe, expect, it } from 'vitest';
import { allTransitions, legalTransition, nextStatuses, TERMINAL, type ShipmentStatus } from '../src/lib/stateMachine.js';

describe('shipment state machine', () => {
  it('terminal states have no exits', () => {
    for (const t of TERMINAL) expect(nextStatuses(t)).toEqual([]);
  });
  it('happy path is legal end to end', () => {
    const path: ShipmentStatus[] = ['created', 'processing', 'ready_for_dispatch', 'assigned', 'dispatched', 'in_transit', 'out_for_delivery', 'delivered'];
    for (let i = 0; i < path.length - 1; i++) expect(legalTransition(path[i], path[i + 1])).toBeTruthy();
  });
  it.each([['created', 'delivered'], ['delivered', 'created'], ['cancelled', 'processing'], ['in_transit', 'created'], ['assigned', 'in_transit'], ['ready_for_dispatch', 'dispatched']] as const)(
    '%s -> %s is illegal', (a, b) => expect(legalTransition(a, b)).toBeUndefined());
  it('every transition references known statuses and at least one role', () => {
    const known = new Set(allTransitions().flatMap((t) => [t.from, t.to]));
    for (const t of allTransitions()) { expect(known.has(t.from)).toBe(true); expect(t.roles.length).toBeGreaterThan(0); }
  });
  it('customers can never trigger a transition', () => {
    for (const t of allTransitions()) expect(t.roles).not.toContain('customer');
  });
});
