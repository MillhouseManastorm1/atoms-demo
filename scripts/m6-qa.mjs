// M6 QA harness — the three retest points from the pre-launch QA list (v1 §3.4),
// run against the deployed build in a real browser. No dependencies: CDP over
// WebSocket, every assertion reads the DOM the user sees.
//
// A debuggable Chromium/Edge must already be on CDP_HTTP:
//   msedge --remote-debugging-port=9333 --user-data-dir=E:/hermesApp/edge-atoms-m6 --headless=new
//
//   node scripts/m6-qa.mjs --phase first-paint --out docs/evidence/m6-qa-first-paint.log
//   node scripts/m6-qa.mjs --phase crash-lab   --out docs/evidence/m6-qa-crash-lab.log
//   node scripts/m6-qa.mjs --phase home-team   --out docs/evidence/m6-qa-home-team.log
//
// APP_URL is normally the deployed public URL (or an SSH port-forward into the
// container). The phases that start a run need the real model: MOCK_LLM=0.

import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const CDP_HTTP = process.env.CDP_HTTP ?? 'http://127.0.0.1:9333';
const APP_URL = (process.env.APP_URL ?? 'http://119.28.7.15').replace(/\/$/, '');
const PHASE = arg('phase', 'first-paint');
const OUT = arg('out', '');
const SHOT_DIR = process.env.SHOT_DIR ?? 'docs/evidence';
const VIEWPORT = { width: 1280, height: 720 }; // the 720p window QA measured on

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
  log(`# command: node scripts/m6-qa.mjs --phase ${PHASE}${OUT ? ` --out ${OUT}` : ''}`);
  log(`# at: ${new Date().toISOString()}`);
  log(`# cdp: ${CDP_HTTP}`);
  log(`# app_url: ${APP_URL}`);
  log(`# viewport: ${VIEWPORT.width}x${VIEWPORT.height}`);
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

  async openIncognito(label) {
    const { browserContextId } = await this.send('Target.createBrowserContext', { disposeOnDetach: false });
    const { targetId } = await this.send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true });
    const session = new Session(this, sessionId, targetId, label, browserContextId);
    await session.send('Page.enable');
    await session.send('Runtime.enable');
    await session.send('Network.enable');
    await session.send('Emulation.setDeviceMetricsOverride', {
      width: VIEWPORT.width,
      height: VIEWPORT.height,
      deviceScaleFactor: 1,
      mobile: false,
    });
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

  async waitFor(expression, { timeout = 60000, label = 'condition', interval = 250 } = {}) {
    const started = Date.now();
    let last;
    while (Date.now() - started < timeout) {
      last = await this.evaluate(expression).catch((err) => `ERR ${err.message}`);
      if (last) return last;
      await sleep(interval);
    }
    throw new Error(`timeout after ${timeout}ms waiting for ${label} (last=${JSON.stringify(last)})`);
  }

  async navigate(url) {
    await this.send('Page.navigate', { url });
  }

  async reload() {
    await this.send('Page.reload', { ignoreCache: true });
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
async function bootWorkspace(session) {
  await session.navigate(`${APP_URL}/`);
  await session.waitFor(`!!document.querySelector('[data-testid="project-select"]')`, {
    timeout: 180000,
    label: 'workspace mount',
  });
}

/** Set a React-controlled value the way a human would (native setter + event). */
function setNativeValue(selector, value) {
  return `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`;
}

const openProjectByTitle = (part) => `(() => {
  const sel = document.querySelector('[data-testid="project-select"]');
  if (!sel) return { ok: false, reason: 'project select missing' };
  const needle = ${JSON.stringify(part.toLowerCase())};
  const opt = [...sel.options].find((o) => (o.textContent || '').toLowerCase().includes(needle));
  if (!opt) return { ok: false, reason: 'no matching option', options: [...sel.options].map((o) => o.textContent) };
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, opt.value);
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true, id: opt.value, title: opt.textContent };
})()`;

const clickByTestId = (id) => `(() => {
  const el = document.querySelector('[data-testid="' + ${JSON.stringify(id)} + '"]');
  if (!el) return false;
  el.click();
  return true;
})()`;

const chatFacts = `(() => {
  const stream = document.querySelector('[data-testid="chat-stream"]');
  const bubbles = [...document.querySelectorAll('[data-testid="chat-stream"] p')]
    .filter((p) => (p.textContent || '').includes('this run is not committed yet'));
  const messages = [...document.querySelectorAll('[data-testid="chat-message"]')];
  return {
    scrollTop: stream ? Math.round(stream.scrollTop) : null,
    scrollHeight: stream ? Math.round(stream.scrollHeight) : null,
    clientHeight: stream ? Math.round(stream.clientHeight) : null,
    indoor: stream ? Math.round(stream.scrollHeight - stream.clientHeight) : null,
    pendingBubbles: bubbles.length,
    messages: messages.length,
    roles: messages.map((m) => m.getAttribute('data-role')),
    versionCards: [...document.querySelectorAll('[data-testid="chat-stream"] span')]
      .map((s) => (s.textContent || '').trim())
      .filter((t) => /^Version \\d+$/.test(t)),
    text: stream ? stream.innerText.slice(-600) : '',
  };
})()`;

const chipsFacts = `(() => {
  const row = document.querySelector('[data-testid="preset-chips"]');
  const chips = [...document.querySelectorAll('[data-testid="preset-chip"]')];
  const hint = document.querySelector('[data-testid="chip-hint"]');
  const tops = [...new Set(chips.map((c) => Math.round(c.getBoundingClientRect().top)))];
  return {
    present: Boolean(row),
    count: chips.length,
    labels: chips.map((c) => (c.textContent || '').trim()),
    rowHeight: row ? Math.round(row.getBoundingClientRect().height) : null,
    rows: tops.length,
    scrollable: row ? row.scrollWidth > row.clientWidth : null,
    hint: hint ? (hint.textContent || '').trim() : null,
  };
})()`;

const versionNumber = `(() => {
  const text = document.querySelector('[data-testid="current-version"]')?.textContent ?? '';
  const m = text.match(/v(\\d+)/);
  return m ? Number(m[1]) : null;
})()`;

/* ------------------------------------------------------ phase: first paint */
async function phaseFirstPaint(browser) {
  section('QA §3.4-1 — first paint: scrolled to the newest message, chips on one row');
  const s = await browser.openIncognito('first-paint');
  log(`      context: ${s.browserContextId} target ${s.targetId}`);
  await bootWorkspace(s);
  // The transcript renders in the same tick as the mount, so give the scroll
  // effect one frame before measuring.
  await sleep(600);

  const facts = await s.evaluate(chatFacts);
  log(`      chat: top=${facts.scrollTop} height=${facts.scrollHeight} viewport=${facts.clientHeight}`);
  log(`      version cards in view: ${JSON.stringify(facts.versionCards)}`);
  log(`      pending bubbles: ${facts.pendingBubbles}   messages: ${facts.messages}`);

  const chips = await s.evaluate(chipsFacts);
  log(`      chips: ${JSON.stringify(chips.labels)}`);
  log(`      chips row height=${chips.rowHeight} rows=${chips.rows} scrollable=${chips.scrollable} hint=${JSON.stringify(chips.hint)}`);

  check('the chat pane is scrolled to the bottom on first paint', facts.scrollTop >= facts.indoor - 4, `scrollTop=${facts.scrollTop} indoor=${facts.indoor}`);
  check('the newest version card is inside the visible transcript', facts.versionCards.length > 0, JSON.stringify(facts.versionCards));
  check('the seed project really has three versions', facts.versionCards.length >= 1 && facts.versionCards[facts.versionCards.length - 1] === 'Version 3', JSON.stringify(facts.versionCards.slice(-1)));
  check('the transcript keeps its height (chips do not squeeze it)', facts.clientHeight >= 240, `clientHeight=${facts.clientHeight}px at ${VIEWPORT.height}p`);
  check('no "not committed yet" bubble is left over from a past run', facts.pendingBubbles === 0, `bubbles=${facts.pendingBubbles}`);
  check('the suggestions render as one row of compact pills', chips.present && chips.rows === 1, `rows=${chips.rows}`);
  check('the Crewboard chips are the short ones, not the old long sentences', chips.labels.length === 3 && chips.labels.every((l) => l.length <= 41), JSON.stringify(chips.labels));

  await s.screenshot(`${SHOT_DIR}/m6-01-first-paint.png`);
  await s.dispose();
}

/* -------------------------------------------------------- phase: crash lab */
async function phaseCrashLab(browser) {
  section('QA §3.4-2 — Crash Lab: no overlap, live code while resolving, clean bubbles after');
  const s = await browser.openIncognito('crash-lab');
  log(`      context: ${s.browserContextId} target ${s.targetId}`);
  await bootWorkspace(s);

  const opened = await s.evaluate(openProjectByTitle('crash lab'));
  log(`      opened: ${JSON.stringify(opened)}`);
  check('the Crash Lab project opens from the project switcher', opened?.ok === true, JSON.stringify(opened));

  await s.waitFor(`!!document.querySelector('[data-testid="issue-report"]')`, {
    timeout: 120000,
    label: 'Issue Report card',
  });
  await sleep(400);

  const overlap = await s.evaluate(`(() => {
    const report = document.querySelector('[data-testid="issue-report"]');
    const toggle = document.querySelector('[data-testid="select-element-toggle"]');
    if (!report) return { report: false, toggle: null };
    const r = report.getBoundingClientRect();
    if (!toggle) return { report: true, toggle: null, reportRect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } };
    const t = toggle.getBoundingClientRect();
    const intersects = !(t.right < r.left || t.left > r.right || t.bottom < r.top || t.top > r.bottom);
    return { report: true, toggle: { x: Math.round(t.x), y: Math.round(t.y), w: Math.round(t.width), h: Math.round(t.height) }, intersects };
  })()`);
  log(`      overlap probe: ${JSON.stringify(overlap)}`);
  check('the Issue Report card is visible', overlap.report === true);
  check('the Select-element button is not on screen while the report is open', overlap.toggle === null, JSON.stringify(overlap.toggle));
  check('Issue Report and Select element cannot overlap', overlap.intersects !== true);

  const chips = await s.evaluate(chipsFacts);
  log(`      chips: ${JSON.stringify(chips)}`);
  check('Crash Lab does not show Crewboard follow-ups', !chips.labels.includes('Add JSON export panel'), JSON.stringify(chips.labels));
  check('Crash Lab points at the Issue Report instead', (chips.hint ?? '').includes('Issue Report'), JSON.stringify(chips.hint));

  const before = await s.evaluate(versionNumber);
  log(`      version before resolve: v${before}`);

  const clicked = await s.evaluate(clickByTestId('issue-resolve'));
  check('the Resolve button is clickable', clicked === true);

  // Watch the Code panel for real streaming content while the run is open.
  const samples = [];
  let sawNote = false;
  const startedAt = Date.now();
  while (Date.now() - startedAt < 180000) {
    const probe = await s.evaluate(`(() => {
      const note = document.querySelector('[data-testid="code-streaming-note"]');
      const editor = document.querySelector('[data-testid="code-editor"]');
      const report = document.querySelector('[data-testid="issue-report"]');
      return {
        note: note ? (note.textContent || '').trim() : null,
        streaming: editor ? editor.getAttribute('data-streaming') : null,
        codeLength: editor ? (editor.value || '').length : 0,
        report: Boolean(report),
        running: Boolean(document.querySelector('[data-testid="following-agents"]')),
      };
    })()`);
    if (probe.note) sawNote = true;
    samples.push({ t: Date.now() - startedAt, ...probe });
    if (!probe.running && !probe.note && samples.length > 4) break;
    await sleep(700);
  }
  const distinctLengths = [...new Set(samples.map((x) => x.codeLength))];
  const maxLength = Math.max(...samples.map((x) => x.codeLength));
  log(`      samples: ${samples.length}, distinct code lengths: ${JSON.stringify(distinctLengths.slice(0, 12))}${distinctLengths.length > 12 ? ' …' : ''}`);
  const firstNote = samples.find((x) => x.note);
  if (firstNote) log(`      streaming note seen: ${JSON.stringify(firstNote.note)}`);

  check('the Code panel announced "Alex is writing …" during the run', sawNote, JSON.stringify(firstNote?.note ?? null));
  check('the editor showed streamed code that grew while the run was open', distinctLengths.length >= 3 && maxLength > 0, `lengths=${distinctLengths.length} max=${maxLength}`);

  await s.waitFor(`!document.querySelector('[data-testid="following-agents"]')`, {
    timeout: 180000,
    label: 'run finished',
  });
  await sleep(1200);

  const after = await s.evaluate(versionNumber);
  const facts = await s.evaluate(chatFacts);
  log(`      version after resolve: v${after}`);
  log(`      chat after: bubbles=${facts.pendingBubbles} messages=${facts.messages}`);
  log(`      tail: ${JSON.stringify(facts.text.slice(-220))}`);

  check('the resolve produced a new committed version', typeof after === 'number' && typeof before === 'number' && after > before, `v${before} -> v${after}`);
  check('the optimistic bubble is gone once the run committed', facts.pendingBubbles === 0, `bubbles=${facts.pendingBubbles}`);
  check('the finished run card is gone too (the transcript is the server copy)', await s.evaluate(`!document.querySelector('[data-testid="run-failure"]') && !document.body.innerText.includes('Run finished')`));
  check('the code panel is back to the committed file, not mid-stream', (await s.evaluate(`document.querySelector('[data-testid="code-editor"]')?.getAttribute('data-streaming')`)) === 'false');

  await s.screenshot(`${SHOT_DIR}/m6-02-crash-lab-after-resolve.png`);
  await s.dispose();
}

/* -------------------------------------------------------- phase: home team */
async function phaseHomeTeam(browser) {
  section('QA §3.4-3 — Home: Team mode → new named project → generation → F5 keeps it');
  const s = await browser.openIncognito('home-team');
  log(`      context: ${s.browserContextId} target ${s.targetId}`);
  await bootWorkspace(s);

  // Home is reachable from the header wordmark (its textContent is "AAtoms":
  // the logo glyph is a bare "A" span inside the same button).
  await s.evaluate(`(() => {
    const atom = [...document.querySelectorAll('header button')]
      .find((b) => (b.textContent || '').includes('Atoms'));
    if (!atom) throw new Error('Atoms wordmark missing');
    atom.click();
    return true;
  })()`);
  await s.waitFor(`!!document.querySelector('[data-testid="home-mode-toggle"]')`, { timeout: 30000, label: 'home composer' });

  const deleteVisibleOnHome = await s.evaluate(`!!document.querySelector('[data-testid="project-delete"]')`);
  check('the Delete button is hidden on Home', deleteVisibleOnHome === false);

  const examples = await s.evaluate(
    `[...document.querySelectorAll('[data-testid="home-example"]')].map((b) => (b.textContent || '').trim())`,
  );
  log(`      home examples: ${JSON.stringify(examples)}`);
  check('Home offers three from-scratch example prompts', examples.length === 3, JSON.stringify(examples));

  await s.evaluate(clickByTestId('mode-team'));
  const prompt = 'Interactive tip calculator with a bill split between four people';
  await s.evaluate(setNativeValue('[data-testid="home-composer"]', prompt));
  await sleep(150);
  await s.evaluate(clickByTestId('home-send'));

  await s.waitFor(`!!document.querySelector('[data-testid="chat-stream"]')`, { timeout: 60000, label: 'workspace after send' });
  await sleep(800);

  const created = await s.evaluate(`(async () => {
    const url = new URL(window.location.href);
    const id = url.searchParams.get('p');
    const sel = document.querySelector('[data-testid="project-select"]');
    const option = sel ? [...sel.options].find((o) => o.value === sel.value) : null;
    const badge = document.body.innerText.includes('Team mode · Mike routes, Alex builds');
    const res = id ? await fetch('/api/projects/' + id) : null;
    const detail = res && res.ok ? await res.json() : null;
    return {
      urlProject: id,
      selected: sel ? sel.value : null,
      title: option ? option.textContent : null,
      storedMode: detail?.project?.mode ?? null,
      seedKey: detail?.project?.seedKey ?? null,
      badge,
    };
  })()`);
  log(`      created: ${JSON.stringify(created)}`);
  check('the URL carries the new project id', Boolean(created.urlProject));
  check('the workspace opened the project it just created', created.selected === created.urlProject, `${created.selected} vs ${created.urlProject}`);
  check('the project got a readable title from the prompt', Boolean(created.title) && !created.title.includes('Untitled'), JSON.stringify(created.title));
  check('the project was created with the mode the user picked', created.storedMode === 'team', String(created.storedMode));
  check('the header badge agrees with the stored mode', created.badge === true);
  check('the new project is a plain project, not a seed', created.seedKey === null, String(created.seedKey));

  // Wait for the run to finish and commit.
  await s.waitFor(`!document.querySelector('[data-testid="following-agents"]')`, {
    timeout: 240000,
    label: 'first run of the new project',
  });
  await sleep(1500);

  const facts = await s.evaluate(chatFacts);
  log(`      after run: ${JSON.stringify({ bubbles: facts.pendingBubbles, messages: facts.messages, versions: facts.versionCards })}`);
  check('the first run committed a version', facts.versionCards.length >= 1, JSON.stringify(facts.versionCards));
  check('no optimistic bubble survived the commit', facts.pendingBubbles === 0, `bubbles=${facts.pendingBubbles}`);
  check('the new project carries only its own conversation', !facts.text.includes('Resolve ·') && !facts.text.includes('Visual edit ·'), JSON.stringify(facts.text.slice(-160)));

  // Team mode must be visible in what the run actually recorded: Mike plans
  // (`plan` event, `agent.switch` Mike) before Alex writes (`file.start`).
  const recorded = await s.evaluate(`(async () => {
    const id = new URL(window.location.href).searchParams.get('p');
    const res = await fetch('/api/projects/' + id);
    const detail = await res.json();
    const messages = detail.messages ?? [];
    const assistant = [...messages].reverse().find((m) => m.role === 'assistant');
    const events = assistant ? assistant.events : [];
    return {
      agentOfMessage: assistant ? assistant.agent : null,
      switches: events
        .filter((e) => e.type === 'agent.switch')
        .map((e) => (e.agent || '?') + ' · ' + (e.role || '?')),
      planEvents: events.filter((e) => e.type === 'plan').length,
      firstFileStartIndex: events.findIndex((e) => e.type === 'file.start'),
      mikeIndex: events.findIndex((e) => e.type === 'agent.switch' && e.agent === 'Mike'),
      alexIndex: events.findIndex((e) => e.type === 'agent.switch' && e.agent === 'Alex'),
    };
  })()`);
  log(`      recorded: ${JSON.stringify(recorded)}`);
  check(
    'the team run recorded Mike before Alex, before the first file write',
    recorded.mikeIndex >= 0 &&
      recorded.alexIndex > recorded.mikeIndex &&
      recorded.firstFileStartIndex > recorded.mikeIndex,
    JSON.stringify(recorded.switches),
  );
  check('Mike produced a plan artefact that was stored with the message', recorded.planEvents >= 1, `plan events=${recorded.planEvents}`);

  await s.screenshot(`${SHOT_DIR}/m6-03-home-team-run.png`);

  // F5: the query parameter has to survive a reload.
  await s.reload();
  await s.waitFor(`!!document.querySelector('[data-testid="project-select"]')`, { timeout: 120000, label: 'workspace after reload' });
  await sleep(1200);
  const reloaded = await s.evaluate(`(() => {
    const url = new URL(window.location.href);
    const sel = document.querySelector('[data-testid="project-select"]');
    const messages = document.querySelectorAll('[data-testid="chat-message"]').length;
    const stream = document.querySelector('[data-testid="chat-stream"]');
    return {
      urlProject: url.searchParams.get('p'),
      selected: sel ? sel.value : null,
      messages,
      scrolledToBottom: stream ? Math.round(stream.scrollTop) >= Math.round(stream.scrollHeight - stream.clientHeight) - 4 : false,
    };
  })()`);
  log(`      after F5: ${JSON.stringify(reloaded)}`);
  check('F5 stays on the same project', reloaded.urlProject === created.urlProject && reloaded.selected === created.urlProject, `${reloaded.urlProject} / ${reloaded.selected}`);
  check('F5 keeps the conversation', reloaded.messages >= facts.messages, `${reloaded.messages} vs ${facts.messages}`);
  check('F5 lands scrolled to the newest message', reloaded.scrolledToBottom === true);

  // Workbench mode switch must agree with the badge and the stored project.
  await s.evaluate(clickByTestId('mode-engineer'));
  await sleep(1500);
  const switched = await s.evaluate(`(async () => {
    const url = new URL(window.location.href);
    const id = url.searchParams.get('p');
    const res = id ? await fetch('/api/projects/' + id) : null;
    const detail = res && res.ok ? await res.json() : null;
    return {
      storedMode: detail?.project?.mode ?? null,
      badge: document.body.innerText.includes('Engineer mode · single stage'),
    };
  })()`);
  log(`      workbench switch: ${JSON.stringify(switched)}`);
  check('switching mode in the workbench persists on the project', switched.storedMode === 'engineer', String(switched.storedMode));
  check('the badge follows the switch immediately', switched.badge === true);

  await s.screenshot(`${SHOT_DIR}/m6-04-after-reload.png`);
  await s.dispose();
}

/* ------------------------------------------------- phase: switch mid-run */
async function phaseSwitchMidRun(browser) {
  section('QA P0#1-3 — switching project during a run aborts it and dirties nothing');
  const s = await browser.openIncognito('switch-mid-run');
  log(`      context: ${s.browserContextId} target ${s.targetId}`);
  await bootWorkspace(s);

  const opened = await s.evaluate(openProjectByTitle('crash lab'));
  check('the Crash Lab project opens', opened?.ok === true, JSON.stringify(opened));
  const before = await s.evaluate(
    `(async () => {
      const id = new URL(location.href).searchParams.get('p');
      const res = await fetch('/api/projects/' + id);
      const detail = await res.json();
      return { id, version: detail.project.currentVersionNumber, messages: detail.messages.length };
    })()`,
  );
  log(`      crash-lab before: ${JSON.stringify(before)}`);

  // Start a real run, then leave the project while the stream is still open.
  await s.evaluate(setNativeValue('[data-testid="composer-input"]', 'Add a footer that says hello'));
  await sleep(200);
  await s.evaluate(clickByTestId('composer-send'));
  await s.waitFor(`!!document.querySelector('[data-testid="following-agents"]')`, {
    timeout: 30000,
    label: 'run started',
  });
  const switched = await s.evaluate(openProjectByTitle('crewboard'));
  log(`      switched to: ${JSON.stringify(switched)}`);
  check('the project switch happened while the run was streaming', switched?.ok === true, JSON.stringify(switched));

  await sleep(4000); // long enough for the aborted stream's callbacks to be late

  const state = await s.evaluate(`(() => {
    const bubbles = [...document.querySelectorAll('[data-testid="chat-stream"] p')]
      .filter((p) => (p.textContent || '').includes('this run is not committed yet')).length;
    return {
      bubbles,
      following: Boolean(document.querySelector('[data-testid="following-agents"]')),
      runFailure: Boolean(document.querySelector('[data-testid="run-failure"]')),
      selected: document.querySelector('[data-testid="project-select"]')?.value ?? null,
      messages: document.querySelectorAll('[data-testid="chat-message"]').length,
      text: (document.querySelector('[data-testid="chat-stream"]')?.innerText ?? '').slice(-300),
    };
  })()`);
  log(`      after switch: ${JSON.stringify({ ...state, text: undefined })}`);

  check('the aborted run left no optimistic bubble on the new project', state.bubbles === 0, `bubbles=${state.bubbles}`);
  check('the aborted run left no live card on the new project', state.following === false && state.runFailure === false);
  check('the new project shows only its own transcript', !state.text.includes('Add a footer that says hello'), JSON.stringify(state.text.slice(-120)));

  const afterLeft = await s.evaluate(`(async () => {
    const res = await fetch('/api/projects/${before.id}');
    const detail = await res.json();
    return { version: detail.project.currentVersionNumber, messages: detail.messages.length };
  })()`);
  log(`      crash-lab after leaving mid-run: ${JSON.stringify(afterLeft)}`);
  check(
    'the aborted run committed nothing to the project it was started on',
    afterLeft.version === before.version && afterLeft.messages === before.messages,
    `v${before.version}->v${afterLeft.version}, ${before.messages}->${afterLeft.messages} messages`,
  );

  const crew = await s.evaluate(`(async () => {
    const id = new URL(location.href).searchParams.get('p');
    const res = await fetch('/api/projects/' + id);
    const detail = await res.json();
    return { id, version: detail.project.currentVersionNumber };
  })()`);
  log(`      crewboard while switch happened: ${JSON.stringify(crew)}`);
  check('the project that was entered received no version from that run', crew.version === 3, `v${crew.version}`);

  await s.screenshot(`${SHOT_DIR}/m6-05-switch-mid-run.png`);
  await s.dispose();
}

/* --------------------------------------------------------------------- main */
const browser = await Browser.connect();
try {
  header({ browser: browser.version.Browser ?? 'unknown', protocol: browser.version['Protocol-Version'] });
  log('# driver: scripts/m6-qa.mjs (CDP, incognito context, 1280x720)');
  if (PHASE === 'first-paint') await phaseFirstPaint(browser);
  else if (PHASE === 'crash-lab') await phaseCrashLab(browser);
  else if (PHASE === 'home-team') await phaseHomeTeam(browser);
  else if (PHASE === 'switch-mid-run') await phaseSwitchMidRun(browser);
  else throw new Error(`unknown phase: ${PHASE}`);
} catch (err) {
  failures += 1;
  log(`FAIL  phase crashed — ${err.message}`);
} finally {
  section('verdict');
  log(`  ${passes} passed, ${failures} failed`);
  log(`  ${failures === 0 ? 'RESULT: ALL PASS' : 'RESULT: FAIL'}`);
  log(`# finished_at: ${new Date().toISOString()}`);
  await browser.close();
}

process.exit(failures === 0 ? 0 : 1);
