// S15-06 DoD probe — the public page over real HTTP, against a throwaway database.
//
//   BASE=http://127.0.0.1:3106 node scripts/s15-06-dod.mjs --out docs/evidence/s15-06-dod.log
//
// It drives the real route handlers (`/api/bootstrap`, `/api/projects/:id`,
// `/api/projects/:id/files`, `/api/projects/:id/publish`) with a cookie jar and
// then reads `/p/[slug]` as an anonymous visitor would. The four DoD items from
// the card map to sections 5-9:
//
//   1. refresh keeps public state          -> browser probe (scripts/s15-06-browser.mjs);
//      this script proves the server half: the same slug answers the same live
//      version on every request, with `Cache-Control: no-store`;
//   2. two slugs never share content       -> section 9;
//   3. a draft edit does not touch the Live version -> section 7;
//   4. re-pointing Live is visible on the next request -> section 8.
//
// No scheduler, no fakes: every URL below is served by `next dev` on this machine
// against PostgreSQL 18.7, and the production host is never contacted.

import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const BASE = (process.env.BASE ?? 'http://127.0.0.1:3106').replace(/\/$/, '');
const OUT = arg('out', '');

const lines = [];
if (OUT) {
  // Each run owns its log: a stale section from a previous attempt must never be
  // mistaken for this run's evidence.
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, '');
}
function log(line = '') {
  lines.push(line);
  console.log(line);
  if (OUT) appendFileSync(OUT, `${line}\n`);
}
let failures = 0;
function check(name, ok, detail = '') {
  log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
  return ok;
}

const jar = new Map();
function cookieHeader() {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}
function saveCookies(response) {
  for (const raw of response.headers.getSetCookie?.() ?? []) {
    const [pair] = raw.split(';');
    const index = pair.indexOf('=');
    if (index > 0) jar.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
  }
}

async function call(path, init = {}) {
  const headers = { ...(init.headers ?? {}) };
  if (jar.size > 0) headers.cookie = cookieHeader();
  if (init.body !== undefined && !headers['content-type']) headers['content-type'] = 'application/json';
  const response = await fetch(`${BASE}${path}`, { ...init, headers, cache: 'no-store' });
  saveCookies(response);
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { response, status: response.status, headers: response.headers, text, json };
}

/** A visitor: same jar-free client, but no credential is ever sent. */
async function visit(path) {
  const response = await fetch(`${BASE}${path}`, { cache: 'no-store', redirect: 'manual' });
  const text = await response.text();
  // React splits adjacent text nodes with `<!-- -->`; flatten so "v3" is findable
  // whatever the server chose to wrap around it.
  const flat = text.replace(/<!--\s*-->/g, '');
  return { response, status: response.status, headers: response.headers, text, flat };
}

function headerLine(result) {
  return `status=${result.status} cache-control="${result.headers.get('cache-control') ?? ''}" content-type="${result.headers.get('content-type') ?? ''}"`;
}

const A_MARKER = 'S15-06-A-DRAFT-ONLY';
const B_MARKER = 'S15-06-B-ONLY';

log(`S15-06 DoD — public page /p/[slug]`);
log(`Base URL:  ${BASE}`);
log(`Started:   ${new Date().toISOString()}`);
log('');

/* ------------------------------------------------------------------ */
log('=== 1. workspace + project inventory ===');
const boot = await call('/api/bootstrap', { method: 'POST' });
check('POST /api/bootstrap -> 200', boot.status === 200, `status=${boot.status}`);
const workspaceId = boot.json?.workspaceId;
check('workspace id present', typeof workspaceId === 'string' && workspaceId.length > 0);
check('seed projects created', (boot.json?.projects?.length ?? 0) >= 2, `count=${boot.json?.projects?.length}`);

const projects = boot.json?.projects ?? [];
const crewboard = projects.find((p) => p.seedKey === 'crewboard') ?? projects[0];
check('crewboard project found', Boolean(crewboard), `id=${crewboard?.id}`);
const projectA = crewboard.id;

const detailA = await call(`/api/projects/${projectA}`);
check('GET /api/projects/:id -> 200', detailA.status === 200, `status=${detailA.status}`);
const filesA = detailA.json?.files ?? {};
check('project A has index.html', typeof filesA['index.html'] === 'string' && filesA['index.html'].length > 0);
check('project A starts unpublished', detailA.json?.publication === null, `publication=${JSON.stringify(detailA.json?.publication)}`);
const versionA1 = detailA.json?.project?.currentVersionId;
check('project A has a current version', typeof versionA1 === 'string', `versionId=${versionA1}`);
log('');

