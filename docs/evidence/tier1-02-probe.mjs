#!/usr/bin/env node
/**
 * T1-02 DoD probe — project data API against a real `next dev` + real PostgreSQL.
 *
 * Every check prints PASS/FAIL with the status code and (trimmed) body that
 * produced the verdict, so the log is readable without the script. The script
 * lives outside the repository (E:/Hermes/profiles/backend-forge/cache/scratch/t1-02)
 * following the S15-04 precedent; a copy is kept next to the evidence log.
 *
 * IP buckets: `x-forwarded-for` gives each block its own 60-writes/hour budget,
 * because one shared budget would make the quota and the limiter tests fight.
 */
import { createRequire } from 'node:module';

const REPO = 'F:/hand/技术文档/temp/demo';
const require = createRequire(`${REPO}/package.json`);
const postgres = require('postgres');

const BASE = 'http://127.0.0.1:3106';
const DB_URL = 'postgresql://postgres@127.0.0.1:55435/atoms_t1_02b';

const IP_MAIN = '203.0.113.10';
const IP_QUOTA = '203.0.113.11';
const IP_LIMIT = '203.0.113.20';
const IP_PUBLIC = '203.0.113.30';
const IP_OTHER = '203.0.113.101';

let pass = 0;
let fail = 0;
let noStoreOk = 0;
let noStoreChecked = 0;
const failures = [];

function fmt(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text === undefined ? String(value) : text.length > 400 ? `${text.slice(0, 400)}…` : text;
}

function check(name, ok, detail) {
  if (ok) {
    pass += 1;
    console.log(`PASS  ${name}${detail === undefined ? '' : `\n      ${fmt(detail)}`}`);
  } else {
    fail += 1;
    failures.push(name);
    console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      ${fmt(detail)}`}`);
  }
}

function section(title) {
  console.log(`\n${'='.repeat(78)}\n${title}\n${'='.repeat(78)}`);
}

async function req(method, path, opts = {}) {
  const {
    cookie,
    ip = IP_MAIN,
    origin = BASE,
    body,
    rawBody,
    headers = {},
    noStore = true,
  } = opts;
  const h = { ...headers };
  if (ip !== null) h['x-forwarded-for'] = ip;
  if (origin !== null) h.origin = origin;
  if (cookie) h.cookie = cookie;
  let payload;
  if (rawBody !== undefined) payload = rawBody;
  else if (body !== undefined) {
    payload = JSON.stringify(body);
    h['content-type'] = 'application/json';
  }

  const res = await fetch(`${BASE}${path}`, { method, headers: h, body: payload, redirect: 'manual' });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  const cacheControl = res.headers.get('cache-control');
  if (noStore) {
    noStoreChecked += 1;
    if (cacheControl === 'no-store') noStoreOk += 1;
    else check(`Cache-Control on ${method} ${path}`, false, cacheControl);
  }
  return { status: res.status, headers: res.headers, json, text, cacheControl };
}

function cookieOf(res) {
  const raw = res.headers.get('set-cookie') || '';
  const match = raw.match(/atoms_workspace_token=([^;]+)/);
  return match ? `atoms_workspace_token=${match[1]}` : null;
}

const sql = postgres(DB_URL, { max: 2, idle_timeout: 5, onnotice: () => {} });

async function seedRecords(rows) {
  const payload = rows.map((row) => ({
    id: row.id,
    project_id: row.projectId,
    scope: row.scope,
    collection: row.collection,
    data_json: JSON.stringify(row.data ?? {}),
  }));
  await sql`insert into project_records ${sql(payload, 'id', 'project_id', 'scope', 'collection', 'data_json')}`;
}

async function scopeCount(projectId) {
  const rows = await sql`
    select scope, count(*)::int as n from project_records
    where project_id = ${projectId} group by scope order by scope`;
  return rows.map((row) => `${row.scope}=${row.n}`).join(' ');
}

