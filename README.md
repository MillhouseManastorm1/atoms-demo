# Atoms Demo

An Atoms-style AI development workbench: describe a change in the chat, watch the
agents stream their work, and get a running application with a real version
history you can diff, restore, remix and repair.

Built as a single-sitting, self-contained deliverable: one Next.js app, one
PostgreSQL database, three containers, no queue, no container runtime per run, no
SaaS dependency beyond an OpenAI-compatible model endpoint.

| | |
|---|---|
| **Live demo** | <http://119.28.7.15> — no login, an anonymous workspace is issued on first visit |
| **Delivery notes** | `Atoms_Demo_交付说明_v1.md` — kept outside this repository (it is the exam write-up); this README carries the same design summary in short form |
| **Evidence** | [`docs/evidence/`](docs/evidence/) — every claim below is a log in that directory, produced by a script in `scripts/` |

## The 45-second path

Measured on an incognito window against the deployed build —
[`docs/evidence/m5-qa-flow.log`](docs/evidence/m5-qa-flow.log):

1. **Open the link** (~1 s) — you land in a seeded workspace: a project built by
   the real pipeline, preview running on the right, conversation on the left.
2. **Read the preview, then switch to Code → Diff** (~0.1 s each) — the diff is
   computed on the server against the previous version, not faked in the UI.
3. **Ask for a change** — type in the composer or click one of the three preset
   chips. Stage cards appear while the agents work; the preview re-renders when the
   new version commits (~31 s for a one-file change).
4. **Look at what happened** — the new `Version N` card shows the diff, the
   Versions drawer can restore or remix it, and the crash-lab project's
   `Issue Report → Resolve` repairs a real runtime error in one click.

Total for the four steps: **32.2 s**, gate at 45 s. A reload keeps the project,
the conversation and every version.

## Stack

| Layer | Choice | Why |
|---|---|---|
| App | Next.js 15 (App Router, `output: 'standalone'`), React 19, TypeScript, Tailwind | one process serves UI + API + streaming; standalone output keeps the image small |
| Data | PostgreSQL 16 + Drizzle ORM — 6 tables (`workspaces` / `projects` / `versions` / `messages` / `publications` / `project_records`), JSONB file snapshots and record payloads | the version chain has to be atomic, which means a transaction, which means a real database |
| Streaming | NDJSON over `fetch` — no WebSocket, no SSE library | works through any proxy; one line is one event; a 15 s heartbeat stops intermediaries from idling the stream out |
| Model | any OpenAI-compatible endpoint behind an `AgentRuntime` interface | `mock` for deterministic dev, `direct` for the live model, `external` reserved for an agent server |
| Preview | `iframe srcDoc`, strict CSP, per-render bridge token, proxied storage | no per-run container and zero cold start, while the preview still cannot reach the parent page or the network |
| Edge | Caddy → `app:3000`; PostgreSQL bound to `127.0.0.1` only | one public port; the database is never exposed |

## Run it locally

```bash
cp .env.example .env          # set POSTGRES_PASSWORD and the matching DATABASE_URL
docker compose up -d --build  # postgres (healthy) -> app -> caddy on :80
curl -i http://127.0.0.1/api/health
```

`/api/health` answers with the service state, a real PostgreSQL round-trip, the
runtime mode and the guardrails currently in force:

```json
{"status":"ok","mode":"live","agentRuntime":"direct","mockLlm":false,
 "db":{"ok":true,"tables":6},
 "guardrails":{"llmEnabled":true,"maxConcurrentRuns":4,"dailyTokenLimit":2000000}}
```

Development without Docker (the deployment publishes PostgreSQL on loopback only,
so tunnel to it):

```bash
ssh -L 5432:127.0.0.1:5432 ubuntu@<deploy-host>   # then point DATABASE_URL at localhost
npm install
npm run dev            # or: npm run build && npm start
```

Deterministic mode — no model spend, same code paths:

```bash
MOCK_LLM=1 AGENT_RUNTIME=mock npm run dev
```

## How it works

```
browser ──POST /api/projects/:id/runs──▶ route handler
                                          │ 1 auth + ownership  (HttpOnly workspace cookie, sha-256 stored)
                                          │ 2 guard: kill-switch → token ledger → concurrency →
                                          │          workspace lock → client window → resolve circuit
                                          │ 3 read the VFS snapshot
                                          │ 4 runtime (mock | direct LLM | external agent) → NDJSON
                                          │ 5 character-level tag state machine → file map
                                          │ 6 validate + merge → ONE transaction: version row + pointer
                                          ▼
                                version.created → run.completed
```

Six decisions carry most of the weight:

