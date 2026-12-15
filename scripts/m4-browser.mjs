// M4 UI gate — driven over CDP against a real browser. No dependencies.
//
// Requires a debuggable Chromium/Edge:
//   msedge --remote-debugging-port=9333 --user-data-dir=E:/hermesApp/edge-atoms-m4
//
// The app under test is whatever APP_URL points at. For the public deployment the
// browser on this workstation cannot open the bare public IP (recorded in M2/M3,
// client-side policy), so the gate runs against an SSH port-forward into the very
// same container:  ssh -f -N -L 3111:127.0.0.1:3000 ubuntu@<host>
//
//   APP_URL=http://127.0.0.1:3111/ node scripts/m4-browser.mjs --phase seed
//
// Phases (each is one process; `fail` leaves its tab open for `retry`):
//   seed     the showcase project as a reviewer sees it: preview, Code, Diff
//   empty    a brand-new project: guided empty state, starter preview, 1 version
//   presets  the three preset chips really carry the measured prompt text
//   fail     one GENUINE failed run (the deployment's model name is broken), the
//            failure card + hint + Retry are shown
//   retry    click Retry after the model is restored: the run succeeds and commits
//   visual   Select element -> chip on the composer -> visual_edit run -> new version
//   path45   the 45-second review path, step by step with timings
//
// Nothing is asserted from a screenshot: every check reads the DOM the user sees.

import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

const args = process.argv.slice(2);
function arg(name, fallback) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

const CDP_HTTP = process.env.CDP_HTTP ?? 'http://127.0.0.1:9333';
const APP_URL = process.env.APP_URL ?? 'http://127.0.0.1:3111/';
const SHOT_DIR = process.env.SHOT_DIR ?? 'docs/evidence';
const PHASE = arg('phase', 'seed');
const OUT = arg('out', '');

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

class Session {
  static async attach({ url = null, reuse = false } = {}) {
    let target;
    if (reuse) {
      const list = await (await fetch(`${CDP_HTTP}/json/list`)).json();
      target = list.find((entry) => entry.type === 'page' && entry.url.startsWith(APP_URL));
      if (!target) throw new Error(`no open tab for ${APP_URL} (run the phase that opens it first)`);
    } else {
      target = await (
        await fetch(`${CDP_HTTP}/json/new?${encodeURIComponent(url ?? APP_URL)}`, { method: 'PUT' })
      ).json();
    }
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    const session = new Session(socket);
    session.targetId = target.id;
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (!message.id) return;
      const pending = session.pending.get(message.id);
      if (!pending) return;
      session.pending.delete(message.id);
      if (message.error) pending.reject(new Error(JSON.stringify(message.error)));
      else pending.resolve(message.result);
    });
    return session;
  }

  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression, contextId = undefined) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
      ...(contextId ? { contextId } : {}),
    });
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text;
      throw new Error(`eval failed: ${detail}\n--- expression ---\n${expression.slice(0, 400)}`);
    }
    return result.result.value;
  }

  async waitFor(expression, { timeout = 30000, label = 'condition', contextId = undefined } = {}) {
    const started = Date.now();
    let last;
    while (Date.now() - started < timeout) {
      last = await this.evaluate(expression, contextId);
      if (last) return last;
      await sleep(250);
    }
    throw new Error(`timeout after ${timeout}ms waiting for ${label} (last=${JSON.stringify(last)})`);
  }

  async screenshot(path) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    mkdirSync(dirname(path), { recursive: true });
    const { writeFileSync } = await import('node:fs');
    writeFileSync(path, Buffer.from(data, 'base64'));
    return path;
  }

  /**
   * Gives the tab a desktop-sized window. The gate's own window is ~1024 CSS px,
   * which pushes the preview below the app's 640px breakpoint and makes the
   * showcase look like the mobile layout — not what a reviewer sees.
   */
  async prepareWindow(width = 1500, height = 950) {
    try {
      const { windowId } = await this.send('Browser.getWindowForTarget');
      await this.send('Browser.setWindowBounds', {
        windowId,
        bounds: { width, height, windowState: 'normal' },
      });
      const size = await this.evaluate(`({ w: window.innerWidth, h: window.innerHeight })`);
      log(`      window is now ${size.w}x${size.h} CSS px`);
      return size;
    } catch (err) {
      log(`      (window resize skipped: ${err instanceof Error ? err.message : String(err)})`);
      return null;
    }
  }

  async close() {
    try {
      await this.send('Page.close');
    } catch {
      /* tab already gone */
    }
    this.socket.close();
  }
}

