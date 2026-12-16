// M6 public probe — the deployed URL, over the public internet, with curl-free
// fetch + a cookie jar. Proves the three things a reviewer would check first:
//   1. /api/health reports 0.1.0 (the M6 build is what is serving);
//   2. a real run streams `file.start` / `file.delta` / `file.end` (the events the
//      Code panel now renders) and ends with `version.created`;
//   3. `version.created` carries the three suggestions the composer now prefers,
//      which is the additive field M6 persisted with the message.
//
//   node scripts/m6-public-probe.mjs --out docs/evidence/m6-public-probe.log
//
// MOCK_LLM=0 on the host, so this is the real model, not the deterministic runtime.

import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const BASE = (process.env.PUBLIC_URL ?? 'http://119.28.7.15').replace(/\/$/, '');
const OUT = arg('out', '');

const lines = [];
function log(line = '') {
  lines.push(line);
  console.log(line);
  if (OUT) {
    mkdirSync(dirname(OUT), { recursive: true });
    appendFileSync(OUT, `${line}\n`);
  }
}
let failures = 0;
function check(name, ok, detail = '') {
  log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
}

const jar = new Map();
function cookieHeader() {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}
function saveCookies(response) {
  for (const raw of response.headers.getSetCookie?.() ?? []) {
    const [pair] = raw.split(';');
    const index = pair.indexOf('=');
    if (index > 0) jar.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
  }
}
async function call(path, init = {}) {
  const response = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(jar.size > 0 ? { Cookie: cookieHeader() } : {}),
      ...(init.headers ?? {}),
    },
  });
  saveCookies(response);
  return response;
}

log(`# command: node scripts/m6-public-probe.mjs${OUT ? ` --out ${OUT}` : ''}`);
log(`# at: ${new Date().toISOString()}`);
log(`# base: ${BASE}`);
log('');

const health = await (await call('/api/health')).json();
log(`health: ${JSON.stringify({ status: health.status, version: health.version, mode: health.mode, agentRuntime: health.agentRuntime })}`);
check('the public health endpoint answers ok', health.status === 'ok', health.status);
check('the public build reports version 0.1.0', health.version === '0.1.0', health.version);
check('the public build is running the real model (not the mock runtime)', health.mockLlm === false && health.mode === 'live', `${health.mode}/${health.runtime ?? health.agentRuntime}`);

const boot = await (await call('/api/bootstrap', { method: 'POST' })).json();
check('bootstrap issued a workspace', Array.isArray(boot.projects) && boot.projects.length > 0, `${boot.projects?.length ?? 0} seed projects`);

const created = await call('/api/projects', {
  method: 'POST',
  body: JSON.stringify({ title: 'M6 public probe', mode: 'engineer' }),
});
const detail = await created.json();
check('a project can be created publicly', created.status === 201, `status=${created.status} id=${detail?.project?.id}`);
const projectId = detail?.project?.id;

const startedAt = Date.now();
const stream = await call(`/api/projects/${projectId}/runs`, {
  method: 'POST',
  body: JSON.stringify({ prompt: 'Add a small footer that says Hello from M6', trigger: 'prompt' }),
});
check('the run stream opened', stream.ok === true, `status=${stream.status}`);

const reader = stream.body.getReader();
const decoder = new TextDecoder();
let buffer = '';
const counts = new Map();
let createdEvent = null;
let deltaBytes = 0;
let firstDeltaAt = null;
while (true) {
  const { value, done } = await reader.read();
  if (done) break;
  buffer += decoder.decode(value, { stream: true });
  let index = buffer.indexOf('\n');
  while (index >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    index = buffer.indexOf('\n');
    if (line.length === 0) continue;
    let event = null;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    counts.set(event.type, (counts.get(event.type) ?? 0) + 1);
    if (event.type === 'file.delta') {
      deltaBytes += typeof event.chunk === 'string' ? event.chunk.length : 0;
      if (firstDeltaAt === null) firstDeltaAt = Date.now();
    }
    if (event.type === 'version.created') createdEvent = event;
    if (event.type === 'run.failed') log(`      run.failed: ${JSON.stringify({ code: event.code, message: event.message })}`);
  }
}
const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);

log(`stream: ${elapsed}s, event counts: ${JSON.stringify(Object.fromEntries(counts))}`);
log(`stream: file.delta carried ${deltaBytes} characters${firstDeltaAt ? `, first delta after ${firstDeltaAt - startedAt} ms` : ''}`);

check('the run streamed file.start events', (counts.get('file.start') ?? 0) >= 1, String(counts.get('file.start') ?? 0));
check('the run streamed real file.delta content', (counts.get('file.delta') ?? 0) >= 3 && deltaBytes > 0, `${counts.get('file.delta') ?? 0} deltas / ${deltaBytes} chars`);
check('the run closed files with file.end', (counts.get('file.end') ?? 0) >= 1, String(counts.get('file.end') ?? 0));
check('the run committed a version', Boolean(createdEvent), createdEvent ? `v${createdEvent.number}` : 'none');
const suggestions = Array.isArray(createdEvent?.suggestions) ? createdEvent.suggestions : [];
log(`version.created suggestions: ${JSON.stringify(suggestions)}`);
check('version.created carries the three follow-up suggestions', suggestions.length === 3, `${suggestions.length}`);

const reloaded = await (await call(`/api/projects/${projectId}`)).json();
const messages = reloaded.messages ?? [];
const assistant = [...messages].reverse().find((message) => message.role === 'assistant');
const stored = (assistant?.events ?? []).find((event) => event.type === 'version.created');
check(
  'the same suggestions were persisted with the message (survives a reload)',
  Array.isArray(stored?.suggestions) && stored.suggestions.length === 3,
  JSON.stringify(stored?.suggestions ?? null),
);
check('the persisted transcript has the user + assistant turn', messages.length === 2, `${messages.length} messages`);

log('');
log(`  ${failures === 0 ? 'RESULT: ALL PASS' : `RESULT: FAIL (${failures})`}`);
log(`# finished_at: ${new Date().toISOString()}`);
process.exit(failures === 0 ? 0 : 1);
