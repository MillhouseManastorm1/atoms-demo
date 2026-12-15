# M4 evidence — showcase seed from the real pipeline, preset prompts, empty/error states, Visual Edit chip

Everything in this directory is the real stdout of a real run against the deployed
application. Each section names the command that produced the log.

* Deployment: Hong Kong host `119.28.7.15` (`VM-0-6-ubuntu`), compose project
  `atoms-demo` (`atoms-demo-app-1`, `atoms-demo-caddy-1`,
  `atoms-demo-postgres-1`). PostgreSQL stays bound to `127.0.0.1:5432`.
* **What the gates measured.** The app image the host serves is
  `atoms-demo-app:latest` = `sha256:0c7241d0…`, built 26 s after commit `c876e9a`
  (21:10:29Z; the whole M4 diff is in that commit or earlier — the only later
  commits touch `scripts/` and `docs/evidence/`). `docker inspect
  atoms-demo-app-1` reports that exact image id. The last two UI gates (Visual
  Edit and the 45-second path) were **re-measured at 21:42–21:43Z against that
  container** and each log therefore holds two runs: the first pass and the
  re-measurement. Both are ALL PASS.
* Runtime: `mode=live`, `agentRuntime=direct`, `mockLlm=false`,
  `LLM_MODEL=deepseek-v4.1-flash` through provider alias `opencode-go-2`,
  `LLM_MAX_TOKENS=16384`, `LLM_TIMEOUT_MS=120000` (unchanged from M2). All of that
  is re-read at the end of the card in `m4-env-check.log`: `GET
  http://119.28.7.15/api/health` on the public entry returns
  `{"status":"ok","mode":"live","agentRuntime":"direct","mockLlm":false,"db":{"ok":true,…}}`
  and the host-side check prints the three knobs plus `docker ps`. **No run in
  this milestone used `MOCK_LLM=1`.**
* The browser on this workstation cannot open the bare public IP (recorded in M2
  and M3: `ERR_BLOCKED_BY_CLIENT` in a fresh profile while `curl` succeeds). Every
  UI gate therefore runs over `ssh -L 3111:127.0.0.1:3000` into **the same
  container** the public entry serves, with a debuggable Edge 159 on `:9333`. The
  forward was closed at the end of the card (`:3111` free afterwards).
* Secrets: none are printed, copied or committed. `m4-secret-scan.log` records a
  two-layer scan (`scripts/m4-secret-scan.sh`): shape matching over every tracked
  file plus the evidence tree, and a **literal** scan for the two credentials that
  actually live on the deploy host (`LLM_API_KEY`, `POSTGRES_PASSWORD`), whose
  values are piped into `grep -f -` on stdin so neither value reaches the script,
  its argv, or the log. Layer 2 reports both as *not present in the tree*; every
  layer-1 hit is the literal placeholder `***`.

## 1. Static gates (acceptance item 1)

`m4-acceptance-receipt.log` is the machine-generated index over this whole
directory: `sh scripts/m4-receipt.sh > docs/evidence/m4-acceptance-receipt.log`
re-derives every acceptance line from the files below (and from the live
deployment), including the last `RESULT:` line of every gate log — so the three
failed presetrun attempts stay visible next to the passing retry.

| Gate | Command | Log | Result |
| :--- | :--- | :--- | :--- |
| Typecheck | `npx tsc --noEmit` | `m4-typecheck.log` | `typecheck_exit=0` |
| Unit tests | `npx vitest run` | `m4-vitest.log` | `vitest_exit=0`, **10 files / 81 tests passed**, 4 DB cases skipped |

M3 shipped 59 tests; M4 adds 22: the bridge selection contract (10), the preset
list contract (4) and the seed fixture contract (8). The DB integration suite is
gated on `TEST_DATABASE_URL` exactly as in M3 and was not run by this card.

## 2. Deliverable 1 — the showcase seed comes out of the real pipeline

`m4-seed.log` (+ `.ndjson` raw stream, + `.snapshot.json` export) —
`node scripts/m4-live.mjs --base http://119.28.7.15 --mode seed`.

Two consecutive real runs on one project, both against the live model:

