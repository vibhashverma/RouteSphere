# Architecture

Diagrams: [system](docs/architecture/architecture.png) · [ER (generated from live schema)](docs/architecture/er-diagram.png) · [state machine](docs/architecture/state-machine.png) · [GPS data flow](docs/architecture/gps-dataflow.png). Mermaid ER source: `database/diagrams/er-diagram.mmd`.

## Services and ownership
| Service | Responsibility | Owns (writes) | Exposed |
|---|---|---|---|
| **Next.js web** | UI for 5 roles | nothing (no business data) | public |
| **Express API** `/api/v1` | all business rules, authn/z (JWT, RBAC, resource-level), validation, state machine, dispatch, fleet, routes, POD, notifications, analytics, docs | every table **except** the three below | public |
| **Tracking service** (FastAPI) | GPS ingestion, validation, `gps_events` history, forward-only `vehicle_latest_location`, ETA, fleet report | `gps_events`, `vehicle_latest_location`, `eta_records` | internal (shared key) |
| **Route service** (FastAPI) | stateless stop sequencing | none | internal |
| **Worker** | notification delivery with retry/DLQ, delayed-shipment sweep, silent-vehicle sweep | `jobs`/`notifications` status via the API's code | none |
| **PostgreSQL** | system of record | — | internal |

Authoritative data is never duplicated across services. The Express API reads tracking data over HTTP (never directly from the tracking tables); the route service receives all inputs in the request.

## Request path (browser → database → browser), e.g. "driver delivers a parcel"
1. Next.js driver page → `POST /api/v1/shipments/:id/pod` with bearer JWT.
2. Express: request-id middleware → JSON parse (4 MB for POD) → `authenticate` → `requireRole('driver')` → zod validation → image magic-byte/size check.
3. One DB transaction: `SELECT … FOR UPDATE` shipment → resource check (assigned driver) → insert `proof_of_delivery` (UNIQUE per shipment) → `transitionShipment` (state-machine + role check, history row, audit row, outbox notification rows + jobs, close assignment, free driver/vehicle) → commit.
4. JSON `{data, meta}` back; UI invalidates queries; customer page polls and shows "Delivered" + proof.

## GPS (capstone)
Append-only history keyed `UNIQUE(vehicle_id,event_id)`; ordering by device `recorded_at`; projection updated with `ON CONFLICT … DO UPDATE … WHERE existing.recorded_at < new.recorded_at` (atomic, forward-only); per-vehicle advisory lock serialises plausibility checks. Rejections: future timestamp, (0,0), outside `SERVICE_AREA`, implied speed > 200 km/h vs neighbouring fixes. See `docs/architecture/gps-dataflow.png`.

## Concurrency control
Lock order vehicle → driver → shipment in `assignShipment`; capacity checked under the vehicle lock; partial unique index `assignments(shipment_id) WHERE status='active'` as backstop; shipment status changes under `FOR UPDATE` with `version` bump; unique `(shipment_id,event_ref)` for idempotent transitions; `Idempotency-Key` table for creates; `FOR UPDATE SKIP LOCKED` job claiming.

## Reliability & observability
Timeouts + bounded retries + overall deadline for upstream calls (only idempotent calls retried); transactional outbox for notifications; dead-letter + admin retry; stuck-job recovery; graceful shutdown (API, worker, FastAPI lifespan). Structured JSON logs with request IDs (secrets redacted), `/health`, `/ready`, `/metrics` (HTTP counters, job depth, oldest-job age, tracking counters).
