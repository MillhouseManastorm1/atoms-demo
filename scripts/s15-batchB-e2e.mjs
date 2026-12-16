// Stage 1.5 Batch B end-to-end verification against a real Next.js server + PostgreSQL.
//
// Proves every S15-08 (Public Remix dual-branch + CSRF + 20/h IP limit + 15-project cap
// + zero author message/draft leak), S15-09 (Source Export ZIP + ASCII Content-Disposition
// + draft vs live + cross-workspace 404), and S15-06 production Cache-Control header.
//
// Usage:
//   BASE=http://127.0.0.1:3108 node scripts/s15-batchB-e2e.mjs [--out docs/evidence/s15-batchB-e2e.log]

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';

const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const OUT = outIdx >= 0 && args[outIdx + 1] ? resolve(args[outIdx + 1]) : null;
const BASE = (process.env.BASE || 'http://127.0.0.1:3108').replace(/\/+$/, '');
const ORIGIN = new URL(BASE).origin;

const lines = [];
let passed = 0;
let failed = 0;

function log(msg = '') {
  lines.push(msg);
  console.log(msg);
}

function check(label, cond, detail = '') {
  if (cond) {
    passed += 1;
    log(`  PASS  ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    failed += 1;
    log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

function extractCookie(setCookieHeader) {
  if (!setCookieHeader) return null;
  const match = /atoms_workspace_token=([^;]+)/.exec(setCookieHeader);
  return match ? `atoms_workspace_token=${match[1]}` : null;
}

async function req(path, options = {}) {
  const res = await fetch(`${BASE}${path}`, {
    redirect: 'manual',
    ...options,
  });
  return res;
}

async function jsonReq(path, options = {}) {
  const res = await req(path, options);
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { res, body, text };
}

async function main() {
  log(`# Stage 1.5 Batch B E2E Verification`);
  log(`# at: ${new Date().toISOString()}`);
  log(`# base: ${BASE}`);
  log('');

  // 1. Health check (5 tables)
  log('=== §1 Health (5 tables) ===');
  const health = await jsonReq('/api/health');
  check('GET /api/health returns 200', health.res.status === 200, `status=${health.res.status}`);
  check('db.ok === true and db.tables === 5', health.body?.db?.ok === true && health.body?.db?.tables === 5, `tables=${health.body?.db?.tables}`);

  // 2. Author bootstrap + publish live v3 + save newer draft v4 (draft != live)
  log('');
  log('=== §2 Author setup: publish live v3, advance draft to v4 ===');
  const authorBoot = await jsonReq('/api/bootstrap', { method: 'POST' });
  const authorCookie = extractCookie(authorBoot.res.headers.get('set-cookie'));
  check('Author bootstrap 200 + HttpOnly cookie', authorBoot.res.status === 200 && Boolean(authorCookie));

  const crewboard = authorBoot.body.projects.find((p) => p.seedKey === 'crewboard');
  check('Crewboard seed present', Boolean(crewboard), `id=${crewboard?.id}`);

  const authorDetailBefore = await jsonReq(`/api/projects/${crewboard.id}`, {
    headers: { cookie: authorCookie },
  });
  const liveVersionId = authorDetailBefore.body.version.id;
  const liveVersionNumber = authorDetailBefore.body.version.number;
  check('Author project has conversation messages (must NEVER leak to remix)', authorDetailBefore.body.messages.length > 0, `messages=${authorDetailBefore.body.messages.length}`);

  const pubRes = await jsonReq(`/api/projects/${crewboard.id}/publish`, {
    method: 'POST',
    headers: { cookie: authorCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ versionId: liveVersionId }),
  });
  const slug = pubRes.body?.publication?.slug;
  check('Publish succeeds with 16-char slug', pubRes.res.status === 200 && /^[A-Za-z0-9_-]{16}$/.test(slug ?? ''), `slug=${slug}`);

  // Advance author draft to next version with a secret draft marker
  const draftMarker = '<!-- BATCH_B_DRAFT_ONLY_MARKER -->';
  const draftFiles = {
    ...authorDetailBefore.body.files,
    'index.html': `${authorDetailBefore.body.files['index.html']}\n${draftMarker}`,
  };
  const saveDraft = await jsonReq(`/api/projects/${crewboard.id}/files`, {
    method: 'POST',
    headers: { cookie: authorCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ files: draftFiles, label: 'Batch B draft marker' }),
  });
  const draftVersionNumber = saveDraft.body?.version?.number;
  check('Author draft advanced ahead of live', (saveDraft.res.status === 200 || saveDraft.res.status === 201) && draftVersionNumber === liveVersionNumber + 1, `status=${saveDraft.res.status} live=v${liveVersionNumber} draft=v${draftVersionNumber}`);

  // 3. Public page production Cache-Control + Remix button presence
  log('');
  log('=== §3 Public page /p/[slug] headers & Remix button ===');
  const pubPage = await req(`/p/${slug}`);
  const pubPageHtml = await pubPage.text();
  const cacheControl = pubPage.headers.get('cache-control') ?? '';
  check('GET /p/[slug] returns 200', pubPage.status === 200, `status=${pubPage.status}`);
  check('Cache-Control includes no-store', cacheControl.toLowerCase().includes('no-store'), `cache-control="${cacheControl}"`);
  check('No Set-Cookie on GET /p/[slug]', pubPage.headers.get('set-cookie') === null);
  check('Public page contains Remix in Workbench button', pubPageHtml.includes('Remix in Workbench') && pubPageHtml.includes('public-remix-button'));

  // 4. S15-08 CSRF defenses
  log('');
  log('=== §4 S15-08 Public Remix CSRF & malformed/inactive guards ===');
  const csrfCrossOrigin = await jsonReq(`/api/public/publications/${slug}/remix`, {
    method: 'POST',
    headers: { origin: 'https://evil.example', 'x-forwarded-for': '203.0.113.10' },
  });
  check('Cross-origin Origin rejected with 403 FORBIDDEN', csrfCrossOrigin.res.status === 403 && csrfCrossOrigin.body?.error?.code === 'FORBIDDEN');

  const csrfOpaque = await jsonReq(`/api/public/publications/${slug}/remix`, {
    method: 'POST',
    headers: { origin: 'null', 'x-forwarded-for': '203.0.113.10' },
  });
  check('Opaque Origin: null rejected with 403 FORBIDDEN', csrfOpaque.res.status === 403 && csrfOpaque.body?.error?.code === 'FORBIDDEN');

  const csrfMissing = await jsonReq(`/api/public/publications/${slug}/remix`, {
    method: 'POST',
    headers: { 'x-forwarded-for': '203.0.113.10' },
  });
  check('Missing Origin and Referer rejected with 403 FORBIDDEN', csrfMissing.res.status === 403 && csrfMissing.body?.error?.code === 'FORBIDDEN');

  const badSlug = await jsonReq('/api/public/publications/AAAAAAAAAAAAAAAA/remix', {
    method: 'POST',
    headers: { origin: ORIGIN, 'x-forwarded-for': '203.0.113.11' },
  });
  check('Unknown slug returns 404 NOT_FOUND', badSlug.res.status === 404 && badSlug.body?.error?.code === 'NOT_FOUND');

  // 5. S15-08 Branch 1: Anonymous remix (no cookie -> mint new workspace + HttpOnly cookie)
  log('');
  log('=== §5 S15-08 Branch 1: Anonymous Remix (no cookie -> new workspace) ===');
  const anonRemix = await jsonReq(`/api/public/publications/${slug}/remix`, {
    method: 'POST',
    headers: { origin: ORIGIN, 'x-forwarded-for': '203.0.113.20' },
  });
  const anonSetCookie = anonRemix.res.headers.get('set-cookie') ?? '';
  const visitorCookie = extractCookie(anonSetCookie);
  const remixedProjectId = anonRemix.body?.projectId;
  check('Anonymous remix returns 201', anonRemix.res.status === 201, `status=${anonRemix.res.status}`);
  check('Issues HttpOnly; SameSite=Lax workspace cookie', anonSetCookie.includes('HttpOnly') && anonSetCookie.includes('SameSite=Lax') && Boolean(visitorCookie));
  check('Returns { projectId, redirectUrl: "/?p=<id>" }', Boolean(remixedProjectId) && anonRemix.body?.redirectUrl === `/?p=${remixedProjectId}`, `redirectUrl=${anonRemix.body?.redirectUrl}`);

  const visitorDetail = await jsonReq(`/api/projects/${remixedProjectId}`, {
    headers: { cookie: visitorCookie },
  });
  check('Visitor can read remixed project with issued cookie', visitorDetail.res.status === 200);
  check('Remixed project title carries (remix) suffix', visitorDetail.body?.project?.title?.endsWith('(remix)'), `title="${visitorDetail.body?.project?.title}"`);
  check('Version 1 has source === "remix"', visitorDetail.body?.version?.number === 1 && visitorDetail.body?.version?.source === 'remix');
  check('ZERO author messages leaked into remix', Array.isArray(visitorDetail.body?.messages) && visitorDetail.body.messages.length === 0, `messages=${visitorDetail.body?.messages?.length}`);
  check('Remix copied LIVE version files (NOT newer draft marker)', typeof visitorDetail.body?.files?.['index.html'] === 'string' && !visitorDetail.body.files['index.html'].includes(draftMarker));
  check('Author cannot read visitor remixed project (404)', (await req(`/api/projects/${remixedProjectId}`, { headers: { cookie: authorCookie } })).status === 404);

  // 6. S15-08 Branch 2: Existing cookie reuses workspace + Referer fallback
  log('');
  log('=== §6 S15-08 Branch 2: Existing Cookie Remix + Referer fallback ===');
  const reuseRemix = await jsonReq(`/api/public/publications/${slug}/remix`, {
    method: 'POST',
    headers: {
      cookie: visitorCookie,
      referer: `${ORIGIN}/p/${slug}`,
      'x-forwarded-for': '203.0.113.20',
    },
  });
  check('Existing cookie remix (via Referer fallback) returns 201', reuseRemix.res.status === 201);
  check('Does NOT issue a new Set-Cookie when reusing workspace', reuseRemix.res.headers.get('set-cookie') === null);
  const visitorList = await jsonReq('/api/projects', { headers: { cookie: visitorCookie } });
  const visitorProjectIds = (visitorList.body?.projects ?? []).map((p) => p.id);
  check('Both remixed projects live in the SAME visitor workspace', visitorProjectIds.includes(remixedProjectId) && visitorProjectIds.includes(reuseRemix.body?.projectId), `count=${visitorProjectIds.length}`);

  // 7. S15-08 MAX_PROJECTS_PER_WORKSPACE = 15 enforcement (409 CONFLICT)
  log('');
  log('=== §7 S15-08 Quota cap (15 projects -> 409 CONFLICT) ===');
  for (let i = visitorProjectIds.length; i < 15; i += 1) {
    const created = await jsonReq('/api/projects', {
      method: 'POST',
      headers: { cookie: visitorCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ title: `Filler ${i + 1}`, mode: 'engineer' }),
    });
    if (created.res.status !== 201) {
      throw new Error(`Unexpected filler project status ${created.res.status}: ${created.text}`);
    }
  }
  const quotaHit = await jsonReq(`/api/public/publications/${slug}/remix`, {
    method: 'POST',
    headers: { cookie: visitorCookie, origin: ORIGIN, 'x-forwarded-for': '203.0.113.21' },
  });
  check('16th project via public remix rejected with 409 CONFLICT', quotaHit.res.status === 409 && quotaHit.body?.error?.code === 'CONFLICT', `status=${quotaHit.res.status} code=${quotaHit.body?.error?.code}`);

  // 8. S15-08 Soft-unpublished slug rejected (404), re-published succeeds
  log('');
  log('=== §8 S15-08 Inactive (soft-unpublished) slug -> 404 ===');
  const unpub = await jsonReq(`/api/projects/${crewboard.id}/publish`, {
    method: 'DELETE',
    headers: { cookie: authorCookie },
  });
  check('Soft unpublish returns 200', unpub.res.status === 200);
  const remixOffline = await jsonReq(`/api/public/publications/${slug}/remix`, {
    method: 'POST',
    headers: { origin: ORIGIN, 'x-forwarded-for': '203.0.113.22' },
  });
  check('Remix of unpublished slug returns 404 NOT_FOUND', remixOffline.res.status === 404);
  const repub = await jsonReq(`/api/projects/${crewboard.id}/publish`, {
    method: 'POST',
    headers: { cookie: authorCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ versionId: liveVersionId }),
  });
  check('Re-publish restores same slug', repub.res.status === 200 && repub.body?.publication?.slug === slug);

  // 9. S15-08 IP Rate Limit (20/h -> 21st returns 429)
  log('');
  log('=== §9 S15-08 Per-IP Rate Limit (20/h -> 21st returns 429 RATE_LIMITED) ===');
  const spamIp = '203.0.113.99';
  let allFirst20Accepted = true;
  for (let i = 0; i < 20; i += 1) {
    // Hit with existing full workspace so we don't pollute DB with 20 extra workspaces,
    // while still consuming the IP rate limit bucket.
    const r = await req(`/api/public/publications/${slug}/remix`, {
      method: 'POST',
      headers: { cookie: visitorCookie, origin: ORIGIN, 'x-forwarded-for': spamIp },
    });
    if (r.status === 429) allFirst20Accepted = false;
  }
  const hit21 = await jsonReq(`/api/public/publications/${slug}/remix`, {
    method: 'POST',
    headers: { cookie: visitorCookie, origin: ORIGIN, 'x-forwarded-for': spamIp },
  });
  check('First 20 requests from one IP are not rate-limited', allFirst20Accepted);
  check('21st request from same IP returns 429 RATE_LIMITED', hit21.res.status === 429 && hit21.body?.error?.code === 'RATE_LIMITED', `status=${hit21.res.status}`);

  // 10. S15-09 Source Export ZIP (auth, cross-workspace 404, draft contents, ASCII filename)
  log('');
  log('=== §10 S15-09 Source Export ZIP ===');
  const exportUnauth = await req(`/api/projects/${crewboard.id}/export`);
  check('Unauthenticated export returns 401', exportUnauth.status === 401);

  const exportCrossWs = await req(`/api/projects/${crewboard.id}/export`, {
    headers: { cookie: visitorCookie },
  });
  check('Cross-workspace export returns 404', exportCrossWs.status === 404);

  const exportRes = await req(`/api/projects/${crewboard.id}/export`, {
    headers: { cookie: authorCookie },
  });
  const contentType = exportRes.headers.get('content-type') ?? '';
  const disposition = exportRes.headers.get('content-disposition') ?? '';
  const exportCache = exportRes.headers.get('cache-control') ?? '';
  const zipBytes = new Uint8Array(await exportRes.arrayBuffer());
  const unzipped = unzipSync(zipBytes);
  const zipFiles = Object.keys(unzipped).sort();
  const exportedIndex = strFromU8(unzipped['index.html'] ?? new Uint8Array());
  const exportedReadme = strFromU8(unzipped['README.txt'] ?? new Uint8Array());

  check('Owner export returns 200 application/zip', exportRes.status === 200 && contentType.includes('application/zip'), `bytes=${zipBytes.byteLength}`);
  check('Export Content-Disposition uses strict ASCII filename matching draft version', disposition === `attachment; filename="crewboard-2026-internal-talk-tracker-v${draftVersionNumber}.zip"`, `disposition=${disposition}`);
  check('Export Cache-Control is no-store', exportCache.includes('no-store'));
  check('ZIP root contains index.html, ARCHITECTURE.md, and README.txt', zipFiles.includes('index.html') && zipFiles.includes('ARCHITECTURE.md') && zipFiles.includes('README.txt'), `files=[${zipFiles.join(', ')}]`);
  check('ZIP exports CURRENT DRAFT version (contains draft marker)', exportedIndex.includes(draftMarker));
  check('README.txt declares Source Export + Standalone Export roadmap + index.html', exportedReadme.includes('Source Export') && exportedReadme.includes('Standalone Export') && exportedReadme.includes('index.html') && exportedReadme.includes(`Version ${draftVersionNumber}`));

  // Pure non-ASCII title export -> safe ASCII fallback filename
  const cnProj = await jsonReq('/api/projects', {
    method: 'POST',
    headers: { cookie: authorCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ title: '极简任务看板', mode: 'engineer' }),
  });
  const cnExport = await req(`/api/projects/${cnProj.body.project.id}/export`, {
    headers: { cookie: authorCookie },
  });
  const cnDisposition = cnExport.headers.get('content-disposition') ?? '';
  check('Non-ASCII title falls back to ASCII safe filename', cnExport.status === 200 && cnDisposition === 'attachment; filename="atoms-project-v1.zip"', `disposition=${cnDisposition}`);

  // 11. Hardened deleteProject on published project (explicit publication removal)
  log('');
  log('=== §11 Delete published project cleanly ===');
  const delPub = await req(`/api/projects/${crewboard.id}`, {
    method: 'DELETE',
    headers: { cookie: authorCookie },
  });
  check('DELETE published project succeeds (200)', delPub.status === 200);
  const pubAfterDelete = await req(`/p/${slug}`);
  check('GET /p/[slug] returns 404 after project deletion', pubAfterDelete.status === 404);

  log('');
  log(`=== SUMMARY: ${passed} passed, ${failed} failed ===`);
  if (OUT) {
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, `${lines.join('\n')}\n`, 'utf8');
  }
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
