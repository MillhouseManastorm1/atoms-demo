// S15-07 browser probe — the Workbench publish control in a real Chromium, over an
// INSECURE http origin.
//
//   BASE=http://10.184.224.47:3107 node scripts/s15-07-browser.mjs \
//     --out docs/evidence/s15-07-browser.log
//
// Why an IP instead of 127.0.0.1: this card's DoD is "HTTP IP 下点击复制真进剪贴板".
// Chromium treats http://127.0.0.1 and http://localhost as *potentially trustworthy*
// origins, so `navigator.clipboard` exists there and the downgrade path would never
// run. Running on the machine's LAN address gives the same situation as a public IP:
// `window.isSecureContext === false` and `navigator.clipboard === undefined`.
//
// What only a browser can show, and therefore what this script is about:
//
//   1. the control exists in Workbench state and nowhere else (Home hides it);
//   2. the button really flips electric-blue `Publish` → green-dot `Live · vN`;
//   3. clicking Copy on the HTTP origin lands the URL in the real clipboard — proven
//      by pasting with a real Ctrl+V into an empty textarea, not by trusting the
//      component's own "Copied" label;
//   4. choosing Version N and pressing Update / Unpublish / Publish really drives the
//      public pointer, checked against `/p/[slug]` over HTTP;
//   5. nothing throws: no console error, no unhandled exception, no 5xx, no inline
//      `publish-error`.
//
// Every click that matters is dispatched through `Input.dispatchMouseEvent` (a
// trusted gesture), because `document.execCommand('copy')` needs user activation —
// an `element.click()` from script would make the copy test prove nothing.
//
// The probe never leaves anything behind: Chromium is closed with `Browser.close`,
// the throwaway profile is deleted, and the extra tab opened by "Open ↗" is closed
// by `Target.closeTarget`.
//
// Side effect, disclosed on purpose: the system clipboard ends up holding the test
// public URL. The pre-existing clipboard content is measured (empty? length?) but
// never printed, so nothing the user had copied can leak into the evidence log.

import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const BASE = (process.env.BASE ?? 'http://10.184.224.47:3107').replace(/\/$/, '');
const OUT = arg('out', '');
const PORT = Number(arg('port', '9336'));
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PROFILE = arg('profile', 'E:/Hermes/profiles/backend-forge/cache/scratch/s15-07/chrome-profile');
const BASE_HOST = new URL(BASE).hostname;
const WORKSPACE_COOKIE = 'atoms_workspace_token';

if (OUT) {
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, '');
}
function log(line = '') {
  console.log(line);
  if (OUT) appendFileSync(OUT, `${line}\n`);
}
let failures = 0;
let totalChecks = 0;
function check(name, ok, detail = '') {
  totalChecks += 1;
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
    await sleep(120);
  }
}

log('S15-07 browser probe — Workbench publish control over an insecure http origin');
log(`Base URL: ${BASE}`);
log(`Browser:  ${CHROME}`);
log(`Started:  ${new Date().toISOString()}`);
log('');

/* ------------------------------------------------------------------ */
/* 1. Fixtures over the real API                                        */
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

/** A per-version needle the public page must (or must not) contain. */
const MARKER = 's15-07-live-marker';

log('=== 1. fixtures: one project with versions 1..3 ===');
const boot = await api('/api/bootstrap', { method: 'POST' });
check('POST /api/bootstrap -> 200', boot.status === 200, `status=${boot.status}`);
const token = jar.get(WORKSPACE_COOKIE) ?? null;
check('the workspace cookie was issued', typeof token === 'string' && token.length > 0,
  token ? `length=${token.length}` : 'missing');

const created = await api('/api/projects', {
  method: 'POST',
  body: JSON.stringify({ title: 'S15-07 Workbench publish', mode: 'engineer' }),
});
const projectId = created.json?.project?.id;
const baseFiles = created.json?.files ?? {};
check('POST /api/projects -> 201 with a scaffold',
  created.status === 201 && typeof projectId === 'string', `status=${created.status} project=${projectId}`);
check('the scaffold carries index.html', typeof baseFiles['index.html'] === 'string');

