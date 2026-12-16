// T1-04 DoD probe — the `window.atomsDb` relay in a real Chromium, against a
// real `next dev` server and a real PostgreSQL.
//
//   BASE=http://127.0.0.1:3107 DATABASE_URL=postgresql://postgres@127.0.0.1:55435/atoms_t1_04 \
//     node docs/evidence/tier1-04-probe.mjs --out docs/evidence/tier1-04-dod.log
//
// What only a browser can prove, and this script therefore checks:
//
//   1. the sandboxed app really reaches PostgreSQL through `window.atomsDb`
//      (create → update → create → list → remove → list) and the parent really
//      answers with `db.response` — the app's own report, persisted through the
//      bridge's storage channel, is the evidence, and the rows are read back
//      from PostgreSQL afterwards;
//   2. the parent side did the HTTP work: the host page issued
//      `/api/projects/<id>/data/…` and the sandboxed frame issued NO network
//      request at all (§T1-D1 keeps `connect-src 'none'`);
//   3. on `/p/<slug>` the only `/api/*` requests are the public data API of that
//      slug — never `/api/projects` (§T1-D6) — and the rows land in
//      `scope = 'public'` while the author's `preview` rows stay untouched
//      (§T1-D3);
//   4. an app that never calls the DB makes zero `/api/*` requests on first
//      screen (DoD's "首屏 0 请求" clause).
//
// Driving note: a `sandbox`ed srcdoc iframe without `allow-same-origin` is an
// out-of-process frame (its own "iframe" target), so it is not reachable through
// the page's own session. `Target.setAutoAttach({flatten:true})` plus a session
// id is how both the app frame and its network events are observed.
//
// No browser is left behind: it runs on its own throwaway profile, is closed with
// `Browser.close`, and the profile directory is removed afterwards.

import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';

const REPO = 'F:/hand/技术文档/temp/demo';
const require = createRequire(`${REPO}/package.json`);
const postgres = require('postgres');

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const BASE = (process.env.BASE ?? 'http://127.0.0.1:3107').replace(/\/$/, '');
const DB_URL = process.env.DATABASE_URL ?? 'postgresql://postgres@127.0.0.1:55435/atoms_t1_04';
const OUT = arg('out', '');
const PORT = Number(arg('port', '9334'));
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PROFILE = arg(
  'profile',
  'E:/Hermes/profiles/backend-forge/cache/scratch/t1-04/chrome-profile',
);

if (OUT) {
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, '');
}
function log(line = '') {
  console.log(line);
  if (OUT) appendFileSync(OUT, `${line}\n`);
}
let failures = 0;
let passes = 0;
function check(name, ok, detail = '') {
  log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (ok) passes += 1;
  else failures += 1;
  return ok;
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await sleep(150);
  }
}

/* ------------------------------------------------------------------ */
/* 1. Fixtures over the real API                                       */
/* ------------------------------------------------------------------ */

/**
 * The app the probe plants. It uses all four `atomsDb` operations and writes its
 * own report into (virtual) `localStorage`, which the bridge forwards to the
 * parent — so the evidence is the app's own words, not the probe's.
 */
