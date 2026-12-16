// S15-06 browser probe — the public page in a real Chromium, over CDP.
//
//   BASE=http://127.0.0.1:3106 node scripts/s15-06-browser.mjs --out docs/evidence/s15-06-browser.log
//
// The HTTP probe (scripts/s15-06-dod.mjs) proves the server contract. Four things
// it cannot prove need a browser, and this script is only about those:
//
//   1. DoD "public page keeps its state across a refresh" — the app's own
//      storage writes must be persisted by the parent under
//      `atoms_public_storage:<slug>` and restored into the sandbox after a reload;
//   2. DoD "two different slugs never bleed into each other" — one Chromium
//      profile, two published apps, state written in A must be invisible in B and
//      must survive the round trip back to A;
//   3. the sandbox is really opaque (`window.origin === 'null'`, no
//      same-origin allowance) and the iframe really carries the strict CSP;
//   4. the page mounts no workspace API: zero `/api/*` requests while loading.
//
// Driving note: a `sandbox`ed srcdoc iframe without `allow-same-origin` is
// rendered as an out-of-process frame (its own "iframe" target), so it is NOT in
// the page's `Page.getFrameTree`. The script therefore turns on
// `Target.setAutoAttach({flatten:true})` and evaluates inside the attached frame
// session; `window.origin` coming back as "null" is itself part of the evidence.
//
// No browser is left behind: it runs on its own throwaway profile, is closed with
// `Browser.close`, and the profile directory is deleted afterwards.

import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const BASE = (process.env.BASE ?? 'http://127.0.0.1:3106').replace(/\/$/, '');
const OUT = arg('out', '');
const PORT = Number(arg('port', '9334'));
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PROFILE = arg('profile', 'E:/Hermes/profiles/backend-forge/cache/scratch/s15-06/chrome-profile');
/** The authoring workspace's bucket prefix: the public page must never create one. */
const PREVIEW_PREFIX = 'atoms_preview_storage:';

