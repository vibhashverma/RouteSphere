# Assessment 04 — Location & role security

**Status: COMPLETED AND VERIFIED**

Driver assignment scoping, dispatcher-only dispatch, customer own-shipment visibility (404 on others), raw GPS history restricted to dispatcher/fleet, customers get latest point only while live. RBAC matrix test + E2E cross-customer check.

**Code:** `apps/api/tests/security.test.ts`, `docs/security/SECURITY.md`

## Checklist
- [x] Implementation committed
- [x] Automated tests pass (see test-run files)
- [x] Documentation (this file + docs/)
- [x] Demonstrated on the running system

## Evidence inventory (real files in this folder)
- `SECURITY.md`
- `customer-cannot-see-other-shipment.png`
- `security-and-api-test-run.txt`

All evidence is genuine output from this repository on the author's machine, using synthetic data. Anything not run is labelled above.

![customer-cannot-see-other-shipment.png](customer-cannot-see-other-shipment.png)