- **`AgentRuntime` is an interface, not a vendor.** `mock`, `direct` and an
  `external` HTTP agent all satisfy it, so the control plane never learns where the
  answer came from. Moving to a real execution substrate later means implementing
  the interface, not rewriting the product.
- **The stream is a state machine, not a JSON blob.** `file.start` / `file.delta` /
  `file.end` are emitted per file and parsed by a character-level scanner that
  survives chunk boundaries inside a tag, quoted tags and markdown fences. Output
  that violates the contract is retried once with the validation error fed back; if
  it still fails, the previous good version stays exactly where it was.
- **Versions are append-only and the pointer moves inside the transaction.** A row
  lock (`SELECT … FOR UPDATE`) means two concurrent saves can never claim the same
  `N+1`. `Restore` copies a snapshot forward as a *new* version; `Remix` clones into
  a separate project. Nothing is ever overwritten.
- **The preview is untrusted by construction.** `sandbox="allow-scripts allow-forms
  allow-modals"` (never `allow-same-origin`), CSP injected as the first `<head>`
  child, `localStorage`/`sessionStorage` proxied through the parent, and a bridge
  message accepted only when the source window, the `null` origin, the Zod schema
  and the per-render token all match.
- **Guardrails are synchronous and ordered.** Every admission check runs inside one
  synchronous `acquire()`, so "look then take" cannot interleave; the lease is
  released in a `finally`, which is what keeps the counters honest when a run is
  stopped or times out.
- **Publishing is a pointer, not a copy.** `publications` holds `(slug,
  live_version_id, is_active)`; `/p/[slug]` is `force-dynamic` and reads only the
  pinned version, so a draft the author keeps editing never leaks into the public
  page and switching Live is visible on the very next refresh with no cache
  window. The public page mounts the same sandboxed frame as the workspace preview
  but a *separate* storage namespace (`atoms_public_storage:<slug>`), and its only
  network action is the user-clicked `Remix in Workbench`, which posts to
  `/api/public/publications/[slug]/remix` (CSRF token, 20/h per IP, 15-project
  cap). Two slugs can therefore never share interactive state.
- **Hosted app data is a sixth table, not `localStorage`.** Generated apps get a
  real per-project store: `project_records` rows carry `(project_id, scope,
  collection, data_json jsonb)` where `scope` is `preview` or `public` and the
  two scopes never see each other. Inside the sandbox the app reaches it through the
  injected `window.atomsDb` Promise SDK — `list` / `create` / `update` / `remove`
  on a collection name matching `[a-z0-9_-]{1,40}`, ≤16 KB per record, 500
  records and 10 collections per scope — because the frame has
  `connect-src 'none'`: the SDK posts one validated bridge message (source +
  `null` origin + Zod schema + per-render token), the parent relays it to
  `/api/projects/<id>/data/…` (preview) or
  `/api/public/publications/<slug>/data/…` (public) — the scope is fixed by
  which component mounted the frame and re-checked on the way back, so a wrong
  path fails closed. The Workbench `Data` pane shows the same rows server-side
  (collection census, JSON payloads, single delete, one-call clear). Public
  writes are same-origin-only and rate limited to 60 writes/hour per IP.

## Module map