const stamp = (files, needle) => {
  const next = { ...files };
  const html = next['index.html'];
  next['index.html'] = html.includes('</head>')
    ? html.replace('</head>', `<meta name="${MARKER}" content="${needle}"></head>`)
    : `${html}<meta name="${MARKER}" content="${needle}">`;
  return { files: next, needle };
};
const v2 = stamp(baseFiles, 'v2-payload');
const v3 = stamp(baseFiles, 'v3-payload');
const saveV2 = await api(`/api/projects/${projectId}/files`, {
  method: 'POST',
  body: JSON.stringify({ files: v2.files, label: 'S15-07 v2' }),
});
const saveV3 = await api(`/api/projects/${projectId}/files`, {
  method: 'POST',
  body: JSON.stringify({ files: v3.files, label: 'S15-07 v3' }),
});
check('two draft saves land', saveV2.status === 200 && saveV3.status === 200,
  `v2=${saveV2.status} v3=${saveV3.status}`);

const detail = await api(`/api/projects/${projectId}`);
const numbers = (detail.json?.versions ?? []).map((v) => v.number).sort((a, b) => a - b);
check('the project holds versions 1..3', numbers.join(',') === '1,2,3', `versions=[${numbers}]`);
check('nothing is published yet', detail.json?.publication === null,
  `publication=${JSON.stringify(detail.json?.publication)}`);
log(`workbench URL: ${BASE}/?p=${projectId}`);
log('');

