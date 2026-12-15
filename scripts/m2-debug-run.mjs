// Prints every NDJSON event of a single run — the diagnostic view used when the
// smoke test reports run.failed and the message is what matters.
//
//   node scripts/m2-debug-run.mjs --base http://host --prompt "..." [--mode team] [--trigger prompt]
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? (args[index + 1] ?? fallback) : fallback;
};

const BASE = (arg('base', 'http://127.0.0.1:3000')).replace(/\/+$/, '');
const PROMPT = arg('prompt', 'Say hello in one short sentence.');
const MODE = arg('mode', '');
const TRIGGER = arg('trigger', 'prompt');

let cookie = '';
async function call(path, options = {}) {
  const response = await fetch(`${BASE}${path}`, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
    },
  });
  const setCookie = response.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  return response;
}

const boot = await call('/api/bootstrap', { method: 'POST', body: '{}' });
const bootBody = await boot.json();
console.log(`bootstrap status=${boot.status} workspace=${bootBody.workspaceId}`);

let projectId;
if (MODE) {
  const created = await call('/api/projects', {
    method: 'POST',
    body: JSON.stringify({ title: `debug ${MODE} ${Date.now()}`, mode: MODE }),
  });
  const body = await created.json();
  projectId = body.project?.id;
  console.log(`created project=${projectId} mode=${MODE} status=${created.status}`);
} else {
  projectId = bootBody.projects?.[0]?.id;
  console.log(`using project=${projectId}`);
}

const started = Date.now();
const response = await call(`/api/projects/${encodeURIComponent(projectId)}/runs`, {
  method: 'POST',
  body: JSON.stringify({ prompt: PROMPT, trigger: TRIGGER }),
});
console.log(`run status=${response.status} content-type=${response.headers.get('content-type')}`);

const reader = response.body.getReader();
const decoder = new TextDecoder();
let buffer = '';
let index = 0;
for (;;) {
  const { value, done } = await reader.read();
  if (done) break;
  buffer += decoder.decode(value, { stream: true });
  let newline = buffer.indexOf('\n');
  while (newline >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (line.length > 0) {
      index += 1;
      const event = JSON.parse(line);
      if (event.type === 'file.delta') {
        if (index <= 40) console.log(`${String(index).padStart(3)} ${event.type} ${event.path} ${JSON.stringify(event.chunk)}`);
      } else {
        console.log(`${String(index).padStart(3)} ${JSON.stringify(event)}`);
      }
    }
    newline = buffer.indexOf('\n');
  }
}
console.log(`stream ended after ${Date.now() - started}ms, ${index} events`);
