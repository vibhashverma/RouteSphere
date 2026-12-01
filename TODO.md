# TODO

## Done
- [x] 01–08, 12, 13, 15 and capstone (verified) — see PROJECT_STATUS.md
- [x] Backup/restore verification, lint, diagrams, docs

## Needs the owner (blocked on external resources)
- [ ] Create GitHub repo, push, enable branch protection, open PRs/issues, run CI (Assessment 10/11)
- [ ] Install Docker, run `docker compose up --build`, record health-check evidence (Assessment 09)
- [ ] Provision VM + domain, deploy with `docker-compose.prod.yml`, capture HTTPS/monitoring/backup evidence (Assessment 14)
- [ ] Real provider sandboxes (maps, email, carrier) if wanted (Assessment 08)

## Engineering backlog
- [ ] Redis/BullMQ adapter behind `lib/jobs.ts`
- [ ] httpOnly-cookie sessions (D-09); per-service tokens/mTLS (D-04)
- [ ] Quarantine table for rejected GPS events; circuit breaker for route service
- [ ] Multi-vehicle VRP / traffic-aware ETA
- [ ] Load tests (k6) and DB query plan evidence for list endpoints
