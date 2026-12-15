// Lists CDP targets: is the sandboxed preview iframe an out-of-process frame we can attach to?
const CDP_HTTP = process.env.CDP_HTTP ?? 'http://127.0.0.1:9333';
const list = await (await fetch(`${CDP_HTTP}/json/list`)).json();
console.log('pages:', list.filter((entry) => entry.type === 'page').map((entry) => entry.url).join(', '));
const targets = await (await fetch(`${CDP_HTTP}/json/version`)).json();
const browserSocket = new WebSocket(targets.webSocketDebuggerUrl);
await new Promise((resolve) => browserSocket.addEventListener('open', resolve, { once: true }));
let nextId = 1;
const pending = new Map();
browserSocket.addEventListener('message', (event) => {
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
    browserSocket.send(JSON.stringify({ id, method, params }));
  });

const all = await send('Target.getTargets');
for (const target of all.result.targetInfos) {
  console.log(`${target.type.padEnd(10)} ${target.url.slice(0, 80)}`);
}
browserSocket.close();