/* ------------------------------------------------------------------ */
/* 2. Launch Chromium on a throwaway profile                            */
/* ------------------------------------------------------------------ */
log('=== 2. launch a headless Chromium on its own profile ===');
check('chrome binary exists', existsSync(CHROME), CHROME);
// A leftover profile from an interrupted run would restore its own session; start
// from nothing every time.
rmSync(PROFILE, { recursive: true, force: true });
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
    '--window-size=1440,900',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${PROFILE}`,
    'about:blank',
  ],
  { stdio: 'ignore' },
);
// Whatever happens later (a thrown check, a failed wait), do not leave the browser
// or its throwaway profile behind.
process.on('exit', () => {
  try {
    if (chrome.exitCode === null) chrome.kill();
  } catch {
    // already gone
  }
  try {
    rmSync(PROFILE, { recursive: true, force: true });
  } catch {
    // best effort on Windows file locks
  }
});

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
/* 3. A small CDP client                                                */
/* ------------------------------------------------------------------ */
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true });
  socket.addEventListener('error', reject, { once: true });
});

let nextId = 1;
const pending = new Map();
const consoleErrors = [];
const exceptions = [];
const logErrors = [];
const serverErrors = [];
let pageTargets = [];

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
  switch (message.method) {
    case 'Runtime.exceptionThrown':
      exceptions.push(
        message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text,
      );
      break;
    case 'Runtime.consoleAPICalled':
      if (message.params.type === 'error') {
        consoleErrors.push(
          message.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 400),
        );
      }
      break;
    case 'Log.entryAdded':
      if (message.params.entry.level === 'error') {
        const entry = message.params.entry;
        logErrors.push(`${entry.text}${entry.url ? ` [${entry.url}]` : ''}`.slice(0, 400));
      }
      break;
    case 'Network.responseReceived':
      if (message.params.response.status >= 500) {
        serverErrors.push(`${message.params.response.status} ${message.params.response.url}`);
      }
      break;
    case 'Target.targetCreated':
      if (message.params.targetInfo.type === 'page') pageTargets.push(message.params.targetInfo);
      break;
    default:
      break;
  }
});

function send(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, (message) =>
      message.error ? reject(new Error(`${method}: ${message.error.message}`)) : resolve(message.result),
    );
    socket.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) {
    const description = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text;
    return { error: description };
  }
  return { value: result.result.value };
}

/** Read one expression and fail loudly instead of silently returning undefined. */
async function read(expression, label = expression) {
  const result = await evaluate(expression);
  if (result.error) throw new Error(`${label}: ${result.error}`);
  return result.value;
}

const q = (testid) => `document.querySelector('[data-testid="${testid}"]')`;
const textOf = (testid) =>
  read(`(() => { const el = ${q(testid)}; return el ? el.textContent.trim() : null; })()`, `text ${testid}`);
const attrOf = (testid, attribute) =>
  read(
    `(() => { const el = ${q(testid)}; return el ? el.getAttribute('${attribute}') : null; })()`,
    `attr ${testid}@${attribute}`,
  );
const exists = (testid) => read(`Boolean(${q(testid)})`, `exists ${testid}`);

/** A trusted click: execCommand('copy') needs real user activation. */
async function realClickExpr(elementExpr, label = elementExpr) {
  const rect = await read(
    `(() => {
      const el = (${elementExpr});
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return null;
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`,
    `rect ${label}`,
  );
  if (!rect) throw new Error(`cannot click ${label}: element missing or not rendered`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y, button: 'none' });
  await send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: rect.x,
    y: rect.y,
    button: 'left',
    buttons: 1,
    clickCount: 1,
  });
  await send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: rect.x,
    y: rect.y,
    button: 'left',
    buttons: 0,
    clickCount: 1,
  });
  await sleep(180);
}
const realClick = (testid) => realClickExpr(q(testid), testid);

/** React listens to `change`; setting `.value` directly would not notify it. */
async function chooseVersion(number) {
  const applied = await read(
    `(() => {
      const select = ${q('publish-version-select')};
      if (!select) return { ok: false, reason: 'no select' };
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
      setter.call(select, '${number}');
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, value: select.value };
    })()`,
    'choose version',
  );
  await sleep(180);
  return applied;
}

await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
await send('Log.enable');
await send('Target.setDiscoverTargets', { discover: true });

/** The browser must use the same workspace the fixtures were created in. */
await send('Network.setCookie', {
  name: WORKSPACE_COOKIE,
  value: token,
  domain: BASE_HOST,
  path: '/',
  httpOnly: true,
  sameSite: 'Lax',
});

async function navigate(url) {
  await send('Page.navigate', { url });
  await waitFor(async () => (await evaluate('document.readyState')).value === 'complete', 45000, `load of ${url}`);
}

/** Wait until the workbench shell has bootstrapped into the target project. */
async function bootWorkbench() {
  await navigate(`${BASE}/?p=${projectId}`);
  await waitFor(async () => await exists('publish-button'), 45000, 'the publish control');
  await waitFor(async () => await exists('workspace-surface'), 20000, 'the workspace surface');
}

/* ------------------------------------------------------------------ */
/* 4. The origin really is insecure (that is the whole point)           */
/* ------------------------------------------------------------------ */
log('=== 3. the probe really runs on an insecure http origin ===');
await bootWorkbench();
const origin = await read(
  `JSON.stringify({
    origin: window.location.origin,
    isSecureContext: window.isSecureContext,
    hasClipboard: typeof navigator.clipboard !== 'undefined',
    hasWriteText: typeof navigator.clipboard?.writeText === 'function',
    hasExecCommand: typeof document.execCommand === 'function'
  })`,
  'origin facts',
);
log(`window facts: ${origin}`);
const facts = JSON.parse(origin);
check('the page is served over plain http', facts.origin === BASE, facts.origin);
check('window.isSecureContext is false', facts.isSecureContext === false, String(facts.isSecureContext));
check('navigator.clipboard does not exist here', facts.hasClipboard === false, String(facts.hasClipboard));
check('navigator.clipboard.writeText does not exist here', facts.hasWriteText === false,
  String(facts.hasWriteText));
check('document.execCommand is still available (the downgrade path)', facts.hasExecCommand === true,
  String(facts.hasExecCommand));
log('');

/* ------------------------------------------------------------------ */
/* 5. Workbench only: Home hides the control                            */
/* ------------------------------------------------------------------ */
log('=== 4. the publish control is Workbench-only ===');
check('Workbench shows the publish button', (await exists('publish-button')) === true);
const unpublishedLabel = await textOf('publish-button');
const unpublishedPhase = await attrOf('publish-button', 'data-phase');
check('an unpublished project shows the bare label "Publish"', unpublishedLabel === 'Publish', unpublishedLabel);
check('…in the unpublished phase', unpublishedPhase === 'unpublished', String(unpublishedPhase));
check('…with no green dot', (await exists('publish-live-dot')) === false);
const electricBlue = await read(
  `(() => { const el = ${q('publish-button')}; const s = getComputedStyle(el); return JSON.stringify({ background: s.backgroundColor, color: s.color }); })()`,
  'button colour',
);
log(`unpublished button style: ${electricBlue}`);
const blue = JSON.parse(electricBlue);
check('…painted electric blue (#4F6BFF)', blue.background === 'rgb(79, 107, 255)', blue.background);

await realClick('brand-home');
await waitFor(async () => (await exists('publish-button')) === false, 10000, 'Home view');
check('Home hides the publish button', (await exists('publish-button')) === false);
check('…and hides the publish popover too', (await exists('publish-popover')) === false);

await realClick('view-workbench');
await waitFor(async () => (await exists('publish-button')) === true, 20000, 'Workbench view');
check('Workbench brings it back', (await exists('publish-button')) === true);
log('');

/* ------------------------------------------------------------------ */
/* 6. Popover: picker options, isolation copy, publish                  */
/* ------------------------------------------------------------------ */
log('=== 5. popover contents and the first publish ===');
await realClick('publish-button');
await waitFor(async () => (await exists('publish-popover')) === true, 10000, 'the popover');
check('the popover opens', (await exists('publish-popover')) === true);
check('an unpublished project shows no link row yet', (await exists('publish-url')) === false);

const options = await read(
  `JSON.stringify([...${q('publish-version-select')}.options].map((o) => o.textContent.trim()))`,
  'version options',
);
log(`picker options: ${options}`);
const optionList = JSON.parse(options);
check('the picker offers Version 1..N', optionList.join(' | ') === 'Version 1 | Version 2 | Version 3',
  optionList.join(' | '));
check('a never-published project starts on the newest draft (v3)',
  (await read(`${q('publish-version-select')}.value`)) === '3');

const isolation = await textOf('publish-isolation');
log(`isolation notice: ${isolation}`);
check('the popover explains draft/live isolation', isolation !== null && isolation.toLowerCase().includes('public'),
  isolation ?? 'null');

check('the primary action is "Publish"', (await textOf('publish-primary')) === 'Publish');
check('there is no Unpublish button before the first publish', (await exists('publish-unpublish')) === false);

check('choosing v2 is accepted by the picker', (await chooseVersion(2)).ok === true);
check('the hint follows the selection',
  ((await textOf('publish-hint')) ?? '').includes('v2'), (await textOf('publish-hint')) ?? 'null');

await realClick('publish-primary');
await waitFor(async () => (await attrOf('publish-button', 'data-phase')) === 'live', 20000, 'the live phase');
const liveLabel = await textOf('publish-button');
const livePhase = await attrOf('publish-button', 'data-phase');
const liveVersionAttr = await attrOf('publish-button', 'data-live-version');
check('the button flips to "Live · v2"', liveLabel === 'Live · v2', String(liveLabel));
check('…in the live phase', livePhase === 'live', String(livePhase));
check('…reporting live version 2', liveVersionAttr === '2', String(liveVersionAttr));
check('…with a green dot', (await exists('publish-live-dot')) === true);
// The button has a CSS transition; measure the settled colour, not a blend.
await sleep(500);
const liveStyle = await read(
  `(() => { const el = ${q('publish-button')}; const s = getComputedStyle(el); return JSON.stringify({ background: s.backgroundColor, color: s.color }); })()`,
  'live button style',
);
log(`live button style: ${liveStyle}`);
const green = JSON.parse(liveStyle);
check('…repainted to the green pill (#EDF9F1 on #1F7A3D)', green.background === 'rgb(237, 249, 241)' &&
  green.color === 'rgb(31, 122, 61)', `${green.background} / ${green.color}`);

const publicUrl = await textOf('publish-url');
log(`public URL shown by the popover: ${publicUrl}`);
check('the popover shows the public link', typeof publicUrl === 'string' && publicUrl.startsWith(`${BASE}/p/`),
  String(publicUrl));
const slug = typeof publicUrl === 'string' ? publicUrl.split('/p/')[1] : null;
check('…with a 16-character slug', typeof slug === 'string' && slug.length === 16, String(slug));
check('the panel is now labelled Live', (await textOf('publish-phase')) === 'Live');
check('the version list marks the live one',
  JSON.parse(await read(`JSON.stringify([...${q('publish-version-select')}.options].map((o) => o.textContent.trim()))`))
    .includes('Version 2 · live'));
check('the primary action became "Update"', (await textOf('publish-primary')) === 'Update');
check('an Unpublish button appeared', (await exists('publish-unpublish')) === true);
check('the primary action is still enabled', (await read(`${q('publish-primary')}.disabled`)) === false);

const servedV2 = await fetch(publicUrl, { cache: 'no-store' });
const servedV2Body = await servedV2.text();
check('the public link serves the live version over HTTP', servedV2.status === 200, `status=${servedV2.status}`);
check('…and it really is v2 payload', servedV2Body.includes(v2.needle), `needle=${v2.needle}`);
check('…and not v3', servedV2Body.includes(v3.needle) === false);
log('');

/* ------------------------------------------------------------------ */
/* 7. DoD: copying over HTTP really reaches the clipboard               */
/* ------------------------------------------------------------------ */
log('=== 6. DoD — clicking Copy on the HTTP origin lands in the real clipboard ===');

/** Paste whatever the OS clipboard holds into an empty textarea, using real keys. */
async function pasteSink() {
  await read(
    `(() => {
      let sink = document.getElementById('s15-07-paste-sink');
      if (!sink) {
        sink = document.createElement('textarea');
        sink.id = 's15-07-paste-sink';
        sink.setAttribute('data-testid', 'paste-sink');
        sink.style.position = 'fixed';
        sink.style.left = '12px';
        sink.style.bottom = '12px';
        sink.style.width = '420px';
        sink.style.height = '52px';
        sink.style.zIndex = '2147483647';
        sink.style.background = '#fff';
        document.body.appendChild(sink);
      }
      sink.value = '';
      return true;
    })()`,
    'paste sink',
  );
  await realClick('paste-sink');
  await send('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    modifiers: 2,
    key: 'v',
    code: 'KeyV',
    windowsVirtualKeyCode: 86,
    nativeVirtualKeyCode: 86,
  });
  await send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    modifiers: 2,
    key: 'v',
    code: 'KeyV',
    windowsVirtualKeyCode: 86,
    nativeVirtualKeyCode: 86,
  });
  await sleep(350);
  let value = await read(`document.getElementById('s15-07-paste-sink').value`, 'paste value');
  if (value === '') {
    // Some headless builds route Ctrl+V past the editor command; the editing command
    // reads the same OS clipboard, so it is an equally valid proof — and which route
    // produced the paste is stated in the log rather than hidden.
    await realClick('paste-sink');
    await send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      modifiers: 2,
      key: 'v',
      code: 'KeyV',
      windowsVirtualKeyCode: 86,
      nativeVirtualKeyCode: 86,
      commands: ['Paste'],
    });
    await sleep(350);
    value = await read(`document.getElementById('s15-07-paste-sink').value`, 'paste value (command)');
    return { value, route: 'editing command Paste' };
  }
  return { value, route: 'Ctrl+V key event' };
}

// Control measurement: what does the clipboard hold *before* we copy? Recorded as a
// shape only — never the content, so the user's clipboard cannot leak into the log.
const before = await pasteSink();
log(
  `clipboard before the copy: ${
    before.value === '' ? 'empty' : `non-empty, ${before.value.length} chars`
  } (route: ${before.route})`,
);
check('the paste control works (it is not the source of a false PASS)',
  typeof before.value === 'string', `route=${before.route}`);

// Re-open the popover: clicking the sink closed it (outside click), as designed.
if ((await exists('publish-popover')) === false) await realClick('publish-button');
await waitFor(async () => (await exists('publish-copy')) === true, 10000, 'the copy button');

await realClick('publish-copy');
await waitFor(async () => (await attrOf('publish-copy', 'data-copy-strategy')) !== '', 5000, 'the copy result')
  .catch(() => undefined);
const copyLabel = await textOf('publish-copy');
const copyStrategy = await attrOf('publish-copy', 'data-copy-strategy');
log(`after clicking Copy: label="${copyLabel}" strategy="${copyStrategy}"`);
check('the copy button reports success', copyLabel === 'Copied', String(copyLabel));
check('…through the execCommand downgrade path, as an http origin requires',
  copyStrategy === 'exec-command', String(copyStrategy));

const after = await pasteSink();
log(`clipboard after the copy: ${after.value === '' ? 'empty' : `${after.value.length} chars`} (route: ${after.route})`);
check('a real Ctrl+V pastes a non-empty clipboard', after.value !== '', `length=${after.value.length}`);
check('the pasted text IS the public URL the popover showed', after.value === publicUrl,
  `pasted="${after.value}" wanted="${publicUrl}"`);
check('…so the clipboard content changed from what it held before', after.value !== before.value);
check('…and the copy did not need navigator.clipboard', (await read('typeof navigator.clipboard')) === 'undefined');
log('');

/* ------------------------------------------------------------------ */
/* 8. "Open ↗" really opens a new tab on the public URL                */
/* ------------------------------------------------------------------ */
log('=== 7. Open ↗ opens the public page in a new tab ===');
// Clicking the paste sink closed the popover (outside click, by design), so reopen
// it before reading the anchor.
if ((await exists('publish-open')) === false) await realClick('publish-button');
await waitFor(async () => (await exists('publish-open')) === true, 10000, 'the open link');
const anchor = await read(
  `JSON.stringify((() => { const a = ${q('publish-open')}; return a ? { href: a.getAttribute('href'), target: a.getAttribute('target'), rel: a.getAttribute('rel') } : null; })())`,
  'open anchor',
);
log(`anchor: ${anchor}`);
const anchorFacts = JSON.parse(anchor);
check('the open link points at the public URL', anchorFacts?.href === publicUrl, String(anchorFacts?.href));
check('…and targets a new tab', anchorFacts?.target === '_blank', String(anchorFacts?.target));

await realClick('publish-open');
const newTab = await waitFor(async () => {
  const list = await (
    await fetch(`http://127.0.0.1:${PORT}/json/list`, { cache: 'no-store' })
  ).json();
  return list.find((entry) => entry.type === 'page' && entry.url.includes('/p/')) ?? null;
}, 20000, 'the new tab');
log(`new tab target: ${newTab.id} ${newTab.url}`);
check('a new page target opened on the public URL', String(newTab.url).includes(publicUrl), String(newTab.url));
const newTabResponse = await fetch(publicUrl, { cache: 'no-store' });
check('…and that URL answers 200 over HTTP', newTabResponse.status === 200, `status=${newTabResponse.status}`);
await send('Target.closeTarget', { targetId: newTab.id }).catch(() => undefined);
log('');

