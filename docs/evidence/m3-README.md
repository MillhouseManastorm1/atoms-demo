# M3 evidence — Issue Report self-heal, append-only Restore/Remix, Following agents

Everything in this directory is the real stdout of a real run. Each section names
the command that produced the log and the machine it ran on.

* Deployed app: Hong Kong host `119.28.7.15` (`VM-0-6-ubuntu`), compose stack
  `atoms-demo-{app,caddy,postgres}`. Postgres stays bound to `127.0.0.1:5432`.
* UI gate: a debuggable Edge 159 driven over CDP from the Windows workstation
  against the **local dev server** (`http://127.0.0.1:3100`), which uses the same
  PostgreSQL through the SSH tunnel. The public IP cannot be opened in this
  browser — navigation returns `ERR_BLOCKED_BY_CLIENT` even with
  `--disable-extensions` and a fresh profile (same finding as M2, recorded at the
  end of this file). That is why the *UI* proof is local and the *public* proof is
  HTTP-level.

## 1. Static gates (acceptance item 1)

| Gate | Command | Log | Result |
| :--- | :--- | :--- | :--- |
| Typecheck | `npx tsc --noEmit` | `m3-typecheck.log` | `typecheck_exit=0`, zero diagnostics |
| Unit tests | `npx vitest run` | `m3-vitest.log` | `vitest_exit=0`, 7 files / 59 tests passed, DB suite skipped |
| Unit + DB tests | `npx vitest run` with `TEST_DATABASE_URL` | `m3-vitest-integration.log` | `vitest_exit=0`, **8 files / 63 tests passed**, 0 skipped |

The DB suite needs a real PostgreSQL (row locks, `MAX(number)+1`, append-only
inserts are SQL semantics, not mockable), so it is gated on `TEST_DATABASE_URL`.
For the evidence run a **throwaway** `postgres:16` container was started on the
host, the drizzle schema was applied to it, `npx vitest run` executed inside a
`node:22-bookworm` container sharing that container's network namespace, and both
containers were removed afterwards. The deployed database and the deployed `.env`
were not used by the suite.

New coverage added by this card:

* `src/lib/runtime/__tests__/mock-resolve.test.ts` — the fixture really throws in
  a DOM without `#cart-toggle`; the mock repair inserts `if (!toggle) return;` and
  the repaired file **no longer throws**; the repair is idempotent yet still
  produces new bytes per pass; a file with no element lookup is refused honestly;
  the `MOCK_FORCE_FAILURE:` plan fails exactly the listed attempts.
* `src/lib/runtime/__tests__/resolve-signature.test.ts` — the breaker key is stable
  across line/column drift and numeric noise (otherwise the circuit could never
  open), and still separates genuinely different errors.
* `src/lib/runtime/__tests__/guard.test.ts` (extended) — a success between two
  failures leaves the counter at 1 (the clear is real), and the counter is
  per-project.
* `src/lib/db/__tests__/versions.integration.test.ts` — append-only restore
  (`N+1`, source `restore`, all earlier snapshots byte-identical, no number reuse
  after pointing back), remix isolation (own project id, `Version 1 (remix)`, empty
  conversation, `remix_of_project_id` set) and a byte-for-byte proof that editing
  **and** restoring the fork leaves the source project unchanged.

## 2. Public sweep with `MOCK_LLM=1` (acceptance items 2–4)

`m3-e2e-public.log` — `node scripts/m3-e2e.mjs --base http://119.28.7.15 --out …`
against the public entry, with the host switched to `MOCK_LLM=1` /
`AGENT_RUNTIME=mock` for the run (`mode=mock` is asserted by the first check) and
switched back to `MOCK_LLM=0` / `AGENT_RUNTIME=direct` afterwards.

**`=== RESULT: ALL PASS (42 checks) ===`**

* Gate 1 (fixture fixed in one click): resolve run → `version.created` N+1 →
  `current_version_id` moved → stored `app.js` carries the null guard → a real
  diff was computed.
* Gate 2 (2 failures → 409): attempts 1 and 2 produced genuine `run.failed`
  (`UPSTREAM_FAILED`) and wrote no version; attempt 3 was rejected with
  `409 CONFLICT` and the message *"This error has already failed to resolve 2
  times. Describe the intended fix manually instead."*
* Gate 3 (success clears the counter): plan `1,3` → attempt 1 failed (count 1),
  attempt 2 **succeeded**, attempt 3 failed (count 1, not 3), attempt 4 was
  **allowed and committed a version**. Without the clear, attempt 4 would have
  been the third consecutive failure and returned 409.
