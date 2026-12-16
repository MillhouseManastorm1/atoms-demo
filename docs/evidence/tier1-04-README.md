# T1-04 — `PreviewPane` & `PublicAppView` on the Runtime Bridge `db` channel

Card: 【T1-04·Atoms Demo 档位1】PreviewPane & PublicAppView 接入 Bridge DB 中转
Branch: `feat/tier1-project-baas`, one commit carrying `t1-04` in the message.

Everything below was produced against a **real PostgreSQL 18.7** (throwaway
`initdb` cluster on `127.0.0.1:55435`, database `atoms_t1_04`, trust auth, no
secret in it) and a **real `next dev` server** on `http://127.0.0.1:3107`, driven
by a **real headless Chromium over CDP** so the sandboxed iframe actually ran
generated code. The production database, the 香港 host and `http://119.28.7.15`
were not touched; nothing was pushed; the `v1.0-submission` tag was not moved.

## What was built

The parent half of the `window.atomsDb` channel (T1-03 built the sandbox half):

```
sandbox app ──window.atomsDb.create/list/update/remove──┐
        (no same-origin, connect-src 'none')            │ postMessage db.request
                                                        ▼
                                    guardBridgeMessage  (source + null origin + Zod + token — T1-03)
                                                        │
                                          runDbRequest  (src/lib/preview/db-bridge.ts)
                                                        │  real fetch, credentials, pinned scope
                                                        ▼
              PreviewPane   → /api/projects/<id>/data/…                  scope='preview'
              PublicAppView → /api/public/publications/<slug>/data/…      scope='public'
                                                        │
                                                        ▼
                                    postMessage db.response { ok, data|error }
```

Three pieces of code:

1. `src/lib/preview/db-bridge.ts` (new, shared) — one validated `db.request` →
   one real HTTP call → one outcome. It owns the T1-02 wire mapping
   (`{ id, collection, data, … }` ↔ `{ id, ...data }`), the status→code mapping
   for the unified `{ error: { code, message } }` envelope, and the
   `db.response` envelope. It contains no endpoint literal at all: each surface
   passes its own `apiBasePath`.
2. `src/components/workspace/PreviewPane.tsx` — answers `db.request` with the
   workspace data API, `scope: 'preview'`, bound to the mounted `projectId`.
3. `src/components/public/PublicAppView.tsx` — answers `db.request` with the
   public data API of its own slug, `scope: 'public'`.

Both surfaces answer every request, including the refusals: a rejected write
reaches the app as `{ ok: false, error: { code, message } }` carrying the
server's own code, so a generated app never sits through the SDK's 10 s timeout.

## DoD → evidence

| DoD item (card) | Result | Evidence |
|---|---|---|
| 沙箱内 `window.atomsDb.create/list/update/remove` 真实写入 PG | PASS — the planted app ran `create → update → create → list → remove → list` inside the sandbox; PostgreSQL afterwards holds exactly the kept row with `done: true` and the app's stamp, and the removed row is absent | `tier1-04-dod.log` §3, §4 |
| 回传 `db.response` | PASS — the app's own report (persisted through the bridge's storage channel) shows the resolved values: created id `rec_…`, merged `done: true`, list of 2 → list of 1, `remove` confirmation | `tier1-04-dod.log` §3 |
| 公开页只调 `/api/public/publications/[slug]/data/*` | PASS — every `/api/*` request on `/p/<slug>` is the public data API of that slug (6 + 2 calls); no `/api/projects`, no `/api/bootstrap` | `tier1-04-dod.log` §5 |
| 首屏 0 `/api/*` 请求（若应用未调 DB） | PASS — an app that never calls the DB issues **zero** `/api/*` requests | `tier1-04-dod.log` §6 |
| T1-D1 沙箱内不得直接 `fetch()` 主站 API | PASS — the sandboxed frame target issued **no network request at all** while the host page issued the six data calls; the iframe still has `sandbox="allow-scripts allow-forms allow-modals"` (no `allow-same-origin`) and `srcdoc` still carries `connect-src 'none'` | `tier1-04-dod.log` §3 |
| T1-D3 预览写 `preview`、公开页写 `public`、互不窥探 | PASS — preview traffic left `scope='public'` empty; the visitor writes landed in `scope='public'`; the author's preview row was byte-identical after the public visit | `tier1-04-dod.log` §4, §5 |
| T1-D8 冻结测试仍然只放行公开数据 API | PASS — the freeze test grew four tier-1 assertions (relay has no endpoint literal, public view pins `scope: 'public'` and names only the public data API, preview pane pins `scope: 'preview'`, sandbox constant unchanged) and still bans `/api/projects`, `/api/bootstrap` and the cookie helpers | `src/lib/public/__tests__/public-source-freeze.test.ts`, `tier1-04-vitest.log` |
| 自测 | PASS — `tsc --noEmit` exit 0; `vitest run` 303 passed / 15 skipped (318); with `TEST_DATABASE_URL` 318 passed (318), nothing skipped | `tier1-04-typecheck.log`, `tier1-04-vitest.log`, `tier1-04-vitest-db.log` |

