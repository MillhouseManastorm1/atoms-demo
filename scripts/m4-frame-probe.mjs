// Lists the frame tree of the first tab so the gate can target the preview iframe.
const CDP_HTTP = process.env.CDP_HTTP ?? 'http://127.0.0.1:9333';
const APP_URL = process.env.APP_URL ?? 'http://127.0.0.1:3111/';

const list = await (await fetch(`${CDP_HTTP}/json/list`)).json();
const target = list.find((entry) => entry.type === 'page' && entry.url.startsWith(APP_URL));
if (!target) {
  console.log(`no tab for ${APP_URL}; open pages: ${list.filter((e) => e.type === 'page').map((e) => e.url).join(' , ')}`);
  process.exit(1);
}
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve) => socket.addEventListener('open', resolve, { once: true }));
let nextId = 1;
const pending = new Map();
socket.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  if (!message.id) return;
  const entry = pending.get(message.id);
  if (!entry) return;
  pending.delete(message.id);
  entry(message);
});
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    socket.send(JSON.stringify({ id, method, params }));
  });

await send('Page.enable');
const tree = await send('Page.getFrameTree');
console.log(JSON.stringify(tree.result.frameTree, null, 2).slice(0, 2000));
const iframes = await send('Runtime.evaluate', {
  expression: `[...document.querySelectorAll('iframe')].map((f) => ({ src: f.src, srcdoc: (f.getAttribute('srcdoc')||'').length }))`,
  returnByValue: true,
});
console.log('iframes:', JSON.stringify(iframes.result.result.value));
socket.close();
