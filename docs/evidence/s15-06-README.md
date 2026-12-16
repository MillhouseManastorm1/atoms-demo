# S15-06 — standalone public page `/p/[slug]` and public-storage isolation

Card: 【S15-06·Atoms Demo】公开页 `/p/[slug]`：force-dynamic + 严格 CSP + 公开存储隔离
Branch: `feat/phase2-publish-memory` (one commit carrying `S15-06` in its message).
Base commit of this card: `0669061` (S15-05). `master` is untouched at `26bb507`, nothing was pushed
(Batch C owns the merge), no production database was read or written, and `http://119.28.7.15`
was never contacted.

Everything below was produced on this machine against
**PostgreSQL 18.7 on `127.0.0.1:55433`** (throwaway `initdb` cluster inherited from S15-04/S15-05;
this card's evidence database is `atoms_s15_06_ev`, freshly created and migrated by
`AUTO_MIGRATE=1`) through a **running `next dev` on `127.0.0.1:3106`**, plus a **real
Chromium 158** driven over CDP for the two behaviours HTTP cannot show.

## DoD → evidence

| DoD item (card) | Result | Evidence |
|---|---|---|
| Public page keeps its state across a refresh | **PASS** — a talk card clicked inside the sandbox goes `Rehearsed → Idea`, the parent persists it under `atoms_public_storage:<slug>`, and after `Page.reload` the frame boots with `Idea` again (i.e. the stored value, not the shipped seed) | `s15-06-browser.log` §4 (38 PASS / 0 FAIL total) |
| Two different slugs never bleed into each other | **PASS** — one Chromium profile holds two buckets; B boots from its own seed, clicking in B leaves A's bucket **byte-identical**, and A still shows A's state after the round trip | `s15-06-browser.log` §5 |
| Editing a draft does not touch the live version | **PASS** — after a draft save (`current_version_id → v4`) `/p/slugA` still renders `v3`, the draft marker never appears in the HTML, and at the SQL level `live_version_id` stayed on v3 while the draft pointer moved | `s15-06-dod.log` §5, `s15-06-db-truth.log` (draft v4 vs live v3, `live_payload_has_draft_marker=false`) |
| After switching Live, the next refresh shows the new version | **PASS** — `POST /publish {versionId: v4}` keeps the slug, the badge flips to `v4` and the new payload is served on the very next request, with `Cache-Control: no-store, must-revalidate` on the response | `s15-06-dod.log` §6 |
| `export const dynamic = 'force-dynamic'` + `Cache-Control: no-store` | **PASS** — the freeze is declared in the page and re-asserted by a unit test; the live header is `cache-control: no-store, must-revalidate` on 200 **and** 404 responses | `s15-06-dod.log` §3, §8, §9; `s15-06-vitest.log`; `src/lib/public/__tests__/public-source-freeze.test.ts` |
| Only `is_active = true` renders, otherwise 404 | **PASS** — `is_active` is in the WHERE clause; unpublish → 404 (no payload), unknown/malformed slugs → 404 (5 shapes), re-publish restores the same URL | `s15-06-dod.log` §8, §9, §10 |
| Full-screen strict-CSP sandbox `iframe srcDoc`, no same-origin | **PASS** — `sandbox="allow-scripts allow-forms allow-modals"`, `window.origin === "null"` inside the frame, srcDoc carries `default-src 'none'` + `connect-src 'none'`, and a `fetch()` from inside the app is actually blocked by CSP | `s15-06-browser.log` §3, §4 |
| Public storage fixed to `atoms_public_storage:<slug>`, never the preview bucket | **PASS** — only key ever created is `atoms_public_storage:<slug>`; the profile holds no preview bucket; no shipped public file spells the preview prefix; 24 unit tests pin the namespace | `s15-06-storage-isolation.log`, `s15-06-browser.log` §4, `s15-06-vitest.log` |
| No workspace API mounted | **PASS** — zero `/api/*` requests while loading the page (8 requests, all `_next/static/*`, the document and `/favicon.ico`), no `Set-Cookie`, and the frame cannot reach the API even if it tried | `s15-06-browser.log` §3, §4; `s15-06-dod.log` §3 |
| 40px top bar (title + `vN` + `Built with Atoms Demo`) | **PASS** — `h-10` header, server-rendered, badge follows the live version | `s15-06-browser.log` §3, `s15-06-dod.log` §3, §6 |
| `npm run typecheck` 0 errors | **PASS** — exit 0 | `s15-06-typecheck.log` |
| `npm test` all green, skipped count recorded honestly | **PASS** — **181 passed / 4 skipped (185)**, 21 files passed / 1 skipped (22); the 4 skips are the DB-integration tests that need `TEST_DATABASE_URL`, unchanged from S15-05 | `s15-06-vitest.log` |
| `node scripts/m5-audit.mjs` 0 secrets / 0 PII | **PASS** — `value-shaped total: 0`, `personal-data total: 0`, literal hits 140576/140576 adjudicated, `RESULT: ALL PASS`, re-run against the committed tree (`head d487f07`, clean worktree, 34 commits) | `s15-06-audit.log` |

