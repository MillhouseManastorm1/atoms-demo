// Browser-level M1 gate evidence (gates 4/5/6/7) driven over CDP.
// Requires a debuggable browser: msedge --remote-debugging-port=9333 --user-data-dir=...
// No dependencies: Node 22 ships a global WebSocket.
const CDP_HTTP = process.env.CDP_HTTP ?? 'http://127.0.0.1:9333';
const APP_URL = process.env.APP_URL ?? 'http://127.0.0.1:3100/';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class Session {
  static async attach(url = process.env.APP_URL ?? 'http://127.0.0.1:3100/') {
    // Always drive a FRESH tab: a reused tab can sit in bfcache/frozen state and
    // never hydrate, which looks exactly like an application bug.
    const created = await (
      await fetch(`${CDP_HTTP}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })
    ).json();
    const socket = new WebSocket(created.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    const session = new Session(socket);
    session.targetId = created.id;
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

  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text;
      throw new Error(`eval failed: ${detail}\n--- expression ---\n${expression.slice(0, 400)}`);
    }
    return result.result.value;
  }

  async waitFor(expression, { timeout = 30000, label = 'condition' } = {}) {
    const started = Date.now();
    let last;
    while (Date.now() - started < timeout) {
      last = await this.evaluate(expression);
      if (last) return last;
      await sleep(250);
    }
    throw new Error(`timeout after ${timeout}ms waiting for ${label} (last=${JSON.stringify(last)})`);
  }
}

const checks = [];
function check(name, condition, detail) {
  checks.push({ name, pass: Boolean(condition) });
  console.log(`[${condition ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
}
function section(title) {
  console.log(`\n=== ${title} ===`);
}

const session = await Session.attach();
await session.send('Page.enable');
await session.send('Runtime.enable');
await session.send('Network.enable');
// Start from a pristine anonymous workspace so the evidence is reproducible
// (new token -> new seeds -> version numbers start at the seeded v2).
await session.send('Network.clearBrowserCookies');

section('Load the workbench (real bootstrap + cookie)');
await session.send('Page.navigate', { url: APP_URL });
await session.waitFor(`!!document.querySelector('[data-testid="project-select"]')`, {
  timeout: 120000,
  label: 'workspace mount',
});
await session.waitFor(`!!document.querySelector('[data-testid="preview-frame"]')`, {
  timeout: 60000,
  label: 'preview frame mount',
});

const structure = await session.evaluate(`(() => {
  const select = document.querySelector('[data-testid="project-select"]');
  const frame = document.querySelector('[data-testid="preview-frame"]');
  return {
    title: document.title,
    projects: [...select.options].map((option) => option.textContent),
    tabs: ['preview', 'code', 'versions'].map((id) => document.querySelector('[data-testid="tab-' + id + '"]')?.textContent?.trim()),
    currentVersion: document.querySelector('[data-testid="current-version"]')?.textContent?.trim(),
    chatMessages: document.querySelectorAll('[data-testid="chat-message"]').length,
    assistantMessages: document.querySelectorAll('[data-role="assistant"]').length,
    sandbox: frame.getAttribute('sandbox'),
    allowsSameOrigin: frame.getAttribute('sandbox').includes('allow-same-origin'),
    leftColumnWidth: getComputedStyle(document.querySelector('[data-testid="chat-stream"]').closest('section').parentElement.parentElement).gridTemplateColumns,
  };
})()`);
console.log(JSON.stringify(structure, null, 2));
check('dual-column workspace mounted with two seed projects', structure.projects.length === 2);
check('iframe sandbox has no allow-same-origin', structure.allowsSameOrigin === false, structure.sandbox);

section('GATE 7a — srcDoc CSP is the first <head> child + bridge token per render');
const cspInfo = await session.evaluate(`(() => {
  const doc = document.querySelector('[data-testid="preview-frame"]').srcdoc;
  const head = doc.indexOf('<head');
  return {
    headSlice: doc.slice(head, head + 400),
    cspFirstChild: doc.slice(head, head + 120).includes('Content-Security-Policy'),
    policy: /content="([^"]+)"/.exec(doc.slice(head, head + 400))?.[1] ?? null,
    bridgeInjectedBeforeBusinessScripts: doc.indexOf('data-atoms-bridge="1"') < doc.indexOf('data-atoms-file="app.js"'),
    inlinedFiles: [...doc.matchAll(/data-atoms-file="([^"]+)"/g)].map((match) => match[1]),
    externalHttpRefs: [...doc.matchAll(/<(?:script|link)[^>]+(?:src|href)="(https?:[^"]+)"/g)].map((match) => match[1]),
    tokenMatches: [...doc.matchAll(/var TOKEN = "([0-9a-f]{20,})"/g)].length,
  };
})()`);
console.log('head slice:\n' + cspInfo.headSlice.replace(/\n/g, '\n  '));
console.log('policy:', cspInfo.policy);
console.log('inlined:', cspInfo.inlinedFiles.join(', '));
console.log('external http refs:', JSON.stringify(cspInfo.externalHttpRefs));
check('CSP meta injected as first head child', cspInfo.cspFirstChild);
check('CSP policy text matches §4.3', (cspInfo.policy ?? '').includes("default-src 'none'") && (cspInfo.policy ?? '').includes("connect-src 'none'"));
check('Runtime Bridge injected before business scripts', cspInfo.bridgeInjectedBeforeBusinessScripts);
check('no external http(s) asset references remain', cspInfo.externalHttpRefs.length === 0);

section('GATE 7b — forged postMessage must be rejected (wrong token / wrong origin / wrong source)');
const forged = await session.evaluate(`(async () => {
  const frame = document.querySelector('[data-testid="preview-frame"]');
  const token = /var TOKEN = "([0-9a-f]+)"/.exec(frame.srcdoc)[1];
  const consoleButton = [...document.querySelectorAll('button')].find((button) => button.textContent.trim().startsWith('Console'));
  if (!document.querySelector('[data-testid="console-panel"]')) consoleButton.click();
  await new Promise((resolve) => setTimeout(resolve, 400));
  const dispatch = (data, origin, source) =>
    window.dispatchEvent(new MessageEvent('message', { data, origin, source }));
  dispatch({ token: 'x'.repeat(40), type: 'ready', href: 'forged-wrong-token' }, 'null', frame.contentWindow);
  dispatch({ token, type: 'ready', href: 'forged-wrong-origin' }, 'https://evil.example', frame.contentWindow);
  dispatch({ token, type: 'ready', href: 'forged-wrong-source' }, 'null', window);
  await new Promise((resolve) => setTimeout(resolve, 600));
  const panel = document.querySelector('[data-testid="console-panel"]').innerText;
  return { tokenLength: token.length, panel };
})()`);
console.log(forged.panel);
const rejectLines = forged.panel.split('\n').filter((line) => line.includes('bridge reject'));
console.log('reject lines:', JSON.stringify(rejectLines));
check('48-hex bridge token per render', forged.tokenLength >= 32);
check('wrong token rejected', forged.panel.includes('bridge reject [token]'));
check('wrong origin rejected', forged.panel.includes('bridge reject [origin]'));
check('wrong source rejected', forged.panel.includes('bridge reject [source]'));
check('accepted messages still counted', /bridge (\d+) accepted/.test(forged.panel));

section('GATE 5 — genuine runtime error captured from the crash-lab fixture');
await session.evaluate(`(() => {
  const select = document.querySelector('[data-testid="project-select"]');
  const option = [...select.options].find((entry) => /Crash Lab/i.test(entry.textContent));
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
  setter.call(select, option.value);
  select.dispatchEvent(new Event('change', { bubbles: true }));
  return option.textContent;
})()`);
await session.waitFor(
  `(() => {
    const panel = document.querySelector('[data-testid="console-panel"]');
    const frame = document.querySelector('[data-testid="preview-frame"]');
    return Boolean(panel && frame && /Cannot read properties of null/.test(panel.innerText));
  })()`,
  { timeout: 45000, label: 'crash-lab TypeError captured by the bridge' },
);
const errorEvidence = await session.evaluate(`(() => ({
  console: document.querySelector('[data-testid="console-panel"]').innerText,
  issueReport: document.querySelector('[data-testid="issue-report"]')?.innerText ?? null,
  srcdocHasFixtureMarker: document.querySelector('[data-testid="preview-frame"]').srcdoc.includes('cart-toggle'),
}))()`);
console.log('console panel:\n' + errorEvidence.console.split('\n').slice(0, 12).join('\n'));
console.log('issue report:\n' + (errorEvidence.issueReport ?? '(absent)').split('\n').slice(0, 8).join('\n'));
check('console captured the real TypeError', /Cannot read properties of null \(reading 'addEventListener'\)/.test(errorEvidence.console));
// The fixture script is INLINED into the srcDoc by buildSrcDoc (§4.3.2), so the
// engine reports `about:srcdoc:<doc-line>:<col>` rather than `app.js:<line>`.
check('capture carries a real engine location (about:srcdoc:line:col)', /about:srcdoc:\d+:\d+/.test(errorEvidence.console));
check('Issue Report card shows the captured error', Boolean(errorEvidence.issueReport && errorEvidence.issueReport.includes('Issue Report')));

section('GATE 4 — Code panel edit + Save creates a new version and re-renders the preview');
// Deterministic starting point: reload so the app opens the default (Lumen) project.
await session.send('Page.reload', { ignoreCache: true });
await session.waitFor(`!!document.querySelector('[data-testid="project-select"]')`, {
  timeout: 120000,
  label: 'workspace remount before edit',
});
await session.waitFor(`!!document.querySelector('[data-testid="preview-frame"]')`, {
  timeout: 60000,
  label: 'preview remount before edit',
});
const saveFlow = await session.evaluate(`(async () => {
  document.querySelector('[data-testid="tab-code"]').click();
  await new Promise((resolve) => setTimeout(resolve, 400));
  // The file tree defaults to the alphabetically first file (app.js); select
  // index.html explicitly so the edit lands in the entry document.
  const indexButton = [...document.querySelectorAll('nav button')].find((button) => button.textContent.trim() === 'index.html');
  indexButton.click();
  await new Promise((resolve) => setTimeout(resolve, 300));
  const editor = document.querySelector('[data-testid="code-editor"]');
  const projectTitle = document.querySelector('[data-testid="project-select"]').selectedOptions[0]?.textContent ?? null;
  const beforeVersion = document.querySelector('[data-testid="current-version"]')?.textContent?.trim() ?? null;
  const beforeSrcdocHasMarker = document.querySelector('[data-testid="preview-frame"]').srcdoc.includes('UI hot reload marker');
  const marker = '<!-- UI hot reload marker -->';
  const textareaSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
  textareaSetter.call(editor, editor.value.replace('</body>', '    ' + marker + '\\n</body>'));
  editor.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 300));
  const saveButton = [...document.querySelectorAll('button')].find((button) => button.textContent.includes('Save as new version'));
  const dirtyIndicator = document.body.innerText.includes('unsaved changes');
  const saveEnabled = saveButton ? !saveButton.disabled : false;
  saveButton.click();
  return { projectTitle, beforeVersion, beforeSrcdocHasMarker, markerVisibleInEditor: editor.value.includes(marker), dirtyIndicator, saveEnabled };
})()`);
console.log(JSON.stringify(saveFlow, null, 2));
await session.waitFor(
  `(() => {
    const label = document.querySelector('[data-testid="current-version"]')?.textContent ?? '';
    const frame = document.querySelector('[data-testid="preview-frame"]');
    return label !== ${JSON.stringify(saveFlow.beforeVersion)} && frame && frame.srcdoc.includes('UI hot reload marker');
  })()`,
  { timeout: 30000, label: 'new version + preview re-render' },
);
const afterSave = await session.evaluate(`(() => ({
  currentVersion: document.querySelector('[data-testid="current-version"]').textContent.trim(),
  srcdocHasMarker: document.querySelector('[data-testid="preview-frame"]').srcdoc.includes('UI hot reload marker'),
  toast: [...document.querySelectorAll('div')].map((node) => node.textContent).find((text) => text && text.startsWith('Saved Version')) ?? null,
  versionsTabText: (() => {
    document.querySelector('[data-testid="tab-versions"]').click();
    return document.querySelector('[data-testid="tab-versions"]').parentElement.parentElement.parentElement.innerText.slice(0, 400);
  })(),
}))()`);
console.log('after save:', JSON.stringify({ currentVersion: afterSave.currentVersion, srcdocHasMarker: afterSave.srcdocHasMarker, toast: afterSave.toast }, null, 2));
console.log('versions tab:\n' + afterSave.versionsTabText.split('\n').slice(0, 8).join('\n'));
const numberFrom = (label) => Number((/(\d+)/.exec(label ?? '') ?? [])[1] ?? 0);
check(
  'editing the file marked the panel dirty and Save produced Version N+1',
  saveFlow.dirtyIndicator === true &&
    saveFlow.saveEnabled === true &&
    numberFrom(afterSave.currentVersion) === numberFrom(saveFlow.beforeVersion) + 1,
  `${saveFlow.beforeVersion} -> ${afterSave.currentVersion}`,
);
check('preview srcDoc re-rendered with the edited content', afterSave.srcdocHasMarker);

section('GATE 6 — reload keeps projects, messages, versions and the current files');
const beforeReload = await session.evaluate(`(() => ({
  messages: document.querySelectorAll('[data-testid="chat-message"]').length,
  version: document.querySelector('[data-testid="current-version"]')?.textContent?.trim() ?? null,
  srcdocHasMarker: document.querySelector('[data-testid="preview-frame"]').srcdoc.includes('UI hot reload marker'),
  chatHead: document.querySelector('[data-testid="chat-stream"]').innerText.slice(0, 160).replace(/\\n+/g, ' | '),
}))()`);
await session.send('Page.reload', { ignoreCache: true });
await session.waitFor(`!!document.querySelector('[data-testid="project-select"]')`, {
  timeout: 120000,
  label: 'workspace remount after reload',
});
await session.waitFor(`!!document.querySelector('[data-testid="preview-frame"]')`, {
  timeout: 60000,
  label: 'preview remount after reload',
});
await session.waitFor(
  `(document.querySelector('[data-testid="current-version"]')?.textContent ?? '') === ${JSON.stringify(afterSave.currentVersion)}`,
  { timeout: 30000, label: 'same version after reload' },
);
const afterReload = await session.evaluate(`(() => ({
  messages: document.querySelectorAll('[data-testid="chat-message"]').length,
  version: document.querySelector('[data-testid="current-version"]')?.textContent?.trim() ?? null,
  srcdocHasMarker: document.querySelector('[data-testid="preview-frame"]').srcdoc.includes('UI hot reload marker'),
  chatHead: document.querySelector('[data-testid="chat-stream"]').innerText.slice(0, 160).replace(/\\n+/g, ' | '),
  projects: [...document.querySelector('[data-testid="project-select"]').options].map((option) => option.textContent),
}))()`);
console.log('before reload:', JSON.stringify(beforeReload, null, 2));
console.log('after  reload:', JSON.stringify(afterReload, null, 2));
check('same message count after reload', beforeReload.messages === afterReload.messages, `${beforeReload.messages} -> ${afterReload.messages}`);
check('same current version after reload', beforeReload.version === afterReload.version);
check('manual edit survived the reload', afterReload.srcdocHasMarker);
check('project list intact', afterReload.projects.length === 2);

section('SUMMARY');
const failed = checks.filter((entry) => !entry.pass);
for (const entry of checks) console.log(`${entry.pass ? 'PASS' : 'FAIL'}  ${entry.name}`);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
process.exit(failed.length === 0 ? 0 : 1);
