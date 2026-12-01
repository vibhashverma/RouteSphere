# Assessment 03 — Logistics database

**Status: COMPLETED AND VERIFIED**

25 tables / 32 FKs; partial unique index for one active assignment per shipment; UNIQUE(vehicle_id,event_id); UNIQUE(shipment_id,event_ref); CHECK constraints; versioned SQL migrations; transactions and locks documented; backup + verified restore (see assessment-14).

**Code:** `database/migrations/*.sql`, `database/diagrams/`

## Checklist
- [x] Implementation committed
- [x] Automated tests pass (see test-run files)
- [x] Documentation (this file + docs/)
- [x] Demonstrated on the running system

## Evidence inventory (real files in this folder)
- `er-diagram.png`

All evidence is genuine output from this repository on the author's machine, using synthetic data. Anything not run is labelled above.

![er-diagram.png](er-diagram.png)
