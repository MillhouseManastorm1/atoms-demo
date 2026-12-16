// T1-05 browser probe — the workbench `Data` tab driven in a real Chromium over CDP.
//
//   BASE=http://127.0.0.1:3116 node probe.mjs --project <id> --cookie <token> --out <log>
//
// Everything here is what only a browser can show:
//   1. the tab bar really reads `Preview | Code | Versions | Data`;
//   2. clicking `Data` renders the census the *server* returns (counts per
//      collection, the §T1-D5 ceilings) — not a hardcoded fixture;
//   3. the `Preview` / `Public` toggle changes which domain's rows are listed,
//      and neither domain ever shows the other's rows (§T1-D3);
//   4. one-record delete and whole-collection clear really mutate PostgreSQL
//      (the census drops afterwards, and the DB is checked separately);
//   5. the `public` domain offers no destructive control at all;
//   6. every form control in the rendered document has both `id` and `name`
//      (0 a11y warnings), and the console is clean;
//   7. every request the panel makes goes to `/api/projects/<id>/data/**`
//      (§T1-D6) and every response carries `Cache-Control: no-store` (§T1-D5).
//
// Clicks go through `Input.dispatchMouseEvent` (a trusted gesture), and the two
// destructive actions are confirmed through the real `window.confirm` dialog via
// `Page.handleJavaScriptDialog`, so the probe proves the confirmation guard as
// well as the mutation.

import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const BASE = (process.env.BASE ?? 'http://127.0.0.1:3116').replace(/\/$/, '');
const PROJECT = arg('project', '');
const TOKEN = arg('cookie', '');
const OUT = arg('out', '');
const SHOTS = arg('shots', '');
const PORT = Number(arg('port', '9393'));
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PROFILE = arg(
  'profile',
  '.t1-05-chrome-profile',
);

if (!PROJECT) throw new Error('--project is required');
if (!TOKEN) throw new Error('--cookie is required (atoms_workspace_token value)');
if (OUT) {
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, '');
}
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

let failures = 0;
function log(line = '') {
  console.log(line);
  if (OUT) appendFileSync(OUT, `${line}\n`);
}
function pass(label, detail = '') {
  log(`PASS ${label}${detail ? ` — ${detail}` : ''}`);
}
function fail(label, detail = '') {
  failures += 1;
  log(`FAIL ${label}${detail ? ` — ${detail}` : ''}`);
}
function check(label, condition, detail = '') {
  if (condition) pass(label, detail);
  else fail(label, detail);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ---------------------------------- CDP ---------------------------------- */

rmSync(PROFILE, { recursive: true, force: true });
const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${PROFILE}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--window-size=1500,950',
    '--hide-scrollbars',
    'about:blank',
  ],
  { stdio: 'ignore', detached: false },
);

async function endpoint() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      const body = await response.json();
      if (body.webSocketDebuggerUrl) return body.webSocketDebuggerUrl;
    } catch {
      /* not up yet */
    }
    await sleep(250);
  }
  throw new Error('Chrome DevTools endpoint never came up');
}

const wsUrl = await endpoint();
const ws = new WebSocket(wsUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', reject, { once: true });
});

let nextId = 0;
const pending = new Map();
const listeners = new Map();

ws.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(`${message.error.message} (${JSON.stringify(message.error.data ?? {})})`));
    else resolve(message.result);
    return;
  }
  if (message.method) {
    for (const handler of listeners.get(message.method) ?? []) handler(message.params ?? {});
    for (const handler of listeners.get('*') ?? []) handler(message);
  }
});

function on(method, handler) {
  if (!listeners.has(method)) listeners.set(method, []);
  listeners.get(method).push(handler);
}

function send(method, params = {}, sessionId) {
  const id = (nextId += 1);
  const payload = { id, method, params };
  if (sessionId) payload.sessionId = sessionId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify(payload));
  });
}

const consoleErrors = [];
const requests = [];
const responses = new Map();
const badResponses = [];

