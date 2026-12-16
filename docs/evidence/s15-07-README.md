# S15-07 — Workbench `Publish` button and popover (Batch A closing card)

Card: 【S15-07·Atoms Demo】Workbench Publish 按钮与弹窗 + Batch A 收口
Branch: `feat/phase2-publish-memory`. Base commit of this card: `7e51c7d` (S15-06).
`master` stays untouched at `26bb507`; the merge belongs to Batch C. No production database was
read or written and `http://119.28.7.15` was never contacted.

Everything below was produced on this machine, against a throwaway PostgreSQL 18.7 cluster on
`127.0.0.1:55433` (evidence database `atoms_s15_07_ev`, created and migrated by `AUTO_MIGRATE=1`),
a `next dev` bound on `0.0.0.0:3107`, and **Chromium 158 driven over CDP on an insecure http
origin** (`http://10.184.224.47:3107`).

## DoD → evidence

| DoD item (card) | Result | Evidence |
|---|---|---|
| Clicking copy on the HTTP public IP really lands in the clipboard | **PASS** — `window.isSecureContext === false` and `navigator.clipboard === undefined` on this origin, the button reports `data-copy-strategy="exec-command"`, and a **real paste into an empty textarea** returns exactly the URL the popover showed (`44 chars`, `http://10.184.224.47:3107/p/SsDd-hF-G_o4BUhK`) | `s15-07-browser.log` §6 |
| Switching version, unpublishing and republishing raise no error | **PASS** — picker → v3 + `Update` flips the badge to `Live · v3` and `/p/[slug]` serves the v3 payload; `Unpublish` returns the button to blue `Publish`, the panel to `Offline` and the public page to 404; publishing again restores **the same slug** and serves v1. Zero `publish-error` nodes, zero console errors, zero exceptions, zero 5xx | `s15-07-browser.log` §8, §9 |
| `Publish` (electric blue) when unpublished, green dot `Live · vN` when live | **PASS** — computed style `rgb(79, 107, 255)` white-on-blue before, `rgb(237, 249, 241)` / `rgb(31, 122, 61)` with a green dot after; label `Publish` → `Live · v2` → `Live · v3` → (after unpublish) `Publish` → `Live · v1` | `s15-07-browser.log` §4, §5, §8 |
| Only in Workbench state; hidden on Home | **PASS** — present in Workbench, absent (button *and* popover) after clicking the brand back to Home, present again on returning to Workbench | `s15-07-browser.log` §4 |
| Dropdown offers any `Version 1..N` | **PASS** — options are exactly `Version 1 | Version 2 | Version 3` for a 3-version project (sorted, de-duplicated, live one marked `· live`); unit tests pin the ordering, the de-duplication and the default selection | `s15-07-browser.log` §5, `s15-07-vitest.log` |
| Notice about draft/live isolation | **PASS** — the panel states where the draft stays and which version the page keeps (`Your draft is vN. The public page keeps vM until you press Update`) | `s15-07-browser.log` §5, §8 |
| Public link shown, open in a new tab, `Update` / `Unpublish` | **PASS** — link rendered as `http://<host>/p/<16-char slug>`, `Open ↗` is `target="_blank" rel="noreferrer"` and a click really creates a page target on that URL (HTTP 200); `Update` appears once live, `Unpublish` only while live | `s15-07-browser.log` §5, §7, §8 |
| `npm run typecheck` 0 errors | **PASS** — exit 0 | `s15-07-typecheck.log` |
| `npm test` green, skipped count recorded honestly | **PASS** — **215 passed / 4 skipped (219)**, 23 files passed / 1 skipped; the 4 skips are the DB-integration tests that need `TEST_DATABASE_URL`, unchanged since S15-05 | `s15-07-vitest.log` |
| `node scripts/m5-audit.mjs` 0 secrets / 0 PII | **PASS** — at `fb4483c` with a clean worktree: value-shaped `0`, personal-data `0`, literal hits adjudicated `198361/198361`, `RESULT: ALL PASS`; the committed copy is trimmed for the known self-scan amplification and says so in-line | `s15-07-audit.log` |
| Batch A three-gate final run | **PASS** — typecheck 0 errors, 215 passed / 4 skipped, audit ALL PASS, all three appended verbatim | `s15-07-batchA-final.log` |

Check totals: **83** browser checks (§1–§9), 0 failures; **34** new unit tests; fixtures created
through the real API (bootstrap → create → two draft saves → versions 1..3).

## What landed

- **`src/components/workspace/PublishPopover.tsx`** (new) — the top-bar control and its panel:
  phase-aware button, version picker, isolation notice, link row with copy/open, `Publish` /
  `Update` / `Unpublish`. It performs every mutation itself and hands the server's row back to the
  shell.
- **`src/lib/publish/view.ts`** (new) — the pure decision table behind the JSX: phase, button
  label, picker options, default selection, public URL, draft-vs-live relation, copy strings.
- **`src/lib/client/clipboard.ts`** (new) — the copy strategy that works on a plain-HTTP origin
  (`clipboard-api` → `exec-command` → `none`), plus the textarea/`execCommand` fallback.
