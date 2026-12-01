# RouteSphere API reference

> Generated from `scripts/gen-api-docs.mjs` (same table as `openapi.json` and the Postman collection). Interactive docs: `http://localhost:4000/api/v1/docs`.

## Conventions

- Base URL `/api/v1`; JSON; `Authorization: Bearer <accessToken>`; every response carries `x-request-id`.
- Success `{ "data": …, "meta": … }`; error `{ "error": { "code", "message", "details?", "requestId" } }`.
- Pagination `?page=&limit=` (limit ≤ 100) → `meta.total`.
- Resources a caller may not see return **404**, not 403 (no existence leak).
- Idempotency: `Idempotency-Key` on `POST /shipments`; `eventRef` on status changes; `eventId` on GPS events; assign/dispatch/POD are naturally idempotent.

## Error codes

- **400** — Validation error (VALIDATION_ERROR / BAD_REQUEST)
- **401** — Missing/invalid token
- **403** — Authenticated but role not permitted
- **404** — Not found — also returned for resources the caller may not see
- **409** — State conflict (INVALID_TRANSITION, ALREADY_ASSIGNED, VERSION_CONFLICT, …)
- **413** — Payload too large
- **422** — Business rule violated (CAPACITY_EXCEEDED, LICENSE_EXPIRED, …)
- **429** — Rate limited
- **503** — Dependency unavailable (TRACKING_UNAVAILABLE, ROUTE_SERVICE_UNAVAILABLE, …)

## Auth

| Method | Path | Roles | Summary |
|---|---|---|---|
| POST | `/auth/login` | public | Sign in; returns a 15-minute access token and a rotating refresh token |
| POST | `/auth/refresh` | public | Rotate refresh token. Re-using a revoked token revokes every session of that user. |
| POST | `/auth/logout` | public | Revoke a refresh token |
| GET | `/auth/me` | dispatcher, fleet_admin, warehouse_operator, driver, customer | Current user |

## Shipments

| Method | Path | Roles | Summary |
|---|---|---|---|
| GET | `/shipments` | dispatcher, warehouse_operator, customer, driver | List shipments visible to the caller (customers: own; drivers: assigned; warehouse: own warehouse; dispatcher: all) |
| POST | `/shipments` | dispatcher, customer | Create a shipment order. Supports Idempotency-Key. |
| GET | `/shipments/transitions` | dispatcher, fleet_admin, warehouse_operator, driver, customer | The complete state machine: every legal transition and which roles may perform it |
| GET | `/shipments/by-tracking/{tn}` | dispatcher, warehouse_operator, customer, driver | Find a visible shipment by tracking number |
| GET | `/shipments/{id}` | dispatcher, warehouse_operator, customer, driver | Shipment detail with items, stops, assignment and allowed next statuses. 404 (not 403) when not visible. |
| PATCH | `/shipments/{id}` | dispatcher | Edit before assignment. Optional optimistic `version` check (409 VERSION_CONFLICT). |
| GET | `/shipments/{id}/history` | dispatcher, warehouse_operator, customer, driver | Status history (customers do not see internal actors) |
| POST | `/shipments/{id}/status` | dispatcher, driver, warehouse_operator | Request a status transition. Enforced by the state machine + role matrix. `delivered` requires proof of delivery. `eventRef` makes the call idempotent. |
| POST | `/shipments/{id}/label` | dispatcher, warehouse_operator | Create a shipping label (MOCK carrier). Idempotent per shipment. |

## Proof of delivery

| Method | Path | Roles | Summary |
|---|---|---|---|
| POST | `/shipments/{id}/pod` | driver | Record proof and mark delivered in ONE transaction. Optional base64 PNG/JPEG ≤ 2 MB (magic-byte checked). Retrying returns the stored proof. |
| GET | `/shipments/{id}/pod` | dispatcher, customer, driver | Proof of delivery metadata |
| GET | `/shipments/{id}/pod/photo` | dispatcher, customer, driver | Photo bytes (authorised on every read; never a public URL) |

## Dispatch

| Method | Path | Roles | Summary |
|---|---|---|---|
| POST | `/dispatch/assign` | dispatcher | Assign shipment to driver+vehicle. Locks vehicle→driver→shipment; checks capacity, licence, availability; idempotent for identical requests. |
| POST | `/dispatch/unassign` | dispatcher | assigned → ready_for_dispatch and free resources |
| POST | `/dispatch/dispatch` | dispatcher | assigned → dispatched (idempotent) |
| GET | `/dispatch/board` | dispatcher | Counts by status and free drivers/vehicles |

## Fleet

| Method | Path | Roles | Summary |
|---|---|---|---|
| GET | `/fleet/vehicles` | dispatcher, fleet_admin | List vehicles with computed load and next maintenance |
| POST | `/fleet/vehicles` | fleet_admin | Create a vehicle |
| GET | `/fleet/vehicles/{id}` | dispatcher, fleet_admin | Vehicle with maintenance history |
| PATCH | `/fleet/vehicles/{id}` | fleet_admin | Update capacity/status (blocked while in service) |
| GET | `/fleet/drivers` | dispatcher, fleet_admin | List drivers with active/completed job counts |
| POST | `/fleet/drivers` | fleet_admin | Create a driver (user + profile in one transaction). Synthetic licence data only. |
| GET | `/fleet/drivers/me` | driver | The calling driver's own profile |
| PATCH | `/fleet/drivers/{id}` | fleet_admin | Set off-duty / update licence expiry (blocked while on duty) |

