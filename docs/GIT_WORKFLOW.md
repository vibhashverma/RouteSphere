# Git workflow

Trunk-based with short-lived feature branches, `--no-ff` merges (visible history), Conventional-Commit style messages, annotated release tags.

**What was actually done (local repository only):** feature/fix/docs/test branches merged into `main` (`feat/web-frontend`, `test/e2e-playwright`, `fix/incident-hardening`, `docs/api-docker-lint`, …) — see `git log --graph`. Tags `v0.1.0`, `v1.0.0` created locally (see `RELEASES.md`).

**Not done — no GitHub remote existed:** pull requests, issues, code review, protected `main`, CI status checks. Recommended settings once a remote exists: protect `main` (require PR, 1 review incl. CODEOWNER for `apps/route-service/**` and `apps/api/src/lib/stateMachine.ts`, require status checks `lint`, `api`, `python`, `web`, `e2e`, linear history off, no force-push), enable Dependabot + secret scanning, issue templates for bug/incident, label scheme (`area/api`, `area/tracking`, `incident`), milestones per release.

**Route-logic review checklist** (for PRs touching `optimizer.py`/dispatch): constraints still hard (capacity, windows); unserved stops reported, never forced; complexity & time budget unchanged or justified; benchmark re-run; tests for new constraint; limitations doc updated.
