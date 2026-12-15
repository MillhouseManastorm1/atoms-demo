// Captures workbench screenshots over CDP (evidence for the M1 card).
import { writeFileSync } from 'node:fs';

const CDP_HTTP = process.env.CDP_HTTP ?? 'http://127.0.0.1:9333';
const APP_URL = process.env.APP_URL ?? 'http://127.0.0.1:3100/';
const OUT_DIR = process.env.OUT_DIR ?? '.';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const created = await (
  await fetch(`${CDP_HTTP}/json/new?${encodeURIComponent(APP_URL)}`, { method: 'PUT' })
).json();
const socket = new WebSocket(created.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true });
  socket.addEventListener('error', reject, { once: true });
});
let nextId = 1;
const pending = new Map();
socket.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  const entry = message.id ? pending.get(message.id) : null;
  if (!entry) return;
  pending.delete(message.id);
  if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
  else entry.resolve(message.result);
});
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
const evaluate = async (expression) => {
  const result = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  }
  return result.result.value;
};
const waitFor = async (expression, label, timeout = 90000) => {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await evaluate(expression)) return;
    await sleep(250);
  }
  throw new Error(`timeout waiting for ${label}`);
};
const shot = async (name) => {
  const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  writeFileSync(`${OUT_DIR}/${name}.png`, Buffer.from(data, 'base64'));
  console.log('wrote', `${name}.png`);
};

await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
await send('Network.clearBrowserCookies');
await send('Emulation.setDeviceMetricsOverride', {
  width: 1440,
  height: 900,
  deviceScaleFactor: 1,
  mobile: false,
});
await send('Page.navigate', { url: APP_URL });
await waitFor(`!!document.querySelector('[data-testid="preview-frame"]')`, 'workspace mount');
await sleep(2500);
await shot('01-workspace-preview');

// Code panel with the real diff
await evaluate(`document.querySelector('[data-testid="tab-code"]').click()`);
await sleep(600);
await evaluate(`[...document.querySelectorAll('nav button')].find((b) => b.textContent.trim() === 'Diff')?.click()`);
await sleep(800);
await shot('02-code-diff');

// Crash lab: preview error + console + issue report
await evaluate(`(async () => {
  const select = document.querySelector('[data-testid="project-select"]');
  const option = [...select.options].find((entry) => /Crash Lab/i.test(entry.textContent));
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
  setter.call(select, option.value);
  select.dispatchEvent(new Event('change', { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 1200));
  document.querySelector('[data-testid="tab-preview"]').click();
  [...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith('Console')).click();
  return true;
})()`);
await waitFor(
  `document.body.innerText.includes('Cannot read properties of null')`,
  'crash-lab error captured',
  45000,
);
await sleep(900);
await shot('03-preview-error-console');

// Home entry state
await evaluate(`(() => {
  const brand = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Atoms'));
  brand.click();
  return true;
})()`);
await waitFor(`document.body.innerText.includes('Ideas in. Products out.')`, 'home view');
await sleep(900);
await shot('04-home');

console.log('done');
socket.close();
