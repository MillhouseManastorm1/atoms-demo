# Atoms Demo — M0 skeleton

Milestone **M0** of the Atoms-style AI dev workbench demo (blueprint v4.1).
This milestone delivers the deployment skeleton only — no workspace UI, no
auth, no project CRUD, no LLM call. Those are M1+ and deliberately absent here.

## What is in the box

| Item | Where |
| --- | --- |
| Next.js 15 App Router + TypeScript + Tailwind, `output: 'standalone'` | `next.config.ts`, `src/app/` |
| PostgreSQL 16 schema (4 tables, JSONB + UNIQUE) via Drizzle ORM | `src/lib/db/schema.ts`, `drizzle/` |
| Runtime migration on boot (`AUTO_MIGRATE=1`) | `src/instrumentation.ts`, `src/lib/db/migrate.ts` |
| Three-service compose stack (postgres + app + caddy) | `docker-compose.yml`, `Caddyfile`, `Dockerfile` |
| `GET /api/health` — service + real PG round-trip + mode + `X-Request-Id` | `src/app/api/health/route.ts` |
| `POST /api/projects/:id/runs` — M0 placeholder NDJSON stream (>=15s, heartbeat at 15s) | `src/app/api/projects/[id]/runs/route.ts` |
| Unified `AppError` JSON body + `X-Request-Id` middleware | `src/lib/errors.ts`, `src/middleware.ts` |
| Env template incl. global kill-switch vars | `.env.example` |

## Local development

```bash
npm install
cp .env.example .env          # point DATABASE_URL at your local PostgreSQL 16
npm run db:generate           # regenerate drizzle/*.sql after schema edits
npm run build && npm start    # standalone-grade production server on :3000
```

### Local dev against the deployed database (SSH tunnel)

The deployment host publishes PostgreSQL on `127.0.0.1:5432` only, so a local
`npm run dev` reaches it through a tunnel — no local PostgreSQL container needed:

```bash
ssh -L 5432:127.0.0.1:5432 ubuntu@<deploy-host>
# then in .env: DATABASE_URL=postgresql://atoms:<password>@localhost:5432/atoms_demo
```

Credentials are operator-provided; never commit them or paste them into cards.

## Container deployment (Linux host with Docker Engine + compose v2)

```bash
cp .env.example .env          # set POSTGRES_PASSWORD and the matching DATABASE_URL
docker compose up -d --build
docker compose ps             # postgres healthy -> app starts -> caddy on :80
curl -i http://127.0.0.1:3000/api/health
```

## Verify the M0 gates

```bash
# health: db.ok=true, tables=4, mode=mock when MOCK_LLM=1
curl -i -s http://127.0.0.1:3000/api/health | sed -n '1,20p'

# stream: one NDJSON line per second, >=15s total, exact {"type":"heartbeat"}
curl -N -s -X POST http://127.0.0.1:3000/api/projects/demo-project/runs \
  -H 'content-type: application/json' \
  -d '{"prompt":"build a landing page","trigger":"prompt"}' | tee /tmp/run.ndjson
wc -l /tmp/run.ndjson && grep -c '"type":"heartbeat"' /tmp/run.ndjson

# persistence across a compose restart
docker compose exec -T postgres psql -U atoms -d atoms_demo \
  -c "insert into workspaces (id, token_hash) values ('m0_probe', 'probe_hash') on conflict do nothing;"
docker compose restart && sleep 20
docker compose exec -T postgres psql -U atoms -d atoms_demo -c "select id from workspaces;"
```

## Notes / boundaries

- M0 mock run performs **no** DB write and creates **no** version. It exists to
  prove the control-plane stream (real per-second events, unbuffered through
  caddy) before the M2 generation pipeline lands.
- `GLOBAL_LLM_ENABLED=0` makes the run endpoint answer `503 GLOBAL_DISABLED`
  with the unified `AppError` body — the kill switch is wired, not decorative.
- No plain `x-workspace-id` header is read or trusted anywhere in this codebase.
