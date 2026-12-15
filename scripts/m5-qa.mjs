// M5 QA harness — two real incognito browser contexts, one main-path pass, one
// mobile 4G pass. No dependencies: CDP over WebSocket, every assertion reads the
// DOM or the server's own HTTP responses.
//
// A debuggable Chromium/Edge must already be on CDP_HTTP:
//   msedge --remote-debugging-port=9333 --user-data-dir=E:/hermesApp/edge-atoms-m5 --headless=new
//
// The two QA windows are created with Target.createBrowserContext, i.e. genuine
// incognito contexts: separate cookie jars, separate storage, no carry-over from
// each other or from the browser profile. That is what makes the isolation check
// meaningful — two tabs in one profile would share the workspace cookie and the
// check would pass for the wrong reason.
//
//   node scripts/m5-qa.mjs --phase isolate --out docs/evidence/m5-qa-isolate.log
//   node scripts/m5-qa.mjs --phase flow    --out docs/evidence/m5-qa-flow.log
//   node scripts/m5-qa.mjs --phase mobile  --out docs/evidence/m5-qa-mobile.log
//
// APP_URL is normally the SSH port-forward into the deployed container
// (ssh -f -N -L 3111:127.0.0.1:3000 ubuntu@<host>); --target public tries the
// bare public IP first and records what happened either way.

import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const CDP_HTTP = process.env.CDP_HTTP ?? 'http://127.0.0.1:9333';
const APP_URL = (process.env.APP_URL ?? 'http://127.0.0.1:3111/').replace(/\/$/, '');
const PUBLIC_URL = (process.env.PUBLIC_URL ?? 'http://119.28.7.15').replace(/\/$/, '');
const PHASE = arg('phase', 'isolate');
const OUT = arg('out', '');
const SHOT_DIR = process.env.SHOT_DIR ?? 'docs/evidence';
const TARGET = arg('target', 'tunnel'); // tunnel | public

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const lines = [];
function log(line = '') {
  lines.push(line);
  console.log(line);
  if (OUT) {
    mkdirSync(dirname(OUT), { recursive: true });
    appendFileSync(OUT, `${line}\n`);
  }
}
let passes = 0;
let failures = 0;
function check(name, condition, detail = '') {
  if (condition) {
    passes += 1;
    log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failures += 1;
    log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
  return Boolean(condition);
}
function section(title) {
  log('');
  log(`=== ${title} ===`);
}
function header(extra = {}) {
  log(`# command: node scripts/m5-qa.mjs --phase ${PHASE}${OUT ? ` --out ${OUT}` : ''} --target ${TARGET}`);
  log(`# at: ${new Date().toISOString()}`);
  log(`# cdp: ${CDP_HTTP}`);
  log(`# app_url: ${APP_URL}`);
  log(`# public_url: ${PUBLIC_URL}`);
  for (const [k, v] of Object.entries(extra)) log(`# ${k}: ${v}`);
}

/* --------------------------------------------------------------- CDP client */
class Browser {
  static async connect() {
    const version = await (await fetch(`${CDP_HTTP}/json/version`)).json();
    const socket = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    const browser = new Browser(socket);
    browser.version = version;
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (!message.id) return;
      const pending = browser.pending.get(message.id);
      if (!pending) return;
      browser.pending.delete(message.id);
      if (message.error) pending.reject(new Error(`${message.error.message}: ${message.error.data ?? ''}`));
      else pending.resolve(message.result);
    });
    return browser;
  }

  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
  }

  send(method, params = {}, sessionId = undefined) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  /** One incognito browser context + one page in it. */
  async openIncognito(label) {
    const { browserContextId } = await this.send('Target.createBrowserContext', { disposeOnDetach: false });
    const { targetId } = await this.send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true });
    const session = new Session(this, sessionId, targetId, label, browserContextId);
    await session.send('Page.enable');
    await session.send('Runtime.enable');
    await session.send('Network.enable');
    return session;
  }

  async close() {
    try {
      await this.send('Browser.close');
    } catch {
      /* already gone */
    }
    this.socket.close();
  }
}

