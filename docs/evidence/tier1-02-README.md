# T1-02 — `project_records` data layer + dual REST API + write abuse defenses

Card: 【T1-02·Atoms Demo 档位1】数据读写 DB 层 + 双端 REST API + 防刷限流
Branch: `feat/tier1-project-baas`, one commit carrying `t1-02` in the message.

Everything below was produced against a **real PostgreSQL 18.7** (throwaway
`initdb` cluster on `127.0.0.1:55435`, database `atoms_t1_02b`, trust auth, no
secret in it) and a **real `next dev` server** on `http://127.0.0.1:3106` that ran
the actual route handlers. The production database, the 香港 host and
`http://119.28.7.15` were not touched; nothing was pushed; the `v1.0-submission`
tag was not moved.

## DoD → evidence

| DoD item (card) | Result | Evidence |
|---|---|---|
| 跨工作区 404 | PASS — workspace B's `GET /data`, `GET /data/todos`, `POST`, `PATCH`, `DELETE` on workspace A's project all return `404 NOT_FOUND` ("Project not found in this workspace."); a write with no session cookie is `401 UNAUTHORIZED` | `tier1-02-dod.log` §5 |
| 下线 slug 404 | PASS — after unpublish the same slug's `GET` **and** `POST` both answer `404`; a never-existing 16-char slug and a malformed slug are `404` too; re-publishing restores the same slug and the public rows are still there | `tier1-02-dod.log` §7 |
| 跨站写 403 | PASS — cross-site `Origin`, cross-site `Referer`, and "neither header" are all `403 FORBIDDEN` on the workspace API **and** on the public API; the three forged writes created no rows; a cross-site write still gets `403` (not `429`) after the IP budget is spent, i.e. CSRF is checked first and never spends quota | `tier1-02-dod.log` §4, §7, §9; `tier1-02-vitest.log` (data-write-guard suite) |
| 超 60 写/h 429 | PASS — exactly 60 writes from one IP are `201`, the 61st is `429 RATE_LIMITED` ("Too many data write requests from this IP: 60 in the last hour (limit 60)"); reads from the exhausted IP still answer `200` (the budget is a **write** budget) | `tier1-02-dod.log` §9 |
| 超 16KB 400 | PASS — `{"s": "a"×16376}` serialises to **exactly 16384 bytes** and is accepted (`201`); one more byte is `400` with `details: {bytes: 16385, limit: 16384}`; the ceiling is counted in UTF-8 bytes, not characters (a 8 192-character two-byte string is the same 16 KB) | `tier1-02-dod.log` §3; `tier1-02-vitest.log` (`records-validation` suite) |
| 超 500 条 / 10 集合 409 | PASS — the 500th record is `201`, the 501st is `409 CONFLICT` ("already holds 500 records (limit 500)") and the row count stays 500; an 11th **new** collection is `409 CONFLICT` while a write into an existing collection at the cap is still `201`; the same project's `public` domain has its own independent quota (`201`) | `tier1-02-dod.log` §8 |
| preview 与 public 互不串 | PASS — a preview write is invisible to the public API (`records.length === 0`) and vice versa; the workbench reads both domains through `?scope=preview|public` and each shows only its own rows; the workspace API cannot PATCH or DELETE a public record (`404`) and the record survives untouched; the DB-level split for that project is `preview=2 public=1` | `tier1-02-dod.log` §6; `records.integration.test.ts` "keeps preview and public strictly apart" |
| `limit <= 100` (default 50), all endpoints `Cache-Control: no-store` | PASS — default `limit=50`, `?limit=1000` is clamped and echoes `limit: 100`, `?limit=abc` is `400`; **125/125** API responses in the DoD run carried `Cache-Control: no-store` | `tier1-02-dod.log` §2, §3, §10 |
| `collection` regex `/^[a-z0-9_-]{1,40}$/`, `data` must be a JSON plain object | PASS — `Notes` → `400`, 41 characters → `400`, `data` missing → `400`, `data` as an array → `400`, a `__proto__` key → `400` | `tier1-02-dod.log` §3 |
| §T1-D7 — remix copies the code snapshot and **zero** records; `deleteProject` cascades | PASS — after remixing a project that holds 2 records, the clone owns 0; deleting the source removes both of its records (FK `ON DELETE CASCADE`), and `deleteProject` still deletes `publications` explicitly inside the same transaction (that code was not modified) | `records.integration.test.ts` "remix copies the code snapshot and zero records…" |
| The listing stays on the composite index (§T1-04/T1-05 will read it at scale) | PASS — with `log_statement = all` the server recorded the statement the route really emitted (`… order by "project_records"."created_at" desc nulls first limit $4`); `EXPLAIN (ANALYZE, BUFFERS)` over 20 000 rows is an **Index Scan** on `project_records_project_scope_collection_created_idx`, **no Sort node**, 7 shared buffers, 0.105 ms | `tier1-02-index.log` |
| `npm run typecheck` 0 errors | PASS — exit 0 | `tier1-02-typecheck.log` |
| Unit tests | PASS — `299 passed / 15 skipped (314)`, 30 files passed / 2 skipped; the 15 skips are the DB-integration files that only run with `TEST_DATABASE_URL` (11 of them are new) | `tier1-02-vitest.log` |
| Same suite with a real database | PASS — `314 passed, 0 skipped (32 files)`, i.e. the 15 skipped tests really pass, including the 11 new records-integration tests and the 4 pre-existing version-chain tests | `tier1-02-vitest-db.log` |
| HTTP probe total | **65 / 65 PASS** | `tier1-02-dod.log` |

