# Project status (honest)

Legend: **V** completed and verified · **M** mocked · **W** written, not executed/verified · **P** partial · **B** blocked

| # | Assessment | Status | Evidence / note |
|---|---|---|---|
| 01 | Logistics frontend | **V** | 15 Playwright E2E + 25 unit tests; screenshots in `evidence/assessment-01-frontend/` |
| 02 | Backend APIs | **V** | 131 API tests; 56 documented operations |
| 03 | Database | **V** | 3 migrations, 25 tables, 32 FKs, partial/unique indexes, concurrency + idempotency tests, backup/restore verified |
| 04 | Location & role security | **V** | RBAC matrix, cross-resource 404s, GPS history restriction tests; E2E |
| 05 | Python route optimisation | **V** | 16 tests + benchmark; heuristic with documented limits |
| 06 | FastAPI tracking service | **V** | 26 tests; ingest ≈17 ms/event sequential |
| 07 | Dispatch & event engine | **V** | state machine, concurrent assignment, delayed detection, idempotency |
| 08 | Integrations | **M** | maps, email, labels are mocks (provider abstraction, timeouts, retries, 429, webhooks HMAC are real and tested). **No real provider.** |
| 09 | Docker stack | **P** | Dockerfiles/compose **W (never run – no Docker)**; non-Docker Windows stack **V** (`start-all.ps1`) |
| 10 | Git collaboration | **P** | local branches + no-ff merges + tags; **no GitHub remote → no PRs/issues/branch protection** |
| 11 | CI/CD | **W** | 3 workflows YAML-valid, never run (no remote). Equivalent checks run locally |
| 12 | Tracking & dispatch testing | **V** | see `docs/testing/TESTING.md` |
| 13 | API documentation | **V** | OpenAPI + Swagger UI + Postman, contract test both directions |
| 14 | Deployment | **B/W** | not deployed (no host/domain/credentials). Backup + restore **V**; HTTPS/monitoring/network config **W** |
| 15 | Incident simulation | **V** | 5 drills reproduced/fixed/regression-tested/re-run live; RCAs |
| – | Capstone (late/duplicate/out-of-order GPS) | **V** | `evidence/capstone/` |

**Demo video**: see FINAL_PROJECT_REPORT.md for its true status. **Project PDF**: `reports/project-explanation/`.

## Blockers / limitations
No Docker, no Redis, no ffmpeg preinstalled, no GitHub remote, no cloud host. Live traffic, real maps/email/carrier APIs not integrated. Self-assessed scores are in the final report and are estimates, not evaluator scores.