* Gate 4 (append-only Restore): restore of v1 appended `n=5` on a chain at 4,
  source `restore`, `restoredFrom` reported, `1,2,3,4,5` all still stored,
  `current_version_id` moved; a second restore of the same snapshot produced
  `n=6` (no reuse).
* Gate 5 (Remix): new project id, `Version 1 (remix)`, empty conversation,
  snapshot equal to the source; after a manual edit **and** a real generation run
  on the fork, the source project's files/current pointer/version list were
  byte-identical. The throwaway remix was deleted at the end.

## 3. UI gate over CDP (acceptance items 2 and 5)

Primary log: `m3-browser-public.log` — `APP_URL=http://127.0.0.1:3111
node scripts/m3-browser.mjs`, where `3111` is an SSH port-forward into **the
deployed container** (`ssh -N -L 3111:127.0.0.1:3000 ubuntu@119.28.7.15`), with
the deployment in `MOCK_LLM=1` (`mode=mock` is what the app reported). The browser
will not open the public IP directly (see §5.3), so the port-forward is how the UI
gate reaches the *public* application instead of a local build.
Second log: `m3-browser.log` — the same script (before the M3-5 gate was added)
against the local dev server (`http://127.0.0.1:3100`).

**`=== RESULT: ALL PASS ===`** — 32 checks against the deployed container,
23 checks in the earlier dev-server run — with screenshots
`m3-01-issue-report.png` … `m3-05-resolve-blocked.png` (captured from the
deployed-app run).

* Opening the Crash Lab fixture made the Issue Report appear **without any user
  action**, carrying the engine's own message
  `Uncaught TypeError: Cannot read properties of null (reading
  'addEventListener') (about:srcdoc:265:10)` and a non-empty expandable stack
  (`at HTMLDocument.initCart (about:srcdoc:265:10)`) — no synthetic error text.
* Clicking **Resolve**: `Following agents •` capsule lit, computed
  `box-shadow: rgb(79, 107, 255) 0px 0px 0px 2px inset` on the workspace
  container (the 2px `#4F6BFF` focus border), the pane switched to **Code** while
  the agent streamed, and on completion the Issue Report disappeared, the pane
  returned to **Preview** and `current-version` moved `v1 → v2`.
* A normal generation showed the same follow loop (capsule → border → Code →
  Preview).
* Versions drawer: cards render `rgb(235, 240, 255)` background with
  `rgba(79, 107, 255, 0.6)` border, every card exposes Restore **and** Remix;
  Restore appended a card and the new current version reads
  `Version 4 RESTORE current … Restored from Version 1`; Remix produced
  `Crash Lab — runtime error fixture (remix)` and the new project's chat is empty
  (`chat-message=0`).
* Circuit breaker in the UI (second half of acceptance item 2): a probe project
  whose `app.js` genuinely throws was seeded through the app's own REST API, the
  bridge captured
  `Uncaught Error: MOCK_FORCE_FAILURE:1,2 breaker probe (about:srcdoc:151:1)`,
  clicking Resolve failed twice with the visible *"The resolve run failed"*
  banner, and the third click was rejected — the card switched to *"Resolve is
  paused for this error. Please describe the intended fix manually in the
  composer — this error has already failed to resolve twice…"* with the Resolve
  button disabled. The probe project was deleted through the same session
  (`DELETE 200`, re-read `404`), and `m3-05-resolve-blocked.png` shows the state.

## 4. Pre-work cleanup of M2 residue (card item 0)

Read-only survey first, then a delete whose ids were enumerated explicitly.
The database held **24 anonymous workspaces** (62 projects / 128 versions / 288
messages) left behind by M2's smoke runs, each holding only the two seed projects
plus run artefacts; no human-authored project existed.

```
BEFORE {workspaces:24, projects:62, versions:128, messages:288}
project rows with seed_key IS NULL (remix leftovers from this card's UI gate): 14
DELETE 24   (delete from workspaces where id in (<24 quoted ids>) returning id)
AFTER  {workspaces:0, projects:0, versions:0, messages:0}
ORPHANS {orphan_projects:0, orphan_versions:0, orphan_messages:0}
```

No `DROP`, no `TRUNCATE`, no unfiltered `DELETE`; the FK cascade removed the
dependent rows. The UI gates afterwards created one more workspace each; the same
exact-id delete was repeated at the end of the card:

```
BEFORE {workspaces:1, projects:3, versions:7, messages:13}
DELETE 1
AFTER  {workspaces:0, projects:0, versions:0, messages:0}
```

Disclosure: this cleanup ran **after** the feature work rather than
before it, because at first read the card described the residue as one workspace —
the real number was 24 and it was only visible once I queried PostgreSQL. Nothing
was lost: the survey showed only seed fixtures and automated run output.