/* ------------------------------------------------------------------ */
/* 9. Switch version, Update, Unpublish, Publish again                  */
/* ------------------------------------------------------------------ */
log('=== 8. version switch, Update, Unpublish, Publish again ===');
if ((await exists('publish-popover')) === false) await realClick('publish-button');
await waitFor(async () => (await exists('publish-version-select')) === true, 10000, 'the picker');

check('choosing Version 3 is accepted', (await chooseVersion(3)).ok === true);
check('the hint names v3 as the update target',
  ((await textOf('publish-hint')) ?? '').includes('v3'), (await textOf('publish-hint')) ?? 'null');
await realClick('publish-primary');
await waitFor(async () => (await textOf('publish-button')) === 'Live · v3', 20000, 'Live · v3');
check('Update moves the badge to "Live · v3"', (await textOf('publish-button')) === 'Live · v3',
  String(await textOf('publish-button')));
check('the slug did not change', (await textOf('publish-url')) === publicUrl, String(await textOf('publish-url')));
await sleep(400);
const servedV3 = await fetch(publicUrl, { cache: 'no-store' });
const servedV3Body = await servedV3.text();
check('the public page now serves v3', servedV3Body.includes(v3.needle), `needle=${v3.needle}`);
check('…and no longer v2', servedV3Body.includes(v2.needle) === false);
check('no inline error was rendered', (await exists('publish-error')) === false);

