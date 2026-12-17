# T1-08b — documentation sync, final m5-audit, push origin/master, tag v1.6-tier1-baas

- Task: `t_46a543cc` (T1-08b·Atoms Demo 档位1), parent T1-08a `t_2d876839` (approved, live `tables: 6`)
- Date: 2026-12-17, ~01:50–02:20 UTC
- Files touched: `README.md` (repo) and `Atoms_Demo_交付说明_v1.md` (kept outside the repo, at
  `temp/01_正式交付与当前执行/`), plus this evidence file. No `src/`, `scripts/` or compose change.

## 1. Documentation sync (both docs)

| Change | README.md | 交付说明_v1.md |
|---|---|---|
| Table count → 6, with `project_records` named | Stack "Data" row: `5 tables (…/publications)` → `6 tables (…/publications/project_records)`, "JSONB file snapshots and record payloads" | "数据库 schema 为 5 张表 (…/publications)" → "6 张表 (…/publications/project_records)" |
| `/api/health` figure | sample payload `"tables":5` → `"tables":6` | "生产 `/api/health` 直接回报 `tables: 5`" → `tables: 6` + live receipt pointer (`tier1-public-08a-README.md` §0/§6) |
| Tier 1 Project BaaS coverage | new decision bullet "Hosted app data is a sixth table, not `localStorage`" (`project_records` schema, `window.atomsDb` SDK surface, dual-scope Data API, Workbench `Data` pane, 60 writes/h public limit); 3 new rows in the Module map (`src/lib/db/records.ts`, `src/lib/preview/db-bridge.ts`, `src/components/workspace/DataPane.tsx`) | new §3.1 row "Tier 1 · Project BaaS 托管数据层" with the Tier1 evidence chain and the T1-08a public-host acceptance chain |
| Test baseline → current measured figures | `235 passed / 4 skipped … 239 passed` → `303 passed / 15 skipped … with a throwaway TEST_DATABASE_URL all 318 pass` (receipt `tier1-06-vitest-db.log`) | same, plus the split (`versions` 4 + `records` 11) and this card's fresh-run receipt |
| "Not built" boundary vs Tier 1 | Boundaries: "backend/BaaS hosting" → "backend *code* execution inside the sandbox (Tier 1 ships hosted *data* …)" | §3.2 row: "后端代码/BaaS 托管" → "沙箱内后端代码执行" + note that Tier 1 delivered hosted *data* |
| Audit-log hygiene | `node scripts/m5-audit.mjs` documented output path (the tracked log) → `--out <a path outside the repo>` with the reason why committing the log balloons the next run | same note in the audit-baseline paragraph |

Facts pinned against the code while writing (not from memory): `project_records` columns are
`(project_id, scope, collection, data_json jsonb)` (`src/lib/db/schema.ts:163-175`); collection name
`/^[a-z0-9_-]{1,40}$/`, 16 KB per record, 500 records / 10 collections per scope
(`src/lib/db/records.ts:42-52`); `DATA_WRITE_RATE_LIMIT_PER_HOUR = 60`
(`src/lib/runtime/guard.ts:423`); `window.atomsDb` = `list` / `create` / `update` / `remove`, 10 s SDK
timeout, 9 s relay abort (`src/lib/runtime/prompts.ts:47-50`, `src/lib/preview/db-bridge.ts`).

One draft claim was written and then **retracted after verification**: "a bulk export ships in the
source ZIP" — `src/lib/export/` contains no record export, so the sentence was removed before commit.

## 2. Small typos found and fixed (self-check: 4 of 4)

The card said 4 small typos had been flagged in a previous review with no list left. A full read of
both files plus a mechanical scan (unbalanced backticks/parens, doubled words, every referenced
path resolved against `docs/evidence/`, `scripts/`, `src/**` — 0 missing) produced these 4:

1. **README.md** — "How it works" section: `Five decisions carry most of the weight:` was followed
   by **six** bullets (the S15 publishing bullet was appended without updating the count).
   `Five decisions carry most of the weight:` → `Six decisions carry most of the weight:`
2. **README.md** — "Tests and evidence": the documented command
   `node scripts/m5-audit.mjs  # … → docs/evidence/m5-secret-audit.log` invited overwriting the
   tracked audit log with the current (much larger) output. → `--out <a path outside the repo>`
   plus the explicit warning that committing the log makes the next history scan balloon.
3. **交付说明_v1.md** §3.1 — the parser/retry/merge row cited
   `` `m5-guard-units.log` 同批 81 个单测 ``, but that log contains the 13 **guard** unit tests
   (`Tests 13 passed (13)`); the 81-test batch is `m4-vitest.log`, which contains
   `parser.test.ts (12)` + `retry-prompt.test.ts (6)` + `files-merge.test.ts (11)`.
   → `` `m4-vitest.log` 同批 81 个单测（`parser` / `retry-prompt` / `files-merge`）``