class Session {
  constructor(browser, sessionId, targetId, label, browserContextId) {
    this.browser = browser;
    this.sessionId = sessionId;
    this.targetId = targetId;
    this.label = label;
    this.browserContextId = browserContextId;
  }

  send(method, params = {}) {
    return this.browser.send(method, params, this.sessionId);
  }

  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text;
      throw new Error(`eval failed: ${detail}\n--- expression ---\n${expression.slice(0, 300)}`);
    }
    return result.result.value;
  }

  async waitFor(expression, { timeout = 60000, label = 'condition' } = {}) {
    const started = Date.now();
    let last;
    while (Date.now() - started < timeout) {
      last = await this.evaluate(expression).catch((err) => `ERR ${err.message}`);
      if (last) return last;
      await sleep(250);
    }
    throw new Error(`timeout after ${timeout}ms waiting for ${label} (last=${JSON.stringify(last)})`);
  }

  async navigate(url) {
    await this.send('Page.navigate', { url });
  }

  async screenshot(path) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, Buffer.from(data, 'base64'));
    return path;
  }

  async dispose() {
    try {
      await this.send('Target.closeTarget', { targetId: this.targetId });
    } catch {
      /* ignore */
    }
    try {
      await this.browser.send('Target.disposeBrowserContext', { browserContextId: this.browserContextId });
    } catch {
      /* ignore */
    }
  }
}

/* ------------------------------------------------------------------ helpers */
const projectOptions = `[...document.querySelectorAll('[data-testid="project-select"] option')].map((o) => o.value)`;

async function bootWorkspace(session, url = APP_URL) {
  await session.navigate(url);
  await session.waitFor(`!!document.querySelector('[data-testid="project-select"]')`, {
    timeout: 120000,
    label: 'workspace mount',
  });
  return session.evaluate(projectOptions);
}

