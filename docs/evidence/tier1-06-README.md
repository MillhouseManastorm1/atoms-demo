# T1-06 — Tier 1 local production build + full-chain HTTP/Chrome acceptance

Card: 【T1-06·Atoms Demo 档位1】本地生产构建 + HTTP/Chrome 全链验收 (assigned `backend-exec`).
Branch: `feat/tier1-project-baas`, one commit carrying `t1-06` in the message.

**Scope of this card, exactly:** local only. `typecheck` → `vitest` (with and
without the database) → `next build` → `next start` → one harness that re-measures
the frozen contract T1-D1…T1-D8 over real HTTP and two real Chromium instances.
Nothing was deployed, the 香港 host `119.28.7.15` was not touched, no `pg_dump` and
no `tables: 6` production check (that is T1-07), no T1-07/T1-08 card was created,
`v1.0-submission` was not moved, nothing was pushed.

Everything below was produced against a **real PostgreSQL 18.7** (throwaway
`initdb` cluster on `127.0.0.1:55440`, database `atoms_t1_06`, trust auth, empty at
the start of the run: `6 tables` after `drizzle-kit migrate`), a **real
`next build` + `next start -p 3121`** (build id `hYMpeal4CB5bTN1BuNNWH`, recorded in
the log header), and **two separate headless Chromium processes** (`--incognito`,
own throwaway profile each).

## Gates (all green, in this order)

| Gate | Result | Evidence |
|---|---|---|
| `npm run typecheck` (`tsc --noEmit`) | exit 0, 0 errors | `tier1-06-typecheck.log` |
| `npx vitest run` (no database) | 30 files passed / 2 skipped; **303 passed / 15 skipped (318)** | `tier1-06-vitest.log` |
| `TEST_DATABASE_URL=… npx vitest run` (with database) | **32 files / 318 passed, 0 skipped, 0 failed** | `tier1-06-vitest-db.log` |
| `next build` (production, `DATABASE_URL` + `MOCK_LLM=1`) | ✓ Compiled in 5.1s, 4/4 static pages, `/` first-load JS 146 kB, `/p/[slug]` 1.7 kB | `tier1-06-next-build.log` |
| `next start -p 3121` + `scripts/tier1-baas-e2e.mjs` | **87 checks passed / 0 failed** (`RESULT: ALL PASS`) | `tier1-06-dod.log` (+ 4 screenshots) |

## DoD → evidence

| DoD item (card) | Result | Where in `tier1-06-dod.log` |
|---|---|---|
| `typecheck` 0 错 / `vitest` 全绿（含带库集成） | PASS — see the gate table; the带库 run is 318/318 with **0** skipped, i.e. the `records` / `versions` integration suites really executed | gates above |
| `next build` + `next start` 实测 | PASS — every check below ran against the production server, never `next dev` | log header (`build id`) |
| **跨无痕浏览器访问同一 `/p/[slug]` 共享真实 PG 数据** | PASS — incognito A types a note → the HOST page relays `POST /api/public/publications/<slug>/data/notes` → the row is in PostgreSQL with `scope='public'` → a **second, separate incognito browser** (other process, other profile, no cookie, no storage) opens the same slug and reads exactly that note back out of PG (`GET …/data/notes`); then B writes a second note and **A's reload shows both** | §BROWSER 1–3; `tier1-06-01/02-*.png` |
| preview / public 隔离 | PASS — the workbench preview lists only the two `author draft …` preview rows and never the two public notes; its only data calls are `/api/projects/<id>/data/**`; a reload of the public page after the workbench visit leaves `scope=public` at 2 rows | §HTTP 8, §BROWSER 4; `tier1-06-03-preview-domain-isolated.png` |
| CSRF 403 | PASS — cross-site `Origin`, cross-site `Referer`, and missing-both are 403 on **both** write surfaces (workspace + public), and the three forged writes created 0 rows | §HTTP 5 |
| 60/h 429 | PASS — 60 anonymous writes from one IP are accepted (201 ×60), write **#61 is 429 `RATE_LIMITED`**, and a read from the same IP still answers 200 (the budget gates writes only) | §HTTP 6 |
| 500 条 409 | PASS — with 499 rows pre-loaded, the API's 500th write is 201 and the 501st is **409 CONFLICT** (`records:500, limit:500`) | §HTTP 4 |
| 10 集合 409 | PASS — the 10th distinct collection is created (201), an 11th is **409** (`collections:10`), and writing another row into an existing collection still works | §HTTP 4 |
| Export ZIP 离线降级可用 | PASS — the real `GET /api/projects/:id/export` ZIP (3000 bytes: `index.html`, `styles.css`, `app.js`, `README.txt`) is unzipped outside the repo, opened as `file:///…/index.html`; `typeof window.atomsDb === 'undefined'`, the app switches to `localStorage`, a note added there survives a reload, and the document makes **zero** network requests | §BROWSER 5; `tier1-06-04-export-zip-offline.png` |