Check totals: **64** HTTP checks, **38** browser checks, **8** SQL checks, **0** failures.

## What landed

- **`src/app/p/[slug]/page.tsx`** (new) — the public route. `dynamic = 'force-dynamic'`,
  `revalidate = 0`, one server read, `notFound()` on a miss, `generateMetadata` sharing
  that read through `react`'s `cache()`.
- **`src/components/public/PublicAppView.tsx`** (new) — 40px strip + full-screen sandboxed
  `srcDoc` frame; builds the document on mount (fresh bridge token per mount), forwards only
  `storage` bridge messages, and drops console/error/selection traffic (those belong to the
  authoring workspace, which this page deliberately does not have).
- **`src/lib/public/storage.ts`** (new) — the public namespace: `publicStorageKey()`,
  `readPublicStorageSeed()`, `writePublicStorageSeed()`, `applyStorageMessage()`.
- **`src/lib/db/publications.ts`** (modified) — adds `getPublicPageSnapshot(slug)`, the only
  query the public route runs, plus its `PublicPageSnapshot` type.
- **`src/lib/public/__tests__/storage.test.ts`** (new) — 14 DB-free units.
- **`src/lib/public/__tests__/public-source-freeze.test.ts`** (new) — 10 units that pin the
  freezes in the shipped source.
- **`scripts/s15-06-dod.mjs`**, **`scripts/s15-06-browser.mjs`**,
  **`scripts/s15-06-db-truth.mjs`**, **`scripts/s15-06-storage-isolation.sh`** (new) — the four
  probes behind the evidence above, each re-runnable as written in its header.

## Decisions inside the frozen contract

1. **`Cache-Control`.** An App Router page cannot write its own response headers, so
   `force-dynamic` supplies them. Next 15.5 emits exactly
   `cache-control: no-store, must-revalidate` for a dynamic page — `no-store` is present as a
   directive on every 200 and 404, which is the contract. I deliberately did **not** add a
   `next.config.ts` `headers()` rule for `/p/:slug*`: it would have produced a second
   `Cache-Control` value or silently lost `must-revalidate`, and "the framework already does
   the right thing" is easier to audit than a config override that fights it. The verbatim
   header is quoted in `s15-06-dod.log` so a reviewer can check the claim without trusting me.
2. **The `srcDoc` is built on the client.** The bridge token is random per mount; rendering the
   frame on the server would hand React a token the hydration pass then changes. Consequence,
   stated plainly: the server HTML contains the top bar and a `public-mounting` placeholder, so
   **sandbox and CSP are proven in the browser probe, not in the HTML**. The HTTP probe asserts
   the placeholder instead of pretending otherwise.
3. **Storage isolation is structural, not a runtime check.** `publicStorageKey()` is the only
   place a key is assembled, it takes a *slug* (never a key), and the slug must match
   `^[A-Za-z0-9_-]{16}$` — so the result cannot name another namespace, because a slug cannot
   contain `:` or `/`. No shipped public file contains the author preview prefix at all, which
   is why `grep` is a valid proof here rather than a smell.
4. **The public page reuses the workspace preview's sandbox builder** (`buildSrcDoc`,
   `PREVIEW_CSP`, `PREVIEW_SANDBOX`) instead of growing a second implementation. The public
   difference is only the seed source and the seed's namespace.
5. **`getPublicPageSnapshot` never reads `projects.current_version_id`.** The live files come
   from the JOINed `versions` row that `live_version_id` points at, so DoD#3 holds at the
   query level and not only by UI convention. `s15-06-db-truth.log` prints both pointers side
   by side.
6. **Publication title is mirrored, not joined.** `publications.title` (written at publish
   time by S15-05) is what the top bar shows, so the public route never touches a
   workspace-scoped row.

## Test methodology

- **Layer 1 — units (24 new, 181 total).** Slug validation, key shape, "no key this module
  touches is outside the public namespace", per-slug isolation, corrupted/throwing storage,
  `applyStorageMessage` purity, plus source-level freezes (force-dynamic, `PREVIEW_SANDBOX`,
  no preview prefix, no `/api/`, no workspace auth import).