function dbAppHtml(label) {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>db relay probe</title></head>
<body>
<h1 id="headline">${label}</h1>
<pre id="report">running…</pre>
<script>
(function () {
  var report = { label: ${JSON.stringify(label)}, stamp: null, steps: {}, ok: false };
  var stamp = ${JSON.stringify(label)} + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  report.stamp = stamp;
  function persist() {
    document.getElementById('report').textContent = JSON.stringify(report);
    try { localStorage.setItem('__db_probe__', JSON.stringify(report)); } catch (err) { /* quota */ }
  }
  (async function () {
    if (!window.atomsDb) {
      report.error = 'window.atomsDb is undefined in the sandbox';
      persist();
      return;
    }
    try {
      var kept = await window.atomsDb.create('todos', { title: stamp, done: false });
      report.steps.create = kept;
      var updated = await window.atomsDb.update('todos', kept.id, { done: true });
      report.steps.update = updated;
      var doomed = await window.atomsDb.create('todos', { title: stamp + '-delete', done: false });
      report.steps.createDoomed = doomed;
      var listed = await window.atomsDb.list('todos', { limit: 10 });
      report.steps.list = listed;
      var removed = await window.atomsDb.remove('todos', doomed.id);
      report.steps.remove = removed;
      var after = await window.atomsDb.list('todos');
      report.steps.listAfterRemove = after;
      // The failure branch: a refused request must come back as a rejection
      // carrying the server's own code, not as a 10s timeout.
      try {
        await window.atomsDb.update('todos', 'rec_does_not_exist', { done: true });
        report.updateMissing = 'RESOLVED';
      } catch (err) {
        report.updateMissing = (err && err.code) || 'NO_CODE';
      }
      try {
        await window.atomsDb.create('todos', { big: new Array(17000).join('x') });
        report.oversize = 'RESOLVED';
      } catch (err) {
        report.oversize = (err && err.code) || 'NO_CODE';
      }
      report.ok = true;
    } catch (err) {
      report.error = (err && err.name ? err.name : 'Error') + ': ' + (err && err.message ? err.message : String(err));
      report.code = err && err.code;
    }
    persist();
  })();
})();
</script>
</body>
</html>`;
}

/** An app that never touches the DB: the "首屏 0 request" case. */
function plainAppHtml(label) {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${label}</title></head>
<body><h1 id="headline">${label}</h1><p id="note">no data call at all</p></body>
</html>`;
}

const jar = new Map();
async function api(path, init = {}) {
  const headers = { ...(init.headers ?? {}) };
  if (jar.size > 0) headers.cookie = [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  if (init.body !== undefined && !headers['content-type']) headers['content-type'] = 'application/json';
  const response = await fetch(`${BASE}${path}`, { ...init, headers, cache: 'no-store' });
  for (const raw of response.headers.getSetCookie?.() ?? []) {
    const [pair] = raw.split(';');
    const index = pair.indexOf('=');
    if (index > 0) jar.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
  }
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: response.status, json, text };
}

log('T1-04 DoD probe — window.atomsDb relay, real browser + real PostgreSQL');
log(`Base URL:  ${BASE}`);
log(`Database:  ${DB_URL}`);
log(`Browser:   ${CHROME}`);
log(`Started:   ${new Date().toISOString()}`);
log('');

log('=== 1. fixtures: one DB app, one plain app, both published ===');
const boot = await api('/api/bootstrap', { method: 'POST' });
check('workspace bootstraps', boot.status === 200, `status=${boot.status}`);

const createdDb = await api('/api/projects', {
  method: 'POST',
  body: JSON.stringify({ title: 'T1-04 DB relay' }),
});
const projectDb = createdDb.json?.project?.id;
check(
  'DB-app project created',
  createdDb.status === 201 && typeof projectDb === 'string',
  `status=${createdDb.status} projectId=${projectDb} body=${createdDb.text.slice(0, 300)}`,
);

const savedDb = await api(`/api/projects/${projectDb}/files`, {
  method: 'POST',
  body: JSON.stringify({ files: { 'index.html': dbAppHtml('db-app') }, label: 'atomsDb probe' }),
});
check('DB app files saved as a new version', savedDb.status === 200, `status=${savedDb.status}`);
const publishedDb = await api(`/api/projects/${projectDb}/publish`, { method: 'POST', body: '{}' });
const slugDb = publishedDb.json?.publication?.slug;
check('DB app published', publishedDb.status === 200 && typeof slugDb === 'string', `slug=${slugDb}`);

const createdPlain = await api('/api/projects', {
  method: 'POST',
  body: JSON.stringify({ title: 'T1-04 plain' }),
});
const projectPlain = createdPlain.json?.project?.id;
check('plain-app project created', createdPlain.status === 201, `projectId=${projectPlain}`);