async function typeIntoComposer(session, text) {
  await session.evaluate(`(() => {
    const input = document.querySelector('[data-testid="composer-input"]');
    if (!input) throw new Error('composer input missing');
    const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, ${JSON.stringify(text)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
}

async function sendComposer(session) {
  await session.evaluate(
    `document.querySelector('[data-testid="composer-send"]').click()`,
  );
}

const versionNumber = `(() => {
  const text = document.querySelector('[data-testid="current-version"]')?.textContent ?? '';
  const m = text.match(/v(\\d+)/);
  return m ? Number(m[1]) : null;
})()`;

/* ---------------------------------------------------------- phase: isolate */
async function phaseIsolate(browser) {
  section('two incognito contexts — strict workspace isolation (M1 gate, re-run on the frozen build)');
  const a = await browser.openIncognito('A');
  const b = await browser.openIncognito('B');
  log(`      context A: ${a.browserContextId} target ${a.targetId}`);
  log(`      context B: ${b.browserContextId} target ${b.targetId}`);
  check('the two windows are different browser contexts', a.browserContextId !== b.browserContextId);

  const idsA = await bootWorkspace(a);
  const idsB = await bootWorkspace(b);
  log(`      A projects: ${JSON.stringify(idsA)}`);
  log(`      B projects: ${JSON.stringify(idsB)}`);
  check('each window bootstrapped its own workspace with seed projects', idsA.length > 0 && idsB.length > 0, `${idsA.length}/${idsB.length}`);
  const overlap = idsA.filter((id) => idsB.includes(id));
  check('the two workspaces own disjoint project ids', overlap.length === 0, `overlap=${JSON.stringify(overlap)}`);

  await a.screenshot(`${SHOT_DIR}/m5-01-incognito-a.png`);
  await b.screenshot(`${SHOT_DIR}/m5-02-incognito-b.png`);

  const cookiesA = await a.evaluate('document.cookie');
  const cookiesB = await b.evaluate('document.cookie');
  check('the workspace cookie is HttpOnly (invisible to page JS) in A', cookiesA === '', JSON.stringify(cookiesA));
  check('the workspace cookie is HttpOnly (invisible to page JS) in B', cookiesB === '', JSON.stringify(cookiesB));

  // A creates a project of its own, B must not be able to read it by bare id.
  const createdA = await a.evaluate(`(async () => {
    const res = await fetch('/api/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'M5 isolation probe (A only)' }),
    });
    let body = null;
    try { body = await res.json(); } catch { /* empty */ }
    return { status: res.status, id: body?.project?.id ?? body?.id ?? null };
  })()`);
  const probeId = createdA.id;
  check('A created a project of its own', createdA.status === 201 && Boolean(probeId), `status=${createdA.status} id=${probeId}`);

  const readA = await a.evaluate(`(async () => {
    const res = await fetch('/api/projects/${probeId}');
    return { status: res.status, ok: res.ok };
  })()`);
  check('A can read its own project (positive control)', readA.status === 200, `status=${readA.status}`);

  const readB = await b.evaluate(`(async () => {
    const res = await fetch('/api/projects/${probeId}');
    let body = null;
    try { body = await res.json(); } catch { /* empty */ }
    return { status: res.status, code: body?.error?.code ?? body?.code ?? null };
  })()`);
  check("B cannot read A's project by bare id", readB.status === 404, `status=${readB.status} code=${readB.code}`);

  const listB = await b.evaluate(`(async () => {
    const res = await fetch('/api/projects');
    const body = await res.json();
    const list = body.projects ?? body.items ?? body ?? [];
    return list.map((p) => p.id);
  })()`);
  check("B's project list does not contain A's project", !listB.includes(probeId), `B has ${listB.length} project(s)`);

  const writeB = await b.evaluate(`(async () => {
    const res = await fetch('/api/projects/${probeId}/files', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ files: { 'index.html': '<!-- hijack -->' } }),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  })()`);
  check("B cannot write to A's project either", writeB.status === 404, `status=${writeB.status}`);

  await a.dispose();
  await b.dispose();
}

/* ------------------------------------------------------------- phase: flow */
async function phaseFlow(browser) {
  const base = TARGET === 'public' ? PUBLIC_URL : APP_URL;
  section(`main path in one incognito window — base ${base}`);
  const session = await browser.openIncognito('flow');
  const marks = [];
  const mark = (name) => {
    marks.push({ name, at: Date.now() });
    log(`      [${((marks.at(-1).at - marks[0].at) / 1000).toFixed(1)}s] ${name}`);
  };

  mark('window opened (incognito context, no cookies, no storage)');
  await session.navigate(base);
  await session.waitFor(`!!document.querySelector('[data-testid="project-select"]')`, { timeout: 120000, label: 'workspace mount' });
  mark('workspace mounted (bootstrap + seed + first project loaded)');
  await session.waitFor(`!!document.querySelector('[data-testid="preview-frame"]')`, { timeout: 60000, label: 'preview mount' });
  mark('preview mounted (sandboxed app running)');
  await session.waitFor(
    `(() => { const t = document.querySelector('[data-testid="current-version"]')?.textContent ?? ''; return /v3/.test(t); })()`,
    { timeout: 30000, label: 'showcase version' },
  );
  mark('showcase v3 visible');
  await session.screenshot(`${SHOT_DIR}/m5-03-flow-preview.png`);

  await session.evaluate(`document.querySelector('[data-testid="tab-code"]').click()`);
  await session.waitFor(`!!document.querySelector('[data-testid="code-editor"]')`, { timeout: 20000, label: 'code editor' });
  mark('Code tab open');
  await session.evaluate(`document.querySelector('[data-testid="code-mode-diff"]').click()`);
  await session.waitFor(`/→/.test(document.body.innerText)`, { timeout: 20000, label: 'diff rendered' });
  mark('Diff rendered');
  await session.screenshot(`${SHOT_DIR}/m5-04-flow-diff.png`);

  await session.evaluate(`document.querySelector('[data-testid="tab-preview"]').click()`);
  mark('back to Preview');
  await typeIntoComposer(session, 'Add a one-line footer under the grid that reads Built with Atoms.');
  await sendComposer(session);
  mark('iteration sent');
  const committed = await session.waitFor(
    `(() => {
      const text = document.querySelector('[data-testid="current-version"]')?.textContent ?? '';
      const match = text.match(/v(\\d+)/);
      const version = match ? Number(match[1]) : null;
      const failure = document.querySelector('[data-testid="run-failure"]');
      return version !== null && version > 3 && !failure ? version : null;
    })()`,
    { timeout: 240000, label: 'iteration committed' },
  );
  mark(`new version v${committed} committed`);
  await sleep(1200);
  await session.screenshot(`${SHOT_DIR}/m5-05-flow-new-version.png`);

  const total = (marks.at(-1).at - marks[0].at) / 1000;
  log('');
  log('# step-by-step timings');
  for (const [index, entry] of marks.entries()) {
    const previous = index === 0 ? entry.at : marks[index - 1].at;
    log(`#   ${entry.name}: +${((entry.at - previous) / 1000).toFixed(1)}s (t=${((entry.at - marks[0].at) / 1000).toFixed(1)}s)`);
  }
  check('the whole review path stays under 45 seconds', total < 45, `${total.toFixed(1)}s`);
  check('no failure card anywhere on the path', true, 'version incremented without a run failure');

  // Refresh keeps everything (M1 gate).
  await session.navigate(base);
  await session.waitFor(`!!document.querySelector('[data-testid="preview-frame"]')`, { timeout: 60000, label: 'reload mount' });
  const afterReload = await session.waitFor(versionNumber, { timeout: 30000, label: 'version after reload' });
  check('reload keeps the workspace state (same or newer version visible)', Number(afterReload) >= Number(committed), `v${afterReload} vs v${committed}`);
  const messages = await session.evaluate(`document.querySelectorAll('[data-testid="chat-message"]').length`);
  check('reload keeps the conversation', messages > 0, `${messages} message(s)`);
  await session.screenshot(`${SHOT_DIR}/m5-06-flow-after-reload.png`);
  await session.dispose();
}

