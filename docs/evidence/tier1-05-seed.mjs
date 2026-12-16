// T1-05 probe — seed a real project in PostgreSQL through the REAL REST surface,
// so the `Data` panel has something honest to show in a real browser.
//
//   node seed.mjs            (BASE defaults to http://127.0.0.1:3116)
//
// It creates its own project ("T1-05 Data panel probe") instead of touching the
// seeded fixtures, writes 3 + 2 records into the PREVIEW domain, publishes the
// project, then writes 2 records into the PUBLIC domain through the visitor API.
// The two domains therefore hold different data, which is exactly the property
// the panel has to keep apart (§T1-D3).

const BASE = (process.env.BASE ?? 'http://127.0.0.1:3116').replace(/\/$/, '');
const ORIGIN = BASE;

let cookie = '';

function headers(extra = {}) {
  return {
    Accept: 'application/json',
    Origin: ORIGIN,
    Referer: `${ORIGIN}/`,
    ...(cookie ? { Cookie: cookie } : {}),
    ...extra,
  };
}

async function call(method, path, body) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: headers(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookie = response.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  const text = await response.text();
  let payload = null;
  try {
    payload = text.length ? JSON.parse(text) : null;
  } catch {
    payload = { raw: text.slice(0, 200) };
  }
  return { status: response.status, body: payload, cacheControl: response.headers.get('cache-control') };
}

function must(label, result, expected) {
  const ok = result.status === expected;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label} -> ${result.status}${ok ? '' : ` (expected ${expected})`}`);
  if (!ok) {
    console.log(JSON.stringify(result.body, null, 2));
    process.exit(1);
  }
  return result.body;
}

const boot = must('POST /api/bootstrap', await call('POST', '/api/bootstrap'), 200);
console.log(`     workspace=${boot.workspaceId} projects=${boot.projects.length}`);

const created = must(
  'POST /api/projects',
  await call('POST', '/api/projects', { title: 'T1-05 Data panel probe' }),
  201,
);
const projectId = created.project.id;
console.log(`     project=${projectId} version=${created.version?.number}`);

const previewTodos = [
  { title: 'Buy milk', done: false, priority: 'low' },
  { title: 'Ship tier 1', done: true, priority: 'high' },
  { title: 'Review Data panel', done: false, priority: 'med' },
];
for (const [index, data] of previewTodos.entries()) {
  const result = await call('POST', `/api/projects/${projectId}/data/todos`, { data });
  must(`POST preview todos #${index + 1}`, result, 201);
}
for (const [index, data] of [{ body: 'first note' }, { body: 'second note' }].entries()) {
  must(
    `POST preview notes #${index + 1}`,
    await call('POST', `/api/projects/${projectId}/data/notes`, { data }),
    201,
  );
}

const published = must(
  'POST /api/projects/:id/publish',
  await call('POST', `/api/projects/${projectId}/publish`, {}),
  200,
);
const slug = published.publication.slug;
console.log(`     slug=${slug}`);

for (const [index, data] of [
  { title: 'Visitor wrote this', done: false, from: 'public' },
  { title: 'Second visitor row', done: true, from: 'public' },
].entries()) {
  must(
    `POST public todos #${index + 1}`,
    await call('POST', `/api/public/publications/${slug}/data/todos`, { data }),
    201,
  );
}

const previewCensus = must(
  'GET /api/projects/:id/data?scope=preview',
  await call('GET', `/api/projects/${projectId}/data?scope=preview`),
  200,
);
const publicCensus = must(
  'GET /api/projects/:id/data?scope=public',
  await call('GET', `/api/projects/${projectId}/data?scope=public`),
  200,
);

console.log(
  `     preview: total=${previewCensus.totalRecords} collections=${JSON.stringify(
    previewCensus.collections.map((entry) => `${entry.collection}:${entry.count}`),
  )}`,
);
console.log(
  `     public : total=${publicCensus.totalRecords} collections=${JSON.stringify(
    publicCensus.collections.map((entry) => `${entry.collection}:${entry.count}`),
  )}`,
);

const previewTodosList = must(
  'GET /api/projects/:id/data/todos?scope=preview&limit=100',
  await call('GET', `/api/projects/${projectId}/data/todos?scope=preview&limit=100`),
  200,
);
console.log(`     todos(preview) rows=${previewTodosList.records.length} limit=${previewTodosList.limit}`);

console.log(
  JSON.stringify({
    projectId,
    slug,
    previewFirstRecordId: previewTodosList.records[0]?.id ?? null,
    cookieForBrowser: cookie,
  }),
);