async function main() {
  console.log('T1-02 DoD evidence — project data API over real HTTP against a real PostgreSQL');
  console.log(`Server:  next dev on ${BASE} (DATABASE_URL=${DB_URL}, MOCK_LLM=1)`);
  console.log(`Started: ${new Date().toISOString()}`);

  /* ------------------------------------------------------------------ */
  section('1. Two isolated workspaces (§T1-D6 cross-workspace 404)');
  /* ------------------------------------------------------------------ */

  const bootA = await req('POST', '/api/bootstrap', { ip: IP_MAIN, origin: null });
  const cookieA = cookieOf(bootA);
  check('workspace A bootstraps', bootA.status === 200 && cookieA !== null, {
    status: bootA.status,
    seeded: bootA.json?.seeded,
  });

  const bootB = await req('POST', '/api/bootstrap', { ip: IP_OTHER, origin: null });
  const cookieB = cookieOf(bootB);
  check(
    'workspace B is a different workspace',
    bootB.status === 200 && cookieB !== null && bootB.json?.workspaceId !== bootA.json?.workspaceId,
    { a: bootA.json?.workspaceId, b: bootB.json?.workspaceId },
  );

  const created = await req('POST', '/api/projects', {
    cookie: cookieA,
    ip: IP_MAIN,
    origin: null,
    body: { title: 'T1-02 probe', mode: 'engineer' },
  });
  const projectA = created.json?.project?.id;
  check('workspace A creates a probe project', created.status === 201 && Boolean(projectA), {
    status: created.status,
    projectId: projectA,
  });

  const p2 = await req('POST', '/api/projects', {
    cookie: cookieA,
    ip: IP_MAIN,
    origin: null,
    body: { title: 'T1-02 quota', mode: 'engineer' },
  });
  const projectQuota = p2.json?.project?.id;
  const p3 = await req('POST', '/api/projects', {
    cookie: cookieA,
    ip: IP_MAIN,
    origin: null,
    body: { title: 'T1-02 collections', mode: 'engineer' },
  });
  const projectColl = p3.json?.project?.id;
  check('two more probe projects exist for the quota blocks', Boolean(projectQuota && projectColl), {
    projectQuota,
    projectColl,
  });

  const DATA = `/api/projects/${projectA}/data`;

  /* ------------------------------------------------------------------ */
  section('2. Workspace data API — create / list / overview / patch / delete');
  /* ------------------------------------------------------------------ */

  const overviewEmpty = await req('GET', DATA, { cookie: cookieA });
  check('GET /data on an empty project is an empty census', overviewEmpty.status === 200, {
    status: overviewEmpty.status,
    body: overviewEmpty.json,
  });
  check(
    'the overview carries the §T1-D5 ceilings the UI renders',
    overviewEmpty.json?.limits?.records === 500 &&
      overviewEmpty.json?.limits?.collections === 10 &&
      overviewEmpty.json?.limits?.dataBytes === 16384 &&
      overviewEmpty.json?.limits?.listLimit === 100,
    overviewEmpty.json?.limits,
  );

  const createdRecord = await req('POST', `${DATA}/todos`, {
    cookie: cookieA,
    body: { data: { title: 'buy milk', done: false } },
  });
  check('POST /data/todos creates a record with 201', createdRecord.status === 201, {
    status: createdRecord.status,
    body: createdRecord.json,
  });
  const recordId = createdRecord.json?.record?.id;
  check(
    'the stored record envelope is { id, collection, data, createdAt, updatedAt }',
    Object.keys(createdRecord.json?.record ?? {}).sort().join(',') ===
      'collection,createdAt,data,id,updatedAt' && createdRecord.json?.record?.data?.title === 'buy milk',
    createdRecord.json?.record,
  );
  check('the record id has the rec_ prefix', typeof recordId === 'string' && recordId.startsWith('rec_'), recordId);

  const listOne = await req('GET', `${DATA}/todos`, { cookie: cookieA });
  check(
    'GET /data/todos lists it back with scope=preview and limit=50',
    listOne.status === 200 &&
      listOne.json?.scope === 'preview' &&
      listOne.json?.limit === 50 &&
      listOne.json?.records?.length === 1 &&
      listOne.json?.records?.[0]?.id === recordId,
    { status: listOne.status, body: listOne.json },
  );

  const overviewOne = await req('GET', DATA, { cookie: cookieA });
  check(
    'GET /data now reports one collection with one record',
    overviewOne.json?.totalRecords === 1 &&
      overviewOne.json?.collectionCount === 1 &&
      overviewOne.json?.collections?.[0]?.collection === 'todos' &&
      overviewOne.json?.collections?.[0]?.count === 1 &&
      typeof overviewOne.json?.collections?.[0]?.latestAt === 'string',
    overviewOne.json?.collections,
  );

  const patched = await req('PATCH', `${DATA}/todos/${recordId}`, {
    cookie: cookieA,
    body: { data: { done: true } },
  });
  check(
    'PATCH merges shallowly (title kept, done flipped) and bumps updatedAt',
    patched.status === 200 &&
      patched.json?.record?.data?.title === 'buy milk' &&
      patched.json?.record?.data?.done === true &&
      patched.json?.record?.createdAt === createdRecord.json?.record?.createdAt &&
      new Date(patched.json?.record?.updatedAt).getTime() >=
        new Date(createdRecord.json?.record?.updatedAt).getTime(),
    { status: patched.status, record: patched.json?.record },
  );

  const patchUnknown = await req('PATCH', `${DATA}/todos/rec_does_not_exist`, {
    cookie: cookieA,
    body: { data: { done: false } },
  });
  check('PATCH of an unknown record id is 404 NOT_FOUND', patchUnknown.status === 404 && patchUnknown.json?.error?.code === 'NOT_FOUND', {
    status: patchUnknown.status,
    code: patchUnknown.json?.error?.code,
  });

  const deletion = await req('DELETE', `${DATA}/todos/${recordId}`, { cookie: cookieA });
  check(
    'DELETE returns the confirmation for the deleted id',
    deletion.status === 200 && deletion.json?.deleted?.id === recordId && deletion.json?.scope === 'preview',
    { status: deletion.status, body: deletion.json },
  );

  const deleteAgain = await req('DELETE', `${DATA}/todos/${recordId}`, { cookie: cookieA });
  check('deleting it again is 404', deleteAgain.status === 404, deleteAgain.json?.error?.code);

  /* ------------------------------------------------------------------ */
  section('3. Validation: §T1-D5 ceilings and §T1-D3 write scope');
  /* ------------------------------------------------------------------ */

  const badCollection = await req('POST', `${DATA}/Notes`, { cookie: cookieA, body: { data: { a: 1 } } });
  check('uppercase collection is 400', badCollection.status === 400 && badCollection.json?.error?.code === 'BAD_REQUEST', badCollection.json?.error?.message);

  const longCollection = await req('POST', `${DATA}/${'x'.repeat(41)}`, { cookie: cookieA, body: { data: { a: 1 } } });
  check('41-character collection is 400', longCollection.status === 400, longCollection.json?.error?.message);

  const noData = await req('POST', `${DATA}/todos`, { cookie: cookieA, body: { title: 'no envelope' } });
  check('a body without `data` is 400', noData.status === 400, noData.json?.error?.message);

  const arrayData = await req('POST', `${DATA}/todos`, { cookie: cookieA, body: { data: [1, 2, 3] } });
  check('`data` as an array is 400 (plain object required)', arrayData.status === 400, arrayData.json?.error?.message);

  const protoKey = await req('POST', `${DATA}/todos`, {
    cookie: cookieA,
    rawBody: '{"data":{"__proto__":{"polluted":true}}}',
    headers: { 'content-type': 'application/json' },
  });
  check('a `__proto__` key is 400', protoKey.status === 400 && /reserved key/.test(protoKey.json?.error?.message ?? ''), protoKey.json?.error?.message);

  const exactly16k = await req('POST', `${DATA}/todos`, {
    cookie: cookieA,
    body: { data: { s: 'a'.repeat(16384 - 8) } },
  });
  check(
    'exactly 16 KB is accepted (201)',
    exactly16k.status === 201,
    { status: exactly16k.status, bytes: JSON.stringify({ s: 'a'.repeat(16384 - 8) }).length },
  );
  const over16k = await req('POST', `${DATA}/todos`, {
    cookie: cookieA,
    body: { data: { s: 'a'.repeat(16385 - 8) } },
  });
  check(
    'one byte over 16 KB is 400 with the byte count',
    over16k.status === 400 && over16k.json?.error?.details?.bytes === 16385,
    { status: over16k.status, details: over16k.json?.error?.details },
  );

  const workspaceWritePublic = await req('POST', `${DATA}/todos?scope=public`, {
    cookie: cookieA,
    body: { data: { a: 1 } },
  });
  check(
    "the workspace API refuses to write scope='public' (§T1-D3) with 400",
    workspaceWritePublic.status === 400 && /T1-D3/.test(workspaceWritePublic.json?.error?.message ?? ''),
    workspaceWritePublic.json?.error?.message,
  );

  const badScopeRead = await req('GET', `${DATA}?scope=draft`, { cookie: cookieA });
  check('GET ?scope=draft is 400', badScopeRead.status === 400, badScopeRead.json?.error?.message);

  const badLimit = await req('GET', `${DATA}/todos?limit=abc`, { cookie: cookieA });
  check('GET ?limit=abc is 400', badLimit.status === 400, badLimit.json?.error?.message);

  const clamped = await req('GET', `${DATA}/todos?limit=1000`, { cookie: cookieA });
  check('GET ?limit=1000 is clamped to 100 (§T1-D5)', clamped.status === 200 && clamped.json?.limit === 100, {
    status: clamped.status,
    limit: clamped.json?.limit,
  });

  const badRecordId = await req('PATCH', `${DATA}/todos/${'r'.repeat(121)}`, {
    cookie: cookieA,
    body: { data: { a: 1 } },
  });
  check('a 121-character recordId is 400', badRecordId.status === 400, badRecordId.json?.error?.message);

  /* ------------------------------------------------------------------ */
  section('4. §T1-D6 CSRF: cross-site writes are 403 and change nothing');
  /* ------------------------------------------------------------------ */

  const beforeCsrf = await req('GET', `${DATA}/csrf-probe`, { cookie: cookieA });

  const crossSitePost = await req('POST', `${DATA}/csrf-probe`, {
    cookie: cookieA,
    origin: 'https://evil.example',
    body: { data: { forged: true } },
  });
  check('cross-site Origin POST is 403 FORBIDDEN', crossSitePost.status === 403 && crossSitePost.json?.error?.code === 'FORBIDDEN', {
    status: crossSitePost.status,
    code: crossSitePost.json?.error?.code,
    message: crossSitePost.json?.error?.message,
  });

  const noHeadersPost = await req('POST', `${DATA}/csrf-probe`, {
    cookie: cookieA,
    origin: null,
    body: { data: { forged: true } },
  });
  check('a write with no Origin and no Referer is 403', noHeadersPost.status === 403, noHeadersPost.json?.error?.message);

  const crossSiteReferer = await req('POST', `${DATA}/csrf-probe`, {
    cookie: cookieA,
    origin: null,
    headers: { referer: 'https://evil.example/steal' },
    body: { data: { forged: true } },
  });
  check('a cross-site Referer is 403', crossSiteReferer.status === 403, crossSiteReferer.json?.error?.message);

  const afterCsrf = await req('GET', `${DATA}/csrf-probe`, { cookie: cookieA });
  check(
    'the three forged writes created nothing',
    beforeCsrf.json?.records?.length === 0 && afterCsrf.json?.records?.length === 0,
    { before: beforeCsrf.json?.records?.length, after: afterCsrf.json?.records?.length },
  );

  const crossSiteDelete = await req('DELETE', `${DATA}/todos/rec_whatever`, {
    cookie: cookieA,
    origin: 'https://evil.example',
  });
  check('cross-site DELETE is 403 (CSRF runs before the row lookup)', crossSiteDelete.status === 403, crossSiteDelete.json?.error?.message);

  /* ------------------------------------------------------------------ */
  section('5. §T1-D6 cross-workspace project ids are 404');
  /* ------------------------------------------------------------------ */

  const foreignGet = await req('GET', DATA, { cookie: cookieB, ip: IP_OTHER });
  check("workspace B's GET on A's project is 404", foreignGet.status === 404 && foreignGet.json?.error?.code === 'NOT_FOUND', foreignGet.json?.error?.message);

  const foreignList = await req('GET', `${DATA}/todos`, { cookie: cookieB, ip: IP_OTHER });
  check("workspace B's list on A's project is 404", foreignList.status === 404, foreignList.json?.error?.message);

  const foreignPost = await req('POST', `${DATA}/todos`, {
    cookie: cookieB,
    ip: IP_OTHER,
    body: { data: { stolen: true } },
  });
  check("workspace B's POST to A's project is 404", foreignPost.status === 404, foreignPost.json?.error?.message);

  const foreignPatch = await req('PATCH', `${DATA}/todos/rec_x`, {
    cookie: cookieB,
    ip: IP_OTHER,
    body: { data: { stolen: true } },
  });
  check("workspace B's PATCH on A's project is 404", foreignPatch.status === 404, foreignPatch.json?.error?.message);

  const foreignDelete = await req('DELETE', `${DATA}/todos/rec_x`, { cookie: cookieB, ip: IP_OTHER });
  check("workspace B's DELETE on A's project is 404", foreignDelete.status === 404, foreignDelete.json?.error?.message);

  const unauthenticated = await req('POST', `${DATA}/todos`, { ip: IP_OTHER, body: { data: { a: 1 } } });
  check(
    'a same-origin write without a workspace cookie is 401',
    unauthenticated.status === 401 && unauthenticated.json?.error?.code === 'UNAUTHORIZED',
    { status: unauthenticated.status, code: unauthenticated.json?.error?.code },
  );

  const unauthenticatedNoOrigin = await req('POST', `${DATA}/todos`, {
    ip: IP_OTHER,
    origin: null,
    body: { data: { a: 1 } },
  });
  check(
    'a write with no cookie AND no Origin/Referer is 403 (CSRF is checked before the session)',
    unauthenticatedNoOrigin.status === 403,
    { status: unauthenticatedNoOrigin.status, code: unauthenticatedNoOrigin.json?.error?.code },
  );

  /* ------------------------------------------------------------------ */
  section('6. §T1-D3 preview and public never mix (same project, both domains)');
  /* ------------------------------------------------------------------ */

  const previewOnly = await req('POST', `${DATA}/notes`, {
    cookie: cookieA,
    body: { data: { domain: 'preview' } },
  });
  check('a workspace write lands in preview', previewOnly.status === 201 && previewOnly.json?.scope === 'preview', {
    status: previewOnly.status,
    scope: previewOnly.json?.scope,
  });

  const published = await req('POST', `/api/projects/${projectA}/publish`, {
    cookie: cookieA,
    origin: null,
    body: {},
  });
  const slug = published.json?.publication?.slug;
  check('publishing the probe project yields a slug', published.status === 200 && typeof slug === 'string', {
    status: published.status,
    slug,
  });

  const publicListBefore = await req('GET', `/api/public/publications/${slug}/data/notes`, {
    cookie: null,
    ip: IP_PUBLIC,
  });
  check(
    'the public API sees ZERO preview records (§T1-D3)',
    publicListBefore.status === 200 && publicListBefore.json?.scope === 'public' && publicListBefore.json?.records?.length === 0,
    { status: publicListBefore.status, body: publicListBefore.json },
  );

  const publicCreate = await req('POST', `/api/public/publications/${slug}/data/notes`, {
    cookie: null,
    ip: IP_PUBLIC,
    body: { data: { domain: 'public' } },
  });
  check('an anonymous visitor can write the public domain (201)', publicCreate.status === 201 && publicCreate.json?.scope === 'public', {
    status: publicCreate.status,
    body: publicCreate.json,
  });
  const publicRecordId = publicCreate.json?.record?.id;

  const publicListAfter = await req('GET', `/api/public/publications/${slug}/data/notes`, { cookie: null, ip: IP_PUBLIC });
  check(
    'the public API now sees exactly the public record',
    publicListAfter.json?.records?.length === 1 && publicListAfter.json?.records?.[0]?.id === publicRecordId,
    publicListAfter.json?.records,
  );

  const workspacePreview = await req('GET', `${DATA}/notes?scope=preview`, { cookie: cookieA });
  const workspacePublic = await req('GET', `${DATA}/notes?scope=public`, { cookie: cookieA });
  check(
    'the workbench reads BOTH domains, each showing only its own rows',
    workspacePreview.json?.records?.length === 1 &&
      workspacePreview.json?.records?.[0]?.data?.domain === 'preview' &&
      workspacePublic.json?.records?.length === 1 &&
      workspacePublic.json?.records?.[0]?.data?.domain === 'public',
    {
      preview: workspacePreview.json?.records?.map((r) => r.data),
      public: workspacePublic.json?.records?.map((r) => r.data),
    },
  );

  const crossDomainPatch = await req('PATCH', `${DATA}/notes/${publicRecordId}`, {
    cookie: cookieA,
    body: { data: { leakedFromPreviewApi: true } },
  });
  check(
    'the workspace API cannot patch a public record (404, no cross-domain write)',
    crossDomainPatch.status === 404,
    { status: crossDomainPatch.status, code: crossDomainPatch.json?.error?.code },
  );

  const crossDomainDelete = await req('DELETE', `${DATA}/notes/${publicRecordId}`, { cookie: cookieA });
  check('the workspace API cannot delete a public record (404)', crossDomainDelete.status === 404, crossDomainDelete.json?.error?.code);

  const publicStillThere = await req('GET', `/api/public/publications/${slug}/data/notes`, { cookie: null, ip: IP_PUBLIC });
  check(
    'the public record survived both cross-domain attempts untouched',
    publicStillThere.json?.records?.length === 1 && publicStillThere.json?.records?.[0]?.data?.leakedFromPreviewApi === undefined,
    publicStillThere.json?.records,
  );

  console.log(`      DB-level split for this project: ${await scopeCount(projectA)}`);

  /* ------------------------------------------------------------------ */
  section('7. §T1-D6 public write defenses and the inactive-slug 404');
  /* ------------------------------------------------------------------ */

  const publicCrossSite = await req('POST', `/api/public/publications/${slug}/data/notes`, {
    cookie: null,
    ip: IP_PUBLIC,
    origin: 'https://evil.example',
    body: { data: { forged: true } },
  });
  check('a cross-site public write is 403', publicCrossSite.status === 403, publicCrossSite.json?.error?.message);

  const unknownSlug = await req('GET', '/api/public/publications/aaaaaaaaaaaaaaaa/data/notes', { cookie: null, ip: IP_PUBLIC });
  check('an unknown slug is 404', unknownSlug.status === 404, unknownSlug.json?.error?.message);

  const malformedSlug = await req('GET', '/api/public/publications/nope/data/notes', { cookie: null, ip: IP_PUBLIC });
  check('a malformed slug is 404', malformedSlug.status === 404, malformedSlug.json?.error?.message);

  const unpublished = await req('DELETE', `/api/projects/${projectA}/publish`, { cookie: cookieA, origin: null });
  check('the project can be unpublished', unpublished.status === 200, { status: unpublished.status, isActive: unpublished.json?.publication?.isActive });

  const offlineGet = await req('GET', `/api/public/publications/${slug}/data/notes`, { cookie: null, ip: IP_PUBLIC });
  check('after unpublish, the public GET is 404', offlineGet.status === 404 && offlineGet.json?.error?.code === 'NOT_FOUND', {
    status: offlineGet.status,
    code: offlineGet.json?.error?.code,
  });

  const offlinePost = await req('POST', `/api/public/publications/${slug}/data/notes`, {
    cookie: null,
    ip: IP_PUBLIC,
    body: { data: { afterOffline: true } },
  });
  check('after unpublish, the public POST is 404', offlinePost.status === 404, offlinePost.json?.error?.code);

  const republished = await req('POST', `/api/projects/${projectA}/publish`, { cookie: cookieA, origin: null, body: {} });
  const slugAgain = republished.json?.publication?.slug;
  const publicAfterRepublish = await req('GET', `/api/public/publications/${slugAgain}/data/notes`, { cookie: null, ip: IP_PUBLIC });
  check(
    'republish reuses the slug and the public records are still there',
    slugAgain === slug && publicAfterRepublish.json?.records?.length === 1,
    { slug, slugAgain, records: publicAfterRepublish.json?.records?.length },
  );

  /* ------------------------------------------------------------------ */
  section('8. §T1-D5 quotas over HTTP: 500 records and 10 collections → 409');
  /* ------------------------------------------------------------------ */

  const bulk = Array.from({ length: 499 }, (_, i) => ({
    id: `rec_seed_bulk_${i}_${Math.random().toString(36).slice(2, 8)}`,
    projectId: projectQuota,
    scope: 'preview',
    collection: 'bulk',
    data: { i },
  }));
  await seedRecords(bulk);
  console.log(`      seeded 499 rows directly into postgres for ${projectQuota} (the quota test would otherwise need 500 writes, more than the 60/hour budget)`);

  const fiveHundredth = await req('POST', `/api/projects/${projectQuota}/data/bulk`, {
    cookie: cookieA,
    ip: IP_QUOTA,
    body: { data: { i: 499 } },
  });
  check('the 500th record is accepted (201)', fiveHundredth.status === 201, { status: fiveHundredth.status });

  const fiveHundredFirst = await req('POST', `/api/projects/${projectQuota}/data/bulk`, {
    cookie: cookieA,
    ip: IP_QUOTA,
    body: { data: { i: 500 } },
  });
  check(
    'the 501st record is 409 CONFLICT',
    fiveHundredFirst.status === 409 && fiveHundredFirst.json?.error?.code === 'CONFLICT',
    { status: fiveHundredFirst.status, message: fiveHundredFirst.json?.error?.message },
  );

  const quotaCount = await sql`
    select count(*)::int as n from project_records
    where project_id = ${projectQuota} and scope = 'preview'`;
  check('the 409 left the row count at exactly 500', quotaCount[0]?.n === 500, quotaCount[0]);

  const publicInFullProject = await req('POST', `/api/public/publications/${slug}/data/bulk`, {
    cookie: null,
    ip: IP_PUBLIC,
    body: { data: { other: 'domain' } },
  });
  check(
    "the same project's PUBLIC domain still has its own quota (201)",
    publicInFullProject.status === 201 && publicInFullProject.json?.scope === 'public',
    { status: publicInFullProject.status, body: publicInFullProject.json?.scope },
  );

  const collections = Array.from({ length: 10 }, (_, i) => ({
    id: `rec_seed_coll_${i}_${Math.random().toString(36).slice(2, 8)}`,
    projectId: projectColl,
    scope: 'preview',
    collection: `c${i}`,
    data: { i },
  }));
  await seedRecords(collections);
  console.log(`      seeded one row into each of 10 collections for ${projectColl}`);

  const intoExisting = await req('POST', `/api/projects/${projectColl}/data/c0`, {
    cookie: cookieA,
    ip: IP_QUOTA,
    body: { data: { extra: true } },
  });
  check('an existing collection is still writable at the 10-collection cap (201)', intoExisting.status === 201, intoExisting.status);

  const eleventh = await req('POST', `/api/projects/${projectColl}/data/c10`, {
    cookie: cookieA,
    ip: IP_QUOTA,
    body: { data: { nope: true } },
  });
  check(
    'an 11th collection is 409 CONFLICT',
    eleventh.status === 409 && eleventh.json?.error?.code === 'CONFLICT' && /collections/.test(eleventh.json?.error?.message ?? ''),
    { status: eleventh.status, message: eleventh.json?.error?.message },
  );

  /* ------------------------------------------------------------------ */
  section('9. §T1-D6 rate limit: 60 writes/hour per IP, writes only');
  /* ------------------------------------------------------------------ */

  const limitProject = await req('POST', '/api/projects', {
    cookie: cookieA,
    origin: null,
    body: { title: 'T1-02 rate limit', mode: 'engineer' },
  });
  const projectLimit = limitProject.json?.project?.id;
  let accepted = 0;
  let firstRefusal = null;
  for (let i = 1; i <= 61; i += 1) {
    const res = await req('POST', `/api/projects/${projectLimit}/data/burst`, {
      cookie: cookieA,
      ip: IP_LIMIT,
      body: { data: { i } },
    });
    if (res.status === 201) accepted += 1;
    else {
      firstRefusal = { at: i, status: res.status, code: res.json?.error?.code, message: res.json?.error?.message };
      break;
    }
  }
  check(
    'exactly 60 writes are accepted from one IP, the 61st is 429 RATE_LIMITED',
    accepted === 60 && firstRefusal?.at === 61 && firstRefusal?.status === 429 && firstRefusal?.code === 'RATE_LIMITED',
    { accepted, firstRefusal },
  );

  const readStillWorks = await req('GET', `/api/projects/${projectLimit}/data/burst?limit=100`, { cookie: cookieA, ip: IP_LIMIT });
  check('reads from the exhausted IP still work (the budget is a write budget)', readStillWorks.status === 200 && readStillWorks.json?.records?.length === 60, {
    status: readStillWorks.status,
    records: readStillWorks.json?.records?.length,
  });

  const crossSiteAfterExhaustion = await req('POST', `/api/projects/${projectLimit}/data/burst`, {
    cookie: cookieA,
    ip: IP_LIMIT,
    origin: 'https://evil.example',
    body: { data: { i: 999 } },
  });
  check(
    'a cross-site write is still 403 — not 429 — once the budget is spent (CSRF runs first)',
    crossSiteAfterExhaustion.status === 403,
    { status: crossSiteAfterExhaustion.status, code: crossSiteAfterExhaustion.json?.error?.code },
  );

  /* ------------------------------------------------------------------ */
  section('10. Summary');
  /* ------------------------------------------------------------------ */

  console.log(`\nCache-Control: no-store present on ${noStoreOk}/${noStoreChecked} API responses.`);
  check('every API response carried Cache-Control: no-store', noStoreOk === noStoreChecked, {
    ok: noStoreOk,
    checked: noStoreChecked,
  });
  console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
  if (fail > 0) console.log(`FAILED CHECKS:\n  - ${failures.join('\n  - ')}`);
  await sql.end({ timeout: 5 });
  process.exitCode = fail === 0 ? 0 : 1;
}

main().catch(async (err) => {
  console.error('PROBE CRASHED', err);
  await sql.end({ timeout: 1 }).catch(() => {});
  process.exitCode = 2;
});
