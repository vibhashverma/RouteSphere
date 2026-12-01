# RouteSphere — Fleet, Shipment, Dispatch & Real-Time Delivery Tracking (Project 10)

Dispatchers, drivers, warehouse operators, customers and fleet administrators manage shipments, vehicles, drivers,
routes, GPS tracking, ETA, proof of delivery, maintenance, notifications and analytics.
**All data is synthetic. GPS is simulated. Maps/geocoding, email notifications and shipping labels are MOCK integrations** (no external service is contacted).

| Layer | Tech |
|---|---|
| Web | Next.js 15 App Router, React 19, TypeScript, Tailwind v4, TanStack Query, zod |
| API | Node 22, Express 5, TypeScript, `pg` (SQL), zod, JWT + rotating refresh tokens |
| Tracking service | Python, FastAPI, Pydantic, psycopg (GPS ingest, projection, ETA, fleet report) |
| Route service | Python, FastAPI, Pydantic (stateless NN + 2-opt route optimiser) |
| Data | PostgreSQL (system of record); jobs in a Postgres queue (Redis/BullMQ = documented production option) |
| Tests | Vitest + Supertest, pytest + HTTPX, React Testing Library, Playwright |

See [ARCHITECTURE.md](ARCHITECTURE.md), [DECISIONS.md](DECISIONS.md), [PROJECT_STATUS.md](PROJECT_STATUS.md) (honest status per assessment), [docs/](docs/).

## Run locally on Windows / PowerShell — no Docker needed

Prerequisites: Node 22+, Python 3.11+, PostgreSQL 16+ binaries installed (e.g. `C:\Program Files\PostgreSQL\18`). Redis is **not** required.

```powershell
git clone <repo> RouteSphere; cd RouteSphere
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r apps\tracking-service\requirements.txt -r apps\route-service\requirements.txt
npm install
cd apps\web; npm run build; cd ..\..        # optional: production web build (otherwise dev server is used)
.\scripts\start-all.ps1 -Seed                # project-local Postgres on :5433, migrations, seed, all services
```
`start-all.ps1` creates `.env` from `.env.example` (placeholders; change secrets before any shared use), initialises a **project-local PostgreSQL cluster in `.pgdata`** (trust auth, localhost only — dev only), runs migrations, seeds synthetic data and starts: web :3000, API :4000, tracking :8001, route :8002, worker. Logs in `logs\`. Stop with `.\scripts\stop-all.ps1` (`-Db` also stops Postgres).

Manual steps: `npm run migrate`, `npm run seed -- --reset` (in `apps/api`), `npm start` (API), `npm start -w apps/worker`, `python -m uvicorn app.main:app --port 8001` (in `apps/tracking-service`), same on 8002 for `apps/route-service`, `npm run build && npm start` in `apps/web`.

### Demo accounts (synthetic; password for all: `Passw0rd!demo`)
| Role | Email |
|---|---|
| Dispatcher | dispatcher@routesphere.test |
| Fleet administrator | fleet@routesphere.test |
| Warehouse operator | warehouse@routesphere.test (BLR-N) |
| Driver | driver1..4@routesphere.test |
| Customer | customer@routesphere.test, customer2@routesphere.test |

URLs: web http://localhost:3000 · API http://localhost:4000/api/v1 · **Swagger UI http://localhost:4000/api/v1/docs** · metrics `/metrics` · health `/health`, `/ready`.

### Try it
```powershell
node scripts\demo-flow.mjs                       # create → warehouse → route optimise → assign → dispatch (real services)
cd simulator; npx tsx gps-simulator.ts --auto-status --speed 4      # drivers move & deliver; add --chaos for duplicate/out-of-order GPS
node scripts\incident-drills.mjs 1 2 3 4 5       # live incident drills (kills/restarts services)
.\scripts\backup.ps1; .\scripts\restore-verify.ps1   # backup + verified restore into a scratch DB
```

## Tests
```powershell
cd apps\api; npx vitest run                      # 131 API/integration tests (needs Postgres; uses routesphere_test)
cd apps\tracking-service; ..\..\.venv\Scripts\python.exe -m pytest      # 26
cd apps\route-service;    ..\..\.venv\Scripts\python.exe -m pytest      # 16 (+ python benchmark.py)
cd apps\web; npx vitest run                      # 25 component/unit tests
cd apps\web; npx playwright test                # 15 E2E tests against the running stack (writes evidence screenshots)
npx eslint . ; .\.venv\Scripts\python.exe -m ruff check apps
```
Latest captured runs: [reports/testing/](reports/testing/). Regenerate API docs: `node scripts/gen-api-docs.mjs`; diagrams: `scripts/gen-diagrams.py` + `scripts/render-diagrams.mjs`.

## Docker (written, NOT verified)
`docker-compose.yml`, `docker-compose.prod.yml`, `docker/*` exist but **Docker was not available on the development machine, so they have never been run.** The verified path is the non-Docker one above. See [docs/deployment/DEPLOYMENT.md](docs/deployment/DEPLOYMENT.md).

## Known limitations (summary)
Not deployed (no host/domain/credentials) · no live traffic data (ETA is an estimate, labelled as such) · route optimiser is a single-vehicle heuristic · all third-party integrations are mocks · GitHub remote, PRs, branch protection and CI runs not performed (no remote) · refresh token kept in `localStorage` (trade-off D-09) · Redis/BullMQ not used locally. Full list: [PROJECT_STATUS.md](PROJECT_STATUS.md).