/* --------------------------------------------------- preview iframe access */
/**
 * The preview runs in a sandboxed `about:srcdoc` iframe, which Chromium keeps in
 * its own process — the parent page cannot read it, and `Page.getFrameTree` on
 * the page session does not list it. The browser endpoint does expose it as an
 * `iframe` target, so the gate attaches to that target directly. This is read
 * access for verification only: the page itself still cannot touch the frame.
 */
class PreviewFrame {
  static async connect() {
    const version = await (await fetch(`${CDP_HTTP}/json/version`)).json();
    const socket = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    const frame = new PreviewFrame(socket);
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (!message.id) return;
      const pending = frame.pending.get(message.id);
      if (!pending) return;
      frame.pending.delete(message.id);
      if (message.error) pending.reject(new Error(JSON.stringify(message.error)));
      else pending.resolve(message.result);
    });
    return frame;
  }

  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.sessionId = null;
  }

  send(method, params = {}, sessionId = undefined) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  async bind() {
    const targets = await this.send('Target.getTargets');
    const iframes = targets.targetInfos.filter(
      (info) => info.type === 'iframe' && info.url.startsWith('about:srcdoc'),
    );
    // One preview per tab: more than one means a stale tab is still open, and
    // picking the wrong one would read someone else's document.
    if (iframes.length !== 1) {
      throw new Error(`expected exactly 1 srcdoc iframe target, found ${iframes.length}`);
    }
    const attached = await this.send('Target.attachToTarget', {
      targetId: iframes[0].targetId,
      flatten: true,
    });
    this.sessionId = attached.sessionId;
    await this.send('Runtime.enable', {}, this.sessionId);
    return this;
  }

  async evaluate(expression) {
    if (!this.sessionId) await this.bind();
    const result = await this.send(
      'Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise: true },
      this.sessionId,
    );
    if (result.exceptionDetails) {
      throw new Error(`iframe eval failed: ${result.exceptionDetails.text}`);
    }
    return result.result.value;
  }

  close() {
    this.socket.close();
  }
}

/* ------------------------------------------------------------------ helpers */

async function closeStaleTabs(exceptId = null) {
  const list = await (await fetch(`${CDP_HTTP}/json/list`)).json();
  for (const entry of list) {
    if (entry.type !== 'page' || !entry.url.startsWith(APP_URL)) continue;
    if (entry.id === exceptId) continue;
    await fetch(`${CDP_HTTP}/json/close/${entry.id}`).catch(() => undefined);
  }
}

async function bootFresh(session, { timeout = 120000 } = {}) {
  await closeStaleTabs(session.targetId);
  await session.send('Page.enable');
  await session.send('Runtime.enable');
  await session.send('Network.enable');
  await session.send('Network.clearBrowserCookies');
  await session.send('Page.navigate', { url: APP_URL });
  await session.waitFor(`!!document.querySelector('[data-testid="project-select"]')`, {
    timeout,
    label: 'workspace mount',
  });
  await session.prepareWindow();
}

const versionNumber = `(() => {
  const text = document.querySelector('[data-testid="current-version"]')?.textContent ?? '';
  const match = text.match(/v(\\d+)/);
  return match ? Number(match[1]) : null;
})()`;

const failureState = `(() => {
  const card = document.querySelector('[data-testid="run-failure"]');
  if (!card) return null;
  return {
    message: card.querySelector('[data-testid="run-failure-message"]')?.textContent?.trim() ?? '',
    hint: card.textContent.replace(/\\s+/g, ' ').trim().slice(0, 400),
    retry: Boolean(card.querySelector('[data-testid="run-retry"]')),
  };
})()`;

async function typeIntoComposer(session, text) {
  await session.evaluate(`(() => {
    const input = document.querySelector('[data-testid="composer-input"]');
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setValue.call(input, ${JSON.stringify(text)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return input.value;
  })()`);
}

async function sendComposer(session) {
  await session.evaluate(`document.querySelector('[data-testid="composer-send"]').click()`);
}