await realClick('publish-unpublish');
await waitFor(async () => (await attrOf('publish-button', 'data-phase')) === 'offline', 20000, 'the offline phase');
check('Unpublish puts the button back to the electric-blue "Publish"',
  (await textOf('publish-button')) === 'Publish', String(await textOf('publish-button')));
check('…phase offline', (await attrOf('publish-button', 'data-phase')) === 'offline');
check('…green dot gone', (await exists('publish-live-dot')) === false);
check('…panel labelled Offline', (await textOf('publish-phase')) === 'Offline', String(await textOf('publish-phase')));
check('…the link is still shown (the slug survives)', (await textOf('publish-url')) === publicUrl);
check('…Unpublish button removed', (await exists('publish-unpublish')) === false);
check('no inline error after Unpublish', (await exists('publish-error')) === false);
await sleep(400);
const servedOffline = await fetch(publicUrl, { cache: 'no-store' });
check('the public page 404s while offline', servedOffline.status === 404, `status=${servedOffline.status}`);

check('choosing Version 1 is accepted', (await chooseVersion(1)).ok === true);
check('the primary action reads "Publish" again', (await textOf('publish-primary')) === 'Publish');
await realClick('publish-primary');
await waitFor(async () => (await textOf('publish-button')) === 'Live · v1', 20000, 'Live · v1');
check('publishing again restores the same URL', (await textOf('publish-url')) === publicUrl,
  String(await textOf('publish-url')));
