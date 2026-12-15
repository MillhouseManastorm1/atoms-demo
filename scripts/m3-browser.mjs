// M3 UI gate — driven over CDP against a real browser, no dependencies.
//
// Requires a debuggable Chromium/Edge:
//   msedge --remote-debugging-port=9333 --user-data-dir=E:/hermesApp/edge-atoms-m3
//
//   node scripts/m3-browser.mjs            (APP_URL=http://127.0.0.1:3100 by default)
//
// What it proves, all from the DOM the user actually sees:
//   * opening the Crash Lab fixture makes the Issue Report appear by itself, with
//     the real TypeError text and a stack it can expand;
//   * clicking Resolve lights up `Following agents •` + the 2px #4F6BFF workspace
//     border, streams in Code view, then lands on Preview with a new version and
//     no Issue Report;
//   * a normal generation shows the same follow behaviour;
//   * the Versions drawer cards are light blue, Restore appends a version and
//     Remix forks a new project with a cleared conversation.

const CDP_HTTP = process.env.CDP_HTTP ?? 'http://127.0.0.1:9333';
const APP_URL = process.env.APP_URL ?? 'http://127.0.0.1:3100/';
const SHOT_DIR = process.env.SHOT_DIR ?? 'docs/evidence';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class Session {
  static async attach(url = APP_URL) {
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

  async screenshot(path) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    const { writeFileSync, mkdirSync } = await import('node:fs');
    const { dirname } = await import('node:path');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, Buffer.from(data, 'base64'));
    return path;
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

const ACTIVE_TAB = (id) =>
  `document.querySelector('[data-testid="tab-${id}"]').className.includes('bg-[#EBF0FF]')`;

const FOLLOW_STATE = `(() => {
  const capsule = document.querySelector('[data-testid="following-agents"]');
  const surface = document.querySelector('[data-testid="workspace-surface"]');
  return {
    capsule: capsule ? capsule.textContent.trim() : null,
    following: surface?.getAttribute('data-following') ?? null,
    boxShadow: surface ? getComputedStyle(surface).boxShadow : null,
  };
})()`;

const session = await Session.attach();
await session.send('Page.enable');
await session.send('Runtime.enable');
await session.send('Network.enable');
await session.send('Network.clearBrowserCookies');
console.log(`=== M3 browser gate — ${new Date().toISOString()} — app=${APP_URL} cdp=${CDP_HTTP} ===`);

section('Load the workbench');
await session.send('Page.navigate', { url: APP_URL });
await session.waitFor(`!!document.querySelector('[data-testid="project-select"]')`, {
  timeout: 120000,
  label: 'workspace mount',
});
await session.waitFor(`!!document.querySelector('[data-testid="preview-frame"]')`, {
  timeout: 60000,
  label: 'preview mount',
});

const projects = await session.evaluate(
  `[...document.querySelectorAll('[data-testid="project-select"] option')].map((option) => ({ id: option.value, title: option.textContent }))`,
);
console.log(JSON.stringify(projects, null, 2));
const crash = projects.find((project) => /crash/i.test(project.title));
check('both seed projects are listed', projects.length === 2, `${projects.length} projects`);
check('the Crash Lab fixture is present', Boolean(crash), crash?.title);

section('GATE M3-1 — opening the fixture makes Issue Report appear by itself');
await session.evaluate(`(() => {
  const select = document.querySelector('[data-testid="project-select"]');
  const setValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
  setValue.call(select, ${JSON.stringify(crash?.id)});
  select.dispatchEvent(new Event('change', { bubbles: true }));
  return select.value;
})()`);

const issue = await session.waitFor(
  `(() => {
    const card = document.querySelector('[data-testid="issue-report"]');
    if (!card) return null;
    const message = card.querySelector('[data-testid="issue-report-message"]')?.textContent?.trim() ?? '';
    const details = card.querySelector('[data-testid="issue-report-stack"]');
    return { message, hasStack: Boolean(details), stackText: details?.querySelector('pre')?.textContent?.trim().slice(0, 160) ?? '' };
  })()`,
  { timeout: 60000, label: 'Issue Report card' },
);
console.log(JSON.stringify(issue, null, 2));
check('Issue Report appeared without any user action', Boolean(issue));
check('it carries the real TypeError message', /null|addEventListener/i.test(issue.message), issue.message.slice(0, 120));
check('the stack is expandable and non-empty', issue.hasStack && issue.stackText.length > 0, issue.stackText.slice(0, 100));
await session.evaluate(
  `document.querySelector('[data-testid="issue-report-stack"]').setAttribute('open', 'open')`,
);
await session.screenshot(`${SHOT_DIR}/m3-01-issue-report.png`);

section('GATE M3-2 — Resolve: follow indicator, Code → Preview, fixture fixed');
const beforeVersionText = await session.evaluate(
  `document.querySelector('[data-testid="current-version"]')?.textContent?.trim() ?? ''`,
);
await session.evaluate(`document.querySelector('[data-testid="issue-resolve"]').click()`);

const duringFollow = await session.waitFor(
  `(() => { const s = ${FOLLOW_STATE}; return s.following === 'true' ? s : null; })()`,
  { timeout: 30000, label: 'following state on' },
);
console.log(JSON.stringify(duringFollow, null, 2));
check('`Following agents •` capsule is lit during the run', /Following agents/.test(duringFollow.capsule ?? ''));
check('the workspace carries the 2px #4F6BFF focus border', /rgb\(79,\s*107,\s*255\)/.test(duringFollow.boxShadow ?? ''), duringFollow.boxShadow);
check('the pane switches to Code while the agent writes', await session.evaluate(ACTIVE_TAB('code')));
await session.screenshot(`${SHOT_DIR}/m3-02-following-agents.png`);

await session.waitFor(`!document.querySelector('[data-testid="following-agents"]')`, {
  timeout: 120000,
  label: 'run finished',
});
// The commit lands in PostgreSQL at the end of the stream and the shell re-reads
// the project right after, so the DOM catches up a moment later — wait for the
// end state, not for the spinner to disappear.
const afterResolve = await session.waitFor(
  `(() => {
    const issue = Boolean(document.querySelector('[data-testid="issue-report"]'));
    const version = document.querySelector('[data-testid="current-version"]')?.textContent?.trim() ?? '';
    if (issue) return null;
    if (!/v[2-9]/.test(version)) return null;
    return { issue, version, previewActive: ${ACTIVE_TAB('preview')}, follow: ${FOLLOW_STATE} };
  })()`,
  { timeout: 90000, label: 'resolve committed and the pane caught up' },
);
console.log(JSON.stringify(afterResolve, null, 2));
check('the Issue Report is gone after the fix', afterResolve.issue === false);
check('the workspace returned to Preview on completion', afterResolve.previewActive === true);
check('a new version is current', afterResolve.version !== beforeVersionText && /v\d+/.test(afterResolve.version), `${beforeVersionText} -> ${afterResolve.version}`);
check('the follow indicator is off again', afterResolve.follow.following === 'false');

section('GATE M3-3 — a normal generation follows the same loop');
await session.evaluate(`(() => {
  const input = document.querySelector('[data-testid="composer-input"]');
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
  setValue.call(input, 'Add a dark mode section with a toggle button');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return input.value;
})()`);
await session.evaluate(`document.querySelector('[data-testid="composer-send"]').click()`);
const genFollow = await session.waitFor(
  `(() => { const s = ${FOLLOW_STATE}; return s.following === 'true' ? s : null; })()`,
  { timeout: 30000, label: 'generation follow state' },
);
check('generation lights the capsule', /Following agents/.test(genFollow.capsule ?? ''));
check('generation paints the blue focus border', /rgb\(79,\s*107,\s*255\)/.test(genFollow.boxShadow ?? ''));
check('generation switches to Code', await session.evaluate(ACTIVE_TAB('code')));
await session.waitFor(`!document.querySelector('[data-testid="following-agents"]')`, {
  timeout: 120000,
  label: 'generation finished',
});
check('generation ends on Preview with the result', await session.evaluate(ACTIVE_TAB('preview')));
// Wait for the committed version to reach the DOM, otherwise the Versions drawer
// below would be read from a stale project snapshot.
await session.waitFor(
  `(() => {
    const text = document.querySelector('[data-testid="current-version"]')?.textContent ?? '';
    const match = /v(\\d+)/.exec(text);
    return match && Number(match[1]) >= 3 ? text : null;
  })()`,
  { timeout: 60000, label: 'the generation version reached the pane' },
);

section('GATE M3-4 — Versions drawer: light-blue cards, Restore, Remix');
await session.evaluate(`document.querySelector('[data-testid="tab-versions"]').click()`);
await session.waitFor(`!!document.querySelector('[data-testid="version-card"]')`, {
  timeout: 20000,
  label: 'version cards',
});
const cards = await session.evaluate(`(() => {
  const card = document.querySelector('[data-testid="version-card"]');
  const style = getComputedStyle(card);
  return {
    count: document.querySelectorAll('[data-testid="version-card"]').length,
    background: style.backgroundColor,
    borderColor: style.borderColor,
    numbers: [...document.querySelectorAll('[data-testid="version-card"]')].map((node) => node.getAttribute('data-version-number')),
    restoreButtons: document.querySelectorAll('[data-testid="version-restore"]').length,
    remixButtons: document.querySelectorAll('[data-testid="version-remix"]').length,
  };
})()`);
console.log(JSON.stringify(cards, null, 2));
check('version cards use the light blue #EBF0FF surface', /235,\s*240,\s*255/.test(cards.background), cards.background);
check('version cards use the #4F6BFF/60 border', /79,\s*107,\s*255/.test(cards.borderColor), cards.borderColor);
check('every card exposes Restore and Remix', cards.restoreButtons === cards.count && cards.remixButtons === cards.count);
await session.screenshot(`${SHOT_DIR}/m3-03-versions-drawer.png`);

const beforeRestoreCards = cards.count;
await session.evaluate(`(() => {
  const cards = [...document.querySelectorAll('[data-testid="version-card"]')];
  const oldest = cards[cards.length - 1];
  oldest.querySelector('[data-testid="version-restore"]').click();
})()`);
const restoredCurrent = await session.waitFor(
  `(() => {
    const current = document.querySelector('[data-testid="version-card"][data-current="true"]');
    if (!current) return null;
    const text = current.innerText.replace(/\\s+/g, ' ');
    return /restore/i.test(text) ? text.slice(0, 140) : null;
  })()`,
  { timeout: 60000, label: 'the restore version became current' },
);
const afterRestore = await session.evaluate(
  `document.querySelectorAll('[data-testid="version-card"]').length`,
);
check('Restore appended a new version card', afterRestore === beforeRestoreCards + 1, `${beforeRestoreCards} -> ${afterRestore}`);
check('the restored version became current and is labelled "restore"', Boolean(restoredCurrent), restoredCurrent);
// `busy` clears in the same handler's finally block; wait for the buttons to go
// idle so the Remix click below is not dropped as "another action in flight".
await session.waitFor(
  `![...document.querySelectorAll('[data-testid="version-restore"]')].some((button) => /Restoring/.test(button.textContent))`,
  { timeout: 30000, label: 'version actions idle again' },
);

await session.evaluate(`(() => {
  const cards = [...document.querySelectorAll('[data-testid="version-card"]')];
  cards[0].querySelector('[data-testid="version-remix"]').click();
})()`);
const remixState = await session.waitFor(
  `(() => {
    const options = [...document.querySelectorAll('[data-testid="project-select"] option')];
    if (options.length < 3) return null;
    return {
      options: options.map((option) => option.textContent),
      selected: document.querySelector('[data-testid="project-select"]').value,
      messages: document.querySelectorAll('[data-testid="chat-message"]').length,
    };
  })()`,
  { timeout: 30000, label: 'remix project' },
);
console.log(JSON.stringify(remixState, null, 2));
check('Remix created a third project and switched to it', remixState.options.length === 3, remixState.options.join(' | '));
check('the remix conversation is empty', remixState.messages === 0, `chat-message=${remixState.messages}`);
await session.screenshot(`${SHOT_DIR}/m3-04-remix-project.png`);

section('GATE M3-5 — two failures open the circuit and the UI asks for a manual description');
// A project whose script really throws, so the preview bridge captures a genuine
// runtime error. Its message carries the mock's documented failure switch: the
// point of this gate is the SERVER circuit and the CLIENT hint, not the repair.
const probe = await session.evaluate(`(async () => {
  const created = await (await fetch('/api/projects', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Breaker probe' }),
  })).json();
  const files = {
    'index.html': '<!doctype html>\\n<html lang="en">\\n  <head><meta charset="utf-8" /><title>Breaker probe</title></head>\\n  <body>\\n    <h1>Breaker probe</h1>\\n    <script src="app.js"></script>\\n  </body>\\n</html>\\n',
    'app.js': "throw new Error('MOCK_FORCE_FAILURE:1,2 breaker probe');\\n",
  };
  const saved = await (await fetch('/api/projects/' + created.project.id + '/files', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ files, label: 'breaker probe script' }),
  })).json();
  return { id: created.project.id, version: saved.version?.number ?? null };
})()`);
check('probe project seeded with a genuinely throwing script', Boolean(probe?.id), `project=${probe?.id} version=${probe?.version}`);

await session.send('Page.navigate', { url: APP_URL });
await session.waitFor(`!!document.querySelector('[data-testid="project-select"]')`, {
  timeout: 120000,
  label: 'workspace remount',
});
await session.evaluate(`(() => {
  const select = document.querySelector('[data-testid="project-select"]');
  const setValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
  setValue.call(select, ${JSON.stringify(probe?.id)});
  select.dispatchEvent(new Event('change', { bubbles: true }));
})()`);
const probeError = await session.waitFor(
  `(() => {
    const text = document.querySelector('[data-testid="issue-report-message"]')?.textContent ?? '';
    return /MOCK_FORCE_FAILURE/.test(text) ? text.trim() : null;
  })()`,
  { timeout: 60000, label: 'probe runtime error captured' },
);
check('the probe error is captured by the bridge', Boolean(probeError), probeError?.slice(0, 110));

async function resolveOnce() {
  await session.evaluate(`document.querySelector('[data-testid="issue-resolve"]').click()`);
  await session.waitFor(
    `/Resolving/.test(document.querySelector('[data-testid="issue-resolve"]')?.textContent ?? '')`,
    { timeout: 20000, label: 'resolve started' },
  );
  await session.waitFor(
    `!/Resolving/.test(document.querySelector('[data-testid="issue-resolve"]')?.textContent ?? '')`,
    { timeout: 90000, label: 'resolve finished' },
  );
  return session.evaluate(`(() => ({
    failed: document.querySelector('[data-testid="issue-resolve-failed"]')?.innerText.replace(/\\s+/g, ' ').slice(0, 200) ?? null,
    blocked: document.querySelector('[data-testid="issue-resolve-blocked"]')?.innerText.replace(/\\s+/g, ' ').slice(0, 320) ?? null,
    disabled: document.querySelector('[data-testid="issue-resolve"]')?.disabled ?? null,
  }))()`);
}

const attempt1 = await resolveOnce();
check('attempt 1 fails and the card says so', Boolean(attempt1.failed), attempt1.failed?.slice(0, 120));
const attempt2 = await resolveOnce();
check('attempt 2 fails and the card says so', Boolean(attempt2.failed), attempt2.failed?.slice(0, 120));
const attempt3 = await resolveOnce();
check('attempt 3 is stopped by the signature circuit', Boolean(attempt3.blocked), attempt3.blocked?.slice(0, 160));
check('the block asks the user to describe the fix manually', /describe the intended fix manually/i.test(attempt3.blocked ?? ''));
check('the block quotes the server reason', /already failed to resolve 2 times/i.test(attempt3.blocked ?? ''));
check('the Resolve button is disabled once the circuit is open', attempt3.disabled === true, `disabled=${attempt3.disabled}`);
await session.screenshot(`${SHOT_DIR}/m3-05-resolve-blocked.png`);

const probeDeleted = await session.evaluate(`(async () => {
  const response = await fetch('/api/projects/' + ${JSON.stringify(probe?.id)}, { method: 'DELETE' });
  const check = await fetch('/api/projects/' + ${JSON.stringify(probe?.id)});
  return { deleteStatus: response.status, afterStatus: check.status };
})()`);
check(
  'the probe project was deleted (DELETE 200, re-read 404)',
  probeDeleted?.deleteStatus === 200 && probeDeleted?.afterStatus === 404,
  `delete=${probeDeleted?.deleteStatus} reread=${probeDeleted?.afterStatus}`,
);

const failures = checks.filter((entry) => !entry.pass);
console.log(`\n=== RESULT: ${failures.length === 0 ? 'ALL PASS' : `${failures.length} FAILURE(S)`} (${checks.length} checks) ===`);

// Close the tab and the socket, then exit explicitly: an open WebSocket keeps the
// Node process alive long after the last check, which turns a green run into a
// caller-side timeout and makes the exit code meaningless.
try {
  await session.send('Target.closeTarget', { targetId: session.targetId });
} catch {
  /* the tab may already be gone */
}
session.socket.close();
const exitCode = failures.length === 0 ? 0 : 1;
setTimeout(() => process.exit(exitCode), 400);
