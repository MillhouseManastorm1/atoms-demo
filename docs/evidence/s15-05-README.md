# S15-05 — Publish / Update / Unpublish server API (`FOR UPDATE` lock, slug reuse, soft unpublish)

Card: 【S15-05·Atoms Demo】Publish/Update/Unpublish 服务端 API（FOR UPDATE 行锁 + slug 复用 + 软下线）
Branch: `feat/phase2-publish-memory`, one commit carrying `S15-05` in the message.
Everything below was produced against a **real PostgreSQL 18.7** (throwaway `initdb`
cluster on `127.0.0.1:55433`, database `atoms_s15_05`, trust auth) through a
**running `next dev` server** that called the real route handlers. The production
database was not touched, `http://119.28.7.15` was not contacted, and nothing was
pushed.

## DoD → evidence

| DoD item | Result | Evidence |
|---|---|---|
| Cross-workspace project returns 404 (GET / POST publish / DELETE publish) | PASS — `GET → 404`, `POST /publish → 404 NOT_FOUND`, `DELETE /publish → 404 NOT_FOUND`, and the rejected calls changed nothing (workspace A's row still active with the same slug) | `s15-05-dod.log` §8 |
| Illegal / foreign `versionId` returns 400 or 404 | PASS — `{"versionId":""}` → `400` (zod "at least 1 character"), `{"versionId":123}` → `400` ("Expected string, received number"), body `not-json` → `400`, unknown id `p_does_not_exist__v9` → `404`, another project's real version id → `404` with the live pointer unchanged | `s15-05-dod.log` §3, §4, §9 |
| After a soft unpublish, republishing reuses the **same** slug | PASS — unpublish keeps the row (`is_active=false`, `unpublished_at` stamped, slug unchanged); the next publish returns the identical slug (`50aKKjX_2MbXBaGN` in that run), `is_active=true`, `unpublishedAt=null`, `publishedAt` still the first value | `s15-05-dod.log` §10, §11 |
| `slug = randomBytes(12).toString('base64url')`, ≤ 3 collision retries | PASS — 500 draws all match `/^[A-Za-z0-9_-]{16}$/` and 1000 draws are all distinct (unit); the ≤3 policy and its "never retry a non-collision" rule are pinned by unit tests; the savepoint mechanism the retry depends on is demonstrated on live PG | `s15-05-vitest.log`, `s15-05-savepoint.log` |
| `POST /publish` switches `live_version_id` atomically inside a `FOR UPDATE` transaction | PASS — 6 concurrent publishes of one project all returned 200, exactly **one** row survived, the slug never changed, and the final pointer is one of the published versions | `s15-05-dod.log` §13 |
| `DELETE /publish` is a soft unpublish that keeps the slug | PASS — row count stays 1, `is_active=false`, `unpublished_at IS NOT NULL`, slug untouched | `s15-05-dod.log` §10 |
| `GET /projects/:id` exposes `publication` | PASS — the object carries exactly the 7 contract keys, `liveVersionNumber` included | `s15-05-dod.log` §5, §6 |
| `npm run typecheck` 0 errors | PASS — exit 0 | `s15-05-typecheck.log` |
| `npm test` all green, skipped count recorded honestly | **157 passed / 4 skipped (161)**, 19 files passed / 1 skipped | `s15-05-vitest.log` |
| `node scripts/m5-audit.mjs` 0 secrets / 0 PII | PASS — "RESULT: ALL PASS" | `s15-05-audit.log` |

Extra regression evidence: the whole suite re-run **with** `TEST_DATABASE_URL` →
**161 passed, 0 skipped** (`s15-05-vitest-db.log`), i.e. the 4 previously skipped
DB-integration tests (version chain / restore / remix) still pass after
`getProjectDetail()` started joining `publications`.

## What landed

- **`src/lib/db/publications.ts`** (new) — the whole publish side:
  `generateSlug()`, `isSlugCollision()`, `allocateSlug()` (the ≤3 policy),
  `toPublicationSummary()`, `getPublication()`, `publishProject()`,
  `unpublishProject()`.
- **`src/app/api/projects/[id]/publish/route.ts`** (new) — `POST` (publish /
  update live version) and `DELETE` (soft unpublish), `dynamic = 'force-dynamic'`,
  `Cache-Control: no-store`, zod-validated optional `{ versionId?: string }`.
- **`src/lib/types.ts`** — `PublicationSummary`, `PublishResponse`, and
  `ProjectDetail.publication`.
- **`src/app/api/projects/[id]/route.ts`** — doc-level contract note only; the
  field itself now arrives through `getProjectDetail()`.
- **`src/lib/db/projects.ts`** — `getProjectDetail()` adds `publication`
  (one extra query). *Disclosure: this file is not in the WBS landing list.* It
  is the only place `ProjectDetail` is constructed, so leaving it out would have
  forced `publication` to be an optional field that is silently absent on PATCH /
  create responses — a lie in the type that S15-07's popover would then have to
  work around. Two lines changed, no existing behaviour altered.
- **`src/lib/db/__tests__/publications.test.ts`** (new) — 13 DB-free tests.

## Decisions inside the frozen contract

1. **`publication` is `PublicationSummary | null`**, exactly the 7 keys from the
   plan (`slug, liveVersionId, liveVersionNumber, isActive, publishedAt,
   updatedAt, unpublishedAt`). No extra keys were invented. A soft-unpublished
   publication is still returned (with `isActive: false`) — otherwise the
   workspace could not offer "publish again" for the same URL.
2. **`publishedAt` is the first-publication timestamp** and is not touched by
   later updates; `updatedAt` is "last touched". The contract only lists
   `updated_at = NOW()` for the update path, which is what this follows.
3. **Target version defaults to `current_version_id`**, and updating to any
   version of the same project is allowed — that is what makes the dropdown
   (`Live App Version`) in S15-07 possible.
4. **Ownership**: every statement carries the workspace predicate on the project
   row, so a foreign project id is a plain 404. The target-version query is
   scoped by `project_id` as well, so another project's version id is "not found
   in this project" (404) rather than a leak.
5. **Slug retry uses a SAVEPOINT.** A rejected `INSERT` aborts the surrounding
   transaction in PostgreSQL, and the project row is already locked at that
   point, so the retry has to roll back to a savepoint rather than restart the
   transaction. `s15-05-savepoint.log` shows both halves on PG 18.7 (without a
   savepoint the transaction is dead; with one the second draw commits).
6. **A body that is present but not JSON is a 400.** An *empty* body means
   "publish the current version", so `req.json()`'s "unexpected end of input"
   and "not JSON" would otherwise collapse into the same case. The route reads
   the text, treats an empty body as `{}` and rejects unparsable text.
7. **Unpublishing a never-published project is a 404** ("nothing to unpublish"),
   while repeating unpublish on a soft-deleted row is harmless and re-stamps
   `unpublished_at`.
8. **The composite foreign key is the second line of defence.** Even with the
   application bypassed, `UPDATE publications SET live_version_id = <other
   project's version>` is rejected natively with `23503
   publications_project_live_version_fkey` (`s15-05-dod.log` §12).

## Slugs / secrets in the evidence

The evidence logs contain throwaway localhost workspace ids, project ids and
public slugs (random 16-char strings), plus request ids. **The session cookie is
never printed** — the probe reports only its length (43 chars) and that it is
HttpOnly.

## The audit log (disclosure)

`s15-05-audit.log` is the output of `node scripts/m5-audit.mjs --out … --patterns
../_m5audit/patterns.txt`, but with **one elision**: the per-line listing of
sections 1–2 (the 28 888 matched lines behind the literal-pattern count) is
replaced by a header notice carrying the counts and the file-level breakdown.
Sections 0, 3, 3b, 4, 5, 6, 7 and the verdict are verbatim, and the verdict is
unchanged: `value-shaped secrets: 0`, `personal-data identifiers: 0`,
`literal-pattern hits fully adjudicated: 82788/82788`, `RESULT: ALL PASS`.
The run was made **after** every file of this card was staged, so the new code,
tests and logs are inside the scanned tree (`# tracked files: 284`).

Reason: **28 807 of the 28 884 literal hits are the repository's own audit and
evidence logs** — the audit echoes every hit of every earlier audit, so its output
grows super-linearly per card (m5: 1503 lines → S15-02: 2407 → S15-03: 5003 →
S15-04: 9821 → this run: 29086). None of the new source or test files of this card
produced a hit. Committing the 9.1 MB listing would push the S15-06/S15-07 audits
another order of magnitude up in a branch that is meant to be merged. The complete
unelided file is kept outside the repo at
`E:/Hermes/profiles/backend-forge/cache/scratch/s15-05/s15-05-audit-full.log`
(29086 lines, 9 518 570 bytes, produced by the same command plus `--out` pointing
there). Flagged to Atlas in the completion metadata so S15-06/S15-07 can decide on
a policy (e.g. excluding `docs/evidence/*` from the literal scan) instead of
inheriting the growth.

## Reproduction

```
# throwaway cluster (PostgreSQL 18.7 binaries at C:/Users/PC/.pg0/installation/18.7.0/bin)
initdb -D <scratch>/pg -U postgres -E UTF8 --locale=C -A trust
pg_ctl -D <scratch>/pg -o "-p 55433 -c listen_addresses=127.0.0.1" -l server.log start
createdb -p 55433 -U postgres atoms_s15_05
DATABASE_URL=postgresql://postgres@127.0.0.1:55433/atoms_s15_05 npm run db:migrate

# the API under test
DATABASE_URL=postgresql://postgres@127.0.0.1:55433/atoms_s15_05 MOCK_LLM=1 npx next dev -p 3105

# DoD probe (script kept outside the repo, same convention as m1–m6 / s15-04)
node <scratch>/s15-05/probe.mjs        # -> s15-05-dod.log
psql -p 55433 -U postgres -d atoms_s15_05 -f <scratch>/s15-05/savepoint.sql   # -> s15-05-savepoint.log
```

## Note handed over from S15-04

`deleteProject()` currently succeeds on a project that has a publication only
because PostgreSQL fires the `publications` cascade trigger before the
`versions` one (S15-04 probe §7). `publications_project_id_fkey` is
`ON DELETE CASCADE` and was not changed by this card. Recommendation for S15-07
(project deletion UX) stands: delete the publication row explicitly before the
project, so correctness does not rest on trigger naming.
