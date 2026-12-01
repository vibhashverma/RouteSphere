# Testing

| Suite | Tool | Count | Result (captured in `reports/testing/`) |
|---|---|---|---|
| API / integration (real PostgreSQL) | Vitest + Supertest | **131** | all pass |
| Tracking service (real PostgreSQL, threads) | pytest + HTTPX/TestClient | **26** | all pass |
| Route service | pytest | **16** + benchmark | all pass |
| Web components / schemas / API client | Vitest + React Testing Library | **25** | all pass |
| End-to-end (real browser, real services) | Playwright | **15** | all pass |
| Static | ESLint, Ruff, `tsc --noEmit` | – | clean |

## Coverage of the brief's required cases
- **Success / invalid input / authorization / failure path** for every module (see test names).
- **Duplicate & out-of-order GPS**: `test_tracking.py` — duplicate no-op, different payload can't overwrite, late event keeps history but not projection, shuffled arrival converges, **10 concurrent duplicates → 1 stored**, 30 concurrent shuffled events → projection = max, history ordered by device time.
- **Impossible coordinates**: out-of-range lat/lng, NaN, (0,0), future time, teleport (>200 km/h), outside service area, naive timestamps.
- **Concurrent assignment**: one shipment ↔ two vehicles → exactly one 201 + one 409; three 60 kg shipments on a 100 kg vehicle concurrently → exactly one succeeds; DB unique index rejects bypass.
- **Route capacity**: optimiser capacity/window tests; API all-or-nothing route assignment when capacity exceeded.
- **Status transitions**: state-machine unit tests, role matrix, illegal transition → 409 with allowed set, idempotent `eventRef`, concurrent conflicting transitions.
- **Notification retries**: transient failures (2 fails then success), outage → dead-letter → controlled retry → exactly one send; shared-flag outage; backlog drain exactly-once.
- **Regression tests for incidents** (`incidents.test.ts`, `test_regression_incident1…`).
- **Docs contract**: `contract.test.ts` — every route documented and every documented op exists (both directions), auth enforced.
- **Accessibility**: labelled fields, `aria-invalid`/`aria-describedby`, `role=alert`, dialog focus/Escape, one `h1` + `main` per page, mobile viewport driver flow.

## Defects found by the tests (and fixed)
1. NaN in a GPS payload crashed the tracking service validation response (500) → custom validation handler.
2. A retried proof-of-delivery returned 403 after completion → idempotent replay for non-cancelled assignments.
3. A driver could hold active assignments on several vehicles, making "their" vehicle ambiguous → one-vehicle-per-driver/one-driver-per-vehicle rule.
4. Simulator speed multiplier produced >200 km/h jumps that the service correctly rejected → simulator capped at 150 km/h.
(+ 5 production-style incidents: `docs/incidents/`.)

## Not covered
No load testing beyond sequential ingest timing (≈17 ms/event) and the optimiser benchmark; no browser matrix (Chromium only); no real third-party integration tests; CI never executed.
