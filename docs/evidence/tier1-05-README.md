# T1-05 — Workbench `Data` inspection panel

Card: 【T1-05·Atoms Demo 档位1】Workbench Data 检视面板 (assigned `backend-exec`; the
plan's WBS named `frontend-pixel`, which is an empty shell profile).
Branch: `feat/tier1-project-baas`, one commit carrying `t1-05` in the message.

Everything below was produced against a **real PostgreSQL 18.7** (throwaway
`initdb` cluster on `127.0.0.1:55439`, database `atoms_t1_05`, trust auth, no
secret in it), a **real `next build` + `next start`** on
`http://127.0.0.1:3117`, and a **real headless Chromium** driven over CDP (raw
`Input.dispatchMouseEvent` clicks, real `window.confirm` dialogs handled through
`Page.handleJavaScriptDialog`, real keystrokes through `Input.insertText`). The
production database, the 香港 host and `http://119.28.7.15` were not touched;
nothing was pushed; the `v1.0-submission` tag was not moved.

## DoD → evidence

| DoD item (card) | Result | Evidence |
|---|---|---|
| 右侧 Tab 新增 `Data`（`Preview \| Code \| Versions \| Data`） | PASS — the tab bar's own `<nav>` reads exactly `["Preview","Code","Versions","Data"]` in order; the pane is absent before the tab is clicked | `tier1-05-dod.log` §3; `tier1-05-01-data-preview.png` |
| 支持切换查看 `Preview` / `Public` 集合 | PASS — `preview` shows `notes:2` + `todos:3` and the `public` domain shows `todos:2` only; neither domain ever renders the other's rows; the switch also resets the filter | `tier1-05-dod.log` §3; `tier1-05-02-data-public.png` |
| 与 JSON 记录 | PASS — each row renders its `data` envelope pretty-printed (`{ "body": "second note" }`), not a flattened `{ id, ...data }` row | `tier1-05-dod.log` §3 |
| 刷新 | PASS — `↻ Refresh` re-reads the census and the selected collection; the totals after a refresh equal what the server holds | `tier1-05-dod.log` §3 |
| 单条删除 | PASS — the row's `Delete` opens the real `window.confirm` ("Delete record rec_… from "todos" (preview)?"), the `DELETE …/data/todos/<id>` answers 200, the row disappears, the census drops 3 → 2 and the route toast reports the id | `tier1-05-dod.log` §3 |
| 清空预览数据 | PASS — `Clear todos` confirms ("Delete all 2 preview records in "todos"?"), the collection leaves the census, totals become `2/500 records · 1/10 collections`, and psql shows the **public** rows untouched (§T1-D3) | `tier1-05-dod.log` §3, §4 |
| 所有表单控件具名（0 a11y 警告） | PASS — `ui-polish.test.ts` (id+name on every `<input>/<textarea>/<select>` under `src/components`) is green, and the live DOM check found 0 unnamed controls and 0 controls without a `<label for>`/`aria-label` | `tier1-05-dod.log` §1, §3 |
| §T1-D5 `limit <= 100`（默认 50）；接口全 `Cache-Control: no-store` | PASS — the panel asks for the maximum (100) and renders the **server's** ceilings (`5/500 records · 2/10 collections`), i.e. no number is hardcoded client-side; **17/17** data responses observed in the browser run carried `Cache-Control: no-store` | `tier1-05-dod.log` §3 |
| §T1-D6 面板数据一律走工作区数据 API（跨工作区 404） | PASS — every data request the panel made in the browser went to `/api/projects/<id>/data/**`, none to the visitor API; the panel holds no database handle (the workspace comes from the HttpOnly cookie via `requireWorkspaceId`) | `tier1-05-dod.log` §3 |
| §T1-D3 双域 scope 互不窥探 | PASS — and the workspace **write** verbs are pinned to `preview`, so the panel offers no destructive control on the `public` domain at all (it says so in place); after the clear, psql still shows `public todos 2` | `tier1-05-dod.log` §3, §4 |
| `typecheck` 0 错 / `vitest` 全绿 | PASS — `tsc --noEmit` exit 0; `303 passed / 15 skipped (318)` without a database, `318 passed / 0 skipped (32 files)` with `TEST_DATABASE_URL` | `tier1-05-dod.log` §1 |
| 生产构建包含新面板 | PASS — `next build` green, `/` first-load JS 146 kB, and the whole browser run happened against `next start`, not `next dev` | `tier1-05-dod.log` §3 |

## What landed

- `src/components/workspace/DataPane.tsx` (new) — the panel. Left column is the
  per-collection census the server returned (`count`, `latestAt`), right side is
  the newest ≤100 rows of one collection as JSON, plus a substring filter,
  refresh, one-record delete and one-call clear.
- `src/components/WorkspaceApp.tsx` — the tab bar gains `Data` and the pane is
  mounted **only while it is the active tab**, `key`ed by project id. Unlike the
  other three panes it is not left mounted behind `hidden`: it is a live read of
  PostgreSQL, so re-opening it must re-read instead of showing the census from
  the first time the project was opened.
- `src/lib/client/api.ts` — the wire types (`DataScope`, `ProjectRecordDto`,
  `CollectionStat`, `RecordsOverview`, `RecordList`) and four calls:
  `getDataOverview`, `listDataRecords`, `deleteDataRecord`, `clearDataCollection`.

Nothing under `src/lib/preview/**`, `src/lib/runtime/**`, `src/lib/db/**`,
`src/app/api/**`, `drizzle/**`, `PreviewPane.tsx`, `PublicAppView.tsx` or
`public-source-freeze.test.ts` was touched — `git show --stat` on the `t1-05`
commit lists only the three product paths above (plus the evidence files added
by this README's own commit).

## Decisions inside the frozen contract (nothing widened)

1. **Delete and clear are `preview`-only, and the UI says so.** §T1-D3 pins every
   workspace WRITE to `scope='preview'` (`requireWorkspaceWriteScope` answers 400
   for `?scope=public`), so a "Delete" button on the public domain would only
   ever produce a 404. Instead of showing a broken control, the public domain
   states *"Public data is written by visitors — read-only in this panel."* The
   DoD asks for exactly this: 单条删除 / 清空**预览**数据.
2. **The panel re-reads on open instead of staying mounted.** The other three
   panes are always mounted and toggled with `hidden` because they hold view
   state worth keeping (scroll position, selected file, the live preview frame).
   A data inspector has the opposite requirement: what it shows must be current
   the moment you look at it, so it mounts on activation and unmounts on leave.
3. **The ceilings come from the response, not from the component.** "n/500" and
   "c/10" are rendered from `overview.limits`, which `records.ts` fills from the
   same constants it enforces. Hardcoding 500 in the UI would let the two drift.
4. **One reload path.** Refresh and every successful write both bump a single
   `reloadToken`, which the census effect and the rows effect both depend on, so
   the count above and the rows below can never describe different moments.
5. **`window.confirm` for both destructive actions**, matching the existing
   `Delete project` control rather than inventing a second confirmation idiom.
   The probe drives the real dialog, so the guard is proven, not assumed.
6. **One form control, fully named.** The filter is `<input id="data-record-filter"
   name="recordFilter">` with a `<label for>`; it is the only `input`/`select` in
   the panel, and both the static test and the live-DOM check confirm 0 unnamed
   controls.

## Reproduction

```
PGBIN=C:/Users/PC/.pg0/installation/18.7.0/bin
initdb -D <scratch>/pgdata -U postgres -E UTF8 --locale=C -A trust
"$PGBIN/postgres" -D <scratch>/pgdata -p 55439 -c listen_addresses=127.0.0.1 &
"$PGBIN/createdb" -h 127.0.0.1 -p 55439 -U postgres atoms_t1_05
DATABASE_URL=postgresql://postgres@127.0.0.1:55439/atoms_t1_05 npx drizzle-kit migrate
DATABASE_URL=… MOCK_LLM=1 npx next build && DATABASE_URL=… MOCK_LLM=1 npx next start -p 3117
BASE=http://127.0.0.1:3117 node docs/evidence/tier1-05-seed.mjs     # → projectId + cookie
BASE=http://127.0.0.1:3117 node docs/evidence/tier1-05-probe.mjs \
  --project <projectId> --cookie <token> --out <log> --shots <dir>
```

`tier1-05-seed.mjs` writes 3 + 2 preview records, publishes the project and then
writes 2 public records **through the visitor API**, so the two domains really do
hold different data before the panel is opened. `tier1-05-probe.mjs` exits
non-zero if any of its 38 checks fails; the screenshots it takes are the two
committed here.

Note for anyone re-running the probe on `next dev` instead of `next start`: a
dev server compiles the `DELETE …/data/[collection]` route on first use, and a
Fast Refresh full reload mid-run makes the SPA state meaningless. Run it against
`next start` (as above); the log here is from a production build.