/* ------------------------------------------------------------------ */
log('=== 2. publish A (live = v' + (detailA.json?.project?.currentVersionNumber ?? '?') + ') ===');
const liveNumber = detailA.json?.project?.currentVersionNumber;
check('project A current version number is known', typeof liveNumber === 'number', `currentVersionNumber=${liveNumber}`);
const pubA = await call(`/api/projects/${projectA}/publish`, { method: 'POST', body: JSON.stringify({}) });
check('POST /publish -> 200', pubA.status === 200, `status=${pubA.status}`);
check('publish defaults to the current version', pubA.json?.publication?.liveVersionNumber === liveNumber, `liveVersionNumber=${pubA.json?.publication?.liveVersionNumber}`);
const slugA = pubA.json?.publication?.slug;
check('slug is 16 base64url chars', typeof slugA === 'string' && /^[A-Za-z0-9_-]{16}$/.test(slugA), `slug=${slugA}`);
log(`slugA = ${slugA}  liveVersionNumber = ${pubA.json?.publication?.liveVersionNumber}`);
log('');

/* ------------------------------------------------------------------ */
log('=== 3. GET /p/[slug] as an anonymous visitor ===');
const page1 = await visit(`/p/${slugA}`);
check('GET /p/slugA -> 200', page1.status === 200, headerLine(page1));
const cacheControl = page1.headers.get('cache-control') ?? '';
check('Cache-Control carries no-store', cacheControl.includes('no-store'), `cache-control="${cacheControl}"`);
check('no Set-Cookie on the public page (no workspace minted)', page1.headers.getSetCookie().length === 0, `set-cookie count=${page1.headers.getSetCookie().length}`);
check('top bar rendered (data-testid="public-topbar")', page1.flat.includes('public-topbar'));
check('top bar shows the publication title', page1.flat.includes('Crewboard'), '');
check(`top bar shows the live version badge v${liveNumber}`, page1.flat.includes('public-version') && page1.flat.includes(`>v${liveNumber}<`));
check('top bar shows "Built with Atoms Demo"', page1.flat.includes('Built with Atoms Demo'));
check('no workspace shell in the HTML', !page1.flat.includes('data-testid="preview-frame"') && !page1.flat.includes('/api/bootstrap'));
check('iframe is not server-rendered (built on mount)', page1.flat.includes('public-mounting'));
check('page is NOT the draft payload: no draft marker', !page1.flat.includes(A_MARKER));
log('');

/* ------------------------------------------------------------------ */
log('=== 4. the same slug answers the same thing twice (server half of "refresh keeps state") ===');
const page1b = await visit(`/p/${slugA}`);
check('second GET /p/slugA -> 200', page1b.status === 200, headerLine(page1b));
check('same live version badge on both requests', page1b.flat.includes(`>v${liveNumber}<`) && page1.flat.includes(`>v${liveNumber}<`));
log('');

/* ------------------------------------------------------------------ */
log('=== 5. a draft edit must not reach the public page ===');
const draftFiles = {
  ...filesA,
  'index.html': filesA['index.html'].replace(
    '</body>',
    `<p id="s15-06-draft-marker">${A_MARKER}</p></body>`,
  ),
};
check('draft edit actually changed index.html', draftFiles['index.html'] !== filesA['index.html']);
const saved = await call(`/api/projects/${projectA}/files`, {
  method: 'POST',
  body: JSON.stringify({ files: draftFiles, label: 'S15-06 draft edit' }),
});
check('POST /files -> 200', saved.status === 200, `status=${saved.status}`);
const versionA2 = saved.json?.version?.id;
const numberA2 = saved.json?.version?.number;
check(`draft saved as v${liveNumber + 1}`, numberA2 === liveNumber + 1, `versionNumber=${numberA2}`);

const detailA2 = await call(`/api/projects/${projectA}`);
check(
  'project current pointer moved to the draft',
  detailA2.json?.project?.currentVersionId === versionA2,
  `current=${detailA2.json?.project?.currentVersionId}`,
);
check(
  `publication live pointer still on v${liveNumber}`,
  detailA2.json?.publication?.liveVersionNumber === liveNumber,
  `liveVersionNumber=${detailA2.json?.publication?.liveVersionNumber}`,
);

const page2 = await visit(`/p/${slugA}`);
check('GET /p/slugA after draft -> 200', page2.status === 200, headerLine(page2));
check(
  `badge still v${liveNumber} after the draft`,
  page2.flat.includes(`>v${liveNumber}<`) && !page2.flat.includes(`>v${liveNumber + 1}<`),
);
check('draft marker did NOT reach the public page', !page2.flat.includes(A_MARKER));
log('');

/* ------------------------------------------------------------------ */
log(`=== 6. re-point Live to v${liveNumber + 1} -> next request shows it (no cache window) ===`);
const pubA2 = await call(`/api/projects/${projectA}/publish`, {
  method: 'POST',
  body: JSON.stringify({ versionId: versionA2 }),
});
check(`POST /publish {versionId: draft v${liveNumber + 1}} -> 200`, pubA2.status === 200, `status=${pubA2.status}`);
check('slug unchanged after re-publish', pubA2.json?.publication?.slug === slugA, `slug=${pubA2.json?.publication?.slug}`);
check(`liveVersionNumber is now ${liveNumber + 1}`, pubA2.json?.publication?.liveVersionNumber === liveNumber + 1);

