# Releases

Semantic versioning; annotated tags on `main`.

| Tag | Contents |
|---|---|
| `v0.1.0` | API, schema, tracking & route services, worker, web UI, E2E suite |
| `v1.0.0` | Incident hardening, OpenAPI/Swagger/Postman + contract test, backup/restore, lint, diagrams, docs, evidence, demo/report artefacts |

Tags exist in the **local** repository only (no remote). Release procedure: merge to `main` with green checks → `git tag -a vX.Y.Z -m …` → push tag → `release.yml` builds images and deploys (written, never run).