## The frozen contract, re-measured (§T1-D1 … §T1-D8)

| | What this run proves | Where |
|---|---|---|
| **T1-D1** | In both surfaces the frame's `sandbox` is exactly `allow-scripts allow-forms allow-modals` (no `allow-same-origin`) and the srcdoc still carries `default-src 'none'` + `connect-src 'none'`. A direct `fetch('/api/health')` **from inside** the frame is refused (`BLOCKED:TypeError`), and the frame issued **0** network requests in every scenario. The data still arrives: the host page is the one talking HTTP (`POST/GET /api/…`), the frame only posts messages. | §BROWSER 1, 2, 4 |
| **T1-D2** | The exported ZIP opened from disk runs the localStorage twin of the four-method Promise API and keeps its rows across a reload. | §BROWSER 5 |
| **T1-D3** | Public visitor writes land in `scope='public'`, workspace writes in `scope='preview'`, neither surface can read or write the other (`PATCH`/`DELETE` of a public id from the workspace API are 404, `POST …?scope=public` is 400), and the two browsers share the **public** rows while the author's preview rows stay private. | §HTTP 8, §BROWSER 3, 4 |
| **T1-D5** | 16 KB exactly → 201, 16385 bytes → 400 with `details.bytes=16385`; `limit=1000` → clamped to 100; `limit=abc` → 400; 500 records / 10 collections → 409; **103/103 data responses carried `Cache-Control: no-store`** across statuses `[200,201,400,401,403,404,409,429]`. | §HTTP 3, 4, 10 |
| **T1-D6** | Cross-workspace ids are 404 on every verb; a cookieless same-origin write is 401; unknown slug 404 (API **and** `/p/<slug>` HTML); an unpublished slug is 404 for read and write; CSRF 403 and the 60/h 429 as above. | §HTTP 1, 5, 6, 7 |
| **T1-D7** | A workspace remix and a public remix both create a project holding **0** rows in both scopes while the source keeps its own `preview=1 / public=1`. | §HTTP 9 |
| **T1-D8** | `public-source-freeze.test.ts` is green in both vitest runs (the /api/projects, /api/bootstrap and cookie-helper bans are still asserted). **No `m5-audit` was run by this card** — that gate belongs to T1-07 — so nothing wrote `docs/evidence/m5-secret-audit.log`; the only new evidence files are the ones listed below. | `tier1-06-vitest*.log`, `git status` |

## What landed

