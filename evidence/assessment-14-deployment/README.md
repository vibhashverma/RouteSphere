# Assessment 14 — Logistics deployment

**Status: NOT DEPLOYED (backup/restore verified)**

No cloud host/domain/credentials were available. Verified locally: pg_dump backup with checksum and a restore into a scratch DB with row-count, FK/index and capstone-invariant checks. Caddy/HTTPS, Prometheus alerts and network isolation are prepared but unexecuted.

**Code:** `docs/deployment/DEPLOYMENT.md`, `scripts/backup.ps1`, `scripts/restore-verify.ps1`

## Checklist
- [ ] Implementation committed
- [ ] Automated tests pass (see test-run files)
- [x] Documentation (this file + docs/)
- [ ] Demonstrated on the running system

## Evidence inventory (real files in this folder)
- `architecture.png`
- `backup-evidence.txt`
- `restore-verification-evidence.txt`

All evidence is genuine output from this repository on the author's machine, using synthetic data. Anything not run is labelled above.

![architecture.png](architecture.png)