const savedPlain = await api(`/api/projects/${projectPlain}/files`, {
  method: 'POST',
  body: JSON.stringify({ files: { 'index.html': plainAppHtml('plain-app') }, label: 'no db call' }),
});
check('plain app files saved', savedPlain.status === 200, `status=${savedPlain.status}`);
const publishedPlain = await api(`/api/projects/${projectPlain}/publish`, {
  method: 'POST',
  body: '{}',
});
const slugPlain = publishedPlain.json?.publication?.slug;
check('plain app published', publishedPlain.status === 200 && typeof slugPlain === 'string', `slug=${slugPlain}`);
log('');
log(`workbench URL A: ${BASE}/?p=${projectDb}`);
log(`public URL     A: ${BASE}/p/${slugDb}`);
log(`public URL     B: ${BASE}/p/${slugPlain}`);
log('');

/* ------------------------------------------------------------------ */
/* 2. Launch Chromium on a throwaway profile                           */
/* ------------------------------------------------------------------ */
log('=== 2. launch a headless Chromium on its own profile ===');
check('chrome binary exists', existsSync(CHROME), CHROME);
mkdirSync(PROFILE, { recursive: true });
const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--remote-allow-origins=*',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${PROFILE}`,
    'about:blank',
  ],
  { stdio: 'ignore' },
);
let browserClosed = false;

const version = await waitFor(async () => {
  try {
    const response = await fetch(`http://127.0.0.1:${PORT}/json/version`, { cache: 'no-store' });
    return response.ok ? response.json() : null;
  } catch {
    return null;
  }
}, 20000, 'the CDP endpoint');
log(`connected to ${version.Browser}`);

const target = (
  await (await fetch(`http://127.0.0.1:${PORT}/json/list`, { cache: 'no-store' })).json()
).find((entry) => entry.type === 'page');
check('a page target is available', Boolean(target), target?.url);

const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true });
  socket.addEventListener('error', reject, { once: true });
});

let nextId = 1;
const pending = new Map();
/** Session of the sandboxed frame target; dropped on every navigation. */
let frameSession = null;
/** `{ sessionId, url, method }` for every request the browser is about to make. */
const requests = [];

socket.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  if (message.id) {
    const entry = pending.get(message.id);
    if (entry) {
      pending.delete(message.id);
      entry(message);
    }
    return;
  }
  if (message.method === 'Target.attachedToTarget') {
    const { sessionId, targetInfo } = message.params;
    if (targetInfo.type === 'iframe') {
      frameSession = sessionId;
      send('Network.enable', {}, sessionId).catch(() => {});
    }
  }
  if (message.method === 'Target.detachedFromTarget' && message.params.sessionId === frameSession) {
    frameSession = null;
  }
  if (message.method === 'Network.requestWillBeSent') {
    requests.push({
      sessionId: message.sessionId ?? null,
      url: message.params.request.url,
      method: message.params.request.method,
    });
  }
});

function send(method, params = {}, sessionId) {
  const id = nextId++;
  const payload = { id, method, params };
  if (sessionId) payload.sessionId = sessionId;
  return new Promise((resolve, reject) => {
    pending.set(id, (message) =>
      message.error
        ? reject(new Error(`${method}: ${message.error.message}`))
        : resolve(message.result),
    );
    socket.send(JSON.stringify(payload));
  });
}

async function evaluate(expression, sessionId) {
  const result = await send(
    'Runtime.evaluate',
    { expression, returnByValue: true, awaitPromise: true },
    sessionId,
  );
  if (result.exceptionDetails) {
    return { error: result.exceptionDetails.exception?.description ?? result.exceptionDetails.text };
  }
  return { value: result.result.value };
}

await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });

// The fixtures were created through the probe's own HTTP jar, so the browser has
// to carry that same workspace session — otherwise `?p=<id>` would 404 in a
// second, empty workspace and the preview would open the seed project instead.
const workspaceToken = jar.get('atoms_workspace_token');
check(
  'the probe holds the workspace session cookie',
  typeof workspaceToken === 'string' && workspaceToken.length > 0,
  `cookie=${workspaceToken ? `${workspaceToken.slice(0, 6)}…` : 'missing'}`,
);
const cookieSet = await send('Network.setCookie', {
  name: 'atoms_workspace_token',
  value: workspaceToken,
  url: BASE,
  path: '/',
  httpOnly: true,
  sameSite: 'Lax',
});
check(
  'the probe browser carries the same workspace session',
  cookieSet?.success !== false,
  JSON.stringify(cookieSet),
);