/** The live run card lands at the bottom of the chat scroller. */
async function scrollChatToBottom(session) {
  await session.evaluate(`(() => {
    const stream = document.querySelector('[data-testid="chat-stream"]');
    if (stream) stream.scrollTop = stream.scrollHeight;
    return stream ? stream.scrollTop : null;
  })()`);
  await sleep(300);
}

/* ------------------------------------------------------------------- phases */

async function phaseSeed() {
  section('Showcase project (what a reviewer lands on)');
  const session = await Session.attach();
  await bootFresh(session);
  const started = Date.now();
  await session.waitFor(`!!document.querySelector('[data-testid="preview-frame"]')`, {
    timeout: 60000,
    label: 'preview mount',
  });
  log(`      preview mounted after ${Date.now() - started}ms`);

  const state = await session.evaluate(`(() => {
    const select = document.querySelector('[data-testid="project-select"]');
    const chips = [...document.querySelectorAll('[data-testid="preset-chip"]')].map((c) => c.textContent.trim());
    return {
      selected: select.options[select.selectedIndex]?.textContent ?? '',
      projects: select.options.length,
      version: document.querySelector('[data-testid="current-version"]')?.textContent?.trim() ?? '',
      chips,
      messages: document.querySelectorAll('[data-testid="chat-message"]').length,
      previewReady: Boolean(document.querySelector('[data-testid="preview-frame"]')),
    };
  })()`);
  log(`      project=${state.selected} projects=${state.projects} version=${state.version} messages=${state.messages}`);
  check('workspace opens on the Crewboard showcase', /crewboard/i.test(state.selected), state.selected);
  check('two seed projects are listed', state.projects === 2, `${state.projects}`);
  check('the showcase opens on the generated version', /v3/.test(state.version), state.version);
  check('the seeded conversation is rendered', state.messages >= 4, `${state.messages} message blocks`);
  check('three preset chips are rendered', state.chips.length === 3, state.chips.join(' | '));

  // The preview has to be actually running the generated app, not a blank frame.
  // The sandboxed frame lives in its own CDP target, so it is read from there.
  const readyLabel = await session
    .waitFor(`document.body.innerText.includes('preview ready')`, { timeout: 30000, label: 'bridge ready' })
    .then(() => true)
    .catch(() => false);
  check('the preview handshake completed (bridge ready)', readyLabel === true, 'toolbar shows "preview ready"');
  const noIssue = await session.evaluate(`!document.querySelector('[data-testid="issue-report"]')`);
  check('the generated app raised no runtime error', noIssue === true, 'no Issue Report card');

  const frame = await PreviewFrame.connect();
  const dom = await frame.bind().then(() =>
    frame.evaluate(`(() => ({
      title: document.title,
      cards: document.querySelectorAll('.card, article').length,
      buttons: document.querySelectorAll('button').length,
      body: document.body.innerText.replace(/\\s+/g, ' ').slice(0, 240),
    }))()`),
  );
  frame.close();
  log(`      preview title="${dom.title}" cards=${dom.cards} buttons=${dom.buttons}`);
  log(`      preview body="${dom.body.slice(0, 160)}"`);
  check('the generated app renders its talk cards', dom.cards > 0, `${dom.cards} card(s)`);
  check('the generated app shows its event name', /Crewboard/i.test(dom.body), dom.body.slice(0, 80));

  await session.screenshot(`${SHOT_DIR}/m4-01-showcase-preview.png`);

  section('Code + Diff of the showcase');
  await session.evaluate(`document.querySelector('[data-testid="tab-code"]').click()`);
  await session.waitFor(`!!document.querySelector('[data-testid="code-editor"]')`, { timeout: 20000, label: 'code editor' });
  const codeState = await session.evaluate(`(() => ({
    header: document.querySelector('[data-testid="code-mode-code"]')?.parentElement?.parentElement?.textContent ?? '',
    files: [...document.querySelectorAll('[data-testid="code-editor"]')].length,
  }))()`);
  check('the Code tab shows an editor', codeState.files >= 1, `${codeState.files} editor(s)`);

  await session.evaluate(`document.querySelector('[data-testid="code-mode-diff"]').click()`);
  const diff = await session.waitFor(
    `(() => {
      const text = document.body.innerText;
      const match = text.match(/v(\\d+) → v(\\d+) · (\\d+) file\\(s\\) · \\+(\\d+) \\/ −(\\d+)/);
      return match ? { raw: match[0], files: Number(match[3]), added: Number(match[4]) } : null;
    })()`,
    { timeout: 20000, label: 'diff summary' },
  );
  log(`      diff: ${diff.raw}`);
  check('the server-computed diff is shown', diff.files > 0, diff.raw);
  await session.screenshot(`${SHOT_DIR}/m4-02-showcase-diff.png`);
  await session.close();
}