4. **交付说明_v1.md** §3.1 — "全历史安全审计 682 条模式命中全部逐条归类" contradicted its own
   cited log: the committed `m5-secret-audit.log` records `hits: 1322` (working tree) and
   `literal-pattern hits fully adjudicated: 7116/7116`, and contains no 682 anywhere.
   → `全历史累计 7116 条模式命中逐条归类（其中工作区 1322 条）`.

## 3. Fresh verification runs (this card, not inherited)

- `npm run typecheck` → exits 0, no output (tsc --noEmit clean).
- `npm test` → **Test Files 30 passed | 2 skipped (32); Tests 303 passed | 15 skipped (318)**.
  The 2 skipped files are `versions.integration.test.ts` (4) and `records.integration.test.ts` (11).
- DB-integration figure basis: `git diff --stat c551813..HEAD -- src/ scripts/ package.json` is
  empty (nothing changed in code or deps since T1-06), so the existing DB receipt
  `tier1-06-vitest-db.log` ("32 files / 318 passed, 0 skipped, 0 failed", run against a throwaway
  PostgreSQL) still describes the current tree. A re-run against a fresh throwaway DB was attempted
  (`initdb` + `pg_ctl start` from `C:/Users/PC/.pg0/installation/18.7.0`) and abandoned: `pg_ctl`
  hangs under the MSYS shell here and the pre-existing local PG on 5432 needs credentials this
  card does not have. The 318 figure is therefore cited from the T1-06 receipt with the
  unchanged-code proof, not from a new run — stated as-is.
- Live health re-probe (this card, independent of the T1-08a handoff):
  `GET http://119.28.7.15/api/health` at 2026-12-17T01:50:27Z →
  `"db":{"ok":true,"tables":6}` , `uptimeSeconds 3426` = 1397 (T1-08a probe) + 2029 elapsed —
  same process, no restart. Both docs quote `tables: 6` against this.

## 4. Final m5-audit (red line respected)

- Command: `node scripts/m5-audit.mjs --out E:/Hermes/profiles/backend-forge/cache/scratch/m5-audit-t808b.log`
  (path is **outside the repository**).
- Result: **ALL PASS** — `value-shaped secrets: 0 hit(s)` · `personal-data identifiers …: 0 hit(s)`
  · `literal-pattern hits fully adjudicated: 759524/759524` · `no forbidden path in the complete
  path history (0 found)` · `RESULT: ALL PASS` (finished 2026-12-17T02:05:51Z).
- Red line: the tracked `docs/evidence/m5-secret-audit.log` was **not** rewritten — its worktree
  size (327,597 B) is byte-identical to `HEAD:docs/evidence/m5-secret-audit.log`, `git status` shows
  no modification, and the new log stays in the profile scratch dir. The growth from 7,116 to
  759,524 adjudications between runs is exactly why the log must never be committed: each committed
  log is scanned by the next run.

## 5. Commit / push / tag

- **Commit**: the single `t1-08b:` commit now at the tip of local `master` (hash in the card
  handoff; this file deliberately does not quote its own commit hash) — 6 files changed, 309
  insertions(+), 11 deletions(-): `README.md`, `docs/evidence/tier1-08b-README.md`,
  `docs/evidence/tier1-public-01…03.png`, `docs/evidence/tier1-public-08a-README.md`.
  Working tree clean after the commit.
- **Tag**: `v1.6-tier1-baas` created locally on that commit (annotated object; message: "Tier 1
  Project BaaS online: project_records / window.atomsDb / Workbench Data pane / dual-scope Data
  API, accepted on the public host (tables: 6). Docs synced, m5-audit ALL PASS.").
  `v1.0-submission` (cd5b6227…) and `v1.5-submission` (79f6b916…) verified unchanged, still
  matching `git ls-remote --tags origin`.
- **Push — BLOCKED by approvals, handed to the operator**: `git push origin master` was rejected by
  the local approval policy ("Command writes to a remote repository (git push to main/master …)");
  per the card this is reported instead of bypassed — `approvals.*` untouched, no credential helper
  rewritten, `~/.git-credentials` never printed, `.git/config` untouched (the push used the global
  `store` helper only).
- **Waiting on**: `git push origin master` + `git push origin v1.6-tier1-baas` (both refs are ready
  locally; after the push, `git ls-remote` must show origin/master at the `t1-08b:` commit, tag
  `v1.6-tier1-baas` → same commit, and the two old tags still at cd5b6227…/79f6b916…).

