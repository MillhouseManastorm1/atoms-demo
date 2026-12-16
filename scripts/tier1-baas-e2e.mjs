#!/usr/bin/env node
/**
 * T1-06 — Tier 1 (Project BaaS) full-chain acceptance against a PRODUCTION build.
 *
 *   BASE=http://127.0.0.1:3121 DATABASE_URL=postgresql://… node scripts/tier1-baas-e2e.mjs \
 *     --out docs/evidence/tier1-06-dod.log --shots E:/…/t1-06/shots
 *
 * Everything it checks is decided against `next start` (a real `next build`
 * artifact), a real PostgreSQL, and two independent Chromium instances. It is the
 * whole-chain card: the frozen contract T1-D1…T1-D8 is re-measured here on the
 * production build, not on `next dev`.
 *
 *   §HTTP     — the two data API families over real HTTP: CRUD, §T1-D5 ceilings
 *               (16 KB, 500 records, 10 collections, limit≤100), §T1-D6 defenses
 *               (same-origin CSRF 403, 60 writes/hour 429, inactive/unknown slug
 *               404, cross-workspace 404), §T1-D3 domain isolation, §T1-D7 remix
 *               leaving `project_records` behind, `Cache-Control: no-store` on
 *               every single response.
 *   §BROWSER  — two SEPARATE Chromium processes, each on its own throwaway
 *               profile in incognito mode, opening the SAME `/p/<slug>`: the row
 *               one of them writes through `window.atomsDb` is what the other
 *               reads back out of PostgreSQL (the DoD's 跨无痕浏览器 clause), plus
 *               preview/public isolation in the workbench, §T1-D1 (sandbox +
 *               CSP, frame has no network at all) and §T1-D2 (the Export ZIP,
 *               unzipped and opened as a `file://` document, still works on its
 *               localStorage fallback).
 *
 * Flags: --base --db-url --out --shots --zip-dir --http-only --browser-only
 *        --port-a --port-b --keep-open
 *
 * Nothing is deployed and nothing outside the throwaway database / scratch dir is
 * written; the browser profiles and every fixture live under --zip-dir's parent.
 */

import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync } from 'fflate';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);
const require = createRequire(join(REPO, 'package.json'));
const postgres = require('postgres');

/* -------------------------------------------------------------------------- */
/* Arguments                                                                   */
/* -------------------------------------------------------------------------- */

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const flag = (name) => argv.includes(`--${name}`);

const BASE = (arg('base', process.env.BASE ?? 'http://127.0.0.1:3121')).replace(/\/$/, '');
const DB_URL = arg('db-url', process.env.DATABASE_URL ?? '');
const OUT = arg('out', '');
const SHOTS = arg('shots', '');
const ZIP_DIR = arg('zip-dir', 'E:/Hermes/profiles/backend-exec/cache/scratch/t1-06');
const PORT_A = Number(arg('port-a', '9431'));
const PORT_B = Number(arg('port-b', '9432'));
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const HTTP_ONLY = flag('http-only');
const BROWSER_ONLY = flag('browser-only');
const KEEP_OPEN = flag('keep-open');

if (!DB_URL) {
  console.error('DATABASE_URL (or --db-url) is required: the quota and remix checks need direct SQL truth.');
  process.exit(2);
}
if (OUT) {
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, '');
}
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

/* -------------------------------------------------------------------------- */
/* Log / check plumbing                                                        */
/* -------------------------------------------------------------------------- */

let passes = 0;
let failures = 0;

const shrink = (value, max = 300) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (text === undefined) return String(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
};
function log(line = '') {
  console.log(line);
  if (OUT) appendFileSync(OUT, `${line}\n`);
}
function check(name, ok, detail = '') {
  log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${shrink(detail)}` : ''}`);
  if (ok) passes += 1;
  else failures += 1;
  return ok;
}
function section(title) {
  log('');
  log(`=== ${title} ===`);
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

/* -------------------------------------------------------------------------- */
/* HTTP surface                                                                */
/* -------------------------------------------------------------------------- */

/** A workspace session: the `atoms_workspace_token` cookie as the server sets it. */
class Session {
  constructor(label) {
    this.label = label;
    this.cookie = '';
    this.workspaceId = null;
  }

  headers({ body, origin = BASE, referer = `${BASE}/`, ip = null, extra = {} }) {
    const headers = { Accept: 'application/json' };
    if (origin !== null) headers.Origin = origin;
    if (referer !== null) headers.Referer = referer;
    if (this.cookie) headers.Cookie = this.cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (ip) headers['x-forwarded-for'] = ip;
    return { ...headers, ...extra };
  }
}

/** Every data-API response seen over HTTP; the no-store census is computed off this. */
const dataResponses = [];

async function req(session, method, path, opts = {}) {
  const anonymous = new Session('anonymous'); // no cookie: the visitor surface
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: (session ?? anonymous).headers(opts),
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    redirect: 'manual',
  });
  const setCookie = response.headers.get('set-cookie');
  if (setCookie && session) {
    const pair = setCookie.split(';')[0];
    if (pair.includes('=')) session.cookie = pair;
  }
  const text = await response.text();
  let body = null;
  try {
    body = text.length ? JSON.parse(text) : null;
  } catch {
    body = { raw: text.slice(0, 400) };
  }
  const result = {
    status: response.status,
    body,
    cacheControl: response.headers.get('cache-control'),
    contentType: response.headers.get('content-type'),
  };
  if (path.includes('/data')) {
    dataResponses.push({ method, path: path.replace(/\?.*$/, ''), status: result.status, cacheControl: result.cacheControl });
  }
  return result;
}

/** Raw fetch for the ZIP (binary body, same jar semantics). */
async function rawGet(session, path) {
  const response = await fetch(`${BASE}${path}`, {
    method: 'GET',
    headers: session.headers({}),
    redirect: 'manual',
  });
  const bytes = new Uint8Array(await response.arrayBuffer());
  return { status: response.status, headers: response.headers, bytes };
}

/* -------------------------------------------------------------------------- */
/* SQL truth                                                                   */
/* -------------------------------------------------------------------------- */

const sql = postgres(DB_URL, { max: 3, idle_timeout: 10, onnotice: () => {} });

/** Bulk-insert quota fixtures straight into the table the writer counts. */
async function seedRecords(rows) {
  if (rows.length === 0) return;
  const payload = rows.map((row) => ({
    id: row.id,
    project_id: row.projectId,
    scope: row.scope,
    collection: row.collection,
    data_json: JSON.stringify(row.data ?? {}),
  }));
  await sql`insert into project_records ${sql(payload, 'id', 'project_id', 'scope', 'collection', 'data_json')}`;
}

async function rowsOf(projectId, scope) {
  return sql`
    select id, scope, collection, data_json, created_at
    from project_records
    where project_id = ${projectId} and scope = ${scope}
    order by created_at asc, id asc`;
}

async function countOf(projectId, scope) {
  const rows = await sql`
    select count(*)::int as n from project_records
    where project_id = ${projectId} and scope = ${scope}`;
  return rows[0]?.n ?? 0;
}

/* -------------------------------------------------------------------------- */
/* Fixture app — the "generated" tier-1 app, exactly as prompts.ts teaches      */
/* -------------------------------------------------------------------------- */

/**
 * One app, two storage backends and one code path: `window.atomsDb` when the
 * Runtime Bridge injected it, a localStorage twin of the same four Promise
 * methods when the file is opened offline (§T1-D2). It is written the way
 * `ATOMS_DB_PROTOCOL` in `src/lib/runtime/prompts.ts` instructs Alex to write it.
 */
const APP_INDEX = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Shared notes</title>
  <link rel="stylesheet" href="styles.css" />
