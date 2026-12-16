# S15-03 — memory file: pinned context injection + Crewboard seed

Branch `feat/phase2-publish-memory`, base commit `b502605` (S15-02). Local only:
nothing pushed, `master` untouched, no production DB and no `119.28.7.15` access.

## What changed

| File | Change |
| --- | --- |
| `src/lib/runtime/context.ts` | `buildContext` pulls the root `ARCHITECTURE.md` out of the budget loop and re-emits it **complete and first** in the file section, in `full` and in `compressed` mode; new `stats.memoryPinned`. |
| `src/lib/runtime/prompts.ts` | `MEMORY_MAX_LINES` (40), `MEMORY_SECTIONS` (four fixed headings) and `MEMORY_PROTOCOL`, appended to `alexSystemPrompt` for both modes: update only on architecture / constraint / decision change, never overwrite human edits, 40 lines, four sections. |
| `src/lib/seed/fixtures.ts` | Real `ARCHITECTURE.md` for the Crewboard showcase (`CREWBOARD_MEMORY`), attached to the seed's newest snapshot via `withMemoryFile` — the generated `crewboard.ts` is **not** hand-edited. |
| `src/lib/runtime/__tests__/context-memory.test.ts` | new, 4 tests — the pin itself. |
| `src/lib/runtime/__tests__/prompt-memory.test.ts` | new, 5 tests — the maintenance protocol. |
| `src/lib/seed/__tests__/seed-memory.test.ts` | new, 6 tests — the shipped memory file. |

## DoD

| DoD item | How it is proven | Evidence |
| --- | --- | --- |
| Project VFS > 40KB: `ARCHITECTURE.md` still complete and pinned, not degraded to a summary | `context-memory > keeps the memory file complete and pinned when the project VFS is over 40KB`: an ~8KB memory file plus index.html + a 45KB `app.js` (total > `VFS_FULL_TEXT_BUDGET`). Asserts `mode === 'compressed'`, `filesSection.startsWith('--- ARCHITECTURE.md ---\n' + <whole body>)`, `summarisedPaths` does **not** contain the file, no `ARCHITECTURE.md (N lines, M bytes)` summary line, memory block index < `index.html` index < summarised-block index, and — control — `app.js` is still summarised (the pin did not disable the budget). | `docs/evidence/s15-03-dod.log` |
| Same in `full` mode | `context-memory > puts the memory file first and verbatim when the project fits the budget` | `docs/evidence/s15-03-dod.log` |
| Seed validation passes | `seed-memory > passes the manual-save validator and the memory-file budgets` (`validateProjectFiles(latest.files).ok === true`, ≤ 8KB, ≤ 40 lines); the existing whole-seed gate `seed.test.ts > every version of every seed passes the manual-save validator` still passes | `docs/evidence/s15-03-dod.log`, `docs/evidence/s15-03-vitest.log` |
| Promoted above the meaningful neighbours | `prompt-memory > opens the user turn file section with the memory file` (`Current project files:\n\n--- ARCHITECTURE.md ---`) | `docs/evidence/s15-03-dod.log` |

## Gates

| Gate | Command | Result |
| --- | --- | --- |
| typecheck | `npm run typecheck` | exit 0, no output from `tsc --noEmit` → `docs/evidence/s15-03-typecheck.log` |
| tests | `npm test` | **140 passed / 4 skipped (144)**, 17 files passed / 1 skipped (the DB integration file) → `docs/evidence/s15-03-vitest.log` |
| DoD tests only | `npx vitest run --reporter=verbose <three files>` | 15 passed → `docs/evidence/s15-03-dod.log` |
| audit | `node scripts/m5-audit.mjs --out docs/evidence/s15-03-audit.log` | `RESULT: ALL PASS`, 0 value-shaped secrets, 0 PII identifiers, 0 forbidden paths → `docs/evidence/s15-03-audit.log` |