## 5. Deviations and honest notes

1. **`MOCK_FORCE_FAILURE:<attempts>` in the mock runtime.** The gate needs two
   *genuine* failed resolves to open the circuit, and a deterministic mock never
   fails on its own. `MockRuntime.buildResolvePlan()` therefore honours a marker in
   the injected error message and throws `AppError('UPSTREAM_FAILED')` on the
   listed attempts. It is scoped to `trigger === 'resolve'` in **mock mode only**,
   it flows through the same `run.failed` path a broken model answer would take,
   and the UI never sends it. The failures counted by the breaker are real run
   failures, not fabricated events. For the UI gate the marker travels inside a
   *probe project's* script (`app.js` really throws it), so the error the card
   shows is a genuine uncaught error captured by the bridge; the fixture itself is
   never modified and the probe project is deleted at the end of the gate.
2. **The mock's resolve is a real repair, not a re-render.** `applyMinimalRepair()`
   inserts an early return under the `document.querySelector` lookup that came back
   null. The unit test evaluates both the original and the repaired `app.js` against
   a DOM stub where `#cart-toggle` is absent: the first throws, the second does not.
3. **The public IP cannot be opened in a browser on this workstation.** Navigation
   to `http://119.28.7.15/` yields `ERR_BLOCKED_BY_CLIENT` in a fresh profile with
   `--disable-extensions`, in **Edge 159 and in Chrome 158** alike, while `curl`
   from the same host reaches the site normally — so it is a client-side policy,
   not a network or server fault. The UI gate therefore ran against the deployed
   container through an SSH port-forward (§3) and, as a second form, against the
   local dev server. No screenshot of the bare public URL is claimed. The
   port-forward was closed at the end of the run (`port 3110 closed`).
4. **The first UI run failed on timing, not behaviour.** Two checks read the DOM a
   moment before the shell re-read the project after a commit (`current-version`
   still `v1`, restore card not yet current). The database showed the writes had
   landed, the gate script was fixed to wait for the end state, and the re-run
   passed — the script, not the app, was wrong.
5. **Environment restored.** The host ended the card where M2 left it:
   `MOCK_LLM=0`, `AGENT_RUNTIME=direct`, `LLM_MAX_TOKENS=16384`,
   `LLM_TIMEOUT_MS=120000` (verified by `grep`ing the key names after the restart;
   `mode=live` on `/api/health`). No secret was printed, copied or committed; the
   throwaway Postgres used `itonly` as its password inside a container that no
   longer exists.

## 6. Reproduce

```bash
# static
npx tsc --noEmit
npx vitest run
TEST_DATABASE_URL=postgresql://…  npx vitest run      # adds the 4 DB cases

# public sweep (needs the deployment in MOCK_LLM=1)
node scripts/m3-e2e.mjs --base http://119.28.7.15 --out docs/evidence/m3-e2e-public.log

# UI gate (needs a debuggable browser on :9333 and a dev server on :3100)
msedge --remote-debugging-port=9333 --user-data-dir=E:/hermesApp/edge-atoms-m3
APP_URL=http://127.0.0.1:3100/ node scripts/m3-browser.mjs
```

## 7. Files touched by this card

* `src/lib/db/projects.ts` — `getVersionSnapshot()`, `restoreVersion()`,
  `remixProject()`, `defaultVersionLabel()`; restore goes through
  `appendVersionInTx()` (unchanged FOR UPDATE + `COALESCE(MAX(number),0)+1`).
* `src/app/api/projects/[id]/versions/[versionId]/restore/route.ts` (new),
  `src/app/api/projects/[id]/remix/route.ts` (new).
* `src/lib/client/run-stream.ts` — run body now carries `trigger`/`runtimeError`;
  a rejected request throws `ApiClientError` with the HTTP status so a 409 is
  distinguishable from a stream failure.
* `src/lib/client/api.ts` — `restoreVersion()`, `remixProject()`.
* `src/components/workspace/PreviewPane.tsx` — bridge payload kept verbatim, Issue
  Report Resolve button, blocked/failed states.
* `src/components/workspace/VersionsPane.tsx` — light-blue milestone cards,
  Restore/Remix actions.
* `src/components/WorkspaceApp.tsx` — `handleResolve` / `handleRestore` /
  `handleRemix`, follow capsule + 2px `#4F6BFF` border, Code→Preview switching.
* `src/components/chat/ChatPane.tsx` — `data-testid` hooks for the UI gate.
* `src/lib/runtime/mock.ts` — deterministic resolve repair + failure plan.
* Tests and scripts listed in §1 and `scripts/m3-{e2e,browser}.mjs`.
