// Closes the debuggable browser this milestone's UI gates opened.
//   node scripts/m4-close-browser.mjs [--port 9333]
const port = (() => {
  const index = process.argv.indexOf('--port');
  return index >= 0 ? process.argv[index + 1] : '9333';
})();

const version = await (await fetch(`http://127.0.0.1:${port}/json/version`, { cache: 'no-store' })).json();
const socket = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((resolve) => socket.addEventListener('open', resolve, { once: true }));
socket.send(JSON.stringify({ id: 1, method: 'Browser.close', params: {} }));
await new Promise((resolve) => setTimeout(resolve, 800));
console.log(`closed ${version.Browser} on ${port}`);
