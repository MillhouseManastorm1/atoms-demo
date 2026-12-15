// Probes how to reach the sandboxed preview frame over CDP.
const CDP_HTTP = process.env.CDP_HTTP ?? 'http://127.0.0.1:9333';
const APP_URL = process.env.APP_URL ?? 'http://127.0.0.1:3111/';

const list = await (await fetch(`${CDP_HTTP}/json/list`)).json();
const target = list.find((entry) => entry.type === 'page' && entry.url.startsWith(APP_URL));
if (!target) {
  console.log('no tab');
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

await send('DOM.enable');
await send('Page.enable');
await send('Runtime.enable');

const doc = await send('DOM.getDocument', { depth: -1, pierce: true });
const countNodes = (node) => {
  let total = 1;
  for (const child of node.children ?? []) total += countNodes(child);
  for (const shadow of node.shadowRoots ?? []) total += countNodes(shadow);
  for (const content of node.contentDocument ? [content_of_node(node)] : []) total += content ? countNodes(content) : 0;
  return total;
};
function content_of_node(node) {
  return node.contentDocument ?? null;
}
console.log('pierced node count:', countNodes(doc.result.root));

function findIframe(node) {
  if (node.nodeName === 'IFRAME') return node;
  for (const child of node.children ?? []) {
    const hit = findIframe(child);
    if (hit) return hit;
  }
  if (node.contentDocument) return findIframe(node.contentDocument);
  return null;
}
const iframe = findIframe(doc.result.root);
console.log('iframe node:', iframe ? { nodeId: iframe.nodeId, childCount: iframe.childNodeCount, backend: iframe.backendNodeId } : 'none');
if (iframe) {
  const described = await send('DOM.describeNode', { nodeId: iframe.nodeId, depth: 0 });
  console.log('describeNode.frameId:', described.result.node.frameId, 'contentDocument:', Boolean(described.result.node.contentDocument));
  const frameId = described.result.node.frameId;
  if (frameId) {
    const world = await send('Page.createIsolatedWorld', { frameId, worldName: 'probe' });
    console.log('isolated world:', JSON.stringify(world.result ?? world.error));
    if (world.result?.executionContextId) {
      const probe = await send('Runtime.evaluate', {
        expression: `(() => ({ title: document.title, cards: document.querySelectorAll('.card,article').length, bodyLen: document.body.innerText.length }))()`,
        contextId: world.result.executionContextId,
        returnByValue: true,
      });
      console.log('isolated world read:', JSON.stringify(probe.result?.result?.value ?? probe.error));
    }
  }
}

const contexts = await send('Runtime.evaluate', {
  expression: `(() => {
    const f = document.querySelector('[data-testid="preview-frame"]');
    const r = f.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height, ready: document.body.innerText.includes('preview ready') };
  })()`,
  returnByValue: true,
});
console.log('iframe rect + ready label:', JSON.stringify(contexts.result.result.value));
socket.close();