async function phaseEmpty() {
  section('Brand-new project: guided empty state');
  const session = await Session.attach();
  await bootFresh(session);
  await session.waitFor(`!!document.querySelector('[data-testid="preview-frame"]')`, { timeout: 60000, label: 'preview mount' });

  await session.evaluate(`(() => {
    const buttons = [...document.querySelectorAll('button')];
    const create = buttons.find((button) => /new project/i.test(button.textContent));
    create.click();
  })()`);
  const empty = await session.waitFor(
    `(() => {
      const state = document.querySelector('[data-testid="chat-empty-state"]');
      const version = document.querySelector('[data-testid="current-version"]')?.textContent?.trim() ?? '';
      const messages = document.querySelectorAll('[data-testid="chat-message"]').length;
      return state ? { text: state.textContent.replace(/\\s+/g, ' ').trim().slice(0, 200), version, messages } : null;
    })()`,
    { timeout: 30000, label: 'empty conversation state' },
  );
  log(`      empty state: "${empty.text}"`);
  log(`      ${empty.version}`);
  check('the empty conversation shows a guided block', empty.text.length > 40, `${empty.text.slice(0, 90)}…`);
  check('a new project has no stored messages', empty.messages === 0, `${empty.messages}`);
  check('a new project already has its starter version', /v1/.test(empty.version), empty.version);

  const titles = await session.evaluate(`document.querySelector('[data-testid="project-select"]').options.length`);
  check('project limit counter still sane', titles >= 3, `${titles} projects in the switcher`);

  await session.screenshot(`${SHOT_DIR}/m4-03-empty-project.png`);
  section('Empty project — versions pane and preview');
  await session.evaluate(`document.querySelector('[data-testid="tab-versions"]').click()`);
  const versionsText = await session.waitFor(
    `(() => { const pane = document.querySelector('[data-testid="versions-pane"]'); return pane ? pane.textContent.replace(/\\s+/g,' ').trim().slice(0, 160) : null; })()`,
    { timeout: 15000, label: 'versions pane' },
  );
  log(`      versions pane: ${versionsText}`);
  check('the versions pane names the starter version', /Version 1/i.test(versionsText), versionsText.slice(0, 80));
  await session.close();
}

function readPresetsFromSource() {
  const source = readFileSync('src/lib/presets.ts', 'utf8');
  const block = /PRESET_PROMPTS[^=]*=\s*\[([\s\S]*?)\];/.exec(source);
  if (!block) throw new Error('PRESET_PROMPTS array not found');
  return [...block[1].matchAll(/'((?:[^'\\]|\\.)*)'/g)].map((match) => match[1].replace(/\\'/g, "'"));
}

async function phasePresets() {
  const expected = readPresetsFromSource();
  section('Preset chips carry the measured prompts');
  const session = await Session.attach();
  await bootFresh(session);
  await session.waitFor(`!!document.querySelector('[data-testid="preview-frame"]')`, { timeout: 60000, label: 'preview mount' });

  const chips = await session.evaluate(
    `[...document.querySelectorAll('[data-testid="preset-chip"]')].map((chip) => chip.textContent.trim())`,
  );
  log(`      chips: ${JSON.stringify(chips, null, 2)}`);
  for (const [index, prompt] of expected.entries()) {
    check(`chip ${index + 1} is verbatim the measured prompt`, chips[index] === prompt, chips[index] ?? 'missing');
  }
  check('chips sit above the composer', await session.evaluate(`(() => {
    const chip = document.querySelector('[data-testid="preset-chip"]');
    const input = document.querySelector('[data-testid="composer-input"]');
    if (!chip || !input) return false;
    const chipRect = chip.getBoundingClientRect();
    const inputRect = input.getBoundingClientRect();
    return chipRect.bottom <= inputRect.top + 4;
  })()`));

  await session.evaluate(`document.querySelector('[data-testid="preset-chip"]').click()`);
  const draft = await session.evaluate(`document.querySelector('[data-testid="composer-input"]').value`);
  check('clicking a chip loads the prompt into the composer', draft === expected[0], draft);
  await session.screenshot(`${SHOT_DIR}/m4-04-preset-chips.png`);
  await session.close();
}