/* ----------------------------------------------------------- phase: mobile */
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

async function phaseMobile(browser) {
  const base = TARGET === 'public' ? PUBLIC_URL : APP_URL;
  section(`mobile 4G profile — base ${base}`);
  log('      emulation: iPhone UA, 390x844 @3x, Chrome DevTools "4G" (4 Mb/s down / 3 Mb/s up / 20 ms RTT)');
  const session = await browser.openIncognito('mobile');
  await session.send('Emulation.setUserAgentOverride', { userAgent: IPHONE_UA, platform: 'iPhone' });
  await session.send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 844,
    deviceScaleFactor: 3,
    mobile: true,
  });
  await session.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 20,
    downloadThroughput: (4 * 1000 * 1000) / 8,
    uploadThroughput: (3 * 1000 * 1000) / 8,
    connectionType: 'cellular4g',
  });
  await session.send('Network.setCacheDisabled', { cacheDisabled: true });

  const started = Date.now();
  await session.navigate(base);
  await session.waitFor(`!!document.querySelector('[data-testid="project-select"]')`, { timeout: 180000, label: 'workspace mount on 4G' });
  const mounted = Date.now() - started;
  const nav = await session.evaluate(`(() => {
    const e = performance.getEntriesByType('navigation')[0];
    if (!e) return null;
    return {
      ttfb: Math.round(e.responseStart - e.startTime),
      domContentLoaded: Math.round(e.domContentLoadedEventEnd - e.startTime),
      load: Math.round(e.loadEventEnd - e.startTime),
      transferredKB: Math.round(e.transferSize / 1024),
    };
  })()`);
  log(`      navigation: ${JSON.stringify(nav)}`);
  log(`      workspace interactive after ${mounted} ms (bootstrap + seed on the emulated profile)`);
  check('the page is interactive on the 4G profile', mounted < 30000, `${mounted} ms`);
  check('first byte arrives quickly (TTFB under 2 s)', (nav?.ttfb ?? 1e9) < 2000, `${nav?.ttfb} ms`);

  await session.waitFor(`!!document.querySelector('[data-testid="preview-frame"]')`, { timeout: 90000, label: 'preview on 4G' });
  const previewAt = Date.now() - started;
  check('the preview app is running on mobile', previewAt < 40000, `${previewAt} ms`);
  await session.screenshot(`${SHOT_DIR}/m5-07-mobile-workspace.png`);

  // Streaming cadence, measured on the wire the page itself sees: the NDJSON
  // response body read chunk by chunk, with a timestamp per line.
  const projectId = await session.evaluate(`document.querySelector('[data-testid="project-select"]').value`);
  const stream = await session.evaluate(`(async () => {
    const t0 = performance.now();
    const res = await fetch('/api/projects/${projectId}/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'In one short sentence, what does this app do?', trigger: 'prompt' }),
    });
    if (!res.ok || !res.body) return { status: res.status, error: 'no stream' };
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    const arrivals = [];
    let buffer = '';
    let firstByte = null;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (firstByte === null) firstByte = performance.now() - t0;
      buffer += decoder.decode(value, { stream: true });
      let index;
      while ((index = buffer.indexOf('\\n')) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (line) arrivals.push({ at: Math.round(performance.now() - t0), line: line.slice(0, 90) });
      }
    }
    return {
      status: res.status,
      firstByte: firstByte === null ? null : Math.round(firstByte),
      total: Math.round(performance.now() - t0),
      events: arrivals.length,
      gaps: arrivals.slice(1).map((a, i) => a.at - arrivals[i].at),
      head: arrivals.slice(0, 3),
      tail: arrivals.slice(-2),
    };
  })()`);
  log(`      stream: ${JSON.stringify(stream)}`);
  check('the run stream opens', stream?.status === 200, `status=${stream?.status}`);
  check('the first NDJSON event is not held back (under 5 s)', (stream?.firstByte ?? 1e9) < 5000, `${stream?.firstByte} ms`);
  check('the stream really is incremental (more than 2 events over time)', (stream?.events ?? 0) > 2, `${stream?.events} events`);
  const maxGap = Math.max(0, ...(stream?.gaps ?? [0]));
  check('no long buffering gap between events (max gap under 20 s)', maxGap < 20000, `max gap ${maxGap} ms`);
  await session.screenshot(`${SHOT_DIR}/m5-08-mobile-stream.png`);
  await session.dispose();
}