on('Runtime.consoleAPICalled', (params) => {
  if (params.type !== 'error' && params.type !== 'assert') return;
  const text = (params.args ?? [])
    .map((entry) => entry.value ?? entry.description ?? entry.type)
    .join(' ');
  consoleErrors.push(text.slice(0, 300));
});
on('Runtime.exceptionThrown', (params) => {
  consoleErrors.push(
    `uncaught: ${params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text ?? 'unknown'}`.slice(0, 300),
  );
});
on('Log.entryAdded', (params) => {
  if (params.entry?.level === 'error') consoleErrors.push(`log: ${params.entry.text}`.slice(0, 300));
});
on('Network.requestWillBeSent', (params) => {
  requests.push({ url: params.request.url, method: params.request.method, type: params.type });
});
on('Network.responseReceived', (params) => {
  responses.set(params.response.url + '#' + params.requestId, {
    url: params.response.url,
    status: params.response.status,
    headers: params.response.headers,
  });
  if (params.response.status >= 400) {
    badResponses.push(`${params.response.status} ${params.response.url}`);
  }
});

const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });

async function cmd(method, params = {}) {
  return send(method, params, sessionId);
}

await cmd('Page.enable');
await cmd('Runtime.enable');
await cmd('Log.enable');
await cmd('Network.enable');

/** Auto-accept every `window.confirm` the panel raises, and remember it fired. */
let dialogs = [];
on('Page.javascriptDialogOpening', (params) => {
  dialogs.push(params.message ?? '');
  void cmd('Page.handleJavaScriptDialog', { accept: true }).catch(() => undefined);
});

const host = new URL(BASE).hostname;
await cmd('Network.setCookie', {
  name: 'atoms_workspace_token',
  value: TOKEN,
  domain: host,
  path: '/',
  httpOnly: true,
  sameSite: 'Lax',
});
pass('workspace session cookie planted in the throwaway profile', `domain=${host}`);

async function evaluate(expression) {
  const result = await cmd('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  }
  return result.result?.value;
}

async function waitFor(expression, label, timeout = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      if (await evaluate(expression)) return true;
    } catch {
      /* page still navigating */
    }
    await sleep(120);
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function click(selector) {
  const box = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height };
  })()`);
  if (!box) throw new Error(`cannot click missing element ${selector}`);
  const point = { x: Math.round(box.x), y: Math.round(box.y), button: 'left', clickCount: 1 };
  await cmd('Input.dispatchMouseEvent', { type: 'mousePressed', ...point });
  await cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point });
  await sleep(120);
}

async function shot(name) {
  if (!SHOTS) return;
  const { data } = await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const path = `${SHOTS}/${name}.png`;
  writeFileSync(path, Buffer.from(data, 'base64'));
  log(`     screenshot ${path}`);
}

const text = (selector) =>
  evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    return el ? el.textContent.trim() : null;
  })()`);

