# Deployment

> **Status: NOT DEPLOYED.** No cloud VM, domain or credentials were available, so HTTPS, monitoring and network controls below are *prepared, not verified*. What **was** verified locally: backup + restore (see evidence), health/readiness/metrics endpoints, graceful shutdown code paths, service restart recovery (incident drills 3–4).

## Target topology (docker-compose.yml + docker-compose.prod.yml — never executed)
Single VM (e.g. 2 vCPU / 4 GB): Caddy (80/443, automatic Let's Encrypt) → web :3000 and `/api/*` → API :4000; tracking/route/worker/db/Prometheus on an internal network; **PostgreSQL not published**; only 80/443 open (+ SSH restricted by firewall).

## Steps
1. DNS A record → VM; open 80/443; install Docker.
2. `git clone`, `cp .env.example .env`; set `POSTGRES_PASSWORD`, `JWT_ACCESS_SECRET` (≥32 random chars), `INTERNAL_SERVICE_KEY`, `WEBHOOK_SECRET`, `PUBLIC_HOST`; `MAPS_API_KEY` stays empty (mock).
3. `docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build` (migrations run as a one-shot service).
4. Verify: `curl https://$PUBLIC_HOST/healthz`; login; Swagger at `/api/v1/docs`.
5. Backups: cron `scripts/backup.ps1` equivalent (`pg_dump -Fc` nightly, keep 14, copy off-host); quarterly `restore-verify`.
6. Monitoring: Prometheus scrapes `/metrics`; alert rules in `docker/alerts.yml` (job backlog age, dead jobs, GPS reject spike/no events, 5xx).
7. Rollback: `git checkout <previous tag>` + `docker compose up -d`; DB rollback from the pre-deploy dump (release workflow takes one).

## Environments
local (`start-all.ps1`, trust-auth Postgres) · staging/production (compose + env file, secrets only in the host's `.env` / GitHub Environments). Same images, config via environment variables only.

## Evidence available
`evidence/assessment-14-deployment/` — real backup + verified restore output. No HTTPS/domain evidence exists.
