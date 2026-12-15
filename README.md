# Atoms Demo — M0 skeleton + M1 workbench

Milestones **M0** (deployment skeleton) and **M1** (workbench + sandbox loop) of the
Atoms-style AI dev workbench demo (blueprint v4.1).
This milestone delivers the deployment skeleton only — no workspace UI, no
auth, no project CRUD, no LLM call. Those are M1+ and deliberately absent here.
*(M1 addendum below covers what shipped next.)*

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

## M1 — workbench + sandbox loop

| Item | Where |
| --- | --- |
| Anonymous workspace auth: 32-byte random token, HttpOnly + `SameSite=Lax` cookie, only the SHA-256 digest stored; **no** `x-workspace-id` path | `src/lib/auth/workspace.ts`, `src/app/api/bootstrap/route.ts` |
| Idempotent `POST /api/bootstrap` + `ON CONFLICT DO NOTHING` seed of 2 fixture projects | `src/lib/seed/`, `src/app/api/bootstrap/route.ts` |
| Project CRUD + workspace-scoped 404 on foreign ids, ≤15 projects per workspace | `src/app/api/projects/**`, `src/lib/db/projects.ts` |
| Manual save → `Version N+1 (source: "manual")`, server-computed diff | `src/app/api/projects/[id]/files/route.ts`, `src/lib/diff.ts` |
| Sandboxed preview: strict CSP, inlined assets, per-render bridge token, virtual storage, console/error capture | `src/lib/preview/`, `src/components/workspace/PreviewPane.tsx` |
| Atoms-style dual-column workbench (38/62), Chat + Activity + Version cards, Preview/Code/Versions | `src/components/` |
| Evidence scripts (REST gates, browser gates, run flow, screenshots) | `scripts/` |

```bash
npm run typecheck && npm run build

# REST gates: cookie flags, idempotency, isolation, manual save, real diff
node scripts/m1-gatecheck.mjs

# Browser gates need a debuggable Chromium on :9333:
#   msedge --remote-debugging-port=9333 --user-data-dir=E:/tmp/edge-atoms
node scripts/browser-gates.mjs      # CSP, bridge rejections, error capture, hot update, reload
node scripts/browser-run.mjs        # Following agents / activity card / Stop
```

Sandbox contract: `iframe sandbox="allow-scripts allow-forms allow-modals"` (never
`allow-same-origin`), CSP injected as the first `<head>` child, and the parent only
accepts a bridge message when `event.source === iframe.contentWindow`,
`event.origin === 'null'`, the Zod schema matches **and** the per-render token matches.

M1 boundaries: the `runs` route is still the M0 mock stream, and the next version
number is `MAX(number) + 1` **without** a row lock — the `SELECT … FOR UPDATE`
transaction, the real agent runtime and Issue Resolve/Restore/Remix are M2/M3.

## Notes / boundaries
- M0 mock run performs **no** DB write and creates **no** version. It exists to
  prove the control-plane stream (real per-second events, unbuffered through
  caddy) before the M2 generation pipeline lands.
- `GLOBAL_LLM_ENABLED=0` makes the run endpoint answer `503 GLOBAL_DISABLED`
  with the unified `AppError` body — the kill switch is wired, not decorative.
- No plain `x-workspace-id` header is read or trusted anywhere in this codebase.
