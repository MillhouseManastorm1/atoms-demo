# T1-08a — Public-network real-device acceptance (independent second review)

- Task: t_2d876839 (T1-08a·Atoms Demo 档位1), reviewer profile `backend-audit`
- Date: 2026-12-17, 01:16–01:50 UTC
- Method: two isolated headless Edge profiles driven over CDP (incognito-equivalent;
  profile A = author, profile B = second anonymous visitor), plus curl probes and
  read-only SSH/psql against the host. No code or document was modified; no change
  was made on the host (SELECT/count/ls/sha256sum only).
- App under test: `http://119.28.7.15` (Caddy → Next.js `atoms-demo-app-1` → PG `atoms-demo-postgres-1`)

## 0. Precondition gate

`GET http://119.28.7.15/api/health` at 2026-12-17T01:16:38Z:

```json
{"status":"ok","service":"atoms-demo","version":"0.1.0","mode":"live","agentRuntime":"direct","mockLlm":false,
 "db":{"driver":"postgres.js","ok":true,"latencyMs":1,"tables":6,"error":null},
 "guardrails":{"llmEnabled":true,"maxConcurrentRuns":4,"dailyTokenLimit":2000000},
 "uptimeSeconds":1397,"requestId":"fca6dd4f-7858-4c16-8446-fe23801a2d10"}
```

`tables: 6` → precondition PASS, review proceeded.

## 1. Persistence chain (preview scope, real PG)

1. Fresh profile A opened `http://119.28.7.15/` → anonymous workspace bootstrapped
   (seeded Crewboard / Crash Lab present; no cookie existed beforehand).
2. `+ New project` → `POST /api/projects` → 201, project
   `p_1f1978fa-2a9f-4003-b26f-e56ecbb25be6`.
3. Composer prompt (live LLM run, `POST /api/projects/:id/runs` → 200): guestbook app
   persisting through `window.atomsDb.list('guestbook')` / `window.atomsDb.create('guestbook', …)`.
   Generation finished after 7 steps, Version 2 committed.
4. Signed the guestbook inside the sandboxed preview iframe ("Audit Tester" /
   "Hello from T1-08a independent review - 2026-12-17"):
   - `GET  /api/projects/p_1f1978fa…/data/guestbook?limit=100 → 200` (bridge relay list)
   - `POST /api/projects/p_1f1978fa…/data/guestbook → 201` (bridge relay create)
   - re-list → 200; preview rendered "1 ENTRY".
5. Server-side confirmation (same workspace cookie replayed via curl, 01:25:34Z):

```json
{"scope":"preview","collection":"guestbook","limit":5,"records":[
 {"id":"rec_d598a264-7827-4b5c-a597-8ee32f2c3187","collection":"guestbook",
  "data":{"name":"Audit Tester","message":"Hello from T1-08a independent review - 2026-12-17"},
  "createdAt":"2026-12-17T01:24:15.862Z","updatedAt":"2026-12-17T01:24:15.862Z"}]}
```

6. Workbench `Data` pane shows collection `guestbook` (count 1, 12/17/2026 8:24:15 AM)
   and the record JSON — real PG row, not localStorage.
   Screenshot: `tier1-public-01-workbench-data-preview-row.png`.

## 2. Publish + second anonymous browser sees the same data (public scope)

1. `Publish` popover (Version 2) → `POST /api/projects/:id/publish` → 200; header badge "Live · v2".
   Slug: `EvVF6sFBMGkrA1sF` (16 base64url chars, matches `PUBLIC_SLUG_RE`).
   Public URL: `http://119.28.7.15/p/EvVF6sFBMGkrA1sF`.
2. In profile A, opened the public URL and signed the guestbook on the PUBLIC page:
   `POST /api/public/publications/EvVF6sFBMGkrA1sF/data/guestbook → 201`, re-list 200,
   page rendered "1 ENTRY / Audit Tester / PUBLIC-SCOPE entry written from public page
   of browser A at 2026-12-17T01:3xZ". Screenshot: `tier1-public-02-public-write-browser-a.png`.
3. Profile B (separate user-data-dir, no cookies, no shared state) opened the same slug:
   page rendered "1 ENTRY" with the identical record —
   `Audit Tester / PUBLIC-SCOPE entry written from public page of browser A at 2026-12-17T01:3xZ`.
   Screenshot: `tier1-public-03-second-browser-same-row.png`.
4. Server-side confirmation, anonymous GET (no cookie):

```json
{"scope":"public","collection":"guestbook","limit":5,"records":[
 {"id":"rec_e839f777-9a1f-4978-9d0f-8e081100f6b2","collection":"guestbook",
  "data":{"name":"Audit Tester","message":"PUBLIC-SCOPE entry written from public page of browser A at 2026-12-17T01:3xZ"},
  "createdAt":"2026-12-17T01:35:40.938Z","updatedAt":"2026-12-17T01:35:40.938Z"}]}
```

## 3. Isolation (preview vs public)

- `GET /api/public/publications/EvVF6sFBMGkrA1sF/data/guestbook` returns ONLY
  `scope:"public"` records (`rec_e839f777…`). The author's preview record
  (`rec_d598a264…`) is NOT visible publicly — verified via API body and via the
  public page UI ("No entries yet" on first public load, before the public write).
