# Assessment 07 — Dispatch & event engine

**Status: COMPLETED AND VERIFIED**

Assignment with locking/capacity/licence checks, 13-state machine with role matrix, delayed-shipment detection (window passed or ETA late), retry/dead-letter jobs, idempotent events (eventRef).

**Code:** `apps/api/src/lib/stateMachine.ts`, `apps/api/src/modules/dispatch.ts`, `apps/api/src/worker`

## Checklist
- [x] Implementation committed
- [x] Automated tests pass (see test-run files)
- [x] Documentation (this file + docs/)
- [x] Demonstrated on the running system

## Evidence inventory (real files in this folder)
- `dispatch-and-event-engine-test-run.txt`
- `state-machine.png`
- `ui-assign-and-dispatch.png`

All evidence is genuine output from this repository on the author's machine, using synthetic data. Anything not run is labelled above.

![state-machine.png](state-machine.png)

![ui-assign-and-dispatch.png](ui-assign-and-dispatch.png)