| Item | Where |
|---|---|
| Anonymous workspace auth (32-byte token, HttpOnly + `SameSite=Lax`, only the SHA-256 digest stored; no `x-workspace-id` path anywhere) | `src/lib/auth/workspace.ts`, `src/app/api/bootstrap/route.ts` |
| Project CRUD with workspace-scoped 404 on foreign ids, ≤15 projects per workspace | `src/app/api/projects/**`, `src/lib/db/projects.ts` |
| Run control plane: guard → runtime → stream → validate → atomic commit | `src/app/api/projects/[id]/runs/route.ts` |
| Agent runtimes (`mock` / `direct` / `external`) and the tag parser | `src/lib/runtime/` |
| Guard: six admission gates + leases | `src/lib/runtime/guard.ts` |
| Append-only versions: manual save, AI commit, restore, remix | `src/lib/db/projects.ts`, `src/app/api/projects/[id]/versions/**` |
| Sandboxed preview (CSP, bridge, storage proxy, error capture, element picking) | `src/lib/preview/`, `src/components/workspace/PreviewPane.tsx` |
| `ARCHITECTURE.md` project memory (root-only, 8 KB budget, injected whole and first on every turn, never inlined into the preview) | `src/lib/files.ts`, `src/lib/runtime/context.ts`, `src/lib/runtime/prompts.ts` |
| Publish / update / unpublish with slug reuse and a soft offline flag (`SELECT … FOR UPDATE`) | `src/app/api/projects/[id]/publish/route.ts`, `src/lib/db/publications.ts` |
| Public page `/p/[slug]` — force-dynamic, strict CSP, own storage namespace, no workspace API | `src/app/p/[slug]/page.tsx`, `src/components/public/PublicAppView.tsx` |
| Public `Remix in Workbench` (CSRF, 20/h per IP, dual-branch workspace reuse, 15-project cap) | `src/app/api/public/publications/[slug]/remix/route.ts` |
| Hosted app data: `project_records` layer, dual REST Data API (preview / public scopes, 60 writes/h per IP on public) | `src/lib/db/records.ts`, `src/app/api/projects/[id]/data/**`, `src/app/api/public/publications/[slug]/data/**` |
| `window.atomsDb` SDK + parent-side bridge relay (scope pinned by the mounting surface, re-checked on the reply) | `src/lib/preview/db-bridge.ts`, `src/lib/preview/bridge-guard.ts` |
| Workbench `Data` pane (collection census, JSON rows, single delete, one-call clear — preview scope only) | `src/components/workspace/DataPane.tsx` |
| `↓ Export Project` — source ZIP built with fflate, ASCII `Content-Disposition`, path-traversal guard | `src/app/api/projects/[id]/export/route.ts`, `src/lib/export/` |
| Workbench UI (38 / 62 split, chat + activity + version cards, Preview / Code / Versions) | `src/components/` |
| Evidence harnesses (REST gates, browser gates, guard gates, audit, QA) | `scripts/` |

## Tests and evidence

```bash
npm run typecheck                 # tsc --noEmit
npm test                          # 303 unit cases passed, 15 skipped (`vitest run`);
                                  #   the 15 skipped are the DB-integration cases, which run
                                  #   against a throwaway TEST_DATABASE_URL — with one, all 318
                                  #   pass (receipt: docs/evidence/tier1-06-vitest-db.log; no
                                  #   src/ or package.json change since that run)
node scripts/m5-audit.mjs --out <a path outside the repo>  # full-history secret audit;
                                  # never write the log back into docs/evidence/ — the log
                                  # quotes its own findings, so committing it makes the next
                                  # run's history scan balloon
node scripts/m5-guards.mjs --database-url <throwaway db>   # six admission gates over real HTTP
node scripts/m5-qa.mjs --phase isolate|flow|mobile          # incognito isolation, 45 s path, mobile profile
node scripts/m6-qa.mjs --phase first-paint|crash-lab|home-team   # M6 retest points, real browser
node scripts/m6-public-probe.mjs  # the public URL: health, streamed deltas, persisted suggestions
node scripts/s15-12-acceptance.mjs --out docs/evidence/s15-12-acceptance.log \
     --shots docs/evidence        # the publish loop end to end on the live deployment
```

`docs/evidence/` keeps the raw output of those runs plus the per-milestone
receipts — `m4-acceptance-receipt.log` ties each acceptance item to the log that
proves it, `m5-gates.md` is the one-page index of the guard gates, and
`m6-README.md` is the pre-launch QA fix list with the log behind each claim.

### Pre-launch QA fixes (M6)

Seven front-end defects found by a black-box pass on the deployed build, fixed and
retested there: the optimistic bubble that leaked across projects, the Code panel
that never showed the streamed code, the missing Engineer / Team switch (and Home
reusing the open project instead of creating one), the four-line suggestion chips
that squeezed the transcript, the transcript not scrolling to the newest message,
the `Issue Report` / `Select element` collision, and the detail set (Mike · Team
Leader, Delete hidden on Home, `?p=<id>` on reload, version `0.1.0`, named form
fields). Details and measurements: [`docs/evidence/m6-README.md`](docs/evidence/m6-README.md).

While a run is open the Code panel now renders the real `file.delta` stream
(buffered into 80 ms windows) and follows the file being written; both the chat
bubble and the run card disappear the moment the committed transcript is re-read.

## Boundaries

Deliberately **not** built: real per-run containers, arbitrary `npm install`,
backend *code* execution inside the sandbox (Tier 1 ships hosted *data* —
`project_records` / `window.atomsDb` — but a generated app still cannot run a
server), multi-user login and billing, GitHub two-way sync, and a pixel-exact
clone of the reference product's visual editor (a chip-style "edit the selected
element" ships instead). Publishing is a read-only link plus a remix hand-off —
there is no custom domain, no password on a published app and no analytics
behind it.

The seam for the real thing is already there: `AgentRuntime` for the execution
substrate, `src/lib/preview/` for the sandbox, `guard.ts` for cost control.