</head>
<body>
  <main>
    <h1>Shared notes</h1>
    <p class="meta">storage: <b id="mode">…</b></p>
    <form id="composer">
      <label for="note-input">Note</label>
      <input id="note-input" name="note" autocomplete="off" placeholder="Write a note" />
      <button id="add" type="submit">Add note</button>
    </form>
    <p id="status">loading…</p>
    <ul id="list"></ul>
  </main>
  <script src="app.js"></script>
</body>
</html>
`;

const APP_CSS = `:root { color-scheme: light; }
body { margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; background: #f7f7f5; color: #1f2421; }
main { max-width: 640px; margin: 0 auto; padding: 32px 20px; }
h1 { font-family: Georgia, serif; font-size: 28px; margin: 0 0 4px; }
.meta { color: #6b7280; font-size: 13px; margin: 0 0 20px; }
form { display: flex; gap: 8px; align-items: flex-end; margin-bottom: 12px; }
label { display: none; }
input { flex: 1; padding: 10px 12px; border: 1px solid #e5e7eb; border-radius: 8px; font: inherit; background: #fff; }
button { padding: 10px 16px; border: 0; border-radius: 8px; background: #4f6bff; color: #fff; font: inherit; font-weight: 600; cursor: pointer; }
#status { color: #6b7280; font-size: 13px; margin: 8px 0; }
ul { list-style: none; padding: 0; margin: 0; }
li { background: #fff; border: 1px solid #e5e7eb; border-radius: 8px; padding: 10px 12px; margin-bottom: 8px; }
`;

const APP_JS = `/* Shared notes — one code path, window.atomsDb when present, localStorage offline (§T1-D2) */
(function () {
  var COLLECTION = 'notes';
  var LOCAL_KEY = 'tier1.offline.notes.v1';

  function hasBridgeDb() {
    return typeof window.atomsDb !== 'undefined' && window.atomsDb !== null;
  }
  function readLocal() {
    try {
      var raw = window.localStorage.getItem(LOCAL_KEY);
      var rows = raw ? JSON.parse(raw) : [];
      return Object.prototype.toString.call(rows) === '[object Array]' ? rows : [];
    } catch (err) {
      return [];
    }
  }
  function writeLocal(rows) {
    try { window.localStorage.setItem(LOCAL_KEY, JSON.stringify(rows)); } catch (err) { /* quota */ }
  }
  function copyInto(target, source) {
    if (!source || typeof source !== 'object') return target;
    for (var key in source) {
      if (Object.prototype.hasOwnProperty.call(source, key)) target[key] = source[key];
    }
    return target;
  }
  function localBackend() {
    return {
      list: function (collection, options) {
        var rows = readLocal().slice(0);
        if (options && typeof options.limit === 'number' && options.limit > 0) rows = rows.slice(-options.limit);
        return Promise.resolve(rows.reverse());
      },
      create: function (collection, data) {
        var rows = readLocal();
        var record = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8) };
        copyInto(record, data);
        rows.push(record);
        writeLocal(rows);
        return Promise.resolve(record);
      },
      update: function (collection, id, data) {
        var rows = readLocal();
        for (var i = 0; i < rows.length; i += 1) {
          if (rows[i].id === id) {
            copyInto(rows[i], data);
            writeLocal(rows);
            return Promise.resolve(rows[i]);
          }
        }
        return Promise.reject(new Error('record not found'));
      },
      remove: function (collection, id) {
        var rows = readLocal();
        var kept = [];
        var found = false;
        for (var i = 0; i < rows.length; i += 1) {
          if (rows[i].id === id) found = true;
          else kept.push(rows[i]);
        }
        writeLocal(kept);
        return found ? Promise.resolve({ id: id }) : Promise.reject(new Error('record not found'));
      }
    };
  }

  var db = hasBridgeDb() ? window.atomsDb : localBackend();
  var mode = hasBridgeDb() ? 'postgres' : 'localStorage';

  var statusEl = document.getElementById('status');
  var listEl = document.getElementById('list');
  var inputEl = document.getElementById('note-input');
  var modeEl = document.getElementById('mode');
  modeEl.textContent = mode;
  document.documentElement.setAttribute('data-mode', mode);

  function setStatus(text) { statusEl.textContent = text; }

  function render(rows) {
    listEl.innerHTML = '';
    rows.forEach(function (row) {
      var li = document.createElement('li');
      li.setAttribute('data-note-id', String(row.id));
      li.textContent = String(row.text === undefined ? '' : row.text);
      listEl.appendChild(li);
    });
    document.documentElement.setAttribute('data-count', String(rows.length));
    setStatus(rows.length + ' note(s) · ' + mode);
  }

  function load() {
    return db.list(COLLECTION, { limit: 50 }).then(render).catch(function (err) {
      setStatus('read refused: ' + (err && err.code ? err.code : String(err)));
    });
  }

  function add(text) {
    return db.create(COLLECTION, { text: text, at: new Date().toISOString() }).then(function () {
      return load();
    });
  }

  document.getElementById('composer').addEventListener('submit', function (event) {
    event.preventDefault();
    var text = inputEl.value.trim();
    if (!text) { setStatus('write a note first'); return; }
    inputEl.value = '';
    add(text).catch(function (err) {
      setStatus('write refused: ' + (err && err.code ? err.code : String(err)));
    });
  });

  load();
})();
`;

const APP_FILES = { 'index.html': APP_INDEX, 'styles.css': APP_CSS, 'app.js': APP_JS };

/* -------------------------------------------------------------------------- */
/* CDP browser                                                                 */
/* -------------------------------------------------------------------------- */

class Browser {
  constructor({ label, port, profile }) {
    this.label = label;
    this.port = port;
    this.profile = profile;
    this.proc = null;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.handlers = new Map();
    this.frameSession = null;
    this.requests = [];
    this.responses = [];
    this.consoleErrors = [];
    this.closed = false;
  }

  on(method, handler) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(handler);
  }

  send(method, params = {}, sessionId) {
    const id = (this.nextId += 1);
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify(payload));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`${method} timed out`));
        }
      }, 30000);
    });
  }

  async start() {
    if (!existsSync(CHROME)) throw new Error(`chrome binary not found: ${CHROME}`);
    mkdirSync(this.profile, { recursive: true });
    this.proc = spawn(
      CHROME,
      [
        '--headless=new',
        // §DoD says 跨无痕浏览器: every instance runs in incognito mode on its own
        // throwaway profile, so no cookie / localStorage is shared between them.
        '--incognito',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        '--no-proxy-server',
        '--disable-extensions',
        '--disable-background-networking',
        '--remote-allow-origins=*',
        '--window-size=1280,900',
        '--hide-scrollbars',
        `--remote-debugging-port=${this.port}`,
        `--user-data-dir=${this.profile}`,
        'about:blank',
      ],
      { stdio: 'ignore' },
    );

    const version = await waitFor(async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${this.port}/json/version`, { cache: 'no-store' });
        return response.ok ? response.json() : null;
      } catch {
        return null;
      }
    }, 25000, `the CDP endpoint of ${this.label}`);

    const target = (
      await (await fetch(`http://127.0.0.1:${this.port}/json/list`, { cache: 'no-store' })).json()
    ).find((entry) => entry.type === 'page');

    this.ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });

    this.ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(`${message.error.message} (${JSON.stringify(message.error.data ?? {})})`));
        else resolve(message.result);
        return;
      }
      if (message.method === 'Target.attachedToTarget') {
        const { sessionId, targetInfo } = message.params;
        if (targetInfo.type === 'iframe') {
          this.frameSession = sessionId;
          this.send('Network.enable', {}, sessionId).catch(() => {});
        }
      }
      if (message.method === 'Target.detachedFromTarget' && message.params.sessionId === this.frameSession) {
        this.frameSession = null;
      }
      if (message.method === 'Network.requestWillBeSent') {
        this.requests.push({
          sessionId: message.sessionId ?? null,
          url: message.params.request.url,
          method: message.params.request.method,
        });
      }
      if (message.method === 'Network.responseReceived') {
        this.responses.push({
          sessionId: message.sessionId ?? null,
          url: message.params.response.url,
          status: message.params.response.status,
          headers: message.params.response.headers,
        });
      }
      if (message.method === 'Runtime.consoleAPICalled' && (message.params.type === 'error' || message.params.type === 'assert')) {
        this.consoleErrors.push(
          (message.params.args ?? []).map((entry) => entry.value ?? entry.description ?? entry.type).join(' ').slice(0, 240),
        );
      }
      if (message.method === 'Runtime.exceptionThrown') {
        this.consoleErrors.push(
          `uncaught: ${message.params.exceptionDetails?.exception?.description ?? message.params.exceptionDetails?.text ?? ''}`.slice(0, 240),
        );
      }
      if (message.method === 'Page.javascriptDialogOpening') {
        this.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
      }
      for (const handler of this.handlers.get(message.method) ?? []) handler(message.params ?? {});
    });

    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Network.enable');
    await this.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    return version.Browser;
  }

  async evaluate(expression, sessionId) {
    const result = await this.send(
      'Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise: true, userGesture: true },
      sessionId,
    );
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    }
    return result.result?.value;
  }

  pageEval(expression) {
    return this.evaluate(expression);
  }

  frameEval(expression) {
    if (!this.frameSession) throw new Error('no sandboxed frame session attached');
    return this.evaluate(expression, this.frameSession);
  }

  async navigate(url) {
    this.frameSession = null;
    this.requests.length = 0;
    this.responses.length = 0;
    await this.send('Page.navigate', { url });
    await waitFor(
      () => this.pageEval('document.readyState').then((state) => state === 'complete').catch(() => false),
      30000,
      `load of ${url}`,
    );
  }

  /** Wait until the sandboxed app has painted its own state. */
  async waitForFrame(label) {
    await waitFor(async () => {
      if (!this.frameSession) return false;
      try {
        return (await this.frameEval(`document.documentElement.getAttribute('data-count') !== null`)) === true;
      } catch {
        return false;
      }
    }, 60000, label);
    // the bridge round trip that filled the list has to be over too
    await sleep(600);
  }

  async clickIn(sessionId, selector) {
    const evaluate = sessionId ? (expr) => this.evaluate(expr, sessionId) : (expr) => this.pageEval(expr);
    const box = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height };
    })()`);
    if (!box) throw new Error(`cannot click missing element ${selector}`);
    const point = { x: Math.round(box.x), y: Math.round(box.y), button: 'left', clickCount: 1 };
    const send = sessionId ? (m, p) => this.send(m, p, sessionId) : (m, p) => this.send(m, p);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point });
    await sleep(150);
  }

  frameClick(selector) {
    return this.clickIn(this.frameSession, selector);
  }

  async typeIn(sessionId, selector, text) {
    const evaluate = sessionId ? (expr) => this.evaluate(expr, sessionId) : (expr) => this.pageEval(expr);
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);
    const send = sessionId ? (m, p) => this.send(m, p, sessionId) : (m, p) => this.send(m, p);
    await send('Input.insertText', { text });
    await sleep(80);
  }

  frameType(selector, text) {
    return this.typeIn(this.frameSession, selector, text);
  }

  async shot(name) {
    if (!SHOTS) return;
    const { data } = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const path = join(SHOTS, `${name}.png`);
    writeFileSync(path, Buffer.from(data, 'base64'));
    log(`      screenshot ${path}`);
  }

  async setCookie(name, value) {
    return this.send('Network.setCookie', { name, value, url: BASE, path: '/', httpOnly: true, sameSite: 'Lax' });
  }

  apiRequests() {
    return this.requests.filter((entry) => entry.url.includes('/api/'));
  }

  frameRequests() {
    return this.requests.filter((entry) => entry.sessionId !== null);
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    try {
      const version = await (await fetch(`http://127.0.0.1:${this.port}/json/version`, { cache: 'no-store' })).json();
      const socket = new WebSocket(version.webSocketDebuggerUrl);
      await new Promise((resolve) => socket.addEventListener('open', resolve, { once: true }));
      socket.send(JSON.stringify({ id: 1, method: 'Browser.close', params: {} }));
      await sleep(1200);
    } catch {
      /* already gone */
    }
    try {
      this.ws?.close();
    } catch {
      /* already closed */
    }
    if (this.proc && this.proc.exitCode === null) this.proc.kill();
    await sleep(400);
    try {
      rmSync(this.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
    } catch {
      /* the throwaway profile can stay in the scratch dir */
    }
  }
}