| run | id | duration | files written | committed |
| :--- | :--- | ---: | :--- | :--- |
| build "Crewboard" | `2abffd4b-090b-44d4-bfa2-b0ad2ac42a6d` | 85.5 s | index.html 2065 B, styles.css 3646 B, app.js 3672 B | **v2** `source=ai` |
| polish: live search + match count | `c3971481-9800-4c34-9455-17770f0adfeb` | 61.4 s | index.html 2075 B, styles.css 3899 B, app.js 3971 B | **v3** `source=ai` |

**`=== RESULT: ALL PASS (16 checks) ===`**

The version chain the deployment stored (also in `m4-seed-versions.tsv`, pulled
from `versions.files_json`):

```
1  seed  Initial scaffold
2  ai    AI · Build "Crewboard", a single-page conference talk
3  ai    AI · Add a search box directly above the talk grid th
diff v2 → v3 · 3 file(s) · +21 / −6     (computed by the server, not by this card)
```

Baking it into the app is reproducible and auditable:

```bash
node scripts/m4-bake-seed.mjs \
  --snapshot docs/evidence/m4-seed.log.snapshot.json \
  --versions docs/evidence/m4-seed-versions.tsv \
  --out src/lib/seed/crewboard.ts        # generated file, header carries run ids + prompts
node scripts/m4-rebuild-fixtures.mjs --apply   # rebuilds fixtures.ts around it (crash fixture kept verbatim)
```

* `src/lib/seed/crewboard.ts` is **generated**; its header names both run ids, the
  deployment, the model channel and the two prompts, so the version chain is
  traceable to the evidence file.
* The stored assistant messages keep their **real recorded events**
  (`plan`, `agent.switch`, `file.start`, `file.end`, `version.created`) — the
  Activity Card and the version milestone card render what actually happened.
  1098 `file.delta` / `heartbeat` events were dropped during baking: they are
  stream internals that never render as a row, and they would add ~70 KB.
* `crash-lab` (the genuine runtime-error fixture) is unchanged.
* `DEFAULT_SEED_KEY = 'crewboard'`, so a fresh workspace opens on the showcase.

`m4-seedcheck.log` — `node scripts/m4-live.mjs --base http://119.28.7.15 --mode seedcheck`
re-bootstraps a **fresh** workspace against the deployed image and asserts the
seed through the REST contract: **`=== RESULT: ALL PASS (20 checks) ===`**
(two seed projects, showcase opens by default, three-version chain, pointer on v3,
diff computed, four messages replaying question-first, three real files, crash
fixture still looking up a missing `#cart-toggle`, and a repeat bootstrap that
inserts nothing).

Old seed cleanup is by exact id only, with counts before and after —
`m4-db-cleanup.log`:

```
BEFORE 17|41|88|153          (workspaces|projects|versions|messages — all gate residue)
DELETE 17                    (ids enumerated and echoed one per line)
AFTER  0|0|0|0   ORPHANS 0|0|0
--- later, after the final seed re-check ---
BEFORE 1|2|4|7   DELETE 1   AFTER 0|0|0|0   ORPHANS 0|0|0
```

The survey printed before the delete showed `crewboard 13 / crash-lab 17 /
lumen-roasters 4 / (none) 7`: the four `lumen-roasters` rows are the M1 seed that
M4 replaces, removed by exact workspace id, not by pattern.

Further passes are recorded, because the card kept exercising the app after that
first wipe: `m4-db-cleanup-after-presetrun.log` (the presetrun/retry gates:
`1|2|5|9` → `0|0|0|0`), the second section of `m4-bootstrap-after-cleanup.log`
(the bootstrap check itself), and `m4-db-cleanup-final.log` (`2|4|10|18` →
`0|0|0|0`, from the two UI gates that were re-measured against the delivered
image). The delivered state is `0|0|0|0` with `0|0|0` orphans, and the app
re-seeds itself on the next request, which `m4-bootstrap-after-cleanup.log` proves
**on the public entry**: a cookieless `POST /api/bootstrap` returns
`seeded:true`, the crash-lab fixture at v1, the crewboard showcase at **v3**, and
`activeProjectId` pointing at the showcase.

## 3. Deliverable 2 — the three preset prompts, measured one by one

The prompts live in `src/lib/presets.ts` (one list, used by the Home cards and the
composer chips):