## Maintenance

| Method | Path | Roles | Summary |
|---|---|---|---|
| POST | `/fleet/vehicles/{id}/maintenance` | fleet_admin | Schedule maintenance |
| GET | `/fleet/maintenance` | dispatcher, fleet_admin | List maintenance records (flags overdue) |
| POST | `/fleet/maintenance/{id}/status` | fleet_admin | Start / complete / cancel. Starting is refused while the vehicle has active assignments. |

## Routes

| Method | Path | Roles | Summary |
|---|---|---|---|
| POST | `/routes/plans` | dispatcher | Optimise stop order via the Python route service (heuristic, no live traffic). `save:false` previews. |
| GET | `/routes/plans` | dispatcher, fleet_admin | Recent route plans |
| GET | `/routes/plans/{id}` | dispatcher | Plan with ordered stops |
| POST | `/routes/plans/{id}/assign` | dispatcher | Assign every shipment on the plan to one driver — atomic (all or nothing) |
| GET | `/routes/mine` | driver | Driver: my active stops in order |

## Tracking

| Method | Path | Roles | Summary |
|---|---|---|---|
| POST | `/tracking/events` | driver | Driver submits a GPS event for THEIR assigned vehicle. Duplicate → 200 `duplicate`; late → 202 `late:true` (history kept, projection not regressed); impossible → 422. |
| GET | `/tracking/vehicles/latest` | dispatcher, fleet_admin | Latest position of every vehicle (dispatch map) |
| GET | `/tracking/shipments/{id}/location` | dispatcher, fleet_admin, customer, driver, warehouse_operator | Latest location. Customers get lat/lng only, and only while the shipment is live. |
| GET | `/tracking/shipments/{id}/history` | dispatcher, fleet_admin | RAW GPS history — sensitive; dispatcher/fleet admin only |
| GET | `/tracking/vehicles/{id}/history` | dispatcher, fleet_admin | RAW GPS history per vehicle — sensitive |
| GET | `/tracking/shipments/{id}/eta` | dispatcher, fleet_admin, customer, driver, warehouse_operator | ETA with confidence and stated basis (no live traffic) |
| GET | `/tracking/report` | dispatcher, fleet_admin | Aggregated fleet tracking report |

## Warehouse

| Method | Path | Roles | Summary |
|---|---|---|---|
| GET | `/warehouses` | dispatcher, fleet_admin, warehouse_operator, driver, customer | List warehouses |
| GET | `/warehouses/{id}/queue` | warehouse_operator, dispatcher | Incoming / processing / ready / outgoing queues (operators: own warehouse only) |

## Notifications

| Method | Path | Roles | Summary |
|---|---|---|---|
| GET | `/notifications` | dispatcher, fleet_admin, warehouse_operator, driver, customer | My notifications (in-app or email history) |
| POST | `/notifications/{id}/read` | dispatcher, fleet_admin, warehouse_operator, driver, customer | Mark my notification read |

## Analytics

| Method | Path | Roles | Summary |
|---|---|---|---|
| GET | `/analytics/summary` | dispatcher, fleet_admin, warehouse_operator | KPIs: totals, on-time rate, volume, fleet utilisation, driver performance, maintenance |
| GET | `/analytics/tracking` | dispatcher, fleet_admin | Tracking-service fleet report |

## Integrations

| Method | Path | Roles | Summary |
|---|---|---|---|
| GET | `/maps/geocode` | dispatcher, customer, warehouse_operator | Geocode an address (MOCK provider). 429 + Retry-After on provider limit; 503 on outage. |

## Webhooks

| Method | Path | Roles | Summary |
|---|---|---|---|
| POST | `/webhooks/carrier` | public | Inbound carrier webhook. HMAC-SHA256 of `${timestamp}.${rawBody}` in X-RouteSphere-Signature, 5-minute window, de-duplicated by event id. |

## Operations

| Method | Path | Roles | Summary |
|---|---|---|---|
| GET | `/admin/jobs` | dispatcher, fleet_admin | Jobs by status (default dead) + queue stats |
| POST | `/admin/jobs/{id}/retry` | dispatcher, fleet_admin | Controlled recovery: re-queue a dead/failed job |
| GET | `/admin/audit` | dispatcher, fleet_admin | Audit log |
| GET | `/admin/integrations` | dispatcher, fleet_admin | Which integrations are real vs mock |
| POST | `/admin/integrations/fault` | dispatcher, fleet_admin | Fault injection for incident drills (disabled in production) |

## Examples

```bash
# login
curl -s localhost:4000/api/v1/auth/login -H "content-type: application/json" -d '{"email":"dispatcher@routesphere.test","password":"Passw0rd!demo"}'
# submit a GPS event as a driver (duplicate -> 200 duplicate; late -> 202 late:true)
curl -s localhost:4000/api/v1/tracking/events -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"eventId":"e-1","lat":12.97,"lng":77.59,"recordedAt":"2026-01-01T10:00:00Z"}'
```

## Webhook signing

```js
const sig = crypto.createHmac("sha256", WEBHOOK_SECRET).update(`${timestamp}.${rawBody}`).digest("hex");
// headers: X-RouteSphere-Timestamp: <unix seconds>, X-RouteSphere-Signature: <sig>
```
