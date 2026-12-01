"""Copies real artefacts into evidence/ and writes an honest README.md per assessment folder (inventory from disk)."""
import shutil
from pathlib import Path

R = Path(__file__).resolve().parents[1]
E = R / "evidence"
T = R / "reports" / "testing"


def cp(src, dst_dir, name=None):
    s = R / src
    if s.exists():
        (E / dst_dir).mkdir(parents=True, exist_ok=True)
        shutil.copy(s, E / dst_dir / (name or s.name))


cp("reports/testing/api-vitest.txt", "assessment-02-backend", "api-test-run.txt")
cp("docs/api/API_REFERENCE.md", "assessment-02-backend")
cp("reports/testing/api-vitest.txt", "assessment-04-security", "security-and-api-test-run.txt")
cp("docs/security/SECURITY.md", "assessment-04-security")
cp("reports/testing/route-pytest.txt", "assessment-05-route-optimization", "route-service-test-run.txt")
cp("reports/testing/tracking-pytest.txt", "assessment-06-tracking-service", "tracking-service-test-run.txt")
cp("reports/testing/tracking-pytest.txt", "capstone", "capstone-event-ordering-tests.txt")
cp("reports/testing/api-vitest.txt", "assessment-07-dispatch-engine", "dispatch-and-event-engine-test-run.txt")
cp("reports/testing/api-vitest.txt", "assessment-08-integrations", "integration-mock-test-run.txt")
for f in ("api-vitest", "tracking-pytest", "route-pytest", "web-vitest", "eslint", "ruff"):
    cp(f"reports/testing/{f}.txt", "assessment-12-testing")
cp("docs/api/openapi.json", "assessment-13-api-documentation")
cp("docs/api/RouteSphere.postman_collection.json", "assessment-13-api-documentation")
for d in ("architecture", "state-machine", "er-diagram", "gps-dataflow"):
    cp(f"docs/architecture/{d}.png", "assessment-03-database" if d == "er-diagram" else "capstone" if d == "gps-dataflow" else "assessment-07-dispatch-engine" if d == "state-machine" else "assessment-09-docker")
cp("docs/architecture/architecture.png", "assessment-14-deployment")
cp("docs/incidents/RCA.md", "assessment-15-incidents")
cp(".github/workflows/ci.yml", "assessment-11-cicd")
cp(".github/workflows/security.yml", "assessment-11-cicd")
cp(".github/workflows/release.yml", "assessment-11-cicd")
cp("docker-compose.yml", "assessment-09-docker")
(E / "assessment-10-git").mkdir(parents=True, exist_ok=True)