/* -------------------------------------------------------------------------- */
/* HTTP acceptance                                                             */
/* -------------------------------------------------------------------------- */

// Simulated client IPs. The write budget (§T1-D6, 60/hour) is a PROCESS-WIDE
// sliding window keyed by client IP, so each block of the run owns its own
// address — otherwise a re-run against the same `next start` process would be
// refused by the budget the previous run already spent. `x-forwarded-for` is the
// header the app trusts behind Caddy, which is exactly why it can be set here.
/** Unique per run: the quota fixtures use explicit ids, and the database outlives a re-run. */
const RUN = Date.now().toString(36);
const RUN_SEED = [...RUN].reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) % 200, 7);
const ipFor = (slot) => `198.51.${(RUN_SEED + slot * 7) % 250}.${((slot * 53) % 250) + 1}`;
const IP_MAIN = ipFor(1);
const IP_QUOTA = ipFor(2);
const IP_COLL = ipFor(3);
const IP_RATE = ipFor(4);
const IP_PUBLIC = ipFor(5);
const IP_OTHER = ipFor(6);
const IP_REMIX = ipFor(7);

const fixtures = {};

async function runHttp() {
  const A = new Session('workspace A');
  const B = new Session('workspace B');

  /* ---------------------------------------------------------------- */
  section('HTTP 1. two workspaces, fixture projects, §T1-D6 cross-workspace 404');
  /* ---------------------------------------------------------------- */
  const bootA = await req(A, 'POST', '/api/bootstrap', { body: {} });
  check('POST /api/bootstrap (workspace A) sets a session', bootA.status === 200 && A.cookie.length > 0, {
    status: bootA.status,
    workspace: bootA.body?.workspaceId,
  });
  A.workspaceId = bootA.body?.workspaceId;

  const bootB = await req(B, 'POST', '/api/bootstrap', { body: {} });
  check('POST /api/bootstrap (workspace B) mints a DIFFERENT workspace', bootB.status === 200 && bootB.body?.workspaceId !== A.workspaceId, {
    a: A.workspaceId,
    b: bootB.body?.workspaceId,
  });
  B.workspaceId = bootB.body?.workspaceId;

  const makeProject = async (title) => {
    const created = await req(A, 'POST', '/api/projects', { body: { title }, ip: IP_MAIN });
    return created.body?.project?.id ?? null;
  };

  fixtures.app = await makeProject('T1-06 shared notes (browser)');
  fixtures.main = await makeProject('T1-06 API contract');
  fixtures.quota = await makeProject('T1-06 500-record ceiling');
  fixtures.coll = await makeProject('T1-06 10-collection ceiling');
  fixtures.rate = await makeProject('T1-06 write budget');
  fixtures.remix = await makeProject('T1-06 remix source');
  check(
    'six fixture projects created through POST /api/projects',
    Object.values(fixtures).every((id) => typeof id === 'string' && id.startsWith('p_')),
    JSON.stringify(fixtures),
  );

  const DATA = (projectId) => `/api/projects/${projectId}/data`;

  const foreignList = await req(B, 'GET', `${DATA(fixtures.main)}/todos`, { ip: IP_OTHER });
  const foreignPost = await req(B, 'POST', `${DATA(fixtures.main)}/todos`, { body: { data: { stolen: true } }, ip: IP_OTHER });
  const foreignOverview = await req(B, 'GET', DATA(fixtures.main), { ip: IP_OTHER });
  const foreignPatch = await req(B, 'PATCH', `${DATA(fixtures.main)}/todos/rec_nope`, { body: { data: { a: 1 } }, ip: IP_OTHER });
  const foreignDelete = await req(B, 'DELETE', `${DATA(fixtures.main)}/todos/rec_nope`, { ip: IP_OTHER });
  check(
    "§T1-D6 workspace B sees A's project as 404 on every verb",
    [foreignList, foreignPost, foreignOverview, foreignPatch, foreignDelete].every(
      (entry) => entry.status === 404 && entry.body?.error?.code === 'NOT_FOUND',
    ),
    JSON.stringify({
      GET: foreignList.status,
      POST: foreignPost.status,
      overview: foreignOverview.status,
      PATCH: foreignPatch.status,
      DELETE: foreignDelete.status,
    }),
  );

  const anon = await req(new Session('anonymous'), 'POST', `${DATA(fixtures.main)}/todos`, { body: { data: { a: 1 } }, ip: IP_OTHER });
  check('a same-origin write without a workspace cookie is 401', anon.status === 401 && anon.body?.error?.code === 'UNAUTHORIZED', {
    status: anon.status,
    code: anon.body?.error?.code,
  });

  /* ---------------------------------------------------------------- */
  section('HTTP 2. workspace data API — create / list / overview / patch / delete');
  /* ---------------------------------------------------------------- */
  const emptyOverview = await req(A, 'GET', DATA(fixtures.main), { ip: IP_MAIN });
  check(
    'a fresh project reports an empty census with the §T1-D5 limits',
    emptyOverview.status === 200 &&
      emptyOverview.body?.totalRecords === 0 &&
      emptyOverview.body?.limits?.records === 500 &&
      emptyOverview.body?.limits?.collections === 10 &&
      emptyOverview.body?.limits?.dataBytes === 16384 &&
      emptyOverview.body?.limits?.listLimit === 100,
    emptyOverview.body?.limits,
  );

  const created = await req(A, 'POST', `${DATA(fixtures.main)}/todos`, { body: { data: { title: 'buy milk', done: false } }, ip: IP_MAIN });
  const recordId = created.body?.record?.id;
  check('POST creates a preview record with 201', created.status === 201 && created.body?.scope === 'preview' && typeof recordId === 'string' && recordId.startsWith('rec_'), {
    status: created.status,
    id: recordId,
    scope: created.body?.scope,
  });

  const listed = await req(A, 'GET', `${DATA(fixtures.main)}/todos`, { ip: IP_MAIN });
  check('GET lists it back (default limit 50, scope preview)', listed.status === 200 && listed.body?.limit === 50 && listed.body?.records?.length === 1 && listed.body?.records?.[0]?.id === recordId, {
    limit: listed.body?.limit,
    rows: listed.body?.records?.length,
  });

  const patched = await req(A, 'PATCH', `${DATA(fixtures.main)}/todos/${recordId}`, { body: { data: { done: true } }, ip: IP_MAIN });
  check(
    'PATCH merges shallowly (done flips, title kept)',
    patched.status === 200 && patched.body?.record?.data?.done === true && patched.body?.record?.data?.title === 'buy milk',
    patched.body?.record?.data,
  );

  const deleted = await req(A, 'DELETE', `${DATA(fixtures.main)}/todos/${recordId}`, { ip: IP_MAIN });
  check('DELETE removes exactly that row', deleted.status === 200 && deleted.body?.deleted?.id === recordId, deleted.body?.deleted);
  const goneAgain = await req(A, 'DELETE', `${DATA(fixtures.main)}/todos/${recordId}`, { ip: IP_MAIN });
  check('deleting it twice is 404', goneAgain.status === 404 && goneAgain.body?.error?.code === 'NOT_FOUND', goneAgain.status);

  /* ---------------------------------------------------------------- */
  section('HTTP 3. §T1-D5 — 16 KB ceiling, limit clamp');
  /* ---------------------------------------------------------------- */
  const exact = { blob: 'x'.repeat(16384 - Buffer.byteLength('{"blob":""}', 'utf8')) };
  const over = { blob: 'x'.repeat(16385 - Buffer.byteLength('{"blob":""}', 'utf8')) };
  check('the probe built a payload of exactly 16384 bytes', Buffer.byteLength(JSON.stringify(exact), 'utf8') === 16384, Buffer.byteLength(JSON.stringify(exact), 'utf8'));
  check('and one of exactly 16385 bytes', Buffer.byteLength(JSON.stringify(over), 'utf8') === 16385, Buffer.byteLength(JSON.stringify(over), 'utf8'));

  const atCeiling = await req(A, 'POST', `${DATA(fixtures.main)}/bulk`, { body: { data: exact }, ip: IP_MAIN });
  const overCeiling = await req(A, 'POST', `${DATA(fixtures.main)}/bulk`, { body: { data: over }, ip: IP_MAIN });
  check('§T1-D5 exactly 16 KB is accepted (201)', atCeiling.status === 201, atCeiling.status);
  check(
    '§T1-D5 16385 bytes is refused with 400 and the real byte count',
    overCeiling.status === 400 && overCeiling.body?.error?.code === 'BAD_REQUEST' && overCeiling.body?.error?.details?.bytes === 16385,
    { status: overCeiling.status, details: overCeiling.body?.error?.details },
  );

  const clamped = await req(A, 'GET', `${DATA(fixtures.main)}/bulk?limit=1000`, { ip: IP_MAIN });
  check('§T1-D5 limit=1000 is clamped to 100', clamped.status === 200 && clamped.body?.limit === 100, clamped.body?.limit);
  const badLimit = await req(A, 'GET', `${DATA(fixtures.main)}/bulk?limit=abc`, { ip: IP_MAIN });
  check('a non-numeric limit is 400', badLimit.status === 400, badLimit.status);
  const badCollection = await req(A, 'POST', `${DATA(fixtures.main)}/Bad Name`, { body: { data: { a: 1 } }, ip: IP_MAIN });
  check('an invalid collection name is 400', badCollection.status === 400, badCollection.status);

  /* ---------------------------------------------------------------- */
  section('HTTP 4. §T1-D5 — 500 records and 10 collections (both 409)');
  /* ---------------------------------------------------------------- */
  // The ceilings are counted inside the writer's transaction; the fixtures below
  // only pre-load the table so the boundary itself (499 → 500 → 501) is exercised
  // through the API, not simulated.
  await seedRecords(
    Array.from({ length: 499 }, (_, i) => ({
      id: `rec_seed500_${RUN}_${String(i).padStart(4, '0')}`,
      projectId: fixtures.quota,
      scope: 'preview',
      collection: 'seeded',
      data: { n: i },
    })),
  );
  const beforeQuota = await countOf(fixtures.quota, 'preview');
  const toFiveHundred = await req(A, 'POST', `${DATA(fixtures.quota)}/seeded`, { body: { data: { n: 'the 500th' } }, ip: IP_QUOTA });
  const beyondQuota = await req(A, 'POST', `${DATA(fixtures.quota)}/seeded`, { body: { data: { n: 'the 501st' } }, ip: IP_QUOTA });
  check(`the quota fixture starts at ${beforeQuota} preview rows`, beforeQuota === 499, beforeQuota);
  check('§T1-D5 the 500th record is accepted (201)', toFiveHundred.status === 201, toFiveHundred.status);
  check(
    '§T1-D5 the 501st is refused with 409 CONFLICT',
    beyondQuota.status === 409 && beyondQuota.body?.error?.code === 'CONFLICT',
    { status: beyondQuota.status, error: beyondQuota.body?.error },
  );

  await seedRecords(
    Array.from({ length: 9 }, (_, i) => ({
      id: `rec_seedcoll_${RUN}_${i}`,
      projectId: fixtures.coll,
      scope: 'preview',
      collection: `ext_c${i}`,
      data: { tag: `c${i}` },
    })),
  );
  const tenth = await req(A, 'POST', `${DATA(fixtures.coll)}/new_c9`, { body: { data: { tag: 'the 10th collection' } }, ip: IP_COLL });
  const eleventh = await req(A, 'POST', `${DATA(fixtures.coll)}/new_c10`, { body: { data: { tag: 'the 11th collection' } }, ip: IP_COLL });
  const existingCollection = await req(A, 'POST', `${DATA(fixtures.coll)}/ext_c0`, { body: { data: { tag: 'more rows into an existing collection' } }, ip: IP_COLL });
  check('§T1-D5 the 10th distinct collection is created (201)', tenth.status === 201, tenth.status);
  check(
    '§T1-D5 an 11th distinct collection is refused with 409',
    eleventh.status === 409 && eleventh.body?.error?.code === 'CONFLICT',
    { status: eleventh.status, error: eleventh.body?.error },
  );
  check(
    '§T1-D5 an existing collection still accepts rows under the collection ceiling',
    existingCollection.status === 201,
    existingCollection.status,
  );

  /* ---------------------------------------------------------------- */
  section('HTTP 5. §T1-D6 — same-origin CSRF (403) on both write surfaces');
  /* ---------------------------------------------------------------- */
  const published = await req(A, 'POST', `/api/projects/${fixtures.main}/publish`, { body: {}, ip: IP_MAIN });
  const mainSlug = published.body?.publication?.slug;
  check('the API fixture publishes to a slug', published.status === 200 && typeof mainSlug === 'string', { status: published.status, slug: mainSlug });

  const evilOrigin = await req(A, 'POST', `${DATA(fixtures.main)}/csrf`, { body: { data: { forged: true } }, origin: 'https://evil.example', ip: IP_MAIN });
  const evilReferer = await req(A, 'POST', `${DATA(fixtures.main)}/csrf`, { body: { data: { forged: true } }, origin: null, referer: 'https://evil.example/steal', ip: IP_MAIN });
  const noHeaders = await req(A, 'POST', `${DATA(fixtures.main)}/csrf`, { body: { data: { forged: true } }, origin: null, referer: null, ip: IP_MAIN });
  check(
    'workspace write: cross-site Origin / cross-site Referer / no headers are all 403',
    [evilOrigin, evilReferer, noHeaders].every((entry) => entry.status === 403 && entry.body?.error?.code === 'FORBIDDEN'),
    JSON.stringify({ origin: evilOrigin.status, referer: evilReferer.status, none: noHeaders.status }),
  );

  const publicEvil = await req(null, 'POST', `/api/public/publications/${mainSlug}/data/notes`, { body: { data: { forged: true } }, origin: 'https://evil.example', ip: IP_PUBLIC });
  const publicNoHeaders = await req(null, 'POST', `/api/public/publications/${mainSlug}/data/notes`, { body: { data: { forged: true } }, origin: null, referer: null, ip: IP_PUBLIC });
  check(
    'public write: cross-site Origin and header-less writes are 403',
    publicEvil.status === 403 && publicNoHeaders.status === 403,
    JSON.stringify({ origin: publicEvil.status, none: publicNoHeaders.status }),
  );

  const csrfRows = await req(A, 'GET', `${DATA(fixtures.main)}/csrf`, { ip: IP_MAIN });
  check('none of the three forged writes created a row', csrfRows.body?.records?.length === 0, csrfRows.body?.records?.length);

  /* ---------------------------------------------------------------- */
  section('HTTP 6. §T1-D6 — 60 writes/hour per IP (429)');
  /* ---------------------------------------------------------------- */
  let accepted = 0;
  let firstRefusal = null;
  for (let i = 1; i <= 61; i += 1) {
    const attempt = await req(null, 'POST', `/api/public/publications/${mainSlug}/data/budget`, {
      body: { data: { n: i } },
      ip: IP_RATE,
    });
    if (attempt.status === 201) accepted += 1;
    else if (firstRefusal === null) firstRefusal = { at: i, status: attempt.status, code: attempt.body?.error?.code, message: attempt.body?.error?.message };
    else break;
  }
  check('the first 60 anonymous writes from one IP are accepted', accepted === 60, `accepted=${accepted}`);
  check(
    '§T1-D6 write #61 is refused with 429 RATE_LIMITED',
    firstRefusal?.at === 61 && firstRefusal.status === 429 && firstRefusal.code === 'RATE_LIMITED',
    firstRefusal,
  );
  const readAfterBudget = await req(null, 'GET', `/api/public/publications/${mainSlug}/data/budget?limit=100`, { ip: IP_RATE });
  check(
    'the budget only gates writes — a read from the same IP still answers 200',
    readAfterBudget.status === 200 && readAfterBudget.body?.records?.length === 60,
    { status: readAfterBudget.status, rows: readAfterBudget.body?.records?.length },
  );

  /* ---------------------------------------------------------------- */
  section('HTTP 7. §T1-D6 — inactive / unknown slug 404, deleted project 404');
  /* ---------------------------------------------------------------- */
  const unknownSlug = await req(null, 'GET', '/api/public/publications/p_does_not_exist_0000/data/notes', { ip: IP_PUBLIC });
  check('an unknown slug is 404 on the public data API', unknownSlug.status === 404 && unknownSlug.body?.error?.code === 'NOT_FOUND', unknownSlug.status);
  const unknownSlugPage = await fetch(`${BASE}/p/p_does_not_exist_0000`, { headers: { Accept: 'text/html' } });
  check('/p/<unknown-slug> answers 404', unknownSlugPage.status === 404, unknownSlugPage.status);

  const unpublished = await req(A, 'POST', `/api/projects/${fixtures.remix}/publish`, { body: {}, ip: IP_MAIN });
  const remixSlug = unpublished.body?.publication?.slug;
  const offlineDelete = await req(A, 'DELETE', `/api/projects/${fixtures.remix}/publish`, { ip: IP_MAIN });
  const offlineGet = await req(null, 'GET', `/api/public/publications/${remixSlug}/data/notes`, { ip: IP_PUBLIC });
  const offlinePost = await req(null, 'POST', `/api/public/publications/${remixSlug}/data/notes`, { body: { data: { a: 1 } }, ip: IP_PUBLIC });
  check('the project unpublishes (DELETE …/publish)', offlineDelete.status === 200, offlineDelete.status);
  check(
    '§T1-D6 an unpublished (offline) slug is 404 for read and write',
    offlineGet.status === 404 && offlinePost.status === 404,
    { get: offlineGet.status, post: offlinePost.status },
  );

  /* ---------------------------------------------------------------- */
  section('HTTP 8. §T1-D3 — preview and public never mix');
  /* ---------------------------------------------------------------- */
  const previewNote = await req(A, 'POST', `${DATA(fixtures.main)}/notes`, { body: { data: { domain: 'preview' } }, ip: IP_MAIN });
  const publicNote = await req(null, 'POST', `/api/public/publications/${mainSlug}/data/notes`, { body: { data: { domain: 'public' } }, ip: IP_PUBLIC });
  check('a workspace write lands in preview', previewNote.status === 201 && previewNote.body?.scope === 'preview', previewNote.body?.scope);
  check('a visitor write lands in public', publicNote.status === 201 && publicNote.body?.scope === 'public', publicNote.body?.scope);
  const publicId = publicNote.body?.record?.id;

  const previewList = await req(A, 'GET', `${DATA(fixtures.main)}/notes?scope=preview`, { ip: IP_MAIN });
  const publicList = await req(A, 'GET', `${DATA(fixtures.main)}/notes?scope=public`, { ip: IP_MAIN });
  check(
    'the workbench reads both domains and each shows only its own row',
    previewList.body?.records?.length === 1 &&
      previewList.body?.records?.[0]?.data?.domain === 'preview' &&
      publicList.body?.records?.length === 1 &&
      publicList.body?.records?.[0]?.data?.domain === 'public',
    { preview: previewList.body?.records?.map((r) => r.data), public: publicList.body?.records?.map((r) => r.data) },
  );

  const visitorView = await req(null, 'GET', `/api/public/publications/${mainSlug}/data/notes`, { ip: IP_PUBLIC });
  check(
    '§T1-D3 the visitor API never exposes the preview row',
    visitorView.body?.records?.length === 1 && visitorView.body?.records?.[0]?.data?.domain === 'public',
    visitorView.body?.records?.map((r) => r.data),
  );

  const crossPatch = await req(A, 'PATCH', `${DATA(fixtures.main)}/notes/${publicId}`, { body: { data: { leaked: true } }, ip: IP_MAIN });
  const crossDelete = await req(A, 'DELETE', `${DATA(fixtures.main)}/notes/${publicId}`, { ip: IP_MAIN });
  check('the workspace API cannot patch or delete a public row (404 both)', crossPatch.status === 404 && crossDelete.status === 404, {
    patch: crossPatch.status,
    delete: crossDelete.status,
  });
  const previewWriteToPublic = await req(A, 'POST', `${DATA(fixtures.main)}/notes?scope=public`, { body: { data: { sneaky: true } }, ip: IP_MAIN });
  check('a workspace write that names scope=public is refused (400)', previewWriteToPublic.status === 400, previewWriteToPublic.status);

  const dbSplit = await sql`
    select scope, collection, count(*)::int as n from project_records
    where project_id = ${fixtures.main} group by scope, collection order by scope, collection`;
  log(`      DB split for the API fixture: ${JSON.stringify(dbSplit.map((row) => `${row.scope}/${row.collection}=${row.n}`))}`);

  /* ---------------------------------------------------------------- */
  section('HTTP 9. §T1-D7 — remix copies the code, never project_records');
  /* ---------------------------------------------------------------- */
  await req(A, 'POST', `${DATA(fixtures.remix)}/todo`, { body: { data: { secret: 'author data' } }, ip: IP_MAIN });
  await req(A, 'POST', `/api/projects/${fixtures.remix}/files`, { body: { files: APP_FILES, label: 'remix source snapshot' }, ip: IP_MAIN });
  const republished = await req(A, 'POST', `/api/projects/${fixtures.remix}/publish`, { body: {}, ip: IP_MAIN });
  const remixSourceSlug = republished.body?.publication?.slug;
  await req(null, 'POST', `/api/public/publications/${remixSourceSlug}/data/todo`, { body: { data: { secret: 'visitor data' } }, ip: IP_MAIN });

  const workspaceRemix = await req(A, 'POST', `/api/projects/${fixtures.remix}/remix`, { body: { title: 'T1-06 workspace remix' }, ip: IP_MAIN });
  const workspaceRemixId = workspaceRemix.body?.project?.id ?? workspaceRemix.body?.id;
  check('a workspace remix creates a project with 201', workspaceRemix.status === 201 && typeof workspaceRemixId === 'string', {
    status: workspaceRemix.status,
    id: workspaceRemixId,
  });

  const publicRemix = await req(new Session('remixer'), 'POST', `/api/public/publications/${remixSourceSlug}/remix`, { ip: IP_REMIX });
  const publicRemixId = publicRemix.body?.projectId;
  check('a public remix creates a project with 201', publicRemix.status === 201 && typeof publicRemixId === 'string', {
    status: publicRemix.status,
    id: publicRemixId,
  });

  const remixCounts = {
    workspace: { preview: await countOf(workspaceRemixId, 'preview'), public: await countOf(workspaceRemixId, 'public') },
    publicRemix: { preview: await countOf(publicRemixId, 'preview'), public: await countOf(publicRemixId, 'public') },
    source: { preview: await countOf(fixtures.remix, 'preview'), public: await countOf(fixtures.remix, 'public') },
  };
  check(
    '§T1-D7 neither remix carries a single project_records row',
    remixCounts.workspace.preview === 0 && remixCounts.workspace.public === 0 && remixCounts.publicRemix.preview === 0 && remixCounts.publicRemix.public === 0,
    remixCounts,
  );
  check('the source project still holds its own rows', remixCounts.source.preview === 1 && remixCounts.source.public === 1, remixCounts.source);

  /* ---------------------------------------------------------------- */
  section('HTTP 10. §T1-D5 — every data response is Cache-Control: no-store');
  /* ---------------------------------------------------------------- */
  const missingNoStore = dataResponses.filter((entry) => entry.cacheControl !== 'no-store');
  const statuses = [...new Set(dataResponses.map((entry) => entry.status))].sort((a, b) => a - b);
  check(
    `${dataResponses.length} data responses, every one carries Cache-Control: no-store`,
    dataResponses.length > 0 && missingNoStore.length === 0,
    JSON.stringify(missingNoStore.slice(0, 5)),
  );
  check('the census covers 2xx, 400, 403, 404, 409 and 429 answers alike', ['200', '201', '400', '403', '404', '409', '429'].every((code) => statuses.includes(Number(code))), JSON.stringify(statuses));

  // Hand the workspace session (and the fixture ids) to the browser section: the
  // workbench preview only opens a project that belongs to the cookie's workspace.
  fixtures.cookie = A.cookie;
  check(
    'the fixture workspace session is handed to the browser section',
    fixtures.cookie.startsWith('atoms_workspace_token=') && fixtures.cookie.length > 40,
    `${fixtures.cookie.length} bytes, value not printed (it is a session token)`,
  );
}