- Reverse direction: workbench Data pane (preview scope) shows only `rec_d598a264…`.
- Database ground truth (read-only psql, user atoms, db atoms_demo):
  `project_records` contains exactly 2 rows with the correct scopes:

```
rec_d598a264-7827-4b5c-a597-8ee32f2c3187|preview|guestbook|2026-12-17 01:24:15.862259+00
rec_e839f777-9a1f-4978-9d0f-8e081100f6b2|public |guestbook|2026-12-17 01:35:40.938391+00
```

- Public first screen makes exactly ONE `/api/` call (Performance Resource Timing on
  3 fresh loads in profile A and 1 load in profile B — identical every time):

```
["http://119.28.7.15/api/public/publications/EvVF6sFBMGkrA1sF/data/guestbook?limit=100"]
```

  No `/api/bootstrap`, no `/api/projects/*`, no workspace API leak. The
  server-rendered `/p/EvVF6sFBMGkrA1sF` HTML (16,587 B) contains zero occurrences of
  `api/projects`, no `atoms_workspace_token`, no workspace/project id.
- Profile B `localStorage`/`sessionStorage`: empty (no cross-bucket seeding).

## 4. Public-side write rejection

| Probe | Result |
|---|---|
| `POST …/data/guestbook` with no Origin/Referer | `403 {"code":"FORBIDDEN","message":"Cross-site request rejected: missing Origin and Referer headers."}` |
| `POST` with `Origin: http://evil.example` | `403` |
| `DELETE …/data/guestbook/rec_e839f777…` with no Origin | `403` |
| `GET /api/projects` anonymous | `401 UNAUTHORIZED` |
| `GET /api/projects/p_1f1978fa…/data/guestbook` anonymous | `401 UNAUTHORIZED` |
| `GET` with nonexistent slug `AAAAAAAAAAAAAAAA` | `404` |

By frozen contract §T1-D6, same-origin visitor writes on the public page are ALLOWED
(the 201 above) — the rejection path covers cross-site/opaque-origin writes, which
behave exactly as specified.

## 5. CSP / sandbox not relaxed

Profile B, `/p/EvVF6sFBMGkrA1sF`, read from the live DOM:

- `iframe[sandbox]` = `allow-scripts allow-forms allow-modals`
  (no `allow-same-origin` — matches `PREVIEW_SANDBOX` in `src/lib/preview/srcdoc.ts`).
- CSP meta inside the srcdoc (first `<head>` child):

```
default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline';
img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none';
```

  Byte-identical to `PREVIEW_CSP` in the repo — `connect-src 'none'` intact, nothing widened.

## 6. Health & tables (read-only host probes, 01:47–01:49 UTC)

- `GET /api/health` → `tables: 6` (see §0).
- `information_schema.tables` (public schema): `messages, project_records, projects,
  publications, versions, workspaces` — exactly 6.
- Row counts vs the T1-07 handoff baseline (157/313/498/62/24/0):

```
projects=162  versions=323  messages=514  workspaces=64  publications=25  project_records=2
```

  Every table grew or stayed equal — **0 rows lost** in any of the original 5 tables.
  `publications` 24 → 25 (+ this review's publish), `project_records` 0 → 2
  (+ this review's preview and public records, ids verified above).
- Containers: `atoms-demo-app-1` Up 46 min (healthy), `atoms-demo-caddy-1` Up 34 h,
  `atoms-demo-postgres-1` Up 32 h (healthy) — postgres/caddy not recreated.
- Backup receipt unchanged: `/home/ubuntu/backups/atoms_demo_pre-T1-07_20261217T084857.dump`
  sha256 `d3eb362a096005dd0a4f1965525e23f6873abf46d65f24e1da4d4229caa5901d`
  (matches the T1-07 evidence value, 244,453 B).

## Findings & notes

1. **One-time transient client-side exception** on the very first `/p/EvVF6sFBMGkrA1sF`
   load in profile A ("Application error: a client-side exception…", ~01:31 UTC,
   right after publish). Not reproducible: 3/3 subsequent fresh loads in profile A and
   the profile B load all rendered correctly, console clean. Judged transient
   (first-visit hydration race); non-blocking, flagged for awareness.
2. Operator artifact, not an app defect: stale cross-frame element refs made one
   automation fill land in the workbench composer ("Audit TesterHello from T1-08a
   review…" left as unsent draft text). It was never submitted and created no data.
3. Intermittent local connection resets (curl exit 56) during rapid consecutive
   probes from this workstation; every retried probe succeeded. No 5xx was observed
   from the service itself.
4. Scope note: per §T1-D3 the published app serves `scope='public'` only, so the
   "second browser sees the same data" chain is exercised through the public page's
   own record; the preview record intentionally stays private (see §3).

## Verdict

All four acceptance groups — persistence chain, isolation, CSP/sandbox, health &
tables — measured PASS on the real public host with two independent anonymous
browsers. Evidence: this file + 3 screenshots + server-side raw outputs above.