## What landed

- `src/lib/db/records.ts` (new) — the only writer of `project_records`. Owns the
  §T1-D5 policy (collection regex, 16 KB payload, 500 records, 10 collections,
  `limit <= 100`), the §T1-D3 scope pinning (`WORKSPACE_RECORD_SCOPE = 'preview'`,
  `PUBLIC_RECORD_SCOPE = 'public'`, `parseRecordScope` for reads,
  `requireWorkspaceWriteScope` for writes), ownership/domain resolution
  (`assertProjectInWorkspace`, `resolvePublicProjectId`) and the CRUD functions.
  Quota checks run inside a transaction that starts with `SELECT … FOR UPDATE` on
  the project row, the same serialisation point `appendVersionInTx()` and
  `publishProject()` use.
- `src/lib/runtime/guard.ts` (modified) — `DATA_WRITE_RATE_LIMIT_PER_HOUR = 60`,
  `dataWriteGuard`, and `guardDataWrite(req)` = same-origin CSRF (403) then per-IP
  sliding window (429). `SlidingWindowIpLimiter` gained an optional `label` so the
  refusal message says "data write" instead of "remix"; the default label is
  `remix`, so the existing public-remix message and its tests are unchanged.
- `src/app/api/projects/[id]/data/route.ts` — `GET` collection census.
- `src/app/api/projects/[id]/data/[collection]/route.ts` — `GET` list, `POST`
  create, `DELETE` clear-one-collection.
- `src/app/api/projects/[id]/data/[collection]/[recordId]/route.ts` — `PATCH`,
  `DELETE`.
- `src/app/api/public/publications/[slug]/data/[collection]/route.ts` — `GET`,
  `POST`.
- `src/app/api/public/publications/[slug]/data/[collection]/[recordId]/route.ts`
  — `PATCH`, `DELETE`.
- Tests: `src/lib/db/__tests__/records-validation.test.ts` (23),
  `src/lib/db/__tests__/records.integration.test.ts` (11, DB-gated),
  `src/lib/runtime/__tests__/data-write-guard.test.ts` (11).
- Evidence: `docs/evidence/tier1-02-*` (this README, the two probe scripts, five
  logs: `-dod`, `-index`, `-typecheck`, `-vitest`, `-vitest-db`).

Nothing under `src/lib/preview/**`, `src/lib/runtime/prompts.ts`,
`src/lib/db/projects.ts`, `src/lib/db/publications.ts`, `src/lib/db/schema.ts`,
`drizzle/**` or `src/components/**` was touched — `git status` before the commit
listed only the paths above.

## Wire shape (for T1-04 / T1-05)

One record on the wire is `{ id, collection, data, createdAt, updatedAt }` — the
payload is **not** flattened into `{ id, ...data }`, because `data` is opaque app
data that may itself contain `id`, `data` or `createdAt`; flattening would let the
app overwrite its own id. The bridge mapping is therefore exactly:

```ts
const record = (r: ProjectRecordDto) => ({ id: r.id, ...r.data });
// list  -> GET   …/data/[collection]?limit=n      -> { scope, collection, limit, records }
// create-> POST  …/data/[collection]  { data }    -> 201 { scope, collection, record }
// update-> PATCH …/data/[collection]/[recordId] { data } -> 200 { scope, collection, record }
// remove-> DELETE …/data/[collection]/[recordId]  -> 200 { scope, deleted: { id, collection } }
```

The public API (`/api/public/publications/[slug]/data/**`) answers with the same
shapes and `scope: "public"`, and anonymous visitors are the only caller.

## Decisions inside the frozen contract (nothing widened)

1. **`PATCH` is a shallow merge, not a replacement.** The contract names the verb
   but not the semantics. `atomsDb.update(collection, id, data)` sends the fields
   the app changed, so replacing the whole document would delete every key the app
   did not repeat — a silent data-loss bug in generated code. A field the caller
   omits is kept, a field it sends replaces the stored value, and the **merged**
   document is what the 16 KB rule is re-checked against. Documented on
   `mergeRecordData()` and pinned by unit tests.
2. **Workspace reads may name either domain, workspace writes may not.** §T1-D3
   says the `Data` panel shows `Preview` and `Public` side by side, while §T1-D6
   gives the workspace API the write verbs. So `GET …/data?scope=public` is
   allowed (a read), and a workspace `POST/PATCH/DELETE` that asks for
   `scope=public` is a `400` that quotes §T1-D3 — never a silent redirect to the
   other domain. The write scope comes from the route, never from the request.
