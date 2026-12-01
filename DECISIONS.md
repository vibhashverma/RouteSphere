# Technical decisions & trade-offs

| # | Decision | Why | Trade-off / alternative |
|---|---|---|---|
| D-01 | Raw SQL via `pg` + SQL migration files, zod at the edges (no ORM) | Domain relies on row locks, partial unique indexes, `ON CONFLICT … WHERE`, advisory locks — clearer and verifiable in SQL; fewer moving parts | More boilerplate and manual row typing (`any` at the edge). Prisma/Drizzle would add type safety |
| D-02 | Postgres-backed job queue (`SKIP LOCKED`) locally; Redis/BullMQ documented for production | Redis is not installed on the dev machine; outbox written in the same transaction as the state change gives exactly-the-same-commit atomicity | Polling latency (1 s) and DB load vs BullMQ. Interface (`lib/jobs.ts`) isolates the swap. **Redis is not used or verified.** |
| D-03 | Tracking service owns GPS tables; API reads over HTTP | Clear ownership; Python service is a real bounded context | Extra hop; the two share one database (separate schemas would be stricter) |
| D-04 | Authorization only in Express; internal services trust a shared key | One enforcement point, least duplication | Shared key is coarse; mTLS / per-service tokens for production |
| D-05 | Order GPS by **device time**, dedupe by `(vehicle,event_id)`, forward-only projection in SQL | Late/duplicate/out-of-order tolerant; atomic under concurrency | Trusts device clocks within bounds (future timestamps rejected). Large clock skew would mis-order |
| D-06 | Reject implausible events (future, 0/0, outside service area, >200 km/h) instead of storing flagged | Keeps history trustworthy for ETA/projection | Genuine anomalies are lost from history; a quarantine table is the next step |
| D-07 | Customers see 404 (not 403) for others' resources; raw GPS history only for dispatcher/fleet | No existence leak; location history is sensitive | Slightly harder debugging |
| D-08 | State machine in code + DB CHECK on status values; every change in one transaction with history/audit/outbox | Explicit, testable transitions | Transition table duplicated in docs (generated diagram + `/shipments/transitions`) |
| D-09 | Access token in memory/sessionStorage, refresh token in localStorage, rotation + reuse detection | Works without cookie/CORS setup in demos | XSS can steal the refresh token; production should use httpOnly SameSite cookies |
| D-10 | Route optimiser = NN + 2-opt heuristic, hard time windows, 3 s improvement budget | Predictable, explainable, fast (100 stops ≈ 1.4 s) | Not optimal; single vehicle; no live traffic; infeasible stops reported, not forced |
| D-11 | ETA = straight-line×1.3 / recent speed + dwell, with confidence from fix age and explicit basis text | Honest without a traffic provider | Inaccurate in congestion |
| D-12 | API runs TypeScript via `tsx` (no compile step) | Simpler deploy of a small service | Slower cold start; a `tsc` build is the hardening step |
| D-13 | Fault-injection flags in DB (`system_flags`) | Worker is a separate process; drills must affect it | Disabled when `NODE_ENV=production` |
| D-14 | Integrations are mocks behind interfaces; no real provider was configured | No credentials/paid services; PDF permits mocks | Real provider behaviour (quotas, auth) is untested |
| D-15 | Project-local Postgres on :5433 with trust auth | The machine's Postgres required an unknown password; avoids touching system config | Dev only; never use trust auth beyond localhost |
| D-16 | Local-only evidence: backups, drills and E2E are real; CI/Docker/deploy are written but unexecuted | No Docker, no GitHub remote, no host | Marked "not verified" everywhere |
