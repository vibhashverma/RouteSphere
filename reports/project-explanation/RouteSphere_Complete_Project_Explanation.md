# 1. Executive summary

RouteSphere is a logistics platform for dispatchers, drivers, warehouse operators, customers and fleet administrators. It manages shipment orders, vehicles, drivers, warehouse queues, dispatch, route planning and optimisation, simulated GPS tracking, ETA, delivery proof, maintenance, notifications and analytics.

It is a real, running system: a Next.js web app, an Express REST API, two Python FastAPI services (tracking and route optimisation), a background worker and PostgreSQL. It was built against the Project 10 assessment brief (15 mandatory assessments plus a capstone on late, duplicate and out-of-order GPS events).

**Honest status.** Verified by running it: the application, all five role workflows, 131 API tests, 26 tracking tests, 16 route tests, 25 web tests, 15 browser end-to-end tests, the capstone GPS invariant, five live incident drills, backup and restore. **Mocked:** maps/geocoding, email and shipping labels. **Written but never executed:** the Docker stack and GitHub Actions workflows (no Docker and no GitHub remote were available). **Not done:** cloud deployment with HTTPS, GitHub pull requests/branch protection, real third-party integrations. All data is synthetic.

# 2. Problem statement

Logistics operators need one system where orders become assigned, dispatched, tracked and proven deliveries — while GPS data arrives late, out of order and duplicated, vehicles have capacity limits and maintenance windows, and each role may only see what it should (a customer must never see another customer's parcel; raw driver location history is sensitive).

# 3. Project objectives

- Translate the business problem into a maintainable, verifiable architecture.
- Typed, responsive React/Next.js UI and a secure Node/Express REST API.
- PostgreSQL schema with constraints, transactions, indexes and migrations.
- A clearly bounded Python/FastAPI tracking service and route optimiser.
- Safe integrations (timeouts, retries, idempotency, webhook verification).
- Prove correctness with unit, API, integration, end-to-end, security and failure-path tests.
- Operate it: observe, back up, restore, and respond to incidents.

# 4. Business requirements

Shipment orders with items, stops, delivery windows and priority; a controlled lifecycle; fleet and driver management with capacity, availability and maintenance; warehouse processing queues; route planning with capacity and windows; GPS events with latest-position projection; ETA; dispatch and assignment; proof of delivery; notifications; analytics. Non-functional: server-side authorisation, validation, reliability under duplicates/outages, pagination and indexing, accessibility, observability, data integrity and backups.

# 5. User roles

| Role | Core capabilities |
|---|---|
| Dispatcher | create/manage shipments, plan routes, assign, dispatch, monitor map, handle exceptions |
| Driver | see only assigned jobs and route, update permitted statuses, send GPS, submit proof, report failed delivery |
| Warehouse operator | see own warehouse queue, process shipments and mark them ready |
| Customer | see own shipments, ETA, timeline, latest location while live, proof when delivered |
| Fleet administrator | manage vehicles, drivers, maintenance; fleet analytics |

# 6. Architecture

![System architecture](docs/architecture/architecture.png)

The Next.js app is only a UI. The Express API is the primary business API and the **only** public entry point for data and the only place authorisation happens. FastAPI services are internal. PostgreSQL is the system of record. A worker process delivers notifications and runs sweeps.

# 7. Service boundaries and data ownership

The Express API owns every table except `gps_events`, `vehicle_latest_location` and `eta_records`, which only the tracking service writes. The route service is stateless. No authoritative data is duplicated: the API reads tracking data over HTTP rather than from the tracking tables. Services trust a shared internal key and are never exposed publicly.

# 8. Technology stack and justification

| Choice | Reason |
|---|---|
| Next.js App Router + TypeScript + Tailwind | required stack; typed, responsive UI |
| TanStack Query + zod | caching/polling for live views; schema-based form validation |
| Express 5 + zod + `pg` (raw SQL) | explicit control of locks, partial unique indexes, ON CONFLICT clauses (decision D-01) |
| FastAPI + Pydantic + psycopg | clear bounded services with automatic validation and OpenAPI |
| PostgreSQL | transactions, constraints, partial indexes, advisory locks |
| Postgres job queue (SKIP LOCKED) | Redis not installed; transactional outbox; Redis/BullMQ documented as the production option |
| Vitest/Supertest, pytest, RTL, Playwright | required test stack |

# 9. Project structure

`apps/web` (Next.js), `apps/api` (Express, modules, worker handlers, tests), `apps/tracking-service`, `apps/route-service`, `apps/worker` (process entry), `database/migrations`, `simulator` (GPS simulator), `scripts` (run, drills, backup, docs generation), `docs`, `evidence` (per-assessment evidence), `reports`, `docker`, `.github/workflows`.

# 10. Database design

25 tables and 32 foreign keys, created by three versioned SQL migrations. Key constraints: `UNIQUE(vehicle_id, event_id)` on GPS events; a partial unique index allowing only one *active* assignment per shipment; `UNIQUE(shipment_id, event_ref)` for idempotent status events; CHECK constraints on enums, coordinates, weights and time windows; foreign keys everywhere. Indexes target measured access patterns (status/created, customer, vehicle/time, shipment/time, job readiness).

# 11. ER diagram

![ER diagram generated from the live schema](docs/architecture/er-diagram.png)

# 12. Shipment lifecycle and state machine

![State machine](docs/architecture/state-machine.png)

Thirteen states with 26 legal transitions, each with the roles allowed to perform it. Illegal moves return `409 INVALID_TRANSITION` with the allowed set; wrong role returns 403. Each change runs in one transaction under a row lock and writes status history (actor, reason, timestamp, previous/new status, event reference), an audit record and outbox notification rows. `delivered` is reachable only through proof of delivery.

# 13. Authentication and RBAC

bcrypt-hashed passwords; 15-minute JWT access tokens; refresh tokens stored only as SHA-256 hashes, rotated on use; **reuse of a revoked token revokes every session of that user**; logout revokes. RBAC is enforced by middleware per route, plus resource-level checks in `access.ts`. A parametrised test calls 12 endpoints with every role.

# 14. Location security

Raw GPS history is available only to dispatchers and fleet administrators. Customers get the latest point only, only while the shipment is live, without speed or driver identity. Drivers can submit GPS only for the vehicle of their own active assignment (the vehicle id comes from the server). Resources a caller may not see return 404. Tests assert each of these, including an E2E cross-customer check.

# 15. Shipment management

Create (with Idempotency-Key replay), list with filter/search/pagination, detail with items/stops/assignment/allowed next actions, edit before assignment with optimistic `version` checks, history, status transitions, mock shipping label. Totals are computed server-side from items.

# 16. Fleet management

Vehicles (type, capacity, status, computed load, next maintenance), create/update with duplicate-plate protection, maintenance lifecycle (scheduled → in progress → completed/cancelled) that blocks starting service while a vehicle has active assignments and flags overdue work.

# 17. Driver management

Driver creation (user and profile in one transaction), synthetic licence data with expiry, availability, active/completed job counts. Expired licences cannot be assigned. A driver works one vehicle at a time and a vehicle has one driver at a time (rule added after a test exposed the ambiguity).

# 18. Warehouse management

Per-warehouse queues (incoming, processing, ready, outgoing, returns) sorted by priority and due date; operators are restricted to their own warehouse and can only perform warehouse transitions.

# 19. Dispatch engine

`assignShipment` locks vehicle → driver → shipment in a fixed order, checks status, availability, licence, one-vehicle-per-driver and **capacity under the vehicle lock**, inserts the assignment (partial unique index as backstop) and transitions the shipment. Identical retries replay. Concurrency tests: two simultaneous assignments of one shipment → one 201 + one 409; three 60 kg shipments racing for a 100 kg vehicle → exactly one succeeds.

# 20. Route planning

![Route optimisation screenshot](evidence/assessment-05-route-optimization/route-optimization-result.png)

The dispatcher picks a depot, vehicle and ready shipments; the API calls the Python service, persists the plan and stops, and can assign the whole route to a driver atomically (all or nothing).

# 21. Route optimisation algorithm

A time-window-aware nearest-neighbour construction (score = travel + wait + 0.1 × slack) followed by 2-opt segment reversal accepted only when the route stays feasible and shorter. Distances are haversine × 1.3 at the vehicle speed; **no live traffic**. Complexity: O(n²) construction; 2-opt O(n³) worst case, bounded by pass count and a 3 s time budget.

# 22. Algorithm limitations

Heuristic, not optimal; single vehicle; one scalar capacity; no pickup-and-delivery pairing or multi-trip; hard windows mean infeasible stops are returned as *unserved with a reason* rather than forced; ETA/distances are estimates. Benchmark (fixed seed): 10 stops 1.4 ms, 25 stops 24 ms, 50 stops 166 ms, 100 stops 1.4 s; 2-opt shortened routes by 7.6–16.6 % over construction alone. A first implementation took 20 s for 100 stops; rewriting the simulation with a distance matrix and float minutes made it ~14× faster with identical results.

# 23. GPS ingestion

![GPS data flow](docs/architecture/gps-dataflow.png)

Drivers (or the simulator, through the public API) post events `{eventId, lat, lng, recordedAt, speed}`. Express authorises and forwards to the tracking service, which validates and stores.

# 24. Event history

`gps_events` is append-only. Each accepted event is stored exactly once, keyed `(vehicle_id, event_id)`, ordered by **device time**, never by arrival time.

# 25. Latest-position projection

`vehicle_latest_location` is updated with `INSERT … ON CONFLICT DO UPDATE … WHERE existing.recorded_at < new.recorded_at`. The comparison lives in SQL, so it is atomic and a late event cannot overwrite a newer fix even under concurrency. A per-vehicle advisory lock serialises validation and insert.

# 26. Out-of-order and duplicate events

Duplicates return `200 duplicate` and change nothing (even with a different payload). Late events return `202 late:true`: kept in history, projection untouched. Tests: shuffled arrival converges to the newest; 10 concurrent duplicates → 1 row; 30 concurrent shuffled events → projection = max and history complete. Live: a chaos simulation produced 12 out-of-order arrivals and 5 rejected duplicates; SQL confirmed projection = newest for every vehicle and no duplicate keys — also on a restored backup.

# 27. Rejected events

Future timestamps, (0,0), coordinates outside the configured `SERVICE_AREA`, NaN/Inf, naive timestamps, and movement implying more than 200 km/h relative to neighbouring fixes are rejected with a reason and not stored.

# 28. ETA calculation

Remaining straight-line distance × 1.3 road factor ÷ recent median speed (clamped 15–60 km/h, default 35) + 5 min dwell per stop. Confidence from fix age: high < 2 min, medium < 10 min, low otherwise. The response states its basis ("no live traffic data") and a `late` flag against the delivery window. The UI shows the same wording.

# 29. Tracking service

FastAPI: `POST /v1/events`, `GET /v1/latest[/{id}]`, `GET /v1/history`, `POST /v1/eta`, `GET /v1/reports/fleet`, health/ready/metrics. Pydantic validation, request ids, internal-key auth, graceful pool shutdown. Sequential ingest ≈ 17 ms/event (≈ 59 events/s).

# 30. Proof of delivery

![Proof of delivery form (driver, mobile)](evidence/assessment-01-frontend/proof-of-delivery-form.png)

Recipient name, notes, location, optional PNG/JPEG ≤ 2 MB verified by magic bytes, server-generated file name, stored outside the web root, served only through an authorised endpoint (`no-store`, `nosniff`). Stored and delivered in one transaction; retries replay; no orphan files on failure.

# 31. Maintenance

![Maintenance records](evidence/assessment-02-backend/maintenance-records.png)

Scheduling, start/complete/cancel, overdue flags, availability impact (vehicle becomes unassignable while in maintenance and returns to available on completion).

# 32. Notification system

Status changes write in-app notifications immediately and queue email jobs in the same transaction (transactional outbox). The worker delivers through a provider adapter with an idempotency key; failures retry with exponential backoff, then dead-letter; admins can re-queue. Delayed-shipment and silent-vehicle alerts are also raised here.

# 33. Integration adapters

Maps/geocoding, email and shipping labels sit behind interfaces. **All three are mocks** and are labelled so in the API (`mock: true`), UI and docs. Real and tested: timeouts, bounded retries only for idempotent calls, overall deadline, 429/Retry-After handling, provider outage handling, webhook HMAC verification with a replay window and de-duplication.

# 34. Frontend

![Dispatcher console](evidence/assessment-01-frontend/dispatcher-map-and-list.png)

Dashboard, dispatcher map/list console, shipments, route planning, fleet (vehicles/drivers/maintenance), warehouse, driver mobile interface, customer tracking, notifications and analytics. Every screen calls the real API. Loading, empty and error states are implemented; forms validate with zod and show visible, linked errors.

![Driver mobile interface](evidence/assessment-01-frontend/driver-mobile-interface.png)

![Customer tracking](evidence/assessment-01-frontend/customer-tracking.png)

# 35. Backend API

Versioned `/api/v1`, consistent `{data, meta}` / `{error:{code,message,details,requestId}}` envelopes, pagination, filtering, request ids, structured logs, graceful shutdown, health/readiness/metrics. 56 documented operations.

# 36. FastAPI services

Two services: tracking (stateful via PostgreSQL) and route optimiser (stateless). Both validate with Pydantic, authenticate with the internal key, expose `/health` and `/ready`, and are covered by pytest (42 tests).

# 37. Database and transactions

Operations that must succeed together run in one transaction: shipment creation (shipment, items, stops, history, notification), status change (row lock, history, audit, outbox, assignment settlement), proof of delivery (proof + transition), driver creation, route-plan assignment (all or nothing). Concurrency decisions are documented in ARCHITECTURE.md.

# 38. Jobs and Redis

Jobs live in a PostgreSQL table claimed with `FOR UPDATE SKIP LOCKED`, with attempts, backoff, dead state, stuck-job recovery and idempotency keys. **Redis/BullMQ was not used or tested** (Redis is not installed on the development machine); the queue interface isolates that swap.

# 39. Docker

Dockerfiles (API/worker, web standalone, Python services), `docker-compose.yml` with health checks, volumes, resource limits, an internal-only database and one-shot migrations, plus a production override with Caddy (automatic HTTPS) and Prometheus. **These files were never executed**: Docker is not installed on the development machine.

# 40. Local setup without Docker

`scripts/start-all.ps1` initialises a project-local PostgreSQL cluster (port 5433), migrates, seeds, and starts the web app, API, tracking service, route service and worker, then waits for health. Verified repeatedly, including restarts of individual services.

# 41. Git collaboration

Feature/fix/docs/test branches merged with `--no-ff`, meaningful commit messages, local release tags (`v0.1.0`, `v1.0.0`). No GitHub remote existed, so pull requests, issues, reviews and branch protection were **not** performed; recommended settings and a route-logic review checklist are documented.

# 42. CI/CD

Three workflows (ci, security, release) cover lint, typecheck, API/Python/web tests against real PostgreSQL service containers, build, Playwright E2E, dependency/secret/CodeQL/image scans, GHCR image publishing and staged deployment with a manual production approval. They are YAML-valid but **have never run**. The same checks were run locally.

# 43. API documentation

OpenAPI 3 (56 operations), self-hosted Swagger UI at `/api/v1/docs`, a Postman collection with a login script, and a markdown reference — all generated from one route table. A contract test fails if any implemented route is undocumented or any documented operation does not exist, and checks that auth is enforced.

# 44. Security summary

Server-side RBAC and resource checks, rotating refresh tokens with reuse detection, zod validation on every input, parameterised SQL, upload content verification, helmet/CORS, redacted structured logs, HMAC webhooks, internal-only services, audit trail. Gaps: no MFA, shared internal key, localStorage refresh token, in-memory login limiter, no executed dependency scan.

# 45. Testing

| Suite | Tests | Result |
|---|---|---|
| API / integration | 131 | pass |
| Tracking service | 26 | pass |
| Route service | 16 | pass |
| Web components | 25 | pass |
| Playwright E2E | 15 | pass |
| ESLint / Ruff / tsc | – | clean |

Defects found by tests and fixed: NaN payload crashed validation response; retried proof of delivery returned 403; ambiguous multi-vehicle driver; simulator exceeded the speed limit the service enforces.

# 46. Performance benchmarks

Route optimiser: see section 22. Tracking ingest ≈ 17 ms per event sequentially. Lists are paginated (limit ≤ 100) with indexes on measured access patterns. No load test was run and no query-plan study was done.

# 47. Deployment

**Not deployed.** No cloud host, domain or credentials were available. Deployment steps and a production-like compose file are documented in `docs/deployment/DEPLOYMENT.md`. HTTPS, monitoring and network isolation are prepared but unverified.

# 48. Monitoring

`/metrics` exposes HTTP counters, job counts per status, queue depth and oldest-job age, and tracking counters (accepted, duplicate, rejected, late). Alert rules derived from the incidents are in `docker/alerts.yml` (never loaded into a running Prometheus).

# 49. Backups

`scripts/backup.ps1` takes a compressed `pg_dump` with a SHA-256 manifest and retention. `scripts/restore-verify.ps1` restores into a scratch database and checks the checksum, row counts for 11 tables, 32 foreign keys and 60 indexes, referential integrity and the capstone invariant, then drops the scratch database. **Verified for real**: all counts matched and the invariant held.

# 50. Incident simulations

Five live drills on the running stack: incorrect GPS position, delayed tracking, route calculation failure, queue backlog, notification outage. Each was reproduced, inspected, fixed, regression-tested and re-run. They are drills, not production incidents.

# 51. Root-cause analyses

| Incident | Root cause | Fix |
|---|---|---|
| Incorrect GPS position | lat/lng-swapped first fix had no neighbour for the jump check | configurable service-area bound |
| Delayed tracking | stale position only shown, nobody alerted | worker sweep alerts dispatchers |
| Route failure | hung service held a request for timeout × attempts | retries 1 + overall deadline |
| Queue backlog | backlog age invisible; sequential consumer | age/depth metrics + parallel drain |
| Notification outage | outage flag not visible to worker process | DB-backed fault flags; retry/DLQ verified |

# 52. Assessment-by-assessment status

| # | Assessment | Status |
|---|---|---|
| 01 | Logistics frontend | verified |
| 02 | Backend APIs | verified |
| 03 | Database | verified |
| 04 | Location and role security | verified |
| 05 | Python route optimisation | verified (heuristic) |
| 06 | FastAPI tracking service | verified |
| 07 | Dispatch and event engine | verified |
| 08 | Integrations | **mocked** |
| 09 | Docker stack | **partial** — files written, not run; non-Docker stack verified |
| 10 | Git collaboration | **partial** — local only |
| 11 | CI/CD | **written, not executed** |
| 12 | Tracking and dispatch testing | verified |
| 13 | API documentation | verified |
| 14 | Deployment | **not deployed**; backup/restore verified |
| 15 | Incident simulation | verified (drills) |

# 53. Capstone verification

Live invariants after a chaos run: 67 events, 67 distinct keys, 4 vehicles all with projection equal to the newest event, 12 out-of-order arrivals preserved in history. Backed by 26 tracking tests including concurrency.

# 54. Self-assessment against the scoring rubric

The brief scores each assessment out of 100 (functional 30, architecture 25, code quality 15, testing 15, documentation 15). These are **self-estimates, not evaluator scores**, and are deliberately conservative where evidence is missing:

| Area | Estimate | Reason |
|---|---|---|
| 01–07, 12, 13, 15 | 80–90 each | working, tested, documented; limits noted |
| 08 | 55–65 | mocks only |
| 09 | 40–50 | Docker never run |
| 10 | 35–45 | no remote/PRs |
| 11 | 40–50 | workflows unexecuted |
| 14 | 30–40 | not deployed |

# 55. Screenshots

![Login validation](evidence/assessment-01-frontend/login-validation-errors.png)

![Create shipment validation](evidence/assessment-01-frontend/create-shipment-validation.png)

![Shipment details](evidence/assessment-01-frontend/shipment-details.png)

![Warehouse dashboard](evidence/assessment-01-frontend/warehouse-dashboard.png)

![Fleet vehicles](evidence/assessment-01-frontend/fleet-vehicles.png)

![Analytics](evidence/assessment-01-frontend/analytics.png)

![Customer cannot see another customer's shipment](evidence/assessment-04-security/customer-cannot-see-other-shipment.png)

# 56. Demo video

`videos/final-demo/RouteSphere_Project_Demo.mp4` — a Playwright-recorded walkthrough of the real application with on-screen captions (sign-in and validation, dashboard, shipment creation, warehouse processing, route optimisation, assignment and dispatch, GPS simulation in chaos mode, customer tracking and access limits, driver delivery with proof, fleet, analytics, notifications, API docs, tests, capstone invariants, incident drills, and a final honest status card). Re-record with `cd apps/web; npx playwright test -c playwright.demo.config.ts` then `scripts/encode-demo.ps1`.

# 57. Challenges and solutions

| Challenge | Solution |
|---|---|
| Machine PostgreSQL needed an unknown password | project-local cluster on port 5433 (dev only) |
| No Redis/Docker/ffmpeg | Postgres queue; unverified Docker files, clearly labelled; encoder from a Python wheel |
| Tests exposed 4 real defects | fixed with regression tests (section 45) |
| Fault injection invisible to the worker | shared DB flags |
| Drill harness hung on Windows pipes | `stdio: ignore` for service start |

# 58. Known limitations

Not deployed; no live traffic; heuristic single-vehicle optimiser; mocks for all third parties; no Redis; Docker and CI unexecuted; no GitHub collaboration artefacts; refresh token in localStorage; shared internal key; no load testing; Chromium-only E2E; license/driver data synthetic.

# 59. Mocked integrations

Geocoding (deterministic hash-based coordinates plus a small known-places table), email (in-memory mock with fault injection), shipping labels (deterministic fake carrier reference), carrier webhook (simulated sender, real signature verification).

# 60. Future improvements

Redis/BullMQ adapter, httpOnly-cookie sessions, per-service tokens/mTLS, quarantine table for rejected GPS, circuit breaker for the route service, multi-vehicle VRP and traffic-aware ETA, k6 load tests and query-plan evidence, real provider sandboxes, deployment with HTTPS and monitoring, GitHub workflow with protected main.

# 61. Interview preparation — the 30-second pitch

RouteSphere is a full-stack logistics platform: Next.js UI, Express API, and two Python FastAPI services for GPS tracking and route optimisation on PostgreSQL. Its centrepiece is a GPS pipeline that keeps full event history, deduplicates and orders by device time, and never lets a late packet move a vehicle backwards. Authorisation is enforced server-side for five roles, and I verified it with 200+ automated tests, live incident drills and a restored backup.

# 62. The two-minute explanation

Customers order shipments; warehouse staff process them; a dispatcher plans a route through the Python optimiser (nearest-neighbour plus 2-opt under capacity and delivery windows), assigns a driver and vehicle — a transaction that locks rows in a fixed order and checks capacity under the lock — then dispatches. The driver app posts simulated GPS to the API, which authorises the vehicle and forwards to the tracking service. That service stores every valid event once, keyed by vehicle and event id, ordered by device timestamp, and updates a latest-position row only when the new timestamp is newer — in one SQL statement, so concurrency cannot regress it. ETA is derived from the latest fix with stated confidence and no pretence of live traffic. A worker sends notifications through a transactional outbox with retries and a dead-letter path and raises alerts for delayed shipments and silent vehicles. I tested success, validation, authorisation and failure paths, ran five incident drills on the live stack and fixed what they exposed.

# 63. The five-minute technical architecture explanation

Trace "driver delivers a parcel": the Next.js driver page calls `POST /shipments/:id/pod` with a bearer token. Express assigns a request id, authenticates the JWT, checks the driver role, validates the body with zod and verifies the photo by magic bytes and size. Then one transaction: lock the shipment row, verify the driver is assigned, insert the proof (unique per shipment, so a retry replays), run the state machine (legal transition, role allowed), insert history, audit and outbox notification rows, close the assignment and free the driver and vehicle, commit. The response returns to the UI, which invalidates its queries; the customer's polling page then shows Delivered with the proof, served through an authorised endpoint. For GPS: Express never trusts a client-supplied vehicle id; the tracking service validates (range, future, null-island, service area, speed vs neighbours), takes a per-vehicle advisory lock, inserts into the unique-keyed history and upserts the projection with a `WHERE older < newer` clause. Failures: upstream calls have timeouts, bounded retries only for idempotent operations and an overall deadline; outages return safe 503s with request ids; the worker retries with backoff, dead-letters and exposes metrics.

# 64. Technical interview questions and answers

**Why raw SQL instead of an ORM?** The design depends on row locks, partial unique indexes, `ON CONFLICT … WHERE` and advisory locks; writing them directly keeps the concurrency story explicit and testable. Cost: more boilerplate and loose row typing.

**How do you prevent two dispatchers assigning the same shipment?** Row locks in a fixed order (vehicle, driver, shipment), a status check under the lock, and a partial unique index `WHERE status='active'` as a backstop; a test races two requests and expects one 201 and one 409.

**How do you handle out-of-order GPS?** Order by device time, dedupe on `(vehicle_id,event_id)`, and update the projection only when `recorded_at` is newer, inside the SQL upsert. Late events are kept in history only.

**What if a device clock is wrong?** Future timestamps are rejected and implausible jumps versus neighbouring fixes are rejected, but a consistently skewed clock would mis-order events. A server-side receive-time sanity window or quarantine table is the next step.

**Why does a customer get 404 for someone else's shipment?** To avoid confirming that the resource exists.

**Is the route optimiser optimal?** No. It is a documented heuristic; hard windows mean infeasible stops are reported as unserved with reasons.

**How is idempotency done?** Idempotency-Key table for creates; `eventRef` unique index for status events; event ids for GPS; provider idempotency keys for email; naturally idempotent assign/dispatch/proof endpoints.

**What was not completed?** Deployment, Docker execution, CI runs, GitHub collaboration and real integrations — all labelled.

**Which incident taught the most?** The hung route service: timeout × retries multiplied the caller's wait, so I added an overall deadline.

**What would you change for production?** httpOnly cookie sessions, mTLS between services, Redis-backed rate limiting and queues, a quarantine table for rejected GPS, real provider sandboxes and executed CI/CD.

# 65. Conclusion

RouteSphere delivers a working, tested logistics platform with a carefully engineered GPS pipeline and real operational evidence (E2E runs, live incident drills, verified backup and restore). The gaps — deployment, Docker and CI execution, GitHub collaboration and real third-party integrations — are stated plainly rather than hidden, and the repository contains what is needed to close them once the external resources exist.