## Decisions inside the frozen contract (nothing widened)

1. **The sandbox cannot name a domain.** `scope` is a property of the component
   that mounted the frame, never of the message: the Zod schema has no `scope`
   field (an extra key is stripped), and the relay additionally re-checks the
   `scope` the server echoed — a reply for the other domain is refused as
   `DB_SCOPE_MISMATCH` and never reaches the app. That is a fail-closed rebuild
   of §T1-D3 one layer below the two API routes (which already pin the domain).
2. **The relay aborts at 9 s, the SDK gives up at 10 s.** §T1-D2's
   `DB_REQUEST_TIMEOUT_MS` is 10 s; aborting a second earlier means the app gets
   `DB_TIMEOUT` from the parent instead of racing its own timer, and the request
   stops instead of finishing into nothing.
3. **Two relay-only codes exist**: `DB_NETWORK`, `DB_TIMEOUT`,
   `DB_MALFORMED_RESPONSE`, `DB_SCOPE_MISMATCH`, `DB_TARGET_INVALID`. Every
   *server* refusal keeps the server's own code (`NOT_FOUND`, `BAD_REQUEST`,
   `RATE_LIMITED`, …), so generated code can branch on the same vocabulary the
   REST API documents.
4. **The reply carries the token of the render that asked.** `answerDbRequest`
   is closed over the `doc` it belongs to; a reply that arrives after a rebuild
   is ignored by the new frame (its token differs) instead of being acted on.
5. **Only `/api/` paths may be fetched.** `runDbRequest` refuses a target whose
   `apiBasePath` does not start with `/api/`, so a caller bug can never turn the
   parent into a proxy for another origin — the one thing §T1-D1 exists to
   prevent.

## Disclosures

- **One file beyond the card's three.** `src/lib/preview/db-bridge.ts` is new.
  The alternative was the same ~120 lines (wire mapping + error mapping +
  envelope) copied into both components, where a frozen contract would drift in
  two places; the file is additive, belongs to neither of T1-05's files and
  contains no endpoint literal, so the freeze test still sees the public
  surface's only API path inside `PublicAppView.tsx`. PM can veto this cheaply.
- **Probe scripts and logs are committed** (`tier1-04-probe.mjs`,
  `tier1-04-dod.log`, plus the typecheck/vitest logs) following the T1-02
  precedent: this profile's scratch directory is pruned, and evidence that
  cannot be re-run is weaker evidence. The probe contains the throwaway
  `postgresql://postgres@127.0.0.1` trust-auth URL and no secret.
- **The dev server ran from an isolated copy of the working tree.** A parallel
  worker's `next dev` owns the repository's `.next` (two dev servers on one
  `.next` corrupt each other — the first attempts failed with
  `Cannot find module './611.js'`), so the probe ran `next dev` on port 3107
  from `<repo>/.t104-app/`, a byte-identical copy of the working tree that is
  excluded from git and was moved out of the repository afterwards. The four
  touched source files were diffed against the copy before the run:
  `db-bridge.ts`, `PreviewPane.tsx`, `PublicAppView.tsx` and the freeze test are
  identical, so the evidence describes exactly the committed code. No repository
  file was changed to make this work, and the other server was left alone.
- **`{ id, ...data }` is inherited verbatim from T1-02's wire contract.** A
  record whose `data` contains a field literally named `id` therefore shadows
  the record id *in the app's view* (the stored envelope is unaffected). That is
  the documented mapping in `tier1-02-README.md` §Wire shape, restated in
  `db-bridge.ts` rather than silently changed here.
- **Out of scope by instruction:** no `Data` panel (T1-05), no `WorkspaceApp` /
  `client/api.ts` change, no `srcdoc.ts` / CSP change, no `next build` +
  `next start` pass (T1-06), no `/api/health` table count (T1-07), no
  `README.md` / delivery-doc update (T1-08).

## Reproduction

```
PGBIN=C:/Users/PC/.pg0/installation/18.7.0/bin
initdb -D <scratch>/t1-04/pgdata -U postgres -E UTF8 --locale=C -A trust
"$PGBIN/postgres" -D <scratch>/t1-04/pgdata -p 55435 -c listen_addresses=127.0.0.1 &
"$PGBIN/createdb" -h 127.0.0.1 -p 55435 -U postgres atoms_t1_04
DATABASE_URL=postgresql://postgres@127.0.0.1:55435/atoms_t1_04 npx drizzle-kit migrate
npm run typecheck                                          # exit 0
npx vitest run                                             # 303 passed / 15 skipped
TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55435/atoms_t1_04 npx vitest run
DATABASE_URL=… MOCK_LLM=1 npx next dev --port 3107 &        # run from a private copy of the tree
BASE=http://127.0.0.1:3107 DATABASE_URL=… node docs/evidence/tier1-04-probe.mjs \
  --out docs/evidence/tier1-04-dod.log                     # the 40 DoD checks
```

The probe launches its own Chromium on a throwaway profile, closes it with
`Browser.close` and removes the profile; it also injects the fixture workspace's
cookie into that profile so the browser opens the project the HTTP fixture stage
created instead of a second, empty workspace.