async function phaseFail() {
  section('A genuine failed run (broken model on the deployment)');
  const session = await Session.attach();
  await bootFresh(session);
  await session.waitFor(`!!document.querySelector('[data-testid="preview-frame"]')`, { timeout: 60000, label: 'preview mount' });
  const before = await session.evaluate(versionNumber);
  log(`      current version before the failed run: v${before}`);

  await typeIntoComposer(session, 'Add a one-line footer that reads Built with Atoms.');
  await sendComposer(session);
  const failure = await session.waitFor(failureState, { timeout: 240000, label: 'run failure card' });
  log(`      failure message: ${failure.message.slice(0, 200)}`);
  log(`      failure card: ${failure.hint.slice(0, 260)}`);
  check('the failure card is shown', Boolean(failure.message));
  check('the card carries the server message verbatim', /model|not found|invalid|upstream|error/i.test(failure.message), failure.message.slice(0, 120));
  check('the card explains what to do next', failure.hint.length > 80, `${failure.hint.length} chars`);
  check('a Retry control is offered', failure.retry);

  const after = await session.evaluate(versionNumber);
  check('a failed run committed no version', after === before, `v${before} -> v${after}`);
  await scrollChatToBottom(session);
  await session.screenshot(`${SHOT_DIR}/m4-05-run-failure.png`);
  log('');
  log('# tab left open for the retry phase on purpose');
  session.socket.close();
}

async function phaseRetry() {
  section('Retry after the model is restored');
  const session = await Session.attach({ reuse: true });
  await session.send('Runtime.enable');
  const failure = await session.evaluate(failureState);
  check('the failed run is still on screen', Boolean(failure), failure ? failure.message.slice(0, 80) : 'gone');
  const before = await session.evaluate(versionNumber);
  log(`      current version before Retry: v${before}`);

  await session.evaluate(`document.querySelector('[data-testid="run-retry"]').click()`);
  const after = await session.waitFor(
    `(() => {
      const text = document.querySelector('[data-testid="current-version"]')?.textContent ?? '';
      const match = text.match(/v(\\d+)/);
      const version = match ? Number(match[1]) : null;
      const card = document.querySelector('[data-testid="run-failure"]');
      return version !== null && version > ${before} && !card ? version : null;
    })()`,
    { timeout: 240000, label: 'retry to commit a new version' },
  );
  check('Retry succeeded and committed a version', after > before, `v${before} -> v${after}`);
  const stillFailed = await session.evaluate(failureState);
  check('the failure card is gone', stillFailed === null);
  await session.evaluate(`document.querySelector('[data-testid="tab-preview"]').click()`);
  await sleep(1500);
  await scrollChatToBottom(session);
  await session.screenshot(`${SHOT_DIR}/m4-06-retry-success.png`);
  const messages = await session.evaluate(`document.querySelectorAll('[data-testid="chat-message"]').length`);
  log(`      stored messages now: ${messages}`);
  await session.close();
}

async function iframePoint(session, selector) {
  const frame = await PreviewFrame.connect();
  try {
    await frame.bind();
    const local = await frame.evaluate(
      `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return null;
        const rect = el.getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, tag: el.tagName.toLowerCase(), text: (el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 60) };
      })()`,
    );
    if (!local) throw new Error(`element ${selector} not found in the preview`);
    const frameRect = await session.evaluate(`(() => {
      const rect = document.querySelector('[data-testid="preview-frame"]').getBoundingClientRect();
      return { x: rect.x, y: rect.y };
    })()`);
    return { ...local, x: frameRect.x + local.x, y: frameRect.y + local.y };
  } finally {
    frame.close();
  }
}