Baseline before this card: 125 passed / 4 skipped (129) at `b502605`; +15 new tests = 140 / 4.

### Negative control

`docs/evidence/s15-03-dod-red.log` — the new tests run against the pre-change sources
(`git stash` of one file at a time, tests unchanged):

- `context.ts` reverted → 4 failed / 0 passed, and the reasons are behavioural, not
  missing-property noise: `filesSection.startsWith(...)` is false, and
  `fullTextPaths` is `['index.html']` instead of including `ARCHITECTURE.md`.
- `fixtures.ts` reverted → 4 failed / 2 passed (the two that can only fail when the
  file is present are red; the "earlier snapshots stay clean" and "generated module
  untouched" assertions are trivially true on old fixtures and say so).

## Decisions (and why)

1. **The memory file still counts toward `stats.totalBytes` and therefore toward the
   40KB mode decision.** S15-02 already decided the memory file's bytes count toward
   `MAX_TOTAL_BYTES` (250KB) rather than sitting outside every budget, and one
   accounting rule is easier to reason about than two. Consequence, stated openly: a
   project at 33KB plus an 8KB memory file enters `compressed` mode. The pin makes
   that harmless for the memory file itself, and the file's own 8KB hard cap bounds
   the cost. If Atlas would rather reserve a separate budget, it is a one-line change
   (`totalBytes` minus memory bytes for the mode test) — flagged here rather than
   silently chosen.
2. **Root only.** Only the exact path `ARCHITECTURE.md` is pinned; `docs/ARCHITECTURE.md`
   stays an ordinary project file and is summarised like any other (test:
   `treats a nested memory file as an ordinary project file`). Same rule S15-02 set in
   `validateProjectFiles`.
3. **Four fixed sections = `## Stack`, `## Architecture`, `## Constraints`, `## Decisions`.**
   The contract names the three change triggers (architecture / constraints /
   decisions) but not the headings, so they are pinned as exported constants
   (`MEMORY_SECTIONS`), used by the prompt and by the seed, and asserted equal in
   `seed-memory > uses exactly the four fixed sections, in order`. `Stack` is the
   fourth because the showcase's own rules (three files, no frameworks) are what a
   later turn most often forgets.
4. **The seed memory file is attached in `fixtures.ts`, not in `crewboard.ts`.**
   `crewboard.ts` is baked byte-for-byte from a real run; hand-editing it would be
   clobbered by the next `scripts/m4-bake-seed.mjs` run. `withMemoryFile` attaches the
   file to the newest snapshot (the one bootstrap points `currentVersionId` at) and
   records it in that version's `summary.added`. `seed-memory > leaves the generated
   snapshot module untouched` pins that separation.
5. **`crash-lab` deliberately ships no memory file.** The pin has to be exercised with
   and without one; `context-memory > leaves a project without a memory file exactly
   as it was` is the without-case, and `memoryPinned` is `false` there rather than the
   prompt growing an empty placeholder block.
6. **The maintenance rules live in the standing system prompt, not the per-turn user
   prompt.** They are re-sent on every turn either way, but the user prompt already
   closes with the tag-contract reminder, and test
   `does not change the user turn: the tag reminder still closes the prompt` keeps that
   tail intact.

## Disclosure

- Local commit only on `feat/phase2-publish-memory`; nothing pushed (`push` is Batch C
  work), `master` not touched, no history rewritten.
- No production database, no remote host, no request to `119.28.7.15`. All verification
  is local (`tsc`, `vitest`, `m5-audit`).
- `scripts/m5-audit.mjs` was run with `--out docs/evidence/s15-03-audit.log`; the
  tracked `docs/evidence/m5-secret-audit.log` was **not** rewritten (checked with
  `git status`).
- Two `git stash push -- <one file>` / `git stash pop` cycles were used to produce the
  negative control; the worktree was restored each time and `git status` verified
  afterwards.
- The 4 skipped tests are the pre-existing DB integration file, unchanged by this card.