/* -------------------------------------------------------------------------- */
/* Browser acceptance                                                          */
/* -------------------------------------------------------------------------- */

const frameFacts = async (browser, frameSelector) =>
  JSON.parse(
    await browser.pageEval(`(() => {
      const frame = document.querySelector(${JSON.stringify(frameSelector)});
      const srcdoc = frame ? (frame.getAttribute('srcdoc') || '') : '';
      return JSON.stringify({
        present: Boolean(frame),
        sandbox: frame ? frame.getAttribute('sandbox') : null,
        connectSrcNone: srcdoc.includes("connect-src 'none'"),
        defaultSrcNone: srcdoc.includes("default-src 'none'"),
        atomsDbInjected: srcdoc.includes('atomsDb'),
      });
    })()`),
  );

const listTexts = (browser) =>
  browser.frameEval(`Array.from(document.querySelectorAll('#list li')).map((el) => el.textContent.trim())`);

async function runBrowser() {
  if (!fixtures.app) throw new Error('run the HTTP section first: the browser fixtures live there');
  const slug = fixtures.appSlug;
  const appProject = fixtures.app;

  const A = new Browser({ label: 'incognito A', port: PORT_A, profile: join(ZIP_DIR, 'chrome-a') });
  const B = new Browser({ label: 'incognito B', port: PORT_B, profile: join(ZIP_DIR, 'chrome-b') });

  try {
    const versionA = await A.start();
    const versionB = await B.start();
    log(`      A: ${versionA}`);
    log(`      B: ${versionB}`);

    /* -------------------------------------------------------------- */
    section('BROWSER 1. incognito A opens the published app (§T1-D1 sandbox)');
    /* -------------------------------------------------------------- */
    await A.navigate(`${BASE}/p/${slug}`);
    await A.waitForFrame('the published app to render in its sandboxed frame');
    const modeA = await A.frameEval(`document.getElementById('mode').textContent`);
    const countA0 = await A.frameEval(`document.documentElement.getAttribute('data-count')`);
    check('the published app booted inside the sandbox', modeA === 'postgres', `mode=${modeA}`);
    check('window.atomsDb really exists inside the frame (it is the only way out)', modeA === 'postgres');
    check('a brand-new incognito profile starts with an empty public collection', countA0 === '0', `count=${countA0}`);

    const factsPublic = await frameFacts(A, '[data-testid="public-frame"]');
    check(
      '§T1-D1 the public frame keeps sandbox without allow-same-origin',
      factsPublic.present && !(factsPublic.sandbox ?? '').includes('allow-same-origin'),
      `sandbox="${factsPublic.sandbox}"`,
    );
    check(
      "§T1-D1 the srcdoc still carries default-src 'none' + connect-src 'none'",
      factsPublic.defaultSrcNone && factsPublic.connectSrcNone,
      JSON.stringify(factsPublic),
    );

    const fetchRefusal = await A.frameEval(`fetch('/api/health').then(() => 'ALLOWED').catch((err) => 'BLOCKED:' + err.name)`);
    check(
      "§T1-D1 a direct fetch from the sandbox is blocked by CSP (connect-src 'none')",
      typeof fetchRefusal === 'string' && fetchRefusal.startsWith('BLOCKED:'),
      fetchRefusal,
    );

    /* -------------------------------------------------------------- */
    section('BROWSER 2. A writes through window.atomsDb → real PostgreSQL row');
    /* -------------------------------------------------------------- */
    const noteA = `note from incognito A ${Date.now().toString(36)}`;
    await A.frameType('#note-input', noteA);
    await A.frameClick('#add');
    await waitFor(async () => (await A.frameEval(`document.documentElement.getAttribute('data-count')`)) === '1', 20000, 'the note to appear in A');
    const textsA = await listTexts(A);
    check('the note A typed shows up in A’s own list', textsA.length === 1 && textsA[0] === noteA, JSON.stringify(textsA));

    const postToPublicApi = A.apiRequests().filter(
      (entry) => entry.method === 'POST' && entry.url.includes(`/api/public/publications/${slug}/data/notes`),
    );
    check(
      '§T1-D1/D6 the HOST page did the write via the public data API (not the frame)',
      postToPublicApi.length === 1,
      postToPublicApi.map((entry) => `${entry.method} ${entry.url.replace(BASE, '')}`),
    );
    check(
      '§T1-D1 the sandboxed frame issued no network request of its own',
      A.frameRequests().length === 0,
      JSON.stringify(A.frameRequests().map((entry) => entry.url)),
    );
    check(
      '§T1-D6 the public surface named no workspace API at all',
      !A.apiRequests().some((entry) => entry.url.includes('/api/projects') || entry.url.includes('/api/bootstrap')),
      JSON.stringify(A.apiRequests().map((entry) => entry.url.replace(BASE, ''))),
    );

    const publicRows = await rowsOf(appProject, 'public');
    check(
      'the row is really in PostgreSQL with scope=public (§T1-D3)',
      publicRows.length === 1 && publicRows[0]?.collection === 'notes' && publicRows[0]?.data_json?.text === noteA,
      publicRows.map((row) => ({ scope: row.scope, collection: row.collection, data: row.data_json })),
    );
    check('the preview domain was not touched by the visitor write', (await countOf(appProject, 'preview')) === 0, await countOf(appProject, 'preview'));
    await A.shot('tier1-06-01-public-incognito-a');

    /* -------------------------------------------------------------- */
    section('BROWSER 3. a SECOND incognito browser on the same /p/<slug> shares the row');
    /* -------------------------------------------------------------- */
    check('the two browsers are different processes on different ports', A.port !== B.port);
    await B.navigate(`${BASE}/p/${slug}`);
    await B.waitForFrame('the published app to render in incognito B');
    const textsB = await listTexts(B);
    check(
      '§DoD incognito B — with no shared cookie or storage — sees the row A wrote',
      textsB.length === 1 && textsB[0] === noteA,
      JSON.stringify(textsB),
    );
    const getFromPublicApi = B.apiRequests().filter(
      (entry) => entry.method === 'GET' && entry.url.includes(`/api/public/publications/${slug}/data/notes`),
    );
    check(
      'B obtained it over the wire from PostgreSQL (GET on the public data API)',
      getFromPublicApi.length >= 1,
      getFromPublicApi.map((entry) => entry.url.replace(BASE, '')),
    );
    await B.shot('tier1-06-02-public-incognito-b-sees-shared-row');

    const noteB = `note from incognito B ${Date.now().toString(36)}`;
    await B.frameType('#note-input', noteB);
    await B.frameClick('#add');
    await waitFor(async () => (await B.frameEval(`document.documentElement.getAttribute('data-count')`)) === '2', 20000, 'B to list both notes');
    const textsB2 = await listTexts(B);
    check('B now reads both rows out of the shared store', textsB2.length === 2 && textsB2.includes(noteA) && textsB2.includes(noteB), JSON.stringify(textsB2));

    await A.navigate(`${BASE}/p/${slug}`);
    await A.waitForFrame('A to re-open the published app');
    const textsA2 = await listTexts(A);
    check(
      '§DoD back in incognito A a reload shows B’s row too — one shared PostgreSQL collection',
      textsA2.length === 2 && textsA2.includes(noteA) && textsA2.includes(noteB),
      JSON.stringify(textsA2),
    );
    const publicAfter = await rowsOf(appProject, 'public');
    check(
      'PostgreSQL holds exactly those two public rows',
      publicAfter.length === 2 && JSON.stringify(publicAfter.map((row) => row.data_json.text).sort()) === JSON.stringify([noteA, noteB].sort()),
      publicAfter.map((row) => row.data_json),
    );

    /* -------------------------------------------------------------- */
    section('BROWSER 4. workbench preview reads scope=preview only (§T1-D3)');
    /* -------------------------------------------------------------- */
    const previewSeeds = ['author draft one', 'author draft two'];
    const seedSession = new Session('preview seed');
    seedSession.cookie = fixtures.cookie;
    for (const text of previewSeeds) {
      const seeded = await req(seedSession, 'POST', `/api/projects/${appProject}/data/notes`, {
        body: { data: { text } },
        ip: IP_MAIN,
      });
      if (seeded.status !== 201) throw new Error(`could not seed a preview note: ${seeded.status} ${JSON.stringify(seeded.body)}`);
    }

    const previewRowsNow = await countOf(appProject, 'preview');
    check('two preview rows are seeded into the author’s own domain', previewRowsNow === previewSeeds.length, previewRowsNow);

    // Browsers must act as the project's own workspace, so they carry its cookie.
    const workspaceToken = fixtures.cookie.slice(fixtures.cookie.indexOf('=') + 1);
    const cookieSet = await A.setCookie('atoms_workspace_token', workspaceToken);
    check('the browser carries the fixture workspace session', cookieSet?.success !== false, JSON.stringify(cookieSet));
    await A.navigate(`${BASE}/?p=${appProject}`);
    await waitFor(
      async () => {
        try {
          return (await A.pageEval(`!!document.querySelector('[data-testid="preview-frame"]')`)) === true;
        } catch {
          return false;
        }
      },
      45000,
      'the workbench preview frame',
    );
    await A.waitForFrame('the preview app to render inside the workbench');
    const modePreview = await A.frameEval(`document.getElementById('mode').textContent`);
    const textsPreview = await listTexts(A);
    check('the workbench preview also gets window.atomsDb', modePreview === 'postgres', `mode=${modePreview}`);
    check(
      '§T1-D3 the preview domain lists ONLY the author’s preview rows',
      textsPreview.length === 2 && previewSeeds.every((text) => textsPreview.includes(text)) && !textsPreview.includes(noteA) && !textsPreview.includes(noteB),
      JSON.stringify(textsPreview),
    );
    const previewCalls = A.apiRequests().filter((entry) => entry.url.includes('/data'));
    check(
      '§T1-D6 every preview data call went to /api/projects/:id/data/**',
      previewCalls.length > 0 && previewCalls.every((entry) => entry.url.includes(`/api/projects/${appProject}/data/`)),
      previewCalls.map((entry) => `${entry.method} ${entry.url.replace(BASE, '')}`),
    );
    check(
      '§T1-D6 the workbench never used the visitor data API',
      !A.apiRequests().some((entry) => entry.url.includes('/api/public/')),
      JSON.stringify(A.apiRequests().filter((entry) => entry.url.includes('/api/public/')).map((entry) => entry.url.replace(BASE, ''))),
    );
    const factsPreview = await frameFacts(A, '[data-testid="preview-frame"]');
    check(
      '§T1-D1 the preview frame keeps sandbox without allow-same-origin + strict CSP',
      factsPreview.present && !(factsPreview.sandbox ?? '').includes('allow-same-origin') && factsPreview.connectSrcNone,
      JSON.stringify(factsPreview),
    );
    const previewPublicRows = await countOf(appProject, 'public');
    check('the workbench session wrote nothing into the public domain', previewPublicRows === 2, previewPublicRows);
    await A.shot('tier1-06-03-preview-domain-isolated');

    /* -------------------------------------------------------------- */
    section('BROWSER 5. §T1-D2 — the Export ZIP opened offline falls back to localStorage');
    /* -------------------------------------------------------------- */
    const exportSession = new Session('export');
    exportSession.cookie = fixtures.cookie;
    const withoutCookie = await fetch(`${BASE}/api/projects/${appProject}/export`, { headers: { Accept: 'application/zip' } });
    check('the export is workspace-scoped (no cookie → 401)', withoutCookie.status === 401, withoutCookie.status);
    const zip = await rawGet(exportSession, `/api/projects/${appProject}/export`);
    check('GET /api/projects/:id/export answers 200 application/zip', zip.status === 200 && (zip.headers.get('content-type') ?? '').includes('zip'), {
      status: zip.status,
      contentType: zip.headers.get('content-type'),
      disposition: zip.headers.get('content-disposition'),
      bytes: zip.bytes.length,
    });

    const zipPath = join(ZIP_DIR, 'export', 'atoms-tier1-06.zip');
    mkdirSync(dirname(zipPath), { recursive: true });
    writeFileSync(zipPath, Buffer.from(zip.bytes));
    const entries = unzipSync(zip.bytes);
    const names = Object.keys(entries).sort();
    check(
      'the archive carries the app’s own files at the root plus README.txt',
      names.includes('index.html') && names.includes('app.js') && names.includes('styles.css') && names.includes('README.txt'),
      JSON.stringify(names),
    );

    const offlineDir = join(ZIP_DIR, 'export', 'unzipped');
    for (const [name, bytes] of Object.entries(entries)) {
      const target = join(offlineDir, name);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, Buffer.from(bytes));
    }
    const fileUrl = `file:///${join(offlineDir, 'index.html').replace(/\\/g, '/')}`;
    log(`      offline document: ${fileUrl}`);

    // http → file:// navigation is refused by the renderer, so clear the page first.
    await A.navigate('about:blank');
    await A.navigate(fileUrl);
    await waitFor(
      () => A.pageEval(`document.documentElement.getAttribute('data-count') !== null`).catch(() => false),
      20000,
      'the exported app to boot from file://',
    );
    const offlineMode = await A.pageEval(`document.getElementById('mode').textContent`);
    check('§T1-D2 opened as file:// there is no window.atomsDb', (await A.pageEval(`typeof window.atomsDb`)) === 'undefined', await A.pageEval(`typeof window.atomsDb`));
    check('§T1-D2 the app therefore runs its localStorage backend', offlineMode === 'localStorage', `mode=${offlineMode}`);

    const offlineNote = `offline note ${Date.now().toString(36)}`;
    await A.typeIn(null, '#note-input', offlineNote);
    await A.clickIn(null, '#add');
    await waitFor(() => A.pageEval(`document.documentElement.getAttribute('data-count')`).then((n) => n === '1').catch(() => false), 15000, 'the offline note to render');
    const offlineTexts = await A.pageEval(`Array.from(document.querySelectorAll('#list li')).map((el) => el.textContent.trim())`);
    check('§T1-D2 adding a note works offline', offlineTexts.length === 1 && offlineTexts[0] === offlineNote, JSON.stringify(offlineTexts));

    await A.send('Page.reload');
    await waitFor(
      () => A.pageEval(`document.documentElement.getAttribute('data-count') === '1'`).catch(() => false),
      20000,
      'the offline note to survive a reload',
    );
    const survivedTexts = await A.pageEval(`Array.from(document.querySelectorAll('#list li')).map((el) => el.textContent.trim())`);
    check('§T1-D2 the note survives a reload out of localStorage', survivedTexts.length === 1 && survivedTexts[0] === offlineNote, JSON.stringify(survivedTexts));
    const offlineRequests = A.requests.filter((entry) => !entry.url.startsWith('file://') && !entry.url.startsWith('data:'));
    check(
      'the offline document makes no network request at all',
      offlineRequests.length === 0,
      JSON.stringify(offlineRequests.map((entry) => entry.url)),
    );
    await A.shot('tier1-06-04-export-zip-offline');

    const missingNoStoreInBrowser = A.responses.filter(
      (entry) => entry.url.includes('/api/') && (entry.headers['cache-control'] ?? entry.headers['Cache-Control'] ?? '') !== 'no-store',
    );
    check(
      'every data response the browsers received carried Cache-Control: no-store',
      missingNoStoreInBrowser.length === 0,
      JSON.stringify(missingNoStoreInBrowser.slice(0, 3).map((entry) => entry.url)),
    );
    const jsErrors = [...A.consoleErrors, ...B.consoleErrors].filter((line) => !/Failed to load resource/.test(line));
    check('no console error / uncaught exception in either browser', jsErrors.length === 0, JSON.stringify(jsErrors.slice(0, 4)));
  } finally {
    if (!KEEP_OPEN) {
      await A.close();
      await B.close();
      check('both throwaway browsers were closed', A.closed && B.closed, `A.closed=${A.closed} B.closed=${B.closed}`);
    }
  }
}