if (OUT) {
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, '');
}
function log(line = '') {
  console.log(line);
  if (OUT) appendFileSync(OUT, `${line}\n`);
}
let failures = 0;
function check(name, ok, detail = '') {
  log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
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
/* 1. Fixtures over the real API: two published apps, same source files */
/* ------------------------------------------------------------------ */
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

log('S15-06 browser probe — the public page in Chromium over CDP');
log(`Base URL: ${BASE}`);
log(`Browser:  ${CHROME}`);
log(`Started:  ${new Date().toISOString()}`);
log('');

log('=== 1. fixtures: publish two apps from the same source files ===');
const boot = await api('/api/bootstrap', { method: 'POST' });
check('POST /api/bootstrap -> 200', boot.status === 200, `status=${boot.status}`);
const projects = boot.json?.projects ?? [];
const crewboard = projects.find((p) => p.seedKey === 'crewboard') ?? projects[0];
const detailA = await api(`/api/projects/${crewboard.id}`);
const filesA = detailA.json?.files ?? {};
check('crewboard files loaded', typeof filesA['index.html'] === 'string' && filesA['index.html'].includes('Crewboard'));

const pubA = await api(`/api/projects/${crewboard.id}/publish`, { method: 'POST', body: JSON.stringify({}) });
const slugA = pubA.json?.publication?.slug;
check('project A published', pubA.status === 200 && typeof slugA === 'string', `slugA=${slugA}`);

const createdB = await api('/api/projects', { method: 'POST', body: JSON.stringify({ title: 'S15-06 Browser B' }) });
const projectB = createdB.json?.project?.id;
const savedB = await api(`/api/projects/${projectB}/files`, {
  method: 'POST',
  body: JSON.stringify({ files: filesA, label: 'same files as A' }),
});
check('project B carries an identical copy of A files', savedB.status === 200, `status=${savedB.status}`);
const pubB = await api(`/api/projects/${projectB}/publish`, { method: 'POST', body: JSON.stringify({}) });
const slugB = pubB.json?.publication?.slug;
check('project B published with its own slug', pubB.status === 200 && slugB !== slugA, `slugB=${slugB}`);
log(`URL A: ${BASE}/p/${slugA}`);
log(`URL B: ${BASE}/p/${slugB}`);
log('');

/* ------------------------------------------------------------------ */
/* 2. Launch Chromium on a throwaway profile                            */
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

const target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`, { cache: 'no-store' })).json()).find(
  (entry) => entry.type === 'page',
);
check('a page target is available', Boolean(target), target?.url);

/* ------------------------------------------------------------------ */
/* 3. A small CDP client that also drives the out-of-process frame      */
/* ------------------------------------------------------------------ */
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true });
  socket.addEventListener('error', reject, { once: true });
});

let nextId = 1;
const pending = new Map();
/** Session of the sandboxed frame target; dropped on every navigation. */
let frameSession = null;
const pageRequests = [];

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
      // `connect-src 'none'` should mean the frame makes no request at all; watch
      // it anyway so a regression would be visible rather than assumed away.
      send('Network.enable', {}, sessionId).catch(() => {});
    }
  }
  if (message.method === 'Target.detachedFromTarget' && message.params.sessionId === frameSession) {
    frameSession = null;
  }
  if (message.method === 'Network.requestWillBeSent') pageRequests.push(message.params.request.url);
});

function send(method, params = {}, sessionId) {
  const id = nextId++;
  const payload = { id, method, params };
  if (sessionId) payload.sessionId = sessionId;
  return new Promise((resolve, reject) => {
    pending.set(id, (message) =>
      message.error ? reject(new Error(`${method}: ${message.error.message}`)) : resolve(message.result),
    );
    socket.send(JSON.stringify(payload));
  });
}

async function evaluate(expression, sessionId) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
  if (result.exceptionDetails) {
    return { error: result.exceptionDetails.exception?.description ?? result.exceptionDetails.text };
  }
  return { value: result.result.value };
}

await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
// Required to reach a sandboxed srcdoc frame: it is an out-of-process target.
await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });

async function navigate(url) {
  frameSession = null;
  await send('Page.navigate', { url });
  await waitFor(async () => (await evaluate('document.readyState')).value === 'complete', 30000, `load of ${url}`);
}

/** Run an expression inside the sandboxed app frame (not the host page). */
async function inFrame(expression) {
  const sessionId = await waitFor(() => frameSession, 20000, 'the sandboxed frame target');
  return evaluate(expression, sessionId);
}

/** The Crewboard app has booted once a status pill exists. */
async function appStatus() {
  const result = await inFrame(
    `(() => {
      const card = document.querySelector('.card');
      if (!card) return null;
      const pill = card.querySelector('.st');
      return JSON.stringify({
        status: pill ? pill.textContent.trim() : null,
        talks: document.querySelectorAll('.card').length,
        origin: window.origin
      });
    })()`,
  );
  if (result.error || !result.value) return null;
  return JSON.parse(result.value);
}

/** Host-page view: what the public page persisted, and how the frame is set up. */
async function pageState() {
  const result = await evaluate(
    `(() => {
      const keys = Object.keys(localStorage);
      const frame = document.querySelector('[data-testid="public-frame"]');
      const srcdoc = frame ? (frame.getAttribute('srcdoc') || '') : '';
      return JSON.stringify({
        keys,
        framePresent: Boolean(frame),
        sandbox: frame ? frame.getAttribute('sandbox') : null,
        srcdocLength: srcdoc.length,
        hasCsp: srcdoc.includes('Content-Security-Policy'),
        cspStrict: srcdoc.includes("default-src 'none'") && srcdoc.includes("connect-src 'none'"),
        topbarText: document.querySelector('[data-testid="public-topbar"]')?.textContent ?? '',
        versionBadge: document.querySelector('[data-testid="public-version"]')?.textContent ?? ''
      });
    })()`,
  );
  if (result.error || !result.value) throw new Error(`host page state unavailable: ${result.error}`);
  return JSON.parse(result.value);
}

try {
  /* ---------------------------------------------------------------- */
  log('=== 3. /p/slugA: sandbox, CSP, opaque origin, no workspace API ===');
  pageRequests.length = 0;
  await navigate(`${BASE}/p/${slugA}`);
  const first = await waitFor(appStatus, 30000, 'the public app to boot in the sandbox');
  check('the published app really runs inside the frame', Boolean(first.status), `status=${first.status} talks=${first.talks}`);
  check('frame origin is opaque ("null")', first.origin === 'null', `window.origin=${first.origin}`);

  const initial = await pageState();
  check('the iframe is present', initial.framePresent);
  check('sandbox has no same-origin allowance', !(initial.sandbox ?? '').includes('allow-same-origin'), `sandbox="${initial.sandbox}"`);
  check('sandbox still allows scripts', (initial.sandbox ?? '').includes('allow-scripts'), `sandbox="${initial.sandbox}"`);
  check(
    "srcDoc carries the strict CSP (default-src 'none', connect-src 'none')",
    initial.hasCsp && initial.cspStrict,
    `srcdoc bytes=${initial.srcdocLength} strict=${initial.cspStrict}`,
  );
  check(
    '40px top bar shows the title and the live version badge',
    initial.topbarText.includes('Crewboard') && /v\d+/.test(initial.versionBadge),
    `badge="${initial.versionBadge}"`,
  );
  check(
    'no /api/* request from the host page',
    pageRequests.every((url) => !url.includes('/api/')),
    `host requests=${pageRequests.length}`,
  );
  log(`host requests: ${JSON.stringify(pageRequests.map((url) => url.replace(BASE, '')))}`);

  /* ---------------------------------------------------------------- */
  log('');
  log('=== 4. DoD: state written inside the app survives a refresh ===');
  const before = first.status;
  const clicked = await inFrame(
    `(() => { const card = document.querySelector('.card'); if (!card) return 'no-card'; card.click(); return 'clicked'; })()`,
  );
  check('clicked a talk card inside the sandbox', clicked.value === 'clicked', `result=${clicked.value ?? clicked.error}`);
  await sleep(500);
  const afterClick = await appStatus();
  check('the app really changed state', afterClick.status !== before, `${before} -> ${afterClick.status}`);

  const persisted = await pageState();
  const publicKey = `atoms_public_storage:${slugA}`;
  check('state persisted under atoms_public_storage:<slugA>', persisted.keys.includes(publicKey), `keys=${JSON.stringify(persisted.keys)}`);
  check(
    'the public browser profile holds no author preview bucket',
    persisted.keys.every((key) => !key.startsWith(PREVIEW_PREFIX)),
    `keys=${JSON.stringify(persisted.keys)}`,
  );
  const storedRaw = await evaluate(`localStorage.getItem(${JSON.stringify(publicKey)})`);
  check(
    'the persisted seed is JSON holding a local bucket',
    typeof storedRaw.value === 'string' && storedRaw.value.includes('"local"'),
    `bytes=${storedRaw.value?.length ?? 0}`,
  );

  frameSession = null;
  await send('Page.reload', { ignoreCache: true });
  await sleep(700);
  const afterReload = await waitFor(appStatus, 30000, 'the app to boot again after the reload');
  check(
    'DoD#1 refresh keeps the public state',
    afterReload.status === afterClick.status,
    `before reload=${afterClick.status} after reload=${afterReload.status}`,
  );
  check(
    'the restored value is the stored one, not the shipped seed',
    afterReload.status !== before,
    `seed=${before} after reload=${afterReload.status}`,
  );
  check('the restored frame is still opaque', afterReload.origin === 'null', `window.origin=${afterReload.origin}`);

  // `connect-src 'none'` must be enforced, not merely present in the meta tag:
  // a fetch from inside the app has to fail, so the published page can never talk
  // to the workspace API (or anything else) even if its own code tried.
  const blocked = await inFrame(
    `(async () => { try { const r = await fetch(${JSON.stringify(`${BASE}/api/health`)}); return 'ALLOWED:' + r.status; } catch (err) { return 'BLOCKED:' + (err && err.name); } })()`,
  );
  check(
    "the frame cannot reach the workspace API (connect-src 'none')",
    String(blocked.value ?? '').startsWith('BLOCKED'),
    `result=${blocked.value ?? blocked.error}`,
  );

  /* ---------------------------------------------------------------- */
  log('');
  log('=== 5. DoD: a second slug neither sees nor clobbers that state ===');
  await navigate(`${BASE}/p/${slugB}`);
  const onB = await waitFor(appStatus, 30000, 'the second public app to boot');
  check('B boots with its own fresh seed', onB.status !== afterReload.status, `A=${afterReload.status} B=${onB.status}`);

  const clickedB = await inFrame(
    `(() => { const card = document.querySelector('.card'); if (!card) return 'no-card'; card.click(); return 'clicked'; })()`,
  );
  check('clicked a card in B too, so both buckets hold state', clickedB.value === 'clicked', `result=${clickedB.value ?? clickedB.error}`);
  await sleep(500);
  const afterClickB = await appStatus();
  check('B changed its own state', afterClickB.status !== onB.status, `${onB.status} -> ${afterClickB.status}`);

  const stateB = await pageState();
  const keyB = `atoms_public_storage:${slugB}`;
  check('both slugs own a bucket', stateB.keys.includes(publicKey) && stateB.keys.includes(keyB), `keys=${JSON.stringify(stateB.keys)}`);
  check('still no author preview bucket', stateB.keys.every((key) => !key.startsWith(PREVIEW_PREFIX)), `keys=${JSON.stringify(stateB.keys)}`);
  const rawAAfterB = await evaluate(`localStorage.getItem(${JSON.stringify(publicKey)})`);
  const rawB = await evaluate(`localStorage.getItem(${JSON.stringify(keyB)})`);
  check(
    'working in B left the A bucket byte-identical',
    rawAAfterB.value === storedRaw.value,
    `A bytes=${storedRaw.value?.length} before and after B`,
  );
  check(
    "B wrote into its own bucket, not A's",
    typeof rawB.value === 'string' && rawB.value.includes('"local"') && rawB.value.length > 0,
    `A bytes=${storedRaw.value?.length} B bytes=${rawB.value?.length}`,
  );

  await navigate(`${BASE}/p/${slugA}`);
  const backOnA = await waitFor(appStatus, 30000, 'A to boot again');
  check(
    'DoD#2 A still shows A state after the round trip through B',
    backOnA.status === afterReload.status,
    `A after round trip=${backOnA.status}, expected ${afterReload.status}`,
  );

  await navigate(`${BASE}/p/${slugB}`);
  const bAgain = await waitFor(appStatus, 30000, 'B to boot again');
  check('B still shows its own state', bAgain.status === afterClickB.status, `B again=${bAgain.status}, expected ${afterClickB.status}`);

  /* ---------------------------------------------------------------- */
  log('');
  log('=== 6. an unpublished slug is a 404 for the same browser ===');
  const unpublish = await api(`/api/projects/${crewboard.id}/publish`, { method: 'DELETE' });
  check('DELETE /publish -> 200', unpublish.status === 200, `status=${unpublish.status}`);
  frameSession = null;
  await send('Page.navigate', { url: `${BASE}/p/${slugA}` });
  await waitFor(async () => (await evaluate('document.readyState')).value === 'complete', 30000, 'the 404 document');
  await sleep(500);
  const gone = await evaluate(
    `JSON.stringify({ frame: Boolean(document.querySelector('[data-testid="public-frame"]')), text: (document.body?.innerText ?? '').slice(0, 120) })`,
  );
  const goneState = JSON.parse(gone.value);
  check('no app frame is served for the unpublished slug', !goneState.frame, `frame=${goneState.frame}`);
  check(
    'the visitor sees a 404 page',
    /404|could not be found/i.test(goneState.text),
    `body="${goneState.text.replace(/\n/g, ' | ')}"`,
  );
} catch (err) {
  // A thrown probe is a failed probe: the cleanup block must never turn it into a
  // silent "ALL PASS".
  check('probe ran to the end without throwing', false, err?.stack ?? String(err));
} finally {
  log('');
  log('=== cleanup ===');
  try {
    const browserVersion = await (await fetch(`http://127.0.0.1:${PORT}/json/version`, { cache: 'no-store' })).json();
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
  log(`checks failed: ${failures}`);
  log(failures === 0 ? 'RESULT: ALL PASS' : 'RESULT: FAILURES PRESENT');
  log(`Finished: ${new Date().toISOString()}`);
  process.exit(failures === 0 ? 0 : 1);
}
