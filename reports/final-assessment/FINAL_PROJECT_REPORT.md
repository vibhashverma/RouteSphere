# RouteSphere — Final Project Report (Project 10)

Status vocabulary: **Completed and verified** · **Implemented but not fully verified** · **Mocked** · **Partially completed** · **Not completed** · **Blocked**

## 1. Overview
Logistics platform for dispatchers, drivers, warehouse operators, customers and fleet administrators: shipments, fleet, drivers, warehouse queues, dispatch, route optimisation, simulated GPS tracking, ETA, proof of delivery, maintenance, notifications, analytics. Synthetic data only.

## 2. Architecture and stack
Next.js 15 (App Router, TypeScript, Tailwind, TanStack Query, zod) → Express 5 API (JWT/RBAC, raw SQL via `pg`) → PostgreSQL; FastAPI **tracking** service and FastAPI **route** service (internal); worker with a Postgres job queue. Diagrams: `docs/architecture/`. Details: `ARCHITECTURE.md`, `DECISIONS.md`.

## 3. Assessment status
| # | Assessment | Status |
|---|---|---|
| 01 | Logistics frontend | Completed and verified |
| 02 | Backend APIs | Completed and verified |
| 03 | Database | Completed and verified |
| 04 | Location & role security | Completed and verified |
| 05 | Python route optimisation | Completed and verified (heuristic; limits documented) |
| 06 | FastAPI tracking service | Completed and verified |
| 07 | Dispatch & event engine | Completed and verified |
| 08 | Integrations | **Mocked** (maps, email, labels); retry/timeout/429/webhook logic real and tested |
| 09 | Docker stack | **Partially completed** — Docker files written but **never executed** (no Docker); non-Docker stack verified |
| 10 | Git collaboration | **Partially completed** — local branches/merges/tags only; no PRs, issues, branch protection |
| 11 | CI/CD | **Implemented but not executed** — workflows YAML-valid, never run |
| 12 | Tracking & dispatch testing | Completed and verified |
| 13 | API documentation | Completed and verified |
| 14 | Deployment | **Not completed / blocked** — not deployed; backup + restore verified locally |
| 15 | Incident simulation | Completed and verified (live drills, RCAs) |
| – | Capstone (late/duplicate/out-of-order GPS) | Completed and verified |

## 4. Test results (captured in `reports/testing/`, `evidence/assessment-12-testing/`)
| Suite | Result |
|---|---|
| API / integration (Vitest + Supertest, real PostgreSQL) | 131 / 131 passed |
| Tracking service (pytest) | 26 / 26 |
| Route service (pytest) + benchmark | 16 / 16 |
| Web components (Vitest + RTL) | 25 / 25 |
| Playwright E2E (real browser + real services) | 15 / 15 |
| ESLint, Ruff, `tsc --noEmit` | clean |
Not run: any CI execution; load tests; real-provider tests.

## 5. Security verification
RBAC matrix test over 12 endpoints × all roles; cross-customer/driver/warehouse access returns 404; raw GPS history restricted; refresh-token rotation + reuse detection; upload magic-byte checks; webhook HMAC + replay window; no stack traces leaked; secrets git-ignored (checked: no `.env` tracked). Details and gaps: `docs/security/SECURITY.md`.

## 6. Build status
Web production build passes; API/tracking/route/worker/web run locally. Docker images not built.

## 7. How to run
Local (Windows, no Docker): `.\scripts\start-all.ps1 -Seed` — see `README.md`. Docker (unverified): `docker compose up -d --build`.

## 8. Demo credentials & URLs (synthetic, local)
Password `Passw0rd!demo`: dispatcher@ / fleet@ / warehouse@ / driver1..4@ / customer@ / customer2@ `routesphere.test`. Web http://localhost:3000 · API http://localhost:4000/api/v1 · Swagger http://localhost:4000/api/v1/docs · tracking :8001 · route :8002.

## 9. Repository and artefact paths
- GitHub URL: **none — no remote repository was created** (local git history with branches, merges and tags).
- Project explanation PDF: `reports/project-explanation/RouteSphere_Complete_Project_Explanation.pdf` (+ `.md` source)
- Demo video: `videos/final-demo/RouteSphere_Project_Demo.mp4` — see section 10
- Evidence: `evidence/<assessment>/README.md` (index: `evidence/README.md`); screenshots, test runs, incident drill logs, capstone invariants, backup/restore output
- API docs: `docs/api/` (OpenAPI, Postman, reference)

## 10. Demo video
**Recorded for real** — `videos/final-demo/RouteSphere_Project_Demo.mp4` (H.264, ≈ 4 min 45 s, 1280×720, on-screen captions, no voice-over). It is a Playwright screen recording of the actual running application (synthetic data) with a live GPS simulator in chaos mode in the background. It shows: sign-in + validation, dashboard, shipment creation, warehouse processing, route optimisation, assignment and dispatch, live map/ETA, customer tracking and access limits, driver delivery with proof, customer proof view, fleet/maintenance/analytics, notifications, Swagger docs, then cards for test results, capstone invariants, incident drills and an honest final status.

**Shortfalls vs the brief:** it is ≈ 5 minutes, not 8–15; it has captions but no narration; it does not show Docker, CI or deployment (none exist as verified artefacts). Re-record: `cd apps/web; npx playwright test -c playwright.demo.config.ts`, then `scripts/encode-demo.ps1` (uses the ffmpeg bundled in the `imageio-ffmpeg` Python wheel).

## 11. Real vs mocked
Real: PostgreSQL, API, both FastAPI services, worker, JWT auth, state machine, locks/idempotency, optimiser, GPS pipeline (simulated devices), file storage, backups. **Mocked:** geocoding/maps, email delivery, shipping labels, carrier webhook sender. No external service is contacted.

## 12. Limitations
No live traffic (ETA is an estimate and says so); optimiser is a single-vehicle heuristic; Redis/BullMQ not used; Docker, CI and deployment unexecuted; no GitHub collaboration artefacts; refresh token in localStorage; shared internal service key; Chromium-only E2E; no load testing. The PDF has 65 consolidated sections covering every topic in the requested outline (some outline items share a section).

## 13. Self-assessment (estimates, NOT evaluator scores)
Rubric per assessment: functional 30 · architecture 25 · code quality 15 · testing/error handling 15 · docs/demo 15.

| Assessment | Estimated /100 | Basis |
|---|---|---|
| 01 | ~85 | complete UI, E2E, a11y checks; no cross-browser |
| 02 | ~88 | 56 documented ops, 131 tests |
| 03 | ~88 | constraints, concurrency tests, verified restore |
| 04 | ~88 | matrix + E2E; no pen-test |
| 05 | ~82 | heuristic, benchmarked, limits stated |
| 06 | ~88 | capstone-grade tests + live chaos |
| 07 | ~85 | state machine, concurrency, sweeps |
| 08 | ~60 | mocks only |
| 09 | ~45 | files never run |
| 10 | ~40 | local only |
| 11 | ~45 | workflows unexecuted |
| 12 | ~88 | broad coverage; no load test |
| 13 | ~92 | contract-tested docs |
| 14 | ~35 | not deployed |
| 15 | ~85 | live drills; not real incidents |
| **Total** | **≈ 1,000 / 1,500 (≈ 67 %)** | unverified guess; evaluators decide |

## 14. Remaining blockers (need the owner)
GitHub repo + Actions run; Docker install and `compose up`; VM/domain/HTTPS deployment; real provider sandbox credentials if desired; Redis if BullMQ is wanted.