1. `Add a dark mode toggle that remembers the choice`
2. `Add keyboard shortcuts: N focuses the new-talk form, / focuses the filters, Esc resets them`
3. `Add an Export panel that shows all talks as JSON in a read-only textarea`

`m4-presets.log` — `node scripts/m4-live.mjs --mode presets --snapshot …` imports
the real Crewboard snapshot into a fresh project and runs each prompt against the
live model. **`=== RESULT: ALL PASS (19 checks) ===`**

| preset | duration | committed | changed files |
| :--- | ---: | :--- | :--- |
| 1 dark mode | 44.7 s | **v3** `ai` | index.html 2189, styles.css 4674, app.js 4819 |
| 2 keyboard shortcuts | 35.3 s | **v4** `ai` | app.js 5829, index.html 2360 |
| 3 export panel | 44.7 s | **v5** `ai` | index.html 2710, styles.css 5172, app.js 5985 |

Each row is a real NDJSON stream in the log (file.start/file.end/deltas,
`version.created`, `run.completed`) with `run.failed` absent. `m4-presets-attempt1.log`
is kept: it is the same three runs, failed by **my own assertion** (I expected a
four-version chain and the chain is five, because the imported snapshot is a
version too), not by the app. The assertion was fixed and the sweep re-run.

`m4-browser-presets.log` proves the chips carry exactly those strings and sit
above the composer (5 checks).

Preset 1 was then driven through the **UI** (chip click → composer → send). That
run needed four attempts, and all four logs are in the tree because the failed
ones are the interesting part:

| log | what happened |
| :--- | :--- |
| `m4-browser-presetrun-attempt1.log` | chip fill PASS, **`v3 → v4` committed** — then my own assertion FAILED: it matched only *visible text* for a theme control, and the model renders the toggle as an icon (a crescent moon). The screenshot `m4-12-preset1-dark-mode.png` from that run shows the v4 preview with the moon button in the header, so the app was right and the gate was wrong. |
| `m4-browser-presetrun-attempt2.log` | re-run for a clean log; aborted mute at 240 s. |
| `m4-browser-presetrun.log` | re-run with the gate fixed **and** a stall diagnostic. The preset was sent, and the run failed for real: `LLM request timed out after 120000ms` — the provider did not answer inside the app's `LLM_TIMEOUT_MS` budget. The log prints the failure card's own message, so a timeout can no longer be mistaken for a dead UI. |
| `m4-browser-presetrun-retry.log` | **`=== RESULT: ALL PASS (3 checks) ===`** — the failure card was still on screen, **Retry** was clicked in the same tab, and `v3 → v4` committed with the card gone (`m4-13-presetrun-retry-success.png`). |

That sequence covers two acceptance items at once: preset 1 end-to-end through the
UI, and a **real** LLM-timeout error state followed by a successful retry (the
earlier broken-model failure in §4 exercises the same card from a different cause).

## 4. Deliverable 3 — empty state and error state

`m4-browser-empty.log` — a brand-new project (**`ALL PASS (5 checks)`**): the
guided empty conversation block is shown, no stored messages, the starter version
v1 already exists, the version pane names it.

`m4-browser-fail.log` — a **genuine** failure, produced by pointing the deployment
at a model the provider does not serve
(`sh scripts/env-set.sh LLM_MODEL=atoms-m4-broken-model` + `docker compose up -d
--force-recreate app`), then sending one prompt (**`ALL PASS (5 checks)`**):

```
This run failed.
LLM request failed with status 400: {"error":{"type":"server_error","message":"Model
atoms-m4-broken-model isn't included in OpenCode Go. …"}}
Nothing was committed: the previous version is still the current one.        [Retry]
a failed run committed no version — v3 -> v3
```

`m4-browser-retry.log` — the model name is restored (`LLM_MODEL=deepseek-v4.1-flash`,
`grep -c` = 1 in `.env`, container recreated) and **Retry** is clicked in the same
tab (**`ALL PASS (3 checks)`**): `v3 -> v4`, failure card gone, six stored messages.

A **second, independent timeout path** was captured later in the same session and
kept (`m4-browser-presetrun.log` + `m4-browser-presetrun-retry.log`, §3): provider
silence past `LLM_TIMEOUT_MS=120000` produced
`LLM request timed out after 120000ms.` — the same honest card, with the hint to
retry a smaller change and the same Retry affordance — and Retry committed the
version. So both failure families (provider 400 and provider timeout) render
honestly, explain themselves, and commit nothing.