/* -------------------------------------------------------------------------- */
/* main                                                                        */
/* -------------------------------------------------------------------------- */

log('# T1-06 — Tier 1 Project BaaS full-chain acceptance (production build)');
log(`# at:        ${new Date().toISOString()}`);
log(`# BASE:      ${BASE}`);
log(`# DATABASE:  ${DB_URL}`);
log(`# chrome:    ${CHROME}`);
log(`# node:      ${process.version}`);
try {
  log(`# build id:  ${readFileSync(join(REPO, '.next', 'BUILD_ID'), 'utf8').trim()} (the artifact "next start" is serving)`);
} catch {
  log('# build id:  (no .next/BUILD_ID — is BASE really a production build?)');
}
log(`# run tag:   ${RUN}`);

try {
  if (!BROWSER_ONLY) {
    await runHttp();

    // The browser section needs the fixture app published; do it here so both
    // halves share one set of fixtures — same workspace, same cookie.
    const appSession = new Session('app owner');
    appSession.cookie = fixtures.cookie;
    const saved = await req(appSession, 'POST', `/api/projects/${fixtures.app}/files`, { body: { files: APP_FILES, label: 'T1-06 fixture app' }, ip: IP_MAIN });
    check('the fixture app is saved as a manual version', saved.status === 200, { status: saved.status, error: saved.body?.error?.message });
    const publishApp = await req(appSession, 'POST', `/api/projects/${fixtures.app}/publish`, { body: {}, ip: IP_MAIN });
    fixtures.appSlug = publishApp.body?.publication?.slug;
    check('the fixture app publishes to a slug for the browser run', publishApp.status === 200 && typeof fixtures.appSlug === 'string', {
      status: publishApp.status,
      slug: fixtures.appSlug,
    });
  }

  if (!HTTP_ONLY) await runBrowser();
} catch (err) {
  check('the harness ran to the end without throwing', false, err?.stack ?? String(err));
} finally {
  await sql.end({ timeout: 5 }).catch(() => {});
  section('SUMMARY');
  log(`checks passed: ${passes}`);
  log(`checks failed: ${failures}`);
  log(failures === 0 ? 'RESULT: ALL PASS' : 'RESULT: FAILURES PRESENT');
  log(`Finished: ${new Date().toISOString()}`);
  process.exit(failures === 0 ? 0 : 1);
}