- `scripts/tier1-baas-e2e.mjs` (new, ~1380 lines) — the whole-chain harness:
  fixture workspaces/projects through the real REST surface, the SQL truth through
  `postgres` (the repo's own driver, resolved from the repo's `node_modules`), a
  minimal CDP client with `Target.setAutoAttach({flatten:true})` so the sandboxed
  srcdoc frame (an out-of-process frame, invisible to the host page's JS) can be
  read and clicked, and a `fflate` unzip for the offline check. It exits non-zero
  on any failed check.
- `docs/evidence/tier1-06-*` — one DoD log, four gate logs, four screenshots, this
  README.

No product file was modified: `git status` before the run was clean and the commit
touches only the ten new files above (the product code is exactly `149ee7b` +
`c8909e2` + `344296d` as approved by the T1-04/T1-05 reviews).

## Decisions and disclosures (each one is a place a reader could otherwise doubt the log)

1. **The quota ceilings are pre-loaded with SQL, the boundary itself goes through
   the API.** A 500-record ceiling cannot be reached through HTTP without spending
   a 60-write budget several times over. So 499 rows are inserted straight into
   `project_records` (the table the writer counts) and then the **API** performs
   the 500th (201) and the 501st (409). Same for collections: 9 seeded, the 10th
   created over HTTP (201), the 11th refused (409). The ceiling code path is what
   is under test; the seeding is only how the boundary is reached.
2. **The 60/h budget is keyed by client IP, and this harness sets that IP.** The
   limiter is a process-wide sliding window over `x-forwarded-for` (the header the
   app trusts behind Caddy). Each block therefore owns its own simulated address,
   and the address is derived from the run tag so a re-run against the same
   `next start` process is not refused by the previous run's spend. Without that,
   the second run of the day would fail on budget exhaustion — that is the
   limiter working, not a product bug, and the log says which IP each block used.
3. **"Cross-incognito" is two browser *processes*, not two tabs.** The DoD's
   clause is about a visitor having no shared state, so the harness launches two
   independent Chromium instances (`--incognito`, each on its own throwaway
   profile, own debugging port, both closed and deleted afterwards). That is a
   strictly harder isolation than two incognito tabs in one window.
4. **The fixture app is authored by the harness, not by the model.** The mock
   runtime does not generate `window.atomsDb` apps, so the harness saves a 3-file
   app through the product's own `POST /api/projects/:id/files` surface. It is
   written to the `ATOMS_DB_PROTOCOL` contract in `src/lib/runtime/prompts.ts`
   (`var db = (typeof window.atomsDb === "undefined") ? localBackend() : window.atomsDb;`
   plus a localStorage twin of the four methods), which is exactly the shape the
   offline check then exercises. This is a fixture, and the log's `DB split` /
   `PostgreSQL holds exactly those two public rows` lines show it is a real app,
   not a stub: it writes real rows through the real endpoints.
5. **The ZIP is fetched over HTTP, not through the browser's download button.**
   S15-12b already showed that blob-download *finalisation* on this workstation is
   environment-dependent (incognito + path), which has nothing to do with the
   contract under test. The bytes here are the endpoint's own response
   (`Content-Disposition: attachment; filename="t1-06-shared-notes-browser-v2.zip"`),
   and the offline behaviour — the actual DoD clause — is measured in a real
   browser on `file://`, with 0 network requests.
6. **`next start` prints `output: 'standalone'` warning.** The build is
   `output: 'standalone'` (the Docker image is built from the standalone bundle),
   and Next 15 warns that `next start` is not the standalone launcher. The served
   artifact is still the production build (`build id` in the log, `/` first-load JS
   146 kB, no dev overlay, no on-demand compilation), and this is the same way
   T1-05 measured its panel. T1-07 deploys the standalone bundle itself.
7. **A leftover from T1-05 was left alone.** `127.0.0.1:3117` is still held by a
   `next start` from that card (its PostgreSQL is gone, so it answers 503). This run
   used `3121` as the reviewer suggested and did not kill somebody else's process.
8. **What this card deliberately does not prove** — everything that needs the 香港
   host: `pg_dump` backup, the migration on the production database, `/api/health`
   returning `tables: 6` there, and the public acceptance walk on
   `http://119.28.7.15` (T1-07 / T1-08).

## Reproduction

```bash
# 1. throwaway PostgreSQL (18.7 taken from the local pg0 install)
PGBIN=C:/Users/PC/.pg0/installation/18.7.0/bin
"$PGBIN/initdb" -D <scratch>/pgdata -U postgres -E UTF8 --locale=C -A trust
"$PGBIN/postgres" -D <scratch>/pgdata -p 55440 -c listen_addresses=127.0.0.1 &
"$PGBIN/createdb" -h 127.0.0.1 -p 55440 -U postgres atoms_t1_06
DATABASE_URL=postgresql://postgres@127.0.0.1:55440/atoms_t1_06 npx drizzle-kit migrate

# 2. gates
npm run typecheck
npx vitest run
TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55440/atoms_t1_06 npx vitest run
DATABASE_URL=… MOCK_LLM=1 npx next build

# 3. production server + the whole chain
DATABASE_URL=… MOCK_LLM=1 npx next start -p 3121 &
DATABASE_URL=… BASE=http://127.0.0.1:3121 node scripts/tier1-baas-e2e.mjs \
  --out docs/evidence/tier1-06-dod.log --shots docs/evidence
```

`--http-only` / `--browser-only` run half the harness (useful while iterating);
`--zip-dir` moves the browser profiles and the unzipped export out of the repo
(default `E:/Hermes/profiles/backend-exec/cache/scratch/t1-06`). The screenshots
are written where `--shots` points; the ones committed here came from the run
whose log is committed beside them (same `run tag`, same build id).