Screenshots: `m4-03-empty-project.png`, `m4-05-run-failure.png`,
`m4-06-retry-success.png`, `m4-13-presetrun-retry-success.png`.

## 5. Deliverable 4 — Visual Edit, chip form (v4.1 §2 P1.5 / §3)

`m4-browser-visual.log` — **`ALL PASS (11 checks)`** in both of its runs (the first
pass, and the re-measurement against the delivered image), and the browser request
body captured from the wire:

```
{"trigger":"visual_edit",
 "prompt":"Make this card stand out: give it the accent border and a slightly bigger title.",
 "selectedElement":{"selector":"section#grid > article:nth-of-type(1) > h3",
                   "tagName":"h3","textContent":"Zero-downtime schema migrations",
                   "outerHTML":"<h3>Zero-downtime schema migrations</h3>…"}}
→ v3 -> v4 committed
```

What the gate measured: the preview's `Select element` capsule switches to
`Click to select an element · Exit`; hovering outlines the element inside the
sandbox; clicking lifts a DOM summary and closes the mode; the composer grows the
`Visual editor | h3 ×` bar and switches its placeholder to
`Ask the team to modify the selected element...`; closing the chip restores the
idle placeholder; the run commits a version and the chip is consumed.
Screenshots: `m4-07-visual-chip.png`, `m4-08-visual-edit-result.png`.

The chip is a downgrade of the original spec exactly as the card asks: no iframe
overlay, no coordinate positioning — the element is described by a DOM path and
travels through the same `runs` pipeline as every other trigger.

## 6. The 45-second review path (acceptance item 6)

`m4-browser-path45.log` — fresh session (cookies cleared, so a brand-new
workspace), timed step by step. The file holds **two** runs of the same gate:

```
run A (21:11Z)              run B (21:43Z, against the delivered image)
[0.0s] open                 [0.0s] open
[0.8s] workspace mounted    [0.8s] workspace mounted
[0.8s] preview mounted      [1.1s] preview mounted
[0.8s] showcase v3 visible  [1.1s] showcase v3 visible
[1.0s] Code tab open        [1.2s] Code tab open
[1.0s] Diff rendered        [1.2s] Diff rendered
[1.2s] back to Preview      [1.4s] back to Preview
[1.2s] iteration sent       [1.4s] iteration sent
[35.8s] v4 committed        [30.2s] v4 committed
=== RESULT: ALL PASS (2 checks) ===   both runs, 35.8 s and 30.2 s
```

Screenshots `m4-09-path45-step1-preview.png`, `m4-10-path45-step2-diff.png`,
`m4-11-path45-step3-new-version.png`. In both runs almost all of the elapsed time is
the model thinking (34.7 s of 35.8 s; 28.8 s of 30.2 s); the UI never blocked or
errored, and no Issue Report appeared at any step.

## 7. Defects found by this card and fixed (disclosure)

1. **The planner brief was cut at 1600 tokens.** `direct-llm.ts` capped Mike's
   call at `min(maxTokens, 1600)`; any rich request produced truncated JSON, so
   `extractJsonObject` failed and Alex received the **raw truncated JSON** as
   "Mike's brief", which the Plan card then displayed verbatim. Measured in
   `m4-seed-attempt1.log`. Fixed by raising the planner ceiling to 4000 tokens and
   by never forwarding an unparsed answer as a brief. `m4-seed-attempt1.*` is kept
   as the before picture.
2. **A reply could render above its own question.** A run writes the user turn and
   the assistant turn in one transaction, PostgreSQL's `now()` is the transaction
   start, so both rows tied on `created_at` and the id tie-break was a random UUID.
   `getProjectDetail` now resolves ties question-first (`case when role='user'`).
3. **Stale M1 copy in the composer** ("not persisted in M1", "the real pipeline is
   M2") and a **dead `Remix` placeholder** on the version card (it said "M3" while
   M3 had already shipped a working Remix). Both replaced; the card's Remix now
   calls the existing handler.