3. **One endpoint was added: `DELETE /api/projects/:id/data/[collection]`.**
   §T1-D3 requires the `Data` panel to be able to "清理测试记录" and the T1-05 DoD
   says "清空预览数据"; doing that one row at a time would spend the 60/hour write
   budget on a clean-up. It is the same defenses as every other write (CSRF +
   rate limit), pinned to `preview`, predicate `(project_id, scope, collection)`,
   and idempotent (`{ deleted: 0 }` on an empty collection). It does not weaken
   or rename anything in §T1-D6 — flagging it here so PM can veto it cheaply.
4. **60 writes/hour is a constant, not an env knob.** Every other limit in
   `env.ts` is tunable, but §T1-D5/§T1-D6 freeze this one as an abuse ceiling, so
   `DATA_WRITE_RATE_LIMIT_PER_HOUR` lives in `guard.ts` as a literal. A test that
   needs a different budget builds its own `SlidingWindowIpLimiter`.
5. **The 16 KB ceiling is measured on the serialised document in UTF-8 bytes**
   (`Buffer.byteLength(JSON.stringify(data))`), which is what §T1-D5 says
   ("序列化后硬上限"). A `Content-Length` above 64 KB is refused before
   `req.json()` buffers it, as a transport guard only.
6. **`GET /api/projects/:id/data` is the census, not a data dump**: per-collection
   `count`/`latestAt`, the totals, and the §T1-D5 ceilings the UI renders as
   "n/500". Records are served one collection at a time by
   `GET …/data/[collection]`, which is the endpoint the card lists for exactly
   that purpose; loading every collection's rows into one response would multiply
   the 10 × 100 ceiling into a 1 000-row payload nobody asked for.
7. **The listing orders by `created_at desc nulls first`.** drizzle's standalone
   `desc()` emits no `NULLS` clause; spelling it out names what `DESC` already
   means in PostgreSQL and matches the index key exactly, which
   `tier1-02-index.log` shows as an index scan with no Sort node on 20 000 rows.

## Disclosures

- **Shared worktree.** T1-03 committed `bb40258` (preview bridge) before this card
  started; `git status` was clean at claim time and no file of this card overlaps
  T1-03's paths. Nothing was staged with `git add -A`; the commit lists only the
  paths in "What landed".
- **Two DoD gates needed direct seeding.** The 500-record and 10-collection `409`
  paths cannot be reached over HTTP from one IP in one hour, because the 60/hour
  limiter (correctly) refuses write 61. So those two blocks seeded 499 rows and 10
  collections **directly into PostgreSQL** through `postgres.js`, then exercised
  the HTTP paths that matter: `201` on the 500th, `409` on the 501st, `201` into an
  existing collection, `409` for an 11th. The seeding is printed in the log.
- **The probe buckets IPs.** `x-forwarded-for` gives each block its own hourly
  window (that header is what Caddy sets for real traffic); one shared budget
  would make the quota blocks and the limiter block fight each other.
- **`next dev`, not `next build`.** The HTTP evidence is from a dev server, which
  runs the same route handlers and the same `postgres.js` driver; a production
  build + `next start` end-to-end pass is T1-06's job by the plan's WBS.
- **Out of scope by instruction:** no `pg_dump` backup, no `/api/health` →
  `tables: 6` check (T1-07), no Data-panel UI (T1-05), no bridge forwarding
  (T1-04), no preview-runtime change (T1-03). `README.md` and the delivery doc
  are updated by T1-08, not here.
- **The probe scripts are committed** (`tier1-02-probe.mjs`,
  `tier1-02-explain.mjs`) although S15 kept its probes outside the repo: this
  profile's scratch directory is pruned, and evidence that cannot be re-run is
  weaker evidence. They contain the throwaway `postgresql://postgres@127.0.0.1`
  trust-auth URL and no secret.

## Reproduction

```
PGBIN=C:/Users/PC/.pg0/installation/18.7.0/bin
initdb -D <scratch>/t1-02/pgdata -U postgres -E UTF8 --locale=C -A trust
"$PGBIN/postgres" -D <scratch>/t1-02/pgdata -p 55435 -c listen_addresses=127.0.0.1 &
"$PGBIN/createdb" -h 127.0.0.1 -p 55435 -U postgres atoms_t1_02b
DATABASE_URL=postgresql://postgres@127.0.0.1:55435/atoms_t1_02b npx drizzle-kit migrate
npm run typecheck
npx vitest run                                    # 299 passed / 15 skipped
TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55435/atoms_t1_02b npx vitest run   # 314 passed
DATABASE_URL=… MOCK_LLM=1 npx next dev --port 3106 &
node docs/evidence/tier1-02-probe.mjs             # the 65 DoD checks
node docs/evidence/tier1-02-explain.mjs <slug>    # the SQL + EXPLAIN evidence
```