- **`src/lib/client/api.ts`** (modified) — `publishProject(id, versionId?)` and `unpublishProject(id)`.
- **`src/components/WorkspaceApp.tsx`** (modified) — renders the control under the same
  `detail && view === 'workspace'` gate as Delete, holds the returned publication row in `detail`,
  and gained two stable probe hooks (`data-testid="brand-home"`, `data-testid="view-workbench"`)
  so the browser probe clicks the real controls instead of matching button text.
- **`src/lib/publish/__tests__/view.test.ts`** (new, 24 tests) and
  **`src/lib/client/__tests__/clipboard.test.ts`** (new, 10 tests) — DB-free.
- **`scripts/s15-07-browser.mjs`** (new) — the CDP probe behind the evidence above.

## Decisions inside the frozen contract

1. **The probe had to run on a LAN IP, not `127.0.0.1`.** Chromium treats `localhost`/`127.0.0.1`
   as *potentially trustworthy*, so `navigator.clipboard` exists there and the downgrade path would
   never execute — a green run on loopback would have proven nothing about the public IP. The probe
   therefore asserts the insecure-context facts (`isSecureContext === false`,
   `navigator.clipboard === undefined`) before it tests the copy at all.
2. **Copy is proven by pasting, not by our own label.** The probe pastes into an empty textarea and
   compares the value with the URL the popover displayed; it also measures the clipboard *before*
   the click (empty in this run) so a stale clipboard cannot be mistaken for a successful copy. The
   pre-existing clipboard content is never printed — only whether it was empty and how long it was.
3. **Killing "untrusted clicks".** `document.execCommand('copy')` requires user activation, so every
   click that matters is dispatched with `Input.dispatchMouseEvent`; an `element.click()` from
   script would have made the copy test vacuous. The one exception is the `<select>`, which is set
   through the native value setter plus a bubbling `change` event (React's own contract).
4. **The paste route is stated, not assumed.** In this headless build a raw Ctrl+V key event inserts
   nothing; the probe then uses CDP's `Paste` editing command, which reads the same OS clipboard,
   and writes which route produced the value into the log (`route: editing command Paste`). Either
   way the bytes came from the clipboard the copy button filled.
5. **`versionId`, never `versionNumber`, goes to the API.** The picker is a number list for humans,
   but the request carries the version id, so a stale/renumbered list cannot point the live link at
   the wrong snapshot.
6. **The slug survives unpublish, so "Publish again" is the recovery path.** After `Unpublish` the
   panel keeps showing the same URL and the primary action returns to `Publish`; the browser probe
   asserts the restored link is byte-identical to the original one.
7. **Publishing is disabled while a run streams.** Until the run commits its version, the "current
   draft" is still moving; the button is disabled with an explicit reason instead of publishing a
   half-written snapshot.

## Disclosures

- **A favicon 404 is filtered, verbatim.** The single browser log entry this run produced was
  `Failed to load resource: … 404 … [http://10.184.224.47:3107/favicon.ico]`; the probe prints the
  filtered entries in full (`ignored browser noise: …`) rather than silently dropping them.
- **The system clipboard now holds the test URL.** Pasting into the real clipboard is the only way
  to prove the DoD; the probe therefore overwrites the Windows clipboard with
  `http://10.184.224.47:3107/p/SsDd-hF-G_o4BUhK`. It does not attempt to restore the previous
  content (it never reads it as text, so it cannot leak it either).
- **Throwaway database.** `atoms_s15_07_ev` on the inherited `127.0.0.1:55433` cluster remains;
  `DROP DATABASE` is not permitted in this unattended session. The cluster is left running as found.
- **The dev server is stopped** after the runs; the probe deletes its own Chromium profile and, on
  any exception, still closes the browser and removes the profile via an `exit` hook.
- **Two probe hooks were added to `WorkspaceApp.tsx`** (`brand-home`, `view-workbench`). They are
  stable selectors, not behaviour: the Home-hides-the-control assertion needs to click the two real
  navigation buttons, and matching them by `textContent` breaks on the logo's `A` glyph.
- **The audit log is trimmed** for the same reason as S15-05/S15-06: `scripts/m5-audit.mjs` §1
  re-scans its own previously committed evidence logs, so its literal-hit section grows every
  milestone. `s15-07-audit.log` keeps the header, repository state, adjudication and verdict
  verbatim and states in-line where the historical hit lines were removed; the untrimmed file stays
  outside the repository.

## Reproduce

```sh
# throwaway database + an http server reachable on the machine's LAN address
C:/Users/PC/.pg0/installation/18.7.0/bin/psql.exe -p 55433 -U postgres -h 127.0.0.1 \
  -d postgres -c "CREATE DATABASE atoms_s15_07_ev"
DATABASE_URL=postgresql://postgres@127.0.0.1:55433/atoms_s15_07_ev AUTO_MIGRATE=1 MOCK_LLM=1 \
  npx next dev -H 0.0.0.0 -p 3107

# the probe (an insecure origin is mandatory, see decision 1)
BASE=http://10.184.224.47:3107 node scripts/s15-07-browser.mjs --out docs/evidence/s15-07-browser.log

# the gates
npm run typecheck && npm test
node scripts/m5-audit.mjs --out docs/evidence/s15-07-audit.log
```