check('…and reports live v1', (await attrOf('publish-button', 'data-live-version')) === '1');
await sleep(400);
const servedV1Again = await fetch(publicUrl, { cache: 'no-store' });
const servedV1Body = await servedV1Again.text();
check('the restored link serves v1 (200)', servedV1Again.status === 200, `status=${servedV1Again.status}`);
check('…which is the scaffold, so it carries no v2/v3 marker',
  servedV1Body.includes(v2.needle) === false && servedV1Body.includes(v3.needle) === false);
check('no inline error through the whole sequence', (await exists('publish-error')) === false);
log('');

/* ------------------------------------------------------------------ */
/* 10. Nothing threw                                                    */
/* ------------------------------------------------------------------ */
log('=== 9. the run raised no errors ===');
const ignored = (line) => line.includes('favicon') || line.includes('Download the React DevTools');
const realConsoleErrors = consoleErrors.filter((line) => !ignored(line));
const realLogErrors = logErrors.filter((line) => !ignored(line));
const ignoredEntries = [...consoleErrors, ...logErrors].filter(ignored);
log(`ignored browser noise: ${ignoredEntries.length === 0 ? 'none' : ignoredEntries.join(' | ')}`);
check('no unhandled exception', exceptions.length === 0, exceptions.join(' | ') || 'none');
check('no console error', realConsoleErrors.length === 0, realConsoleErrors.join(' | ') || 'none');
check('no browser log error', realLogErrors.length === 0, realLogErrors.join(' | ') || 'none');
check('no 5xx response', serverErrors.length === 0, serverErrors.join(' | ') || 'none');
const requestCount = await read('performance.getEntriesByType("resource").length');
log(`resource requests in the workbench: ${requestCount}`);
log('');

/* ------------------------------------------------------------------ */
/* 11. Clean up                                                         */
/* ------------------------------------------------------------------ */
log('=== 10. clean up ===');
const summary = { slug, publicUrl, projectId, checks: totalChecks, checks_failed: failures };
log(JSON.stringify(summary));
log(failures === 0 ? `RESULT: ALL PASS (${totalChecks} checks)` : `RESULT: ${failures} FAILURE(S) of ${totalChecks}`);

try {
  await send('Browser.close');
} catch {
  // The socket may close before the reply arrives; that is the expected shape.
}
await sleep(600);
if (chrome.exitCode === null) chrome.kill();
rmSync(PROFILE, { recursive: true, force: true });
log('browser closed, throwaway profile deleted');

process.exit(failures === 0 ? 0 : 1);