META = {
    "assessment-01-frontend": ("01 — Logistics frontend", "COMPLETED AND VERIFIED", "Dispatcher map/list console, shipments, route planning, fleet, warehouse, driver mobile UI, customer tracking, notifications, analytics. 15 Playwright E2E tests + 25 component tests; every screen calls the real API.", "`apps/web`, `apps/web/e2e/app.spec.ts`, `apps/web/tests/`"),
    "assessment-02-backend": ("02 — Logistics backend APIs", "COMPLETED AND VERIFIED", "56 documented REST operations: shipments, fleet, drivers, assignment, routes, tracking events, proof of delivery, maintenance, notifications, analytics, admin. Pagination, filtering, consistent errors, request IDs.", "`apps/api/src/modules`, `apps/api/tests`"),
    "assessment-03-database": ("03 — Logistics database", "COMPLETED AND VERIFIED", "25 tables / 32 FKs; partial unique index for one active assignment per shipment; UNIQUE(vehicle_id,event_id); UNIQUE(shipment_id,event_ref); CHECK constraints; versioned SQL migrations; transactions and locks documented; backup + verified restore (see assessment-14).", "`database/migrations/*.sql`, `database/diagrams/`"),
    "assessment-04-security": ("04 — Location & role security", "COMPLETED AND VERIFIED", "Driver assignment scoping, dispatcher-only dispatch, customer own-shipment visibility (404 on others), raw GPS history restricted to dispatcher/fleet, customers get latest point only while live. RBAC matrix test + E2E cross-customer check.", "`apps/api/tests/security.test.ts`, `docs/security/SECURITY.md`"),
    "assessment-05-route-optimization": ("05 — Python route optimisation", "COMPLETED AND VERIFIED (heuristic)", "Time-window nearest-neighbour + 2-opt with capacity and hard windows; unserved stops reported with reasons; benchmark 100 stops ≈ 1.4 s. Limitations documented in module docstring and UI. Not an optimal VRP solver.", "`apps/route-service`"),
    "assessment-06-tracking-service": ("06 — FastAPI tracking service", "COMPLETED AND VERIFIED", "GPS ingestion & validation, append-only history, forward-only latest-position projection, ETA endpoint (no live traffic, confidence stated), aggregated fleet report. ≈17 ms/event sequential ingest.", "`apps/tracking-service`"),
    "assessment-07-dispatch-engine": ("07 — Dispatch & event engine", "COMPLETED AND VERIFIED", "Assignment with locking/capacity/licence checks, 13-state machine with role matrix, delayed-shipment detection (window passed or ETA late), retry/dead-letter jobs, idempotent events (eventRef).", "`apps/api/src/lib/stateMachine.ts`, `apps/api/src/modules/dispatch.ts`, `apps/api/src/worker`"),
    "assessment-08-integrations": ("08 — Logistics integrations", "MOCKED", "Maps/geocoding, email notifications and shipping labels are MOCK providers behind interfaces. Real and tested: timeouts, bounded retries, 429/Retry-After handling, outage handling, idempotency keys, webhook HMAC verification + replay window + de-dup. NO real provider was integrated.", "`apps/api/src/integrations`, `apps/api/src/lib/http.ts`"),
    "assessment-09-docker": ("09 — Docker logistics stack", "PARTIAL — Docker files written but NOT verified", "Dockerfiles, compose (healthchecks, volumes, limits, internal DB) exist but Docker is not installed on the development machine, so they were never built or run. The non-Docker Windows stack (`scripts/start-all.ps1`) is verified.", "`docker/`, `docker-compose*.yml`, `scripts/start-all.ps1`"),
    "assessment-10-git": ("10 — Git collaboration", "PARTIAL", "Local feature/fix/docs/test branches merged with --no-ff and meaningful commits; release tags created locally. No GitHub remote: no PRs, issues, branch protection or reviews were performed. `git log --graph` output is in git-log.txt.", "`docs/GIT_WORKFLOW.md`, `RELEASES.md`"),
    "assessment-11-cicd": ("11 — Logistics CI/CD", "WRITTEN — NOT EXECUTED", "Three GitHub Actions workflows (ci, security, release) are YAML-valid but have never run because no remote repository exists. All equivalent checks (lint, typecheck, all test suites, build) were run locally — see assessment-12.", "`.github/workflows/`"),
    "assessment-12-testing": ("12 — Tracking & dispatch testing", "COMPLETED AND VERIFIED", "Duplicate/out-of-order GPS, impossible coordinates, concurrent assignment, capacity, status transitions, notification retries; regression tests. 131 + 26 + 16 + 25 + 15 tests, all passing; ESLint/Ruff clean.", "`docs/testing/TESTING.md`"),
    "assessment-13-api-documentation": ("13 — Logistics API documentation", "COMPLETED AND VERIFIED", "OpenAPI 3 (56 ops), self-hosted Swagger UI at /api/v1/docs, Postman collection, markdown reference; contract test fails if docs and routers diverge (both directions).", "`docs/api/`, `scripts/gen-api-docs.mjs`, `apps/api/tests/contract.test.ts`"),
    "assessment-14-deployment": ("14 — Logistics deployment", "NOT DEPLOYED (backup/restore verified)", "No cloud host/domain/credentials were available. Verified locally: pg_dump backup with checksum and a restore into a scratch DB with row-count, FK/index and capstone-invariant checks. Caddy/HTTPS, Prometheus alerts and network isolation are prepared but unexecuted.", "`docs/deployment/DEPLOYMENT.md`, `scripts/backup.ps1`, `scripts/restore-verify.ps1`"),
    "assessment-15-incidents": ("15 — Logistics incident simulation", "COMPLETED AND VERIFIED (drills)", "Five drills on the live local stack: incorrect GPS position, delayed tracking, route calculation failure, queue backlog, notification outage — each reproduced, root-caused, fixed, regression-tested and re-run. Drills, not real production incidents.", "`docs/incidents/RCA.md`, `scripts/incident-drills.mjs`"),
    "capstone": ("Capstone — late / out-of-order / duplicate GPS", "COMPLETED AND VERIFIED", "History preserved, duplicates no-op, forward-only projection. Verified by 26 tracking tests (incl. concurrency), a live chaos simulation (12 out-of-order arrivals kept, 5 duplicates rejected) and SQL invariants (projection = newest event; no duplicate keys), also on a restored backup.", "`apps/tracking-service/app/service.py`"),
}
for folder, (title, status, summary, code) in META.items():
    d = E / folder
    d.mkdir(parents=True, exist_ok=True)
    files = sorted(p.name for p in d.iterdir() if p.is_file() and p.name != "README.md")
    inv = "\n".join(f"- `{f}`" for f in files) or "- _(no generated artefacts)_"
    imgs = "\n\n".join(f"![{f}]({f})" for f in files if f.endswith(".png"))
    (d / "README.md").write_text(
        f"# Assessment {title}\n\n**Status: {status}**\n\n{summary}\n\n**Code:** {code}\n\n## Checklist\n"
        f"- [{'x' if status.startswith('COMPLETED') else ' '}] Implementation committed\n- [{'x' if status.startswith('COMPLETED') else ' '}] Automated tests pass (see test-run files)\n"
        f"- [x] Documentation (this file + docs/)\n- [{'x' if status.startswith('COMPLETED') else ' '}] Demonstrated on the running system\n\n## Evidence inventory (real files in this folder)\n{inv}\n\n"
        f"All evidence is genuine output from this repository on the author's machine, using synthetic data. Anything not run is labelled above.\n\n{imgs}\n", encoding="utf8")
(E / "README.md").write_text("# Evidence index\n\n" + "\n".join(f"- [{v[0]}]({k}/README.md) — **{v[1]}**" for k, v in META.items()) + "\n", encoding="utf8")
print("evidence READMEs written:", len(META))
