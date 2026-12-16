# S15-02 — ARCHITECTURE.md quota and validation upgrade (evidence)

- base commit: `176d66b9ee4706eaaefa3d446adab96d6b2d9155` (branch `feat/phase2-publish-memory`)
- scope: `src/lib/files.ts`, `src/lib/preview/srcdoc.ts`, `src/lib/runtime/prompts.ts`
- new tests: `src/lib/__tests__/files-quota.test.ts`, `src/lib/preview/__tests__/srcdoc-memory.test.ts`
- no production database, no remote host and no `.atoms/` path was touched; all checks are local.

## What changed

`src/lib/files.ts` (the single gate used by the manual-save endpoint, the seed fixtures and
the runtime merge path):

- 8 project files stay the quota (`MAX_FILES = 8`).
- The root `ARCHITECTURE.md` gets one extra slot of its own: `MAX_TOTAL_FILES = MAX_FILES + 1 = 9`.
  Nine *project* files are rejected even though nine entries would fit in the snapshot.
- `ARCHITECTURE.md` has a hard per-file cap of `MAX_ARCHITECTURE_BYTES = 8 * 1024`; its bytes
  still count toward the 250KB snapshot budget.
- Only the root file is special: `docs/ARCHITECTURE.md` counts as an ordinary project file
  (and therefore as one of the eight).
- `.atoms/` stays out of this release — the existing `SEGMENT_RE` rule (no leading dot in a
  path segment) already rejects it; the rule now carries a comment saying so and a test pins it.

`src/lib/preview/srcdoc.ts`: `<link href="ARCHITECTURE.md">` / `<script src="ARCHITECTURE.md">`
are no longer inlined (the old code would emit a `<style>`/`<script>` holding Markdown) and no
longer produce a Console warning. Any `*.md` reference is dropped with an HTML comment and
nothing else; genuinely broken external assets still warn exactly as before.

`src/lib/runtime/prompts.ts`: the `PROJECT_LIMITS` block Alex receives now states the 8 + 1
quota, the 8KB memory cap, the root-only rule and the `.atoms/` rejection. The prompt describes
the allowance; it does not yet instruct the model to maintain the file (that is the memory
feature card's job).

## DoD matrix

| DoD assertion (card) | Test | Result |
| --- | --- | --- |
| 8 business files + memory passes | `files-quota > accepts eight project files plus the memory file (9 entries)` | PASS |
| 9 business files rejected | `files-quota > rejects nine project files even though nine entries would fit` | PASS |
| memory file > 8KB rejected | `files-quota > rejects a memory file over 8192 bytes while a project file of that size is fine` (+ boundary `accepts a memory file of exactly 8192 bytes`) | PASS |
| `srcDoc` reports no `.md` warning | `srcdoc-memory > ignores an ARCHITECTURE.md reference without a warning and without inlining it` (+ `stays silent when the memory file is present but never referenced`, + `still warns about a genuinely broken external asset`) | PASS |

Additional pins in the same files: 8-file acceptance, root-only slot (`docs/ARCHITECTURE.md`),
10-entry rejection, `./ARCHITECTURE.md` normalisation onto the same slot, `.atoms/` rejection,
merge-path parity (`mergeAndValidate` accepts memory on a full project, rejects a 9th project file).

## Gate results (raw logs in this directory)

| Gate | Command | Result |
| --- | --- | --- |
| typecheck | `npm run typecheck` | exit 0, no diagnostics — `s15-02-typecheck.log` |
| tests | `npm test` | `Tests 125 passed, 4 skipped (129)`; `Test Files 14 passed, 1 skipped (15)` — `s15-02-vitest.log` |
| DoD-only run | `npx vitest run --reporter=verbose src/lib/__tests__/files-quota.test.ts src/lib/preview/__tests__/srcdoc-memory.test.ts` | `Tests 14 passed (14)` — `s15-02-dod.log` |
| audit | `node scripts/m5-audit.mjs --out docs/evidence/s15-02-audit.log` | `RESULT: ALL PASS` (0 value-shaped secrets, 0 PII identifiers, 0 forbidden paths) — `s15-02-audit.log` |
| negative control | new tests against HEAD-era sources | 7 failed / 7 passed; reverting only `srcdoc.ts` shows `ARCHITECTURE.md` being inlined — `s15-02-dod-red.log` |

Baseline before the change was `Tests 111 passed | 4 skipped (115)`; the 14 new tests are the delta
(111 + 14 = 125), and the 4 skipped integration tests are the pre-existing DB suite that requires a
live Postgres.

## Notes for review

- The extra slot is spent only on the exact root path `ARCHITECTURE.md` (after `./` normalisation);
  a nested memory file is an ordinary project file by design, so the snapshot can never hold two
  memory files without breaking the 8-file quota.
- The 8KB cap is enforced as `> 8192` rejected / `== 8192` accepted, matching the byte-based
  accounting used for every other file (`Buffer.byteLength(..., 'utf8')`).
- The memory file's bytes are included in `MAX_TOTAL_BYTES`, so a project cannot use the extra slot
  to smuggle past the snapshot budget.