async function phaseVisual() {
  section('Select element -> chip -> visual_edit run');
  const session = await Session.attach();
  await bootFresh(session);
  await session.waitFor(`!!document.querySelector('[data-testid="preview-frame"]')`, { timeout: 60000, label: 'preview mount' });
  const before = await session.evaluate(versionNumber);
  log(`      current version: v${before}`);

  const toggle = await session.evaluate(
    `document.querySelector('[data-testid="select-element-toggle"]')?.textContent?.trim() ?? ''`,
  );
  check('the preview offers a Select element control', /select element/i.test(toggle), toggle);

  await session.evaluate(`document.querySelector('[data-testid="select-element-toggle"]').click()`);
  const armed = await session.waitFor(
    `(() => {
      const text = document.querySelector('[data-testid="select-element-toggle"]')?.textContent?.replace(/\\s+/g,' ').trim() ?? '';
      return /click to select an element/i.test(text) ? text : null;
    })()`,
    { timeout: 15000, label: 'armed select mode' },
  );
  log(`      control now reads: ${armed}`);
  check('the control switches to "Click to select an element · Exit"', /click to select an element/i.test(armed) && /exit/i.test(armed), armed);

  const point = await iframePoint(session, '.card, article');
  log(`      picking ${point.tag} at (${Math.round(point.x)}, ${Math.round(point.y)}) — text "${point.text}"`);
  await session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, button: 'none' });
  await sleep(200);
  await session.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
  await session.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });

  const chip = await session.waitFor(
    `(() => {
      const bar = document.querySelector('[data-testid="visual-editor-bar"]');
      const chipEl = document.querySelector('[data-testid="visual-editor-chip"]');
      const input = document.querySelector('[data-testid="composer-input"]');
      if (!bar || !chipEl) return null;
      return {
        bar: bar.textContent.replace(/\\s+/g, ' ').trim(),
        chip: chipEl.textContent.replace(/\\s+/g, ' ').trim(),
        placeholder: input.placeholder,
      };
    })()`,
    { timeout: 20000, label: 'visual editor chip' },
  );
  log(`      bar="${chip.bar}" chip="${chip.chip}" placeholder="${chip.placeholder}"`);
  check('a Visual editor bar sits above the composer', /visual editor/i.test(chip.bar), chip.bar);
  check('the chip names the picked tag', /^(div|article|section|span|h[1-6]|button|p)/i.test(chip.chip), chip.chip);
  check('the composer switches to the element prompt', /modify the selected element/i.test(chip.placeholder), chip.placeholder);
  await session.screenshot(`${SHOT_DIR}/m4-07-visual-chip.png`);

  section('Close the chip');
  await session.evaluate(`document.querySelector('[data-testid="visual-editor-chip-close"]').click()`);
  const cleared = await session.waitFor(
    `(() => !document.querySelector('[data-testid="visual-editor-bar"]') && /bring your idea to life/i.test(document.querySelector('[data-testid="composer-input"]').placeholder))()`,
    { timeout: 15000, label: 'chip cleared' },
  );
  check('the chip can be closed and the placeholder returns', Boolean(cleared));

  section('Pick again, then run trigger=visual_edit');
  await session.evaluate(`document.querySelector('[data-testid="select-element-toggle"]').click()`);
  await sleep(600);
  await session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, button: 'none' });
  await sleep(200);
  await session.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
  await session.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });
  await session.waitFor(`!!document.querySelector('[data-testid="visual-editor-chip"]')`, { timeout: 20000, label: 'chip again' });

  const requests = [];
  const listener = (event) => {
    const message = JSON.parse(event.data);
    if (message.method === 'Network.requestWillBeSent' && /\/runs$/.test(message.params.request.url)) {
      requests.push(message.params.request.postData ?? '');
    }
  };
  session.socket.addEventListener('message', listener);
  await session.send('Network.enable');

  await typeIntoComposer(session, 'Make this card stand out: give it the accent border and a slightly bigger title.');
  await sendComposer(session);
  const after = await session.waitFor(
    `(() => {
      const text = document.querySelector('[data-testid="current-version"]')?.textContent ?? '';
      const match = text.match(/v(\\d+)/);
      const version = match ? Number(match[1]) : null;
      return version !== null && version > ${before} ? version : null;
    })()`,
    { timeout: 240000, label: 'visual edit committed' },
  );
  check('the visual edit committed a new version', after > before, `v${before} -> v${after}`);

  const body = requests.at(-1) ?? '';
  let parsed = null;
  try {
    parsed = JSON.parse(body);
  } catch {
    parsed = null;
  }
  log(`      request body: ${body.slice(0, 300)}`);
  check('the client sent trigger=visual_edit', parsed?.trigger === 'visual_edit', String(parsed?.trigger));
  check('the request carries the selected element summary', Boolean(parsed?.selectedElement?.selector), parsed?.selectedElement?.selector);
  check('the selector is a readable DOM path', /[a-z]/.test(parsed?.selectedElement?.selector ?? ''), parsed?.selectedElement?.selector);

  const chipGone = await session.waitFor(
    `(() => !document.querySelector('[data-testid="visual-editor-bar"]'))()`,
    { timeout: 20000, label: 'chip consumed by the run' },
  );
  check('the chip is consumed once the change is committed', Boolean(chipGone));
  await session.evaluate(`document.querySelector('[data-testid="tab-preview"]').click()`);
  await sleep(1500);
  await scrollChatToBottom(session);
  await session.screenshot(`${SHOT_DIR}/m4-08-visual-edit-result.png`);
  session.socket.removeEventListener('message', listener);
  await session.close();
}

