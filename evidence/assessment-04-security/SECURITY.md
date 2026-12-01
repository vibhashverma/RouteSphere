# Security design & verification

## Role permission matrix (enforced server-side; tests in `apps/api/tests/security.test.ts`, `shipments.test.ts`, `dispatch.test.ts`)
| Capability | Dispatcher | Driver | Warehouse op | Customer | Fleet admin |
|---|---|---|---|---|---|
| Create shipment | ✔ | – | – | ✔ own only | – |
| List/read shipments | all | **assigned only** | own warehouse | **own only** | – |
| Warehouse transitions (processing, ready) | ✔ | – | ✔ own | – | – |
| Assign / dispatch / unassign / cancel | ✔ | – | – | – | – |
| Driver transitions (in_transit … delivered) | – | ✔ assigned | – | – | – |
| Proof of delivery (write) | – | ✔ assigned | – | – | – |
| Proof of delivery (read incl. photo) | ✔ | ✔ assigned | – | ✔ own | – |
| Submit GPS | – | ✔ own vehicle only | – | – | – |
| Latest location | ✔ | assigned | – | **own, live only, no speed** | ✔ |
| Raw GPS history (sensitive) | ✔ | ✘ | ✘ | ✘ | ✔ |
| Vehicles / drivers / maintenance | read | – | – | – | **write** |
| Route planning | ✔ | own route | – | – | read plans |
| Analytics | ✔ | – | own warehouse | – | ✔ |
| Admin jobs / audit / fault injection | ✔ | – | – | – | ✔ |

Resources a caller may not see return **404**. A parametrised RBAC matrix test calls 12 endpoints with every role and asserts 401/403.

## Controls
- **AuthN**: bcrypt (cost 10), 15-min HS256 access JWT, 7-day refresh tokens stored only as SHA-256 hashes, rotation, **reuse detection revokes all sessions**, logout revokes; generic login errors + constant-time-ish compare; 8-failure/min limiter (in-memory; Redis in production).
- **Input**: zod on every body/query/param; JSON 100 KB limit (POD 4 MB, validated ≤ 2 MB decoded); parameterised SQL everywhere (SQL-injection test); coordinates range-checked; NaN/Inf rejected in the tracking service.
- **Files**: POD photo: allowlist PNG/JPEG, **magic-byte check**, size cap, server-generated filename (no traversal), stored outside web root, served only through an authorised endpoint with `no-store`/`nosniff`, orphan cleanup on failure.
- **Transport/headers**: helmet, CORS allowlist, HSTS + TLS at the Caddy proxy (deployment files; **not deployed**).
- **Secrets**: `.env` git-ignored; `.env.example` placeholders only; logger redacts keys containing password/token/secret/key/authorization.
- **Errors**: consistent envelope with request-id; 500s hide internals (tested: no stack/host leakage).
- **Webhooks**: HMAC-SHA256 over `timestamp.rawBody`, 5-min replay window, timing-safe compare, de-dup by event id.
- **Least privilege**: tracking/route services internal-only; DB unpublished in compose; non-root containers (unverified).
- **Audit**: status changes, assignments, maintenance, driver/vehicle creation, auth reuse events → `audit_logs` with request id.

## Known gaps
No MFA; shared internal key; localStorage refresh token (D-09); in-memory login limiter resets on restart; no malware scanning of uploads; no automated dependency scan executed (workflow written, not run).