const page3 = await visit(`/p/${slugA}`);
check('GET /p/slugA after re-publish -> 200', page3.status === 200, headerLine(page3));
check(`badge switched to v${liveNumber + 1}`, page3.flat.includes(`>v${liveNumber + 1}<`));
check('new live payload is served (draft marker now present)', page3.flat.includes(A_MARKER));
check('Cache-Control still no-store', (page3.headers.get('cache-control') ?? '').includes('no-store'), `cache-control="${page3.headers.get('cache-control') ?? ''}"`);
log('');

/* ------------------------------------------------------------------ */
log('=== 7. a second slug: isolated content, isolated URL ===');
const createdB = await call('/api/projects', {
  method: 'POST',
  body: JSON.stringify({ title: 'S15-06 Slug B' }),
});
check('POST /api/projects -> 201', createdB.status === 201, `status=${createdB.status}`);
const projectB = createdB.json?.project?.id;
check('project B created', typeof projectB === 'string', `id=${projectB}`);

const filesB = {
  ...filesA,
  'index.html': filesA['index.html'].replace(
    '</body>',
    `<p id="s15-06-b-marker">${B_MARKER}</p></body>`,
  ),
};
const savedB = await call(`/api/projects/${projectB}/files`, {
  method: 'POST',
  body: JSON.stringify({ files: filesB, label: 'S15-06 slug B content' }),
});
check('POST /files on B -> 200', savedB.status === 200, `status=${savedB.status}`);

const pubB = await call(`/api/projects/${projectB}/publish`, { method: 'POST', body: JSON.stringify({}) });
check('POST /publish B -> 200', pubB.status === 200, `status=${pubB.status}`);
const slugB = pubB.json?.publication?.slug;
check('slugB is a distinct 16-char slug', typeof slugB === 'string' && /^[A-Za-z0-9_-]{16}$/.test(slugB) && slugB !== slugA, `slugB=${slugB}`);

const pageB = await visit(`/p/${slugB}`);
check('GET /p/slugB -> 200', pageB.status === 200, headerLine(pageB));
check('B shows its own payload', pageB.flat.includes(B_MARKER));
check('B does NOT contain A content', !pageB.flat.includes(A_MARKER));

const pageAagain = await visit(`/p/${slugA}`);
check('A still shows only A content after visiting B', pageAagain.flat.includes(A_MARKER) && !pageAagain.flat.includes(B_MARKER));
check('A and B render different titles', pageAagain.flat.includes('Crewboard') && pageB.flat.includes('S15-06 Slug B'));
log('');

/* ------------------------------------------------------------------ */
log('=== 8. unpublish -> 404, and the 404 is not cached either ===');
const unpub = await call(`/api/projects/${projectA}/publish`, { method: 'DELETE' });
check('DELETE /publish -> 200', unpub.status === 200, `status=${unpub.status}`);
check('isActive flipped false', unpub.json?.publication?.isActive === false);

const pageUnpub = await visit(`/p/${slugA}`);
check('GET /p/slugA after unpublish -> 404', pageUnpub.status === 404, headerLine(pageUnpub));
check('404 body carries no app payload', !pageUnpub.flat.includes(A_MARKER));
check('404 Cache-Control carries no-store', (pageUnpub.headers.get('cache-control') ?? '').includes('no-store'), `cache-control="${pageUnpub.headers.get('cache-control') ?? ''}"`);

const pageBstill = await visit(`/p/${slugB}`);
check('unpublishing A left B live', pageBstill.status === 200 && pageBstill.flat.includes(B_MARKER));
log('');

/* ------------------------------------------------------------------ */
log('=== 9. unknown and malformed slugs are all 404 ===');
const randomSlug = Array.from({ length: 16 }, (_, i) => 'abcdefghijklmnop'[i]).join('');
const cases = [
  ['unknown but well-formed slug', randomSlug],
  ['too short', 'short'],
  ['too long', 'A1b2C3d4E5f6G7h8x'],
  ['16 chars with a dot', 'A1b2C3d4E5f6G7.8'],
  ['namespace-shaped slug', 'atoms_public_sto'],
];
for (const [label, slug] of cases) {
  const result = await visit(`/p/${encodeURIComponent(slug)}`);
  check(`${label} -> 404`, result.status === 404, `path=/p/${slug} status=${result.status}`);
}
const unknownRandom = await visit(`/p/${randomSlug}`);
check('unknown slug body has no payload', !unknownRandom.flat.includes(A_MARKER));
log('');

/* ------------------------------------------------------------------ */
log('=== 10. re-publish after unpublish restores the same URL ===');
const rePub = await call(`/api/projects/${projectA}/publish`, { method: 'POST', body: JSON.stringify({}) });
check('POST /publish after unpublish -> 200', rePub.status === 200, `status=${rePub.status}`);
check('same slug restored', rePub.json?.publication?.slug === slugA, `slug=${rePub.json?.publication?.slug}`);
const pageRestored = await visit(`/p/${slugA}`);
check('GET /p/slugA is live again -> 200', pageRestored.status === 200, headerLine(pageRestored));
log('');

log('=== SUMMARY ===');
log(`checks failed: ${failures}`);
log(failures === 0 ? 'RESULT: ALL PASS' : 'RESULT: FAILURES PRESENT');
log(`Finished: ${new Date().toISOString()}`);
process.exit(failures === 0 ? 0 : 1);
