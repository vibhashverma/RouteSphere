# Assessment Capstone — late / out-of-order / duplicate GPS

**Status: COMPLETED AND VERIFIED**

History preserved, duplicates no-op, forward-only projection. Verified by 26 tracking tests (incl. concurrency), a live chaos simulation (12 out-of-order arrivals kept, 5 duplicates rejected) and SQL invariants (projection = newest event; no duplicate keys), also on a restored backup.

**Code:** `apps/tracking-service/app/service.py`

## Checklist
- [x] Implementation committed
- [x] Automated tests pass (see test-run files)
- [x] Documentation (this file + docs/)
- [x] Demonstrated on the running system

## Evidence inventory (real files in this folder)
- `capstone-event-ordering-tests.txt`
- `gps-dataflow.png`
- `live-chaos-simulation.txt`
- `live-invariants.txt`

All evidence is genuine output from this repository on the author's machine, using synthetic data. Anything not run is labelled above.

![gps-dataflow.png](gps-dataflow.png)
