// Why can the browser not open the bare public IP while curl from the same
// workstation can? Records the observable facts instead of guessing.
//
//   node scripts/m5-public-probe.mjs --url http://119.28.7.15 --out docs/evidence/m5-public-probe.log
//
// Reports: navigation result, document state, the body text the browser ended up
// with, the net::ERR_* code per failed request, and the same URL fetched with
// plain `fetch` from inside the page (which uses the same browser network stack).

import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const URL_TARGET = arg('url', 'http://119.28.7.15');
const CDP_HTTP = process.env.CDP_HTTP ?? 'http://127.0.0.1:9333';
const OUT = arg('out', '');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const lines = [];
const log = (line = '') => {
  lines.push(line);
  console.log(line);
  if (OUT) {
    mkdirSync(dirname(OUT), { recursive: true });
    appendFileSync(OUT, `${line}\n`);
  }
};

log('# M5 public-URL browser probe');
log(`# at: ${new Date().toISOString()}`);
log(`# url: ${URL_TARGET}`);
log(`# cdp: ${CDP_HTTP}`);
log('');

const version = await (await fetch(`${CDP_HTTP}/json/version`)).json();
const socket = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true });
  socket.addEventListener('error', reject, { once: true });
});
let nextId = 1;
const pending = new Map();
const failures = [];
socket.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  if (message.method === 'Network.loadingFailed') {
    failures.push(message.params);
    return;
  }
  if (!message.id) return;
  const entry = pending.get(message.id);
  if (!entry) return;
  pending.delete(message.id);
  if (message.error) entry.reject(new Error(message.error.message));
  else entry.resolve(message.result);
});
const send = (method, params = {}, sessionId = undefined) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });

const { browserContextId } = await send('Target.createBrowserContext', { disposeOnDetach: false });
const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
const s = (method, params = {}) => send(method, params, sessionId);

await s('Page.enable');
await s('Network.enable');
const nav = await s('Page.navigate', { url: URL_TARGET }).catch((err) => ({ error: err.message }));
log(`--- Page.navigate -> ${JSON.stringify(nav)}`);
await sleep(8000);

const state = await s('Runtime.evaluate', {
  expression: `({
    href: location.href,
    readyState: document.readyState,
    title: document.title,
    bodyText: (document.body?.innerText ?? '').slice(0, 300),
    hasRoot: !!document.querySelector('#__next, main, [data-testid]'),
  })`,
  returnByValue: true,
  awaitPromise: true,
});
log(`--- document state -> ${JSON.stringify(state.result?.value ?? state)}`);

const fetched = await s('Runtime.evaluate', {
  expression: `(async () => {
    try {
      const res = await fetch(${JSON.stringify(URL_TARGET)} + '/api/health', { mode: 'cors' });
      return { ok: res.ok, status: res.status, body: (await res.text()).slice(0, 120) };
    } catch (error) {
      return { error: String(error) };
    }
  })()`,
  returnByValue: true,
  awaitPromise: true,
});
log(`--- in-page fetch -> ${JSON.stringify(fetched.result?.value ?? fetched)}`);

log('');
log(`--- Network.loadingFailed events: ${failures.length}`);
for (const failure of failures.slice(0, 10)) {
  log(`    ${failure.errorText} type=${failure.type} blockedReason=${failure.blockedReason ?? '-'} cors=${failure.corsErrorStatus ? JSON.stringify(failure.corsErrorStatus) : '-'}`);
}

await send('Target.closeTarget', { targetId });
await send('Target.disposeBrowserContext', { browserContextId });
socket.close();
log('');
log('# finished_at: ' + new Date().toISOString());