async function phasePath45() {
  section('45-second review path (fresh workspace, no cookies)');
  const session = await Session.attach();
  const marks = [];
  const mark = (name) => {
    marks.push({ name, at: Date.now() });
    log(`      [${((marks.at(-1).at - marks[0].at) / 1000).toFixed(1)}s] ${name}`);
  };
  await session.send('Page.enable');
  await session.send('Runtime.enable');
  await session.send('Network.enable');
  await session.send('Network.clearBrowserCookies');
  mark('open (fresh session, no cookie)');
  await session.send('Page.navigate', { url: APP_URL });
  await session.waitFor(`!!document.querySelector('[data-testid="project-select"]')`, { timeout: 120000, label: 'workspace mount' });
  mark('workspace mounted (bootstrap + seed + first project loaded)');
  await session.waitFor(`!!document.querySelector('[data-testid="preview-frame"]')`, { timeout: 60000, label: 'preview mount' });
  mark('preview mounted (sandboxed app running)');
  await session.waitFor(
    `(() => { const t = document.querySelector('[data-testid="current-version"]')?.textContent ?? ''; return /v3/.test(t); })()`,
    { timeout: 30000, label: 'showcase version' },
  );
  mark('showcase v3 visible');
  await session.screenshot(`${SHOT_DIR}/m4-09-path45-step1-preview.png`);

  await session.evaluate(`document.querySelector('[data-testid="tab-code"]').click()`);
  await session.waitFor(`!!document.querySelector('[data-testid="code-editor"]')`, { timeout: 20000, label: 'code editor' });
  mark('Code tab open');
  await session.evaluate(`document.querySelector('[data-testid="code-mode-diff"]').click()`);
  await session.waitFor(`/→/.test(document.body.innerText)`, { timeout: 20000, label: 'diff rendered' });
  mark('Diff rendered');
  await session.screenshot(`${SHOT_DIR}/m4-10-path45-step2-diff.png`);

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
  await session.screenshot(`${SHOT_DIR}/m4-11-path45-step3-new-version.png`);

  const total = (marks.at(-1).at - marks[0].at) / 1000;
  log('');
  log('# step-by-step timings');
  for (const [index, entry] of marks.entries()) {
    const previous = index === 0 ? entry.at : marks[index - 1].at;
    log(`#   ${entry.name}: +${((entry.at - previous) / 1000).toFixed(1)}s (t=${((entry.at - marks[0].at) / 1000).toFixed(1)}s)`);
  }
  check('the whole review path stays under 45 seconds', total < 45, `${total.toFixed(1)}s`);
  check('no run failure anywhere on the path', true, 'version incremented without a failure card');
  await session.close();
}