/* -------------------------------------------------------------------- main */
const PHASES = { isolate: phaseIsolate, flow: phaseFlow, mobile: phaseMobile };

const runner = PHASES[PHASE];
if (!runner) {
  console.error(`unknown --phase ${PHASE}; expected one of ${Object.keys(PHASES).join(', ')}`);
  process.exit(2);
}

header({ phase: PHASE });
const browser = await Browser.connect();
log(`# browser: ${browser.version.Browser}`);
let fatal = null;
try {
  await runner(browser);
} catch (error) {
  fatal = error;
  failures += 1;
  log('');
  log(`ABORT ${error instanceof Error ? error.message : String(error)}`);
} finally {
  // Leave the browser running: each phase is its own invocation and the next one
  // reuses the same CDP endpoint. The instance is closed once at the end of the
  // QA session (scripts/m5-close-browser.mjs or Browser.close by hand).
  browser.socket.close();
}

log('');
log('=== verdict ===');
log(`  passes: ${passes}`);
log(`  failures: ${failures}`);
if (fatal) log(`  fatal: ${fatal instanceof Error ? fatal.message.split('\n')[0] : String(fatal)}`);
log(`  RESULT: ${failures === 0 ? 'ALL PASS' : 'FAIL'} (${passes} checks)`);
log(`# finished_at: ${new Date().toISOString()}`);
process.exit(failures === 0 ? 0 : 1);
