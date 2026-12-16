# Stage 1.5 Batch B — Public Remix, Source Export ZIP, and UI/A11y Polish (`S15-08` ~ `S15-10`)

Branch: `feat/phase2-publish-memory` (commits `471d4ed`, `90acc18`, `b6894c1`, plus this evidence commit).
`master` stays untouched at `26bb507` (`v1.0-submission`); merge and production deployment belong to Batch C (`S15-12`).
No production database was touched and `http://119.28.7.15` was never contacted.

Everything below was verified against:
- a real throwaway PostgreSQL 18.7 database (`atoms_s15_batchb_ev` on `127.0.0.1:55433`, migrated via `npm run db:migrate`),
- a real **production** Next.js 15.5.29 server (`npm run build` → `next start -H 127.0.0.1 -p 3108`), and
- headless Google Chrome driven over CDP on a fresh throwaway profile.

## DoD → evidence

| Card / DoD item | Result | Evidence |
|---|---|---|
| **S15-08** `POST /api/public/publications/[slug]/remix` CSRF (`Origin`/`Referer`) | **PASS** — cross-origin `Origin`, `Origin: null`, and missing `Origin+Referer` all rejected `403 FORBIDDEN`; same-origin `Origin` and `Referer` fallback pass | `s15-batchB-e2e.log` §4, §6; `public-remix-guard.test.ts` |
| **S15-08** Per-IP rate limit (20/hour) | **PASS** — 20 hits accepted, 21st returns `429 RATE_LIMITED`; unit test verifies sliding 1h expiry & per-IP isolation | `s15-batchB-e2e.log` §9; `public-remix-guard.test.ts` |
| **S15-08** Only `is_active = true` remixable; inactive/unknown → 404 | **PASS** — unknown slug & soft-unpublished slug both return `404 NOT_FOUND`; re-publish restores | `s15-batchB-e2e.log` §4, §8 |
| **S15-08** Dual-branch workspace + `MAX_PROJECTS_PER_WORKSPACE = 15` | **PASS** — no cookie mints 32B `HttpOnly; SameSite=Lax` cookie + new workspace; valid cookie reuses workspace without `Set-Cookie`; 16th project returns `409 CONFLICT` | `s15-batchB-e2e.log` §5, §6, §7 |
| **S15-08** Deep-copy `live_version_id` only; zero author message/draft leak | **PASS** — remixed project has `source='remix'`, `(remix)` title, `messages.length === 0`, live v3 files (draft v4 marker absent), author gets `404` on visitor project | `s15-batchB-e2e.log` §5; `s15-batchB-browser.log` §1 |
| **S15-08** `/p/[slug]` mounts `Remix in Workbench` without workspace API | **PASS** — 0 `/api/*` requests on page load; clicking redirects to `/?p=<remixId>` and opens remixed project with empty chat | `s15-batchB-browser.log` §1; `public-source-freeze.test.ts` |
| **S15-09** `GET /api/projects/:id/export` (`fflate` Source Export ZIP) | **PASS** — unauth `401`, cross-workspace `404`, owner `200 application/zip`, strict ASCII `Content-Disposition` (including Chinese title fallback `atoms-project-v1.zip`), root contains draft files + `README.txt` | `s15-batchB-e2e.log` §10; `zip.test.ts` |
| **S15-09** `CodePane` bottom pinned `↓ Export Project` button | **PASS** — rendered & enabled in file tree bottom; path traversal rejected by unit tests | `s15-batchB-browser.log` §2; `zip.test.ts` |
| **S15-10** `Plan` badge, Chips scrollbar, named form fields, PublishPopover reset | **PASS** — `Plan` `shrink-0 whitespace-nowrap` (`scrollWidth === clientWidth === 21`), chips `scrollbar-width: none`, 0 form fields missing `id/name` across all views, PublishPopover resets on project switch, 0 console errors / 0 exceptions | `s15-batchB-browser.log` §2–§5; `ui-polish.test.ts` |
| **Prod check** `/p/[slug]` `Cache-Control` under `next start` | **PASS** — `cache-control: private, no-cache, no-store, max-age=0, must-revalidate` | `s15-batchB-e2e.log` §3 |
| **Hardening** `deleteProject` on published project | **PASS** — explicitly removes `publications` row in tx before deleting `projects` (no reliance on PG cascade trigger ordering); `/p/[slug]` 404s immediately | `s15-batchB-e2e.log` §11 |
| **Gates** `typecheck` / `vitest` / `build` / `m5-audit` | **PASS** — `tsc --noEmit` 0 errors; `vitest` **235 passed / 4 skipped (239)** without DB & **239 passed / 0 skipped** with `TEST_DATABASE_URL`; `next build` exit 0; `m5-audit.mjs` **0 secrets, 0 PII, 0 forbidden paths, 342982/342982 adjudicated, ALL PASS** | Full audit kept out-of-repo to avoid log self-amplification |