4. **The hover outline leaked into the captured markup.** The first visual-edit
   capture carried `style=""` (and could have carried the outline itself) into the
   `outerHTML` sent to the model. The bridge now restores the element and removes
   an empty `style` attribute before summarising; `m4-browser-visual-attempt1.log`
   is the before picture, the current log shows `<h3>…` clean.
5. **Gate-script defects, not app defects** (kept in the tree as attempts):
   `m4-presets-attempt1.log` (wrong expected version count),
   `m4-browser-presetrun-attempt1.log` (the theme-control assertion matched
   *visible text* only, and the model renders the toggle as a crescent-moon icon,
   so a page that has a toggle reported 0 controls; the assertion now matches
   `aria-label` / `title` / `id` / class / the icon itself. Confirmed from the
   screenshot and from that project's v4 `versions.files_json` read before the
   residue cleanup: `<button … id="theme">` in `index.html`, `crewboard.theme.v1`
   in `app.js`).
6. **A silent 240 s abort on the presetrun gate was a model timeout, not a hang.**
   `m4-browser-presetrun.log` now prints the failure card's own text on abort;
   the first thing it said was `LLM request timed out after 120000ms`. That is the
   app behaving exactly as specified (`LLM_TIMEOUT_MS=120000`) — recorded as a
   real error-state capture, see §3.

## 8. What was NOT done

* `Theme` and per-pixel tuning are out of scope for this card and untouched.
* M5 work (delivery docs, README, GitHub push, gitleaks, full QA regression suite)
  is not started, per the card's boundary.
* The DB integration suite was not run (needs `TEST_DATABASE_URL`); M3's coverage
  of the same code paths still applies and no SQL in this card changed except the
  message tie-break.

## 9. Reproduce

```bash
# static
npx tsc --noEmit && npx vitest run

# live pipeline (writes the log you pass)
node scripts/m4-live.mjs --base http://119.28.7.15 --mode seedcheck --out docs/evidence/m4-seedcheck.log
node scripts/m4-live.mjs --base http://119.28.7.15 --mode presets \
  --snapshot docs/evidence/m4-seed.log.snapshot.json --out docs/evidence/m4-presets.log

# UI gates (needs a debuggable browser on :9333 and the port-forward on :3111)
msedge --remote-debugging-port=9333 --user-data-dir=E:/hermesApp/edge-atoms-m4
ssh -f -N -L 3111:127.0.0.1:3000 ubuntu@119.28.7.15
APP_URL=http://127.0.0.1:3111/ node scripts/m4-browser.mjs --phase path45 \
  --out docs/evidence/m4-browser-path45.log

# environment + secret scan (both read-only)
curl -s http://119.28.7.15/api/health          # and the host-side knobs, see m4-env-check.log
sh scripts/m4-secret-scan.sh > docs/evidence/m4-secret-scan.log
```

## 10. Files touched by this card

* `src/lib/seed/crewboard.ts` (generated from the real runs), `src/lib/seed/types.ts`,
  `src/lib/seed/fixtures.ts`, `src/lib/seed/__tests__/seed.test.ts`
* `src/lib/presets.ts` (+ test), `src/components/HomeView.tsx`,
  `src/components/chat/ChatPane.tsx`, `src/components/WorkspaceApp.tsx`,
  `src/components/workspace/PreviewPane.tsx`, `src/components/workspace/CodePane.tsx`
* `src/lib/preview/bridge.ts`, `src/lib/preview/bridge-guard.ts` (+ test)
* `src/lib/client/run-stream.ts` (`selectedElement`), `src/lib/db/projects.ts` (tie-break),
  `src/lib/runtime/direct-llm.ts` (planner ceiling + brief forwarding),
  `src/app/api/bootstrap/route.ts` (`DEFAULT_SEED_KEY`)
* `scripts/m4-live.mjs`, `scripts/m4-browser.mjs`, `scripts/m4-bake-seed.mjs`,
  `scripts/m4-rebuild-fixtures.mjs`, `scripts/m4-cleanup.sh`,
  `scripts/m4-secret-scan.sh`, the teardown helpers (`m4-close-browser.mjs`,
  `stop-tunnel.py`), plus the three probe helpers (`m4-inspect-snapshot.mjs`,
  `m4-dump-file.mjs`, `m4-frame-probe*.mjs`, `m4-target-probe.mjs`)