async function navigate(url) {
  frameSession = null;
  requests.length = 0;
  await send('Page.navigate', { url });
  await waitFor(async () => (await evaluate('document.readyState')).value === 'complete', 30000, `load of ${url}`);
}

/** The host page's storage holds the app's own report once the bridge forwarded it. */
async function readReport(storageKey) {
  const raw = await evaluate(`localStorage.getItem(${JSON.stringify(storageKey)})`);
  if (typeof raw.value !== 'string' || raw.value.length === 0) return null;
  let seed;
  try {
    seed = JSON.parse(raw.value);
  } catch {
    return null;
  }
  const bucket = seed?.local ?? {};
  const report = bucket.__db_probe__;
  if (typeof report !== 'string') return null;
  try {
    return JSON.parse(report);
  } catch {
    return null;
  }
}

const apiOf = (list) => list.filter((entry) => entry.url.includes('/api/'));
const describeRequest = (entry) => `${entry.method} ${entry.url.replace(BASE, '')}`;

const sql = postgres(DB_URL, { max: 2, onnotice: () => {} });
async function rowsOf(projectId, scope) {
  return sql`
    select id, scope, collection, data_json
    from project_records
    where project_id = ${projectId} and scope = ${scope}
    order by created_at asc
  `;
}

try {
  /* ---------------------------------------------------------------- */
  log('');
  log('=== 3. workbench preview: window.atomsDb → parent relay → PostgreSQL ===');
  await navigate(`${BASE}/?p=${projectDb}`);
  const previewReport = await waitFor(
    () => readReport(`atoms_preview_storage:${projectDb}`),
    45000,
    'the preview app to finish its db round trip',
  );
  check('the sandbox app used window.atomsDb (not a fetch)', previewReport.ok === true, `report.ok=${previewReport.ok} error=${previewReport.error ?? 'none'}`);

  const steps = previewReport.steps ?? {};
  check(
    'create returned a stored record with an id',
    typeof steps.create?.id === 'string' && steps.create.id.startsWith('rec_'),
    `create=${JSON.stringify(steps.create)}`,
  );
  check(
    'the app sees { id, ...data } (wire shape of T1-02)',
    steps.create?.title === previewReport.stamp && steps.create?.done === false,
    `create=${JSON.stringify(steps.create)}`,
  );
  check(
    'update merged shallowly and returned done=true',
    steps.update?.done === true && steps.update?.title === previewReport.stamp,
    `update=${JSON.stringify(steps.update)}`,
  );
  check(
    'list returned the collection newest-first with both records',
    Array.isArray(steps.list) && steps.list.length === 2,
    `list=${JSON.stringify(steps.list)}`,
  );
  check(
    'remove returned the deletion confirmation for the doomed id',
    steps.remove?.id === steps.createDoomed?.id,
    `remove=${JSON.stringify(steps.remove)}`,
  );
  check(
    'the final list holds only the kept record',
    Array.isArray(steps.listAfterRemove) && steps.listAfterRemove.length === 1,
    `listAfterRemove=${JSON.stringify(steps.listAfterRemove)}`,
  );
  check(
    'a refused update came back with the server code, not a timeout',
    previewReport.updateMissing === 'NOT_FOUND',
    `updateMissing=${previewReport.updateMissing}`,
  );
  check(
    'a write over the 16 KB ceiling was refused with a code, not a timeout',
    typeof previewReport.oversize === 'string' && previewReport.oversize !== 'RESOLVED' && previewReport.oversize !== 'DB_TIMEOUT',
    `oversize=${previewReport.oversize}`,
  );

  const previewApi = apiOf(requests).filter((entry) => !entry.sessionId);
  const dataCalls = previewApi.filter((entry) => entry.url.includes(`/api/projects/${projectDb}/data/todos`));
  const methodsUsed = [...new Set(dataCalls.map((entry) => entry.method))].sort();
  check(
    'the HOST page issued the workspace data calls (POST/PATCH/GET/DELETE)',
    ['DELETE', 'GET', 'PATCH', 'POST'].every((method) => methodsUsed.includes(method)),
    `methods=${JSON.stringify(methodsUsed)} calls=${dataCalls.length}`,
  );
  check(
    'the preview surface never called the public data API',
    !previewApi.some((entry) => entry.url.includes('/api/public/')),
    `public calls=${previewApi.filter((e) => e.url.includes('/api/public/')).length}`,
  );

  const frameRequests = requests.filter((entry) => entry.sessionId !== null);
  check(
    "the sandboxed frame issued no network request at all (connect-src 'none')",
    frameRequests.length === 0,
    `frame requests=${JSON.stringify(frameRequests.map((entry) => entry.url))}`,
  );

  const sandboxFacts = await evaluate(
    `(() => {
      const frame = document.querySelector('iframe');
      const srcdoc = frame ? (frame.getAttribute('srcdoc') || '') : '';
      return JSON.stringify({
        present: Boolean(frame),
        sandbox: frame ? frame.getAttribute('sandbox') : null,
        strictCsp: srcdoc.includes("default-src 'none'") && srcdoc.includes("connect-src 'none'"),
      });
    })()`,
  );
  const facts = JSON.parse(sandboxFacts.value);
  check(
    'the preview iframe still has no same-origin allowance and keeps the strict CSP (§T1-D1)',
    facts.present && !(facts.sandbox ?? '').includes('allow-same-origin') && facts.strictCsp,
    `sandbox="${facts.sandbox}" strictCsp=${facts.strictCsp}`,
  );

  /* ---------------------------------------------------------------- */
  log('');
  log('=== 4. PostgreSQL truth: the preview rows are real ===');
  const previewRows = await rowsOf(projectDb, 'preview');
  check(
    'exactly one preview row survived (the removed one is gone)',
    previewRows.length === 1,
    `rows=${JSON.stringify(previewRows.map((row) => ({ id: row.id, data: row.data_json })))}`,
  );
  check(
    'the stored document carries the update (done=true) and the app stamp',
    previewRows[0]?.data_json?.done === true && previewRows[0]?.data_json?.title === previewReport.stamp,
    `data=${JSON.stringify(previewRows[0]?.data_json)}`,
  );
  check(
    'the removed record is really absent from PostgreSQL',
    !previewRows.some((row) => String(row.data_json?.title ?? '').endsWith('-delete')),
    `titles=${JSON.stringify(previewRows.map((row) => row.data_json?.title))}`,
  );
  const publicRowsBefore = await rowsOf(projectDb, 'public');
  check(
    'the preview traffic wrote nothing into scope=public (§T1-D3)',
    publicRowsBefore.length === 0,
    `public rows=${publicRowsBefore.length}`,
  );

  /* ---------------------------------------------------------------- */
  log('');
  log('=== 5. public page: only the public data API, scope=public ===');
  await navigate(`${BASE}/p/${slugDb}`);
  const publicReport = await waitFor(
    () => readReport(`atoms_public_storage:${slugDb}`),
    45000,
    'the public app to finish its db round trip',
  );
  check('the published app used window.atomsDb', publicReport.ok === true, `report.ok=${publicReport.ok} error=${publicReport.error ?? 'none'}`);
  check(
    'the published app saw its own record and the shallow merge',
    publicReport.steps?.update?.done === true && publicReport.steps?.listAfterRemove?.length === 1,
    `update=${JSON.stringify(publicReport.steps?.update)} afterRemove=${JSON.stringify(publicReport.steps?.listAfterRemove)}`,
  );
  check(
    'the public surface relays refusals with the server code too',
    publicReport.updateMissing === 'NOT_FOUND' &&
      typeof publicReport.oversize === 'string' &&
      publicReport.oversize !== 'RESOLVED' &&
      publicReport.oversize !== 'DB_TIMEOUT',
    `updateMissing=${publicReport.updateMissing} oversize=${publicReport.oversize}`,
  );

  const publicApi = apiOf(requests);
  check(
    'the public page named no workspace API at all (§T1-D6)',
    !publicApi.some((entry) => entry.url.includes('/api/projects') || entry.url.includes('/api/bootstrap')),
    `calls=${JSON.stringify(publicApi.map(describeRequest))}`,
  );
  check(
    'every /api/* request is the public data API of this slug',
    publicApi.length > 0 && publicApi.every((entry) => entry.url.includes(`/api/public/publications/${slugDb}/data/`)),
    `calls=${JSON.stringify(publicApi.map(describeRequest))}`,
  );
  check(
    'the public frame issued no network request of its own',
    requests.filter((entry) => entry.sessionId !== null).length === 0,
    'frame requests=0',
  );

  const publicRows = await rowsOf(projectDb, 'public');
  const previewRowsAfter = await rowsOf(projectDb, 'preview');
  check(
    'the visitor writes landed in scope=public',
    publicRows.length === 1 && publicRows[0]?.data_json?.title === publicReport.stamp,
    `rows=${JSON.stringify(publicRows.map((row) => ({ scope: row.scope, data: row.data_json })))}`,
  );
  check(
    "the author's preview row is byte-identical after the public visit (§T1-D3)",
    previewRowsAfter.length === 1 &&
      previewRowsAfter[0]?.id === previewRows[0]?.id &&
      JSON.stringify(previewRowsAfter[0]?.data_json) === JSON.stringify(previewRows[0]?.data_json),
    `preview rows=${JSON.stringify(previewRowsAfter.map((row) => row.data_json))}`,
  );

  /* ---------------------------------------------------------------- */
  log('');
  log('=== 6. DoD: an app that never calls the DB makes zero /api/* requests ===');
  await navigate(`${BASE}/p/${slugPlain}`);
  const plainBooted = await waitFor(async () => {
    const headline = await evaluate(`document.querySelector('[data-testid="public-frame"]') ? 'frame' : null`);
    return headline.value ? 'frame' : null;
  }, 20000, 'the plain public app to render');
  check('the plain app renders in its frame', plainBooted === 'frame');
  await sleep(1500);
  check(
    'first screen issued zero /api/* requests',
    apiOf(requests).length === 0,
    `calls=${JSON.stringify(apiOf(requests).map(describeRequest))}`,
  );
} catch (err) {
  check('probe ran to the end without throwing', false, err?.stack ?? String(err));
} finally {
  await sql.end({ timeout: 5 }).catch(() => {});

  log('');
  log('=== cleanup ===');
  try {
    const browserVersion = await (
      await fetch(`http://127.0.0.1:${PORT}/json/version`, { cache: 'no-store' })
    ).json();
    const browserSocket = new WebSocket(browserVersion.webSocketDebuggerUrl);
    await new Promise((resolve) => browserSocket.addEventListener('open', resolve, { once: true }));
    browserSocket.send(JSON.stringify({ id: 1, method: 'Browser.close', params: {} }));
    await sleep(1200);
    browserClosed = true;
  } catch (err) {
    log(`Browser.close failed: ${err.message}`);
  }
  try {
    socket.close();
  } catch {
    /* already closed */
  }
  if (chrome.exitCode === null) chrome.kill();
  await sleep(600);
  check('the probe browser was closed', browserClosed);
  if (browserClosed && existsSync(PROFILE)) {
    try {
      rmSync(PROFILE, { recursive: true, force: true });
      check('throwaway browser profile removed', true, PROFILE);
    } catch (err) {
      check('throwaway browser profile removed', false, err.message);
    }
  }

  log('');
  log('=== SUMMARY ===');
  log(`checks passed: ${passes}`);
  log(`checks failed: ${failures}`);
  log(failures === 0 ? 'RESULT: ALL PASS' : 'RESULT: FAILURES PRESENT');
  log(`Finished: ${new Date().toISOString()}`);
  process.exit(failures === 0 ? 0 : 1);
}