- **Layer 2 — HTTP (`s15-06-dod.mjs`, 64 checks).** Real route handlers through a cookie jar:
  bootstrap → publish → draft save → re-point Live → second slug → unpublish → re-publish,
  reading `/p/[slug]` as an anonymous client that never sends a cookie. Asserts status,
  `Cache-Control`, `Set-Cookie` absence, top bar, badge number, draft-marker absence/presence,
  and the 404 shapes.
- **Layer 3 — browser (`s15-06-browser.mjs`, 38 checks).** Headless Chromium 158 on a
  throwaway profile over CDP. A sandboxed `srcdoc` frame without a same-origin allowance is an
  **out-of-process frame**, so the script auto-attaches (`Target.setAutoAttach({flatten:true})`)
  and evaluates inside the frame session; `window.origin === "null"` is read from the app
  itself. It clicks real app UI, reloads, and compares storage across two slugs.
- **Layer 4 — SQL (`s15-06-db-truth.mjs`, 8 checks).** Prints `draft_pointer/live_pointer`,
  then runs the public read and shows `draft_payload_has_marker=true` next to
  `live_payload_has_draft_marker=false`.

## Disclosures

- **The audit log is trimmed.** `scripts/m5-audit.mjs` section 1 re-scans its own previously
  committed evidence logs, so its literal-hit count grows every milestone (m5 1503 → S15-02
  2407 → … → S15-05 28884 → S15-06 28894 in the worktree, 140576 adjudicated lines across
  sections 1–2, 9.6 MB). The audit was re-run **after** this card's commit so the committed log
  describes the committed tree (`head d487f07`, clean worktree). The committed
  `s15-06-audit.log` keeps the header, repository state, the per-commit table, the
  adjudication, sections 3–7 and the verdict verbatim (202 lines), and states in-line where the
  28,870 historical hit lines were removed. The untrimmed file stays outside the repository at
  `E:/Hermes/profiles/backend-forge/cache/scratch/s15-06/s15-06-audit-full-post.log`. **Same flag
  as S15-05: excluding `docs/evidence/**` from section 1 would remove the amplification for
  good.**
- **`src/lib/db/publications.ts` is a S15-05 file.** Adding `getPublicPageSnapshot()` there
  rather than in the page keeps the DB access in the DB layer; S15-05's own header already
  anticipated this consumer ("both `/p/[slug]` (S15-06) and the `Live · vN` badge…"). No
  existing function changed.
- **Four probe scripts were added** (`scripts/s15-06-*`). They are not in the WBS landing list,
  but the card demands evidence for behaviours only a browser/SQL can show, and an evidence log
  whose generator is not committed is not reproducible.
- **Two throwaway databases were created on the inherited 55433 cluster**: `atoms_s15_06`
  (used for a first smoke run, abandoned once dirty) and `atoms_s15_06_ev` (the evidence
  database). `DROP DATABASE` is not permitted in this unattended session, so both remain; they
  live only in the throwaway cluster, never in production. The cluster itself is left running,
  as it was found.
- **The dev server on `127.0.0.1:3106` is stopped** after the runs, and the probe Chromium
  profiles are deleted by the probe itself.
- **One commit, on the phase branch only.** No force-push, no history rewrite, no change to
  `master`, no merge.

## Reproduce

```sh
# throwaway database + server (a migrated empty schema is enough)
C:/Users/PC/.pg0/installation/18.7.0/bin/psql.exe -p 55433 -U postgres -h 127.0.0.1 \
  -d postgres -c "CREATE DATABASE atoms_s15_06_ev"
DATABASE_URL=postgresql://postgres@127.0.0.1:55433/atoms_s15_06_ev AUTO_MIGRATE=1 MOCK_LLM=1 \
  npx next dev -p 3106

# the four probes
node scripts/s15-06-dod.mjs        --out docs/evidence/s15-06-dod.log
node scripts/s15-06-browser.mjs    --out docs/evidence/s15-06-browser.log
DATABASE_URL=postgresql://postgres@127.0.0.1:55433/atoms_s15_06_ev \
  node scripts/s15-06-db-truth.mjs --out docs/evidence/s15-06-db-truth.log
sh scripts/s15-06-storage-isolation.sh > docs/evidence/s15-06-storage-isolation.log

# the gates
npm run typecheck && npm test
node scripts/m5-audit.mjs --out docs/evidence/m5-secret-audit.log
```
