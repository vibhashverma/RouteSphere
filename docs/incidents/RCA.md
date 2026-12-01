# Incident drills and root-cause analyses

These are **controlled drills on the author's local stack** (synthetic data), not production incidents. Each was reproduced, inspected, fixed, regression-tested and re-run live. Raw output: `evidence/assessment-15-incidents/`. Scripts: `scripts/incidents-1-repro.mjs`, `scripts/incident-drills.mjs`. Regression tests: `apps/api/tests/incidents.test.ts`, `apps/tracking-service/tests/test_tracking.py`.

---
## INC-1 Incorrect GPS position
- **Symptom**: a vehicle appears ~7,000 km away (Arctic).
- **Reproduce** (before fix): first fix with lat/lng swapped (77.59, 12.97) → `200 accepted`, projection = swapped values (`incident-1-reproduction-BEFORE-fix.txt`).
- **Inspect**: both values individually valid; the plausibility check compares against a *neighbouring* fix, and a vehicle's first fix has none.
- **Root cause**: no absolute sanity bound; validation relied on a neighbour.
- **Fix**: `SERVICE_AREA` bounding box (tracking service) → `422 outside_service_area`, nothing stored.
- **Regression**: `test_regression_incident1_swapped_first_fix_rejected`, `test_service_area_disabled_by_default`. Live re-run: 422, projection 404, correct fix 200 (`incident-1-drill.txt`).
- **Prevention**: region bound per deployment; alert `GpsRejectedSpike`; device-firmware validation. **Recovery** if a bad fix is already stored: delete the event row and recompute the projection from `max(recorded_at)` (documented SQL in the capstone README).
- **Residual risk**: a swapped pair that still falls inside the region is only caught by the neighbour rule on the next fix.

## INC-2 Delayed tracking (vehicle goes silent)
- **Symptom**: dispatch map shows a stale vehicle; customers see an old position.
- **Reproduce** (live): live shipment with a driver whose only fix is 20 min old → fleet report `stale=3`, ETA confidence `low`; **no alert existed**.
- **Root cause**: staleness was displayed passively (grey marker, low confidence) but nobody was notified.
- **Fix**: worker sweep `detectSilentVehicles` (every 30 s) alerts all dispatchers once per vehicle per hour (idempotency key); tolerant of tracking outage.
- **Regression**: 3 tests (stale, no fix at all vs fresh, tracking unreachable). **Live**: alert "Vehicle KA01AB1004 is carrying live shipments but last fix 20 min ago." raised ~31 s later by the separate worker process (`incident-2-drill.txt`).
- **Prevention**: alert `GpsNoEvents`; stale flag + low ETA confidence in UI. **Recovery**: contact driver; events arriving late are still stored without regressing the projection.

## INC-3 Route calculation failure
- **Symptom**: route planning errors / hangs.
- **Drill A (live)**: route service killed → `503 ROUTE_SERVICE_UNAVAILABLE` in 173 ms with a safe message + request id; the rest of dispatch keeps working; after restart planning succeeds (`incident-3-drill.txt`). *(The first attempt of this drill failed because my drill harness could not restart the service — a harness bug, fixed; the log shown is the clean re-run.)*
- **Drill B (test)**: a service that accepts connections but never answers. **Root cause found**: timeout (8 s) × 3 attempts = 24 s+ blocking a request.
- **Fix**: retries 1, `deadlineMs` = 1.5 × timeout, configurable `ROUTE_TIMEOUT_MS`.
- **Regression**: hung local server → 503 in < 1.2 s; `httpJson` deadline test; retry count test (2 calls).
- **Prevention/recovery**: dispatchers can still assign without optimisation; retry button; circuit breaker is a documented next step.

## INC-4 Queue backlog
- **Symptom**: customer emails delayed.
- **Reproduce (live)**: worker killed, 25 shipments created → `due=25`, oldest job waiting 16 s; in-app notifications unaffected.
- **Root causes**: (1) backlog age was not observable; (2) the consumer processed one job at a time.
- **Fix**: `routesphere_jobs_due` / `routesphere_jobs_oldest_age_seconds` metrics; `runBatch` (5 parallel claims, `SKIP LOCKED`); alert `JobBacklogOld`.
- **Regression**: 40-job backlog visible in `/metrics`, drains to 0 with **exactly one send per idempotency key**; outage keeps jobs queued with backoff and drains after recovery. **Live**: drained in 8.1 s after worker restart, 0 dead jobs (`incident-4-drill.txt`).
- **Recovery**: restart worker (jobs persisted; `recoverStuck` re-queues orphaned `running` jobs).

## INC-5 Notification outage
- **Symptom**: emails stop; provider errors.
- **Hidden defect found while preparing the drill**: the fault flag lived in API-process memory, so the separate worker never saw it (and a real outage would not have been *injectable* for drills). **Fix**: DB-backed `system_flags`.
- **Live drill**: outage on → shipment created, in-app notification `sent` immediately, email `failed (attempts=1)`; outage off → email `sent (attempts=2)` automatically, no duplicate (`incident-5-drill.txt`).
- **Behaviour guarantees**: core flow unaffected; retries with exponential backoff (5·2ⁿ s, max 5 attempts); then dead-letter and `POST /admin/jobs/:id/retry`; provider call carries an idempotency key.
- **Prevention**: alert `DeadJobs`; provider fallback is a next step.