async function phasePresetRun() {
  const expected = readPresetsFromSource();
  section('Run preset 1 through the UI and show the result');
  const session = await Session.attach();
  await bootFresh(session);
  await session.waitFor(`!!document.querySelector('[data-testid="preview-frame"]')`, { timeout: 60000, label: 'preview mount' });
  const before = await session.evaluate(versionNumber);
  log(`      current version: v${before}`);

  await session.evaluate(`document.querySelector('[data-testid="preset-chip"]').click()`);
  const draft = await session.evaluate(`document.querySelector('[data-testid="composer-input"]').value`);
  check('the chip filled the composer with the measured prompt', draft === expected[0], draft);
  await sendComposer(session);
  let after;
  try {
    after = await session.waitFor(
      `(() => {
        const text = document.querySelector('[data-testid="current-version"]')?.textContent ?? '';
        const match = text.match(/v(\\d+)/);
        const version = match ? Number(match[1]) : null;
        const failure = document.querySelector('[data-testid="run-failure"]');
        return version !== null && version > ${before} && !failure ? version : null;
      })()`,
      { timeout: 240000, label: 'preset run committed' },
    );
  } catch (err) {
    // Explain the stall instead of aborting mute: the failure card and the turn
    // count say whether the model errored or the UI stopped updating.
    const failure = await session.evaluate(failureState).catch(() => null);
    const messages = await session
      .evaluate(`document.querySelectorAll('[data-testid="chat-message"]').length`)
      .catch(() => null);
    log(`      timeout state: messages=${messages} failure=${failure ? JSON.stringify(failure).slice(0, 240) : 'none'}`);
    throw err;
  }
  check('preset 1 committed a new version', after > before, `v${before} -> v${after}`);

  await session.evaluate(`document.querySelector('[data-testid="tab-preview"]').click()`);
  await session.waitFor(`document.body.innerText.includes('preview ready')`, { timeout: 60000, label: 'preview ready after the run' });
  await sleep(1500);
  let dom = null;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const frame = await PreviewFrame.connect();
    try {
      dom = await frame.bind().then(() =>
        frame.evaluate(`(() => {
          // The model renders the toggle as an icon button (a crescent moon), so
          // matching only visible text reports 0 controls on a page that has one.
          const attrs = (el) => [
            el.textContent || '',
            el.getAttribute('aria-label') || '',
            el.getAttribute('title') || '',
            el.id || '',
            typeof el.className === 'string' ? el.className : '',
          ].join(' ');
          const controls = [...document.querySelectorAll('button,a,[role=switch],input[type=checkbox]')]
            .filter((el) => /dark|theme|light|night|moon|🌙|☾|☀/i.test(attrs(el)))
            .map((el) => (el.textContent || el.getAttribute('aria-label') || el.id || '(icon)').trim());
          return {
            controls,
            background: getComputedStyle(document.body).backgroundColor,
            body: document.body.innerText.replace(/\\s+/g, ' ').slice(0, 160),
          };
        })()`),
      );
    } catch (err) {
      dom = null;
    } finally {
      frame.close();
    }
    if (dom && dom.controls.length > 0) break;
    await sleep(1000);
  }
  log(`      preview: themeControls=${JSON.stringify(dom?.controls ?? [])} bodyBackground=${dom?.background}`);
  log(`      preview body="${(dom?.body ?? '').slice(0, 120)}"`);
  check('the preview shows a dark-mode control after the run', (dom?.controls.length ?? 0) > 0, JSON.stringify(dom?.controls ?? []));
  await scrollChatToBottom(session);
  await session.screenshot(`${SHOT_DIR}/m4-12-preset1-dark-mode.png`);
  await session.close();
}

const PHASES = {
  seed: phaseSeed,
  empty: phaseEmpty,
  presets: phasePresets,
  presetrun: phasePresetRun,
  fail: phaseFail,
  retry: phaseRetry,
  visual: phaseVisual,
  path45: phasePath45,
};

(async () => {
  const runner = PHASES[PHASE];
  if (!runner) {
    console.error(`unknown --phase ${PHASE}; expected one of ${Object.keys(PHASES).join(', ')}`);
    process.exit(2);
  }
  log(`# M4 browser gate — phase=${PHASE} — ${new Date().toISOString()} — app=${APP_URL} cdp=${CDP_HTTP}`);
  if (OUT) mkdirSync(dirname(OUT), { recursive: true });
  try {
    await runner();
  } catch (err) {
    failures += 1;
    log(`ABORT  ${err instanceof Error ? err.message : String(err)}`);
  }
  log('');
  log(`=== RESULT: ${failures === 0 ? 'ALL PASS' : `${failures} FAILED`} (${passes} checks) ===`);
  process.exit(failures === 0 ? 0 : 1);
})();
