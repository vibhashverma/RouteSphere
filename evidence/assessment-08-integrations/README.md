# Assessment 08 — Logistics integrations

**Status: MOCKED**

Maps/geocoding, email notifications and shipping labels are MOCK providers behind interfaces. Real and tested: timeouts, bounded retries, 429/Retry-After handling, outage handling, idempotency keys, webhook HMAC verification + replay window + de-dup. NO real provider was integrated.

**Code:** `apps/api/src/integrations`, `apps/api/src/lib/http.ts`

## Checklist
- [ ] Implementation committed
- [ ] Automated tests pass (see test-run files)
- [x] Documentation (this file + docs/)
- [ ] Demonstrated on the running system

## Evidence inventory (real files in this folder)
- `integration-mock-test-run.txt`

All evidence is genuine output from this repository on the author's machine, using synthetic data. Anything not run is labelled above.


