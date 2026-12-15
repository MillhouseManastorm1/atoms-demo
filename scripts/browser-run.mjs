// M1 delivery item 7 evidence: the mock run stream drives real UI state.
// - `Following agents •` lights up while the stream is open
// - the Activity Card renders real NDJSON events (Write file / keep-alive count)
// - the panel auto-switches Code -> Preview on run.completed
// - Stop aborts the stream client-side
const CDP_HTTP = process.env.CDP_HTTP ?? 'http://127.0.0.1:9333';
const APP_URL = process.env.APP_URL ?? 'http://127.0.0.1:3100/';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class Session {
  static async attach(url = process.env.APP_URL ?? 'http://127.0.0.1:3100/') {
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
      const pending = message.id ? session.pending.get(message.id) : null;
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
      throw new Error(
        `eval failed: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`,
      );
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

const session = await Session.attach();
await session.send('Page.enable');
await session.send('Runtime.enable');
await session.send('Network.enable');
await session.send('Network.clearBrowserCookies');
await session.send('Page.navigate', { url: APP_URL });
await session.waitFor(`!!document.querySelector('[data-testid="project-select"]')`, {
  timeout: 120000,
  label: 'workspace mount',
});

console.log('\n=== Send a prompt and follow the run ===');
const started = await session.evaluate(`(async () => {
  const textarea = document.querySelector('textarea[placeholder^="Ask the team"]');
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
  setter.call(textarea, 'Add a loyalty card section to the page');
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 200));
  const sendButton = [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === '↑');
  sendButton.click();
  return { clicked: true };
})()`);
console.log(JSON.stringify(started));

await session.waitFor(`document.body.innerText.includes('Following agents •')`, {
  timeout: 20000,
  label: 'Following agents pill',
});
// The mock stream emits run.started -> agent.switch -> file.start; wait for the
// first real file event before asserting the activity rows.
await session.waitFor(
  `document.querySelector('[data-testid="chat-stream"]').innerText.includes('Write file index.html')`,
  { timeout: 20000, label: 'first file.start row' },
);
const duringRun = await session.evaluate(`(() => {
  const activeTab = ['preview', 'code', 'versions'].find((id) => {
    const button = document.querySelector('[data-testid="tab-' + id + '"]');
    return button && button.className.includes('text-[#4F6BFF]');
  });
  const stream = document.querySelector('[data-testid="chat-stream"]').innerText;
  return {
    pill: document.body.innerText.includes('Following agents •'),
    activeTab,
    accentRing: Boolean(document.querySelector('section.ring-2')),
    stopButton: [...document.querySelectorAll('button')].some((button) => button.textContent.trim() === '■'),
    workingProcess: stream.includes('Working Process'),
    writeRows: (stream.match(/Write file index\\.html/g) ?? []).length,
    localPromptTagged: stream.includes('local · not persisted in M1'),
  };
})()`);
console.log(JSON.stringify(duringRun, null, 2));
check('Following agents pill lights up while the stream is open', duringRun.pill);
check('right workspace gets the 2px accent ring', duringRun.accentRing);
check('auto-followed the Code tab while files stream', duringRun.activeTab === 'code');
check('composer shows the black Stop button', duringRun.stopButton);
check('activity card shows Working Process + real Write file rows', duringRun.workingProcess && duringRun.writeRows > 0, `${duringRun.writeRows} write rows`);
check('local prompt is labelled as not persisted', duringRun.localPromptTagged);

console.log('\n=== Wait for run.completed (mock stream ~16s) ===');
await session.waitFor(`document.body.innerText.includes('M1 mock stream finished')`, {
  timeout: 60000,
  label: 'run completion',
});
const afterRun = await session.evaluate(`(() => {
  const activeTab = ['preview', 'code', 'versions'].find((id) => {
    const button = document.querySelector('[data-testid="tab-' + id + '"]');
    return button && button.className.includes('text-[#4F6BFF]');
  });
  const stream = document.querySelector('[data-testid="chat-stream"]').innerText;
  return {
    activeTab,
    keepAlive: (stream.match(/keep-alive ×(\\d+)/) ?? [])[1] ?? null,
    completedRow: stream.includes('Run completed'),
    noPill: !document.body.innerText.includes('Following agents •'),
    versionUnchanged: document.querySelector('[data-testid="current-version"]')?.textContent?.trim() ?? null,
  };
})()`);
console.log(JSON.stringify(afterRun, null, 2));
check('auto-switched to Preview on completion', afterRun.activeTab === 'preview');
check('activity card shows the completed run + heartbeat count', afterRun.completedRow && Number(afterRun.keepAlive ?? 0) > 0, `keep-alive ×${afterRun.keepAlive}`);
check('pill cleared when the run ended', afterRun.noPill);
check('no version was created by the mock stream (M1 boundary)', (afterRun.versionUnchanged ?? '').startsWith('v2'), afterRun.versionUnchanged);

console.log('\n=== Stop aborts the stream ===');
await session.evaluate(`(async () => {
  const textarea = document.querySelector('textarea[placeholder^="Ask the team"]');
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
  setter.call(textarea, 'Make the header sticky');
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 200));
  [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === '↑').click();
  return true;
})()`);
await session.waitFor(`!!([...document.querySelectorAll('button')].find((button) => button.textContent.trim() === '■'))`, {
  timeout: 15000,
  label: 'stop button visible',
});
await sleep(3000);
await session.evaluate(`(() => {
  [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === '■').click();
  return true;
})()`);
await session.waitFor(`document.body.innerText.includes('Stopped by you')`, {
  timeout: 15000,
  label: 'stopped state',
});
const stopped = await session.evaluate(`(() => ({
  stoppedText: document.body.innerText.includes('Stopped by you'),
  pillGone: !document.body.innerText.includes('Following agents •'),
  sendBackToArrow: [...document.querySelectorAll('button')].some((button) => button.textContent.trim() === '↑'),
}))()`);
console.log(JSON.stringify(stopped, null, 2));
check('Stop aborts the run and shows the stopped state', stopped.stoppedText);
check('Stop clears the following state and restores the send button', stopped.pillGone && stopped.sendBackToArrow);

console.log('\n=== SUMMARY ===');
const failed = checks.filter((entry) => !entry.pass);
for (const entry of checks) console.log(`${entry.pass ? 'PASS' : 'FAIL'}  ${entry.name}`);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
process.exit(failed.length === 0 ? 0 : 1);