const attr = (selector, name) =>
  evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    return el ? el.getAttribute(${JSON.stringify(name)}) : null;
  })()`);

const exists = (selector) => evaluate(`!!document.querySelector(${JSON.stringify(selector)})`);
const count = (selector) => evaluate(`document.querySelectorAll(${JSON.stringify(selector)}).length`);

/* --------------------------------- run ----------------------------------- */

log(`BASE=${BASE} project=${PROJECT}`);
/*
 * `next dev` compiles a route the first time it is requested, and a request that
 * lands mid-compile can be answered by the not-found route. The probe therefore
 * re-navigates until the shell is really there — a cold dev server is a harness
 * detail, not a property of the panel.
 */
let shellUp = false;
for (let attempt = 1; attempt <= 4 && !shellUp; attempt += 1) {
  await cmd('Page.navigate', { url: `${BASE}/?p=${PROJECT}` });
  try {
    await waitFor(`!!document.querySelector('[data-testid="tab-data"]')`, 'the workspace shell', 25000);
    shellUp = true;
  } catch {
    log(`     attempt ${attempt}: shell not up yet (cold dev compile), retrying`);
    await sleep(1500);
  }
}
if (!shellUp) throw new Error('the workspace shell never rendered');
pass('workbench loaded with the planted session', await text('[data-testid="current-version"]'));

/* 1 — the tab bar */
const tabs = await evaluate(`(() => {
  const nav = document.querySelector('[data-testid="tab-data"]')?.closest('nav');
  if (!nav) return null;
  return Array.from(nav.querySelectorAll('button')).map((el) => el.textContent.replace(/\\s+/g, ' ').trim());
})()`);
check('tab bar is Preview | Code | Versions | Data', JSON.stringify(tabs) === JSON.stringify(['Preview', 'Code', 'Versions', 'Data']), JSON.stringify(tabs));

/* 2 — open the Data tab */
check('Data pane is not mounted before the tab is clicked', (await exists('[data-testid="data-pane"]')) === false);
await click('[data-testid="tab-data"]');
await waitFor(`!!document.querySelector('[data-testid="data-pane"]')`, 'the Data pane');
pass('Data tab opened the pane');

await waitFor(`document.querySelectorAll('[data-testid="data-collection"]').length === 2`, 'the preview census (2 collections)');
const collections = await evaluate(`Array.from(document.querySelectorAll('[data-testid="data-collection"]'))
  .map((el) => ({ name: el.getAttribute('data-collection'), count: Number(el.getAttribute('data-count')) }))`);
check(
  'preview census shows notes:2 and todos:3',
  JSON.stringify(collections) === JSON.stringify([{ name: 'notes', count: 2 }, { name: 'todos', count: 3 }]),
  JSON.stringify(collections),
);
const totals = await text('[data-testid="data-totals"]');
check('§T1-D5 ceilings are the server\'s (5/500 records, 2/10 collections)', /^5\/500 records · 2\/10 collections$/.test(totals ?? ''), totals);
check('preview domain is the default', (await attr('[data-testid="data-scope-preview"]', 'aria-pressed')) === 'true');

/* 3 — the first collection is selected and its JSON is rendered */
await waitFor(`document.querySelectorAll('[data-testid="data-record"]').length === 2`, 'the notes rows');
const notesJson = await text('[data-testid="data-record-json"]');
check('records render as JSON, not a flattened row', /"body":\s*"(first|second) note"/.test(notesJson ?? ''), (notesJson ?? '').replace(/\s+/g, ' ').slice(0, 120));

/* 4 — switch collection */
await click('[data-testid="data-collection"][data-collection="todos"]');
await waitFor(`document.querySelectorAll('[data-testid="data-record"]').length === 3`, 'the todos rows');
const todosText = await evaluate(`Array.from(document.querySelectorAll('[data-testid="data-record-json"]')).map((el) => el.textContent).join('\\n')`);
check('todos(local preview) rows are the ones PostgreSQL holds', /Buy milk/.test(todosText) && /Ship tier 1/.test(todosText) && /Review Data panel/.test(todosText));
check('the preview domain never shows a public row', /Visitor wrote this/.test(todosText) === false);

/* 4b — the pane really laid out (a screenshot cannot be trusted, a box cannot lie) */
const geometry = await evaluate(`(() => {
  const box = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height) };
  };
  return {
    pane: box('[data-testid="data-pane"]'),
    aside: box('[data-testid="data-pane"] aside'),
    json: box('[data-testid="data-record-json"]'),
    overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };
})()`);
check(
  'the pane, its collection column and the JSON card all have real geometry',
  geometry.pane.h > 300 && geometry.aside.w > 150 && geometry.json.h > 20 && geometry.json.w > 100,
  JSON.stringify(geometry),
);
check('the Data tab adds no horizontal page overflow', geometry.overflowX <= 0, `overflowX=${geometry.overflowX}px`);
await shot('01-data-preview-todos');

/* 5 — filter (a real key-driven form control, id+name present) */
await click('[data-testid="data-filter"]');
await cmd('Input.insertText', { text: 'Ship' });
await waitFor(`document.querySelectorAll('[data-testid="data-record"]').length === 1`, 'the filtered rows');
const filteredCount = await text('[data-testid="data-record-count"]');
check('filter narrows to the matching record', /^1\/3 shown/.test(filteredCount ?? ''), filteredCount);

/* 6 — the public domain */
await click('[data-testid="data-scope-public"]');
await waitFor(`document.querySelector('[data-testid="data-totals"]').textContent.includes('2/500')`, 'the public census');
const publicCollections = await evaluate(`Array.from(document.querySelectorAll('[data-testid="data-collection"]'))
  .map((el) => ({ name: el.getAttribute('data-collection'), count: Number(el.getAttribute('data-count')) }))`);
check(
  'public census is its own store (todos:2, notes absent)',
  JSON.stringify(publicCollections) === JSON.stringify([{ name: 'todos', count: 2 }]),
  JSON.stringify(publicCollections),
);
const publicTotals = await text('[data-testid="data-totals"]');
check('public totals are 2/500 records · 1/10 collections', /^2\/500 records · 1\/10 collections$/.test(publicTotals ?? ''), publicTotals);
const publicJson = await evaluate(`Array.from(document.querySelectorAll('[data-testid="data-record-json"]')).map((el) => el.textContent).join('\\n')`);
check('public rows are the visitor-written ones', /Visitor wrote this/.test(publicJson) && /Second visitor row/.test(publicJson));
check('the public domain never shows a preview row', /Buy milk/.test(publicJson) === false);
check('the filter was reset by the domain switch', (await evaluate(`document.querySelector('[data-testid="data-filter"]').value`)) === '');
check('§T1-D3: no delete control on the public domain', (await exists('[data-testid="data-record-delete"]')) === false);
check('§T1-D3: no clear control on the public domain', (await exists('[data-testid="data-clear"]')) === false);
check('public domain states it is read-only', (await exists('[data-testid="data-readonly"]')) === true);
await shot('02-data-public');

/* 7 — back to preview, delete ONE record through the confirm dialog */
await click('[data-testid="data-scope-preview"]');
await waitFor(`document.querySelectorAll('[data-testid="data-collection"]').length === 2`, 'the preview census again');
await click('[data-testid="data-collection"][data-collection="todos"]');
await waitFor(`document.querySelectorAll('[data-testid="data-record"]').length === 3`, 'the todos rows again');
dialogs = [];
const doomed = await attr('[data-testid="data-record"]', 'data-record-id');
await click('[data-testid="data-record-delete"]');
await waitFor(`document.querySelectorAll('[data-testid="data-record"]').length === 2`, 'the row to disappear');
check('single-record delete asked for confirmation first', dialogs.length === 1 && /Delete record/.test(dialogs[0] ?? ''), dialogs[0]);
check('single-record delete removed exactly one row', (await count('[data-testid="data-record"]')) === 2, `deleted ${doomed}`);
const afterDelete = await attr('[data-testid="data-collection"][data-collection="todos"]', 'data-count');
check('the census followed the delete (todos 3 -> 2)', afterDelete === '2', `todos=${afterDelete}`);
const notice = await evaluate(`(() => { const el = document.querySelector('.fixed.bottom-5'); return el ? el.textContent.trim() : null; })()`);
check('the route toast reports the delete', /Deleted rec_/.test(notice ?? ''), notice);
await shot('03-data-after-delete');

/* 8 — clear the whole collection */
dialogs = [];
await click('[data-testid="data-clear"]');
await waitFor(`!document.querySelector('[data-testid="data-collection"][data-collection="todos"]')`, 'todos to leave the census', 15000);
check('clear asked for confirmation first', dialogs.length === 1 && /Delete all 2 preview records/.test(dialogs[0] ?? ''), dialogs[0]);
const afterClear = await evaluate(`Array.from(document.querySelectorAll('[data-testid="data-collection"]'))
  .map((el) => ({ name: el.getAttribute('data-collection'), count: Number(el.getAttribute('data-count')) }))`);
check('clear removed the collection from the census (only notes:2 left)', JSON.stringify(afterClear) === JSON.stringify([{ name: 'notes', count: 2 }]), JSON.stringify(afterClear));
const clearedTotals = await text('[data-testid="data-totals"]');
check('totals after clear are 2/500 records · 1/10 collections', /^2\/500 records · 1\/10 collections$/.test(clearedTotals ?? ''), clearedTotals);
await shot('04-data-after-clear');

/* 9 — refresh is a real re-read */
const beforeRefresh = await text('[data-testid="data-totals"]');
await click('[data-testid="data-refresh"]');
await sleep(600);
check('refresh returns the same census the server holds', (await text('[data-testid="data-totals"]')) === beforeRefresh, beforeRefresh);

/* 10 — a11y: every form control in the live document is named */
const unnamed = await evaluate(`Array.from(document.querySelectorAll('input, textarea, select'))
  .filter((el) => !el.getAttribute('id') || !el.getAttribute('name'))
  .map((el) => el.outerHTML.slice(0, 80))`);
check('every rendered form control carries id + name', unnamed.length === 0, JSON.stringify(unnamed));
const unlabelled = await evaluate(`Array.from(document.querySelectorAll('input:not([type=hidden]), textarea, select'))
  .filter((el) => !document.querySelector('label[for="' + el.getAttribute('id') + '"]') && !el.getAttribute('aria-label'))
  .map((el) => el.getAttribute('id'))`);
check('every rendered form control has a <label for> or aria-label', unlabelled.length === 0, JSON.stringify(unlabelled));

/* 11 — §T1-D6 / §T1-D5: what the panel actually asked the server */
const dataRequests = requests.filter((entry) => /\/api\//.test(entry.url));
const SHELL = [
  `/api/projects/${PROJECT}`, // the workspace shell's own project read
  '/api/bootstrap', // the session bootstrap
];
const offSurface = dataRequests.filter(
  (entry) => !entry.url.includes(`/api/projects/${PROJECT}/data`) && !SHELL.includes(new URL(entry.url).pathname),
);
check(
  'every DATA request went to /api/projects/:id/data/** (§T1-D6)',
  offSurface.length === 0,
  JSON.stringify(offSurface.map((entry) => `${entry.method} ${new URL(entry.url).pathname}`)),
);
const publicApiCalls = dataRequests.filter((entry) => entry.url.includes('/api/public/'));
check('the panel never used the visitor API (§T1-D6)', publicApiCalls.length === 0, JSON.stringify(publicApiCalls.map((entry) => entry.url)));
const dataResponses = [...responses.values()].filter((entry) => entry.url.includes(`/api/projects/${PROJECT}/data`));
const missingNoStore = dataResponses.filter((entry) => (entry.headers['cache-control'] ?? entry.headers['Cache-Control'] ?? '') !== 'no-store');
check(
  `every data response carried Cache-Control: no-store (§T1-D5) — ${dataResponses.length} responses`,
  dataResponses.length > 0 && missingNoStore.length === 0,
  JSON.stringify(missingNoStore.map((entry) => entry.url)),
);
const statuses = [...new Set(dataResponses.map((entry) => entry.status))].sort();
check('every data request answered 2xx', statuses.every((status) => status >= 200 && status < 300), `statuses=${JSON.stringify(statuses)}`);

/* 12 — nothing 4xx/5xx and no JavaScript error */
const realBad = badResponses.filter((entry) => !/favicon\.ico/.test(entry));
check('no 4xx/5xx response besides the browser\'s own favicon probe', realBad.length === 0, JSON.stringify(badResponses));
const jsErrors = consoleErrors.filter((line) => !/Failed to load resource/.test(line));
check('no console error / uncaught exception during the whole run', jsErrors.length === 0, JSON.stringify(jsErrors.slice(0, 4)));

log('');
log(`RESULT: ${failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`}`);
log(`requests to the data surface: ${dataRequests.length} (${dataResponses.length} responses observed)`);

try {
  await send('Browser.close');
} catch {
  /* the browser is already gone */
}
ws.close();
chrome.kill();
await sleep(1200);
try {
  rmSync(PROFILE, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
} catch {
  /* the throwaway profile can be left behind; it is inside the scratch dir */
}

process.exit(failures === 0 ? 0 : 1);
