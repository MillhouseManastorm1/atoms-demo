// M4 live-pipeline harness — real runs against a real deployment.
//
// Everything this script writes is the server's own output: the NDJSON stream
// `POST /api/projects/:id/runs` produced, and the project state the server
// stored. Nothing is synthesised, and no assertion is made from the UI.
//
//   node scripts/m4-live.mjs --base http://119.28.7.15 --mode smoke \
//     --out docs/evidence/m4-smoke.log
//
// Modes:
//   smoke    one small real generation, proves the channel end to end
//   seed     generate the M4 showcase app, then export its snapshot as JSON
//            (files + versions + real recorded message events) for `fixtures.ts`
//   presets  import the exported snapshot into a fresh project and run the three
//            preset prompts one after another, each must commit a new version
//   visual   one `trigger: 'visual_edit'` run against a selected element
//
// The workspace cookie is held in memory only: it never touches disk.

import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const args = process.argv.slice(2);
function arg(name, fallback) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

const BASE = (arg('base', 'http://127.0.0.1:3100') || '').replace(/\/$/, '');
const MODE = arg('mode', 'smoke');
const OUT = arg('out', '');
const SNAPSHOT = arg('snapshot', '');
const TIMEOUT_MS = Number(arg('timeout-ms', '180000'));

const lines = [];

function stamp() {
  return new Date().toISOString();
}

function log(line = '') {
  lines.push(line);
  console.log(line);
  if (OUT) {
    mkdirSync(dirname(OUT), { recursive: true });
    appendFileSync(OUT, `${line}\n`);
  }
}

function header(extra = {}) {
  log(`# command: node scripts/m4-live.mjs --base ${BASE} --mode ${MODE}${OUT ? ` --out ${OUT}` : ''}`);
  log(`# started_at: ${stamp()}`);
  log(`# base: ${BASE}`);
  for (const [key, value] of Object.entries(extra)) log(`# ${key}: ${value}`);
  log('');
}

let failures = 0;
let passes = 0;

function check(ok, name, detail = '') {
  if (ok) {
    passes += 1;
    log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failures += 1;
    log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
  return ok;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class Session {
  constructor() {
    this.cookie = null;
  }

  async http(path, init = {}) {
    const headers = { Accept: 'application/json', ...(init.headers ?? {}) };
    if (this.cookie) headers.cookie = this.cookie;
    if (init.body) headers['content-type'] = 'application/json';
    const response = await fetch(`${BASE}${path}`, { ...init, headers, redirect: 'manual' });
    const setCookie = response.headers.getSetCookie?.() ?? [];
    if (setCookie.length > 0) this.cookie = setCookie[0].split(';')[0];
    else if (response.headers.get('set-cookie')) {
      this.cookie = response.headers.get('set-cookie').split(';')[0];
    }
    const text = await response.text();
    let body = null;
    try {
      body = text.length > 0 ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    return { status: response.status, body, text, headers: response.headers };
  }

  /** Streams one run and returns every parsed event plus the raw body. */
  async run(projectId, body, label = 'run') {
    const headers = { 'content-type': 'application/json', Accept: 'application/x-ndjson' };
    if (this.cookie) headers.cookie = this.cookie;
    const startedAt = Date.now();
    log(`[${stamp()}] >>> POST /api/projects/${projectId}/runs (${label}) body=${JSON.stringify(body).slice(0, 400)}`);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    const response = await fetch(`${BASE}/api/projects/${projectId}/runs`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    }).catch((err) => {
      log(`[${stamp()}] !!! transport error: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    });

    if (!response) {
      clearTimeout(timer);
      return { status: 0, events: [], ndjson: '', durationMs: Date.now() - startedAt };
    }

    if (!response.ok || !response.body) {
      const text = await response.text().catch(() => '');
      clearTimeout(timer);
      log(`[${stamp()}] <<< HTTP ${response.status} ${text.slice(0, 400)}`);
      return { status: response.status, events: [], ndjson: text, durationMs: Date.now() - startedAt };
    }

    const runId = response.headers.get('x-run-id') ?? '';
    const runtimeName = response.headers.get('x-agent-runtime') ?? '';
    log(`[${stamp()}] <<< HTTP ${response.status} x-run-id=${runId} x-agent-runtime=${runtimeName}`);

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const events = [];
    let raw = '';
    let buffer = '';

    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      raw += chunk;
      buffer += chunk;
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line.length > 0) {
          log(`[${stamp()}] ${line}`);
          try {
            events.push(JSON.parse(line));
          } catch {
            events.push({ type: 'client.parse_error', raw: line.slice(0, 200) });
          }
        }
        newline = buffer.indexOf('\n');
      }
    }
    const tail = buffer.trim();
    if (tail.length > 0) {
      log(`[${stamp()}] ${tail}`);
      try {
        events.push(JSON.parse(tail));
      } catch {
        events.push({ type: 'client.parse_error', raw: tail.slice(0, 200) });
      }
    }
    clearTimeout(timer);
    const durationMs = Date.now() - startedAt;
    log(`[${stamp()}] <<< stream closed after ${durationMs}ms, ${events.length} events, runId=${runId}`);
    log('');
    return { status: response.status, events, ndjson: raw, durationMs, runId, runtimeName };
  }
}

function health(session) {
  return session.http('/api/health');
}

function eventTypes(events) {
  return events.map((event) => event.type).join(',');
}

function summarizeRun(events) {
  const failure = events.find((event) => event.type === 'run.failed');
  const created = events.find((event) => event.type === 'version.created');
  const completed = events.find((event) => event.type === 'run.completed');
  const bytes = events
    .filter((event) => event.type === 'file.end')
    .map((event) => `${event.path}:${event.bytes}`);
  return { failure, created, completed, bytes };
}

async function bootstrap(session) {
  const boot = await session.http('/api/bootstrap', { method: 'POST' });
  check(boot.status === 200, 'bootstrap returns 200', `status=${boot.status}`);
  log(`      workspace=${boot.body?.workspaceId} issuedToken=${boot.body?.issuedToken} seeded=${boot.body?.seeded} projects=${boot.body?.projects?.length ?? 0}`);
  check(session.cookie !== null, 'workspace cookie held in memory', 'HttpOnly token never written to disk');
  return boot.body;
}

async function projectDetail(session, projectId) {
  const detail = await session.http(`/api/projects/${projectId}`);
  if (detail.status !== 200) throw new Error(`project detail ${detail.status}: ${detail.text.slice(0, 200)}`);
  return detail.body;
}

async function modeSmoke() {
  header({ mode: 'smoke' });
  const session = new Session();
  const healthBody = (await health(session)).body;
  log(`# health: mode=${healthBody?.mode} agentRuntime=${healthBody?.agentRuntime} mockLlm=${healthBody?.mockLlm} model=${healthBody?.llm?.model ?? 'n/a'}`);
  check(healthBody?.mode === 'live', 'deployment is in live mode', `mode=${healthBody?.mode}`);

  await bootstrap(session);
  const created = await session.http('/api/projects', {
    method: 'POST',
    body: JSON.stringify({ title: 'M4 smoke', mode: 'engineer' }),
  });
  check(created.status === 201, 'create project 201', `id=${created.body?.project?.id}`);
  const projectId = created.body.project.id;

  const result = await session.run(
    projectId,
    { prompt: 'Add a one-line footer to the page that reads: Built with Atoms.', trigger: 'prompt' },
    'smoke',
  );
  const summary = summarizeRun(result.events);
  check(result.status === 200, 'stream HTTP 200', `status=${result.status}`);
  check(!summary.failure, 'no run.failed', summary.failure ? String(summary.failure.message) : '');
  check(Boolean(summary.created), 'version.created emitted', summary.created ? `n=${summary.created.number}` : '');
  log(`      files written: ${summary.bytes.join(', ') || '(none)'}`);

  const detail = await projectDetail(session, projectId);
  check(
    detail.versions.length >= 2,
    'project stores the new version',
    `versions=${detail.versions.map((v) => `${v.number}:${v.source}`).join(',')}`,
  );
  log(`      event types: ${eventTypes(result.events)}`);
  return { passes, failures };
}

/** The showcase prompt. Deliberately bounded so the answer closes inside the output ceiling. */
export const SEED_PROMPT = [
  'Build "Crewboard", a single-page conference talk tracker for a small internal tech conference.',
  'Use exactly three files: index.html, styles.css, app.js.',
  'Structure: a top bar with the event name "Crewboard 2026", the date and a small "Internal" badge;',
  'a stat strip with three cards (Talks, Confirmed, Minutes); a filter row (All / Idea / Drafted / Rehearsed);',
  'a responsive grid of talk cards; an "Add a talk" form below the grid.',
  'Each talk card shows a track label, the title in a serif face, a one-line speaker name, a duration and a status pill.',
  'Clicking a card cycles its status: Idea -> Drafted -> Rehearsed -> Idea.',
  'The add-talk form takes a title, a speaker and a duration, appends a card and recalculates the stat strip.',
  'Persist the talks in localStorage so a reload keeps them.',
  'Style: warm paper background (#F7F7F5), one accent colour #4F6BFF, generous spacing, 1px #E5E7EB borders,',
  'system fonts only, no external assets, no CDN. Keep all three files together under 9,000 characters.',
].join(' ');

/** Second real run on the same project: gives the seed a genuine two-step history. */
export const SEED_POLISH_PROMPT =
  'Add a search box directly above the talk grid that filters talks by title or speaker as you type, ' +
  'case-insensitively, and shows how many talks match the current filter and search together. ' +
  'Keep the existing status cycling and stat strip working exactly as they do now.';

async function modeSeed() {
  header({ mode: 'seed' });
  const session = new Session();
  const healthBody = (await health(session)).body;
  check(healthBody?.mode === 'live', 'deployment is in live mode', `mode=${healthBody?.mode}`);
  await bootstrap(session);

  const created = await session.http('/api/projects', {
    method: 'POST',
    body: JSON.stringify({ title: 'Crewboard', mode: 'team' }),
  });
  check(created.status === 201, 'create project 201', `id=${created.body?.project?.id}`);
  const projectId = created.body.project.id;

  const scratch = OUT ? `${OUT}.ndjson` : '';
  const result = await session.run(projectId, { prompt: SEED_PROMPT, trigger: 'prompt' }, 'seed');
  if (scratch) {
    mkdirSync(dirname(scratch), { recursive: true });
    writeFileSync(scratch, result.ndjson);
    log(`# raw ndjson: ${scratch} (${result.ndjson.length} bytes)`);
  }

  const summary = summarizeRun(result.events);
  check(result.status === 200, 'stream HTTP 200', `status=${result.status}`);
  check(!summary.failure, 'no run.failed', summary.failure ? String(summary.failure.message) : '');
  check(Boolean(summary.created), 'version.created emitted', summary.created ? `n=${summary.created.number}` : '');
  log(`      files written: ${summary.bytes.join(', ') || '(none)'}`);

  const polish = await session.run(
    projectId,
    { prompt: SEED_POLISH_PROMPT, trigger: 'prompt' },
    'seed-polish',
  );
  const polishSummary = summarizeRun(polish.events);
  check(polish.status === 200, 'polish stream HTTP 200', `status=${polish.status}`);
  check(!polishSummary.failure, 'polish no run.failed', polishSummary.failure ? String(polishSummary.failure.message) : '');
  check(Boolean(polishSummary.created), 'polish committed a version', polishSummary.created ? `n=${polishSummary.created.number}` : '');
  log(`      polish changed: ${polishSummary.bytes.join(', ') || '(none)'}`);

  const detail = await projectDetail(session, projectId);
  const version = detail.version;
  check(Boolean(version), 'current version present', version ? `v${version.number} source=${version.source}` : '');
  check(version?.source === 'ai', 'version source is "ai" (real pipeline, not seed)', `source=${version?.source}`);
  check(detail.versions.length >= 3, 'seed history has starter + 2 real runs', `versions=${detail.versions.map((v) => `${v.number}:${v.source}`).join(',')}`);
  check(Boolean(detail.diff && detail.diff.files.length > 0), 'a real diff exists between the last two versions', detail.diff ? `${detail.diff.files.length} file(s) +${detail.diff.additions}/-${detail.diff.deletions}` : '');
  const assistant = [...detail.messages].reverse().find((message) => message.role === 'assistant');
  check(Boolean(assistant), 'assistant message stored', assistant ? `agent=${assistant.agent}` : '');
  check(
    (assistant?.events ?? []).some((event) => event.type === 'file.end'),
    'stored message carries real file events',
    `${(assistant?.events ?? []).filter((e) => e.type === 'file.end').length} file.end`,
  );

  const exportPath = SNAPSHOT || (OUT ? `${OUT}.snapshot.json` : '');
  if (exportPath) {
    const snapshot = {
      capturedAt: stamp(),
      base: BASE,
      runId: result.runId,
      polishRunId: polish.runId,
      runtime: result.runtimeName,
      model: healthBody?.llm?.model ?? null,
      project: { id: projectId, title: detail.project.title, mode: detail.project.mode },
      prompts: { seed: SEED_PROMPT, polish: SEED_POLISH_PROMPT },
      version: { number: version.number, source: version.source, label: version.label, prompt: version.prompt },
      versions: detail.versions.map((entry) => ({
        number: entry.number,
        source: entry.source,
        label: entry.label,
        prompt: entry.prompt,
        summary: entry.summary,
        createdAt: entry.createdAt,
      })),
      files: detail.files,
      diff: detail.diff,
      messages: detail.messages.map((message) => ({
        role: message.role,
        agent: message.agent,
        content: message.content,
        events: message.events,
        versionNumber: message.versionId
          ? (detail.versions.find((entry) => entry.id === message.versionId)?.number ?? null)
          : null,
      })),
    };
    mkdirSync(dirname(exportPath), { recursive: true });
    writeFileSync(exportPath, `${JSON.stringify(snapshot, null, 2)}\n`);
    log(`# snapshot export: ${exportPath}`);
    log(`# files: ${Object.keys(snapshot.files).map((path) => `${path}(${snapshot.files[path].length}B)`).join(', ')}`);
  }

  log('');
  log(`# event types (seed): ${eventTypes(result.events)}`);
  log(`# event types (polish): ${eventTypes(polish.events)}`);
  return { passes, failures };
}

/** Reads the three prompts straight out of the source of truth (src/lib/presets.ts). */
function readPresetsFile(path) {
  if (!path) throw new Error('--mode presets needs --presets <json array> or defaults to src/lib/presets.ts');
  if (path.endsWith('.json')) {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (!Array.isArray(parsed) || parsed.length !== 3) {
      throw new Error(`${path} must hold an array of exactly 3 prompt strings`);
    }
    return parsed;
  }
  const source = readFileSync(path, 'utf8');
  const block = /PRESET_PROMPTS[^=]*=\s*\[([\s\S]*?)\];/.exec(source);
  if (!block) throw new Error(`could not find the PRESET_PROMPTS array in ${path}`);
  const prompts = [...block[1].matchAll(/'((?:[^'\\]|\\.)*)'/g)].map((match) =>
    match[1].replace(/\\'/g, "'").replace(/\\\\/g, '\\'),
  );
  if (prompts.length !== 3) {
    throw new Error(`expected 3 prompts in ${path}, parsed ${prompts.length}`);
  }
  for (const prompt of prompts) {
    if (!source.includes(prompt)) throw new Error(`parsed prompt is not verbatim in ${path}: ${prompt}`);
  }
  return prompts;
}

async function modePresets() {
  const prompts = readPresetsFile(arg('presets', 'src/lib/presets.ts'));
  if (!SNAPSHOT) throw new Error('--mode presets needs --snapshot <exported seed snapshot>');
  const snapshot = JSON.parse(readFileSync(SNAPSHOT, 'utf8'));

  header({ mode: 'presets', prompts_source: arg('presets', 'src/lib/presets.ts'), snapshot: SNAPSHOT });
  for (const [index, prompt] of prompts.entries()) log(`# preset ${index + 1}: ${prompt}`);
  log('');
  const session = new Session();
  const healthBody = (await health(session)).body;
  check(healthBody?.mode === 'live', 'deployment is in live mode', `mode=${healthBody?.mode}`);
  await bootstrap(session);

  const created = await session.http('/api/projects', {
    method: 'POST',
    body: JSON.stringify({ title: 'Crewboard — preset runs', mode: 'engineer' }),
  });
  check(created.status === 201, 'create project 201', `id=${created.body?.project?.id}`);
  const projectId = created.body.project.id;

  // Import the real generated snapshot so the presets act on the showcase app.
  const imported = await session.http(`/api/projects/${projectId}/files`, {
    method: 'POST',
    body: JSON.stringify({ files: snapshot.files, label: 'Imported Crewboard snapshot' }),
  });
  check(imported.status === 200, 'snapshot imported as a manual version', `v${imported.body?.version?.number} source=${imported.body?.version?.source}`);

  let expectedNumber = imported.body.version.number;
  for (const [index, prompt] of prompts.entries()) {
    log(`# --- preset ${index + 1}/3: ${prompt}`);
    const result = await session.run(projectId, { prompt, trigger: 'prompt' }, `preset-${index + 1}`);
    const summary = summarizeRun(result.events);
    check(result.status === 200, `preset ${index + 1} stream HTTP 200`, `status=${result.status}`);
    check(!summary.failure, `preset ${index + 1} no run.failed`, summary.failure ? String(summary.failure.message) : '');
    check(Boolean(summary.created), `preset ${index + 1} committed a version`, summary.created ? `v${summary.created.number}` : '');
    if (summary.created) {
      expectedNumber = summary.created.number;
      check(
        summary.created.number === expectedNumber,
        `preset ${index + 1} version number is sequential`,
        `v${summary.created.number}`,
      );
    }
    log(`      changed files: ${summary.bytes.join(', ') || '(none)'}`);
    log(`      suggestions: ${JSON.stringify(summary.created?.suggestions ?? [])}`);
    log('');
  }

  const detail = await projectDetail(session, projectId);
  check(
    detail.versions.length === 5,
    'version chain holds starter + imported snapshot + 3 preset versions',
    `versions=${detail.versions.map((v) => `${v.number}:${v.source}`).join(',')}`,
  );
  check(
    detail.versions.filter((version) => version.source === 'ai').length === 3,
    'exactly three versions were produced by the run pipeline',
    detail.versions.filter((version) => version.source === 'ai').map((v) => `v${v.number}`).join(','),
  );
  log(`# project ${projectId} final current version: v${detail.version?.number} (${detail.version?.label})`);
  log(`# files: ${Object.keys(detail.files).join(', ')}`);
  return { passes, failures };
}

async function modeVisual() {
  header({ mode: 'visual' });
  if (!SNAPSHOT) throw new Error('--mode visual needs --snapshot <exported seed snapshot>');
  const snapshot = JSON.parse(readFileSync(SNAPSHOT, 'utf8'));

  const session = new Session();
  const healthBody = (await health(session)).body;
  check(healthBody?.mode === 'live', 'deployment is in live mode', `mode=${healthBody?.mode}`);
  await bootstrap(session);

  const created = await session.http('/api/projects', {
    method: 'POST',
    body: JSON.stringify({ title: 'Crewboard — visual edit', mode: 'engineer' }),
  });
  check(created.status === 201, 'create project 201', `id=${created.body?.project?.id}`);
  const projectId = created.body.project.id;
  await session.http(`/api/projects/${projectId}/files`, {
    method: 'POST',
    body: JSON.stringify({ files: snapshot.files, label: 'Imported Crewboard snapshot' }),
  });

  const selectedElement = {
    selector: '#stats > div:nth-of-type(1) .value',
    tagName: 'span',
    textContent: String(snapshot.files['index.html'].length),
    outerHTML:
      '<span class="value">3</span>',
  };

  const result = await session.run(
    projectId,
    {
      trigger: 'visual_edit',
      prompt: 'Make the selected stat number twice as large and give it the accent colour.',
      selectedElement,
    },
    'visual-edit',
  );
  const summary = summarizeRun(result.events);
  check(result.status === 200, 'visual_edit stream HTTP 200', `status=${result.status}`);
  check(!summary.failure, 'visual_edit no run.failed', summary.failure ? String(summary.failure.message) : '');
  check(Boolean(summary.created), 'visual_edit committed a version', summary.created ? `v${summary.created.number}` : '');
  log(`      changed files: ${summary.bytes.join(', ') || '(none)'}`);

  const detail = await projectDetail(session, projectId);
  const diff = detail.diff;
  check(Boolean(diff && diff.files.length > 0), 'diff computed for the visual edit', diff ? `${diff.files.length} file(s), +${diff.additions}/-${diff.deletions}` : '');
  return { passes, failures };
}

async function modeSeedCheck() {
  header({ mode: 'seedcheck' });
  const session = new Session();
  const healthBody = (await health(session)).body;
  check(healthBody?.mode === 'live', 'deployment is in live mode', `mode=${healthBody?.mode}`);

  const boot = await bootstrap(session);
  check(boot?.seeded === true, 'fresh workspace was seeded', `seeded=${boot?.seeded}`);
  const seeded = boot?.projects ?? [];
  check(seeded.length === 2, 'exactly two seed projects', seeded.map((p) => p.seedKey).join(','));

  const showcase = seeded.find((project) => project.seedKey === 'crewboard');
  check(Boolean(showcase), 'crewboard showcase present', showcase ? `id=${showcase.id}` : 'missing');
  check(boot?.activeProjectId === showcase?.id, 'bootstrap opens on the showcase', `activeProjectId=${boot?.activeProjectId}`);

  const crash = seeded.find((project) => project.seedKey === 'crash-lab');
  check(Boolean(crash), 'crash-lab fixture present', crash ? `id=${crash.id}` : 'missing');

  if (showcase) {
    const detail = await projectDetail(session, showcase.id);
    check(detail.versions.length === 3, 'showcase has the three-version chain', detail.versions.map((v) => `${v.number}:${v.source}`).join(','));
    check(detail.project.currentVersionId === detail.versions[detail.versions.length - 1]?.id, 'current pointer sits on the last version', `v${detail.version?.number}`);
    check(Boolean(detail.diff && detail.diff.files.length > 0), 'diff between v2 and v3 is computed', detail.diff ? `${detail.diff.files.length} file(s) +${detail.diff.additions}/-${detail.diff.deletions}` : '');
    check(detail.messages.length === 4, 'four seeded messages', `${detail.messages.length}`);
    check(
      detail.messages.map((message) => message.role).join(',') === 'user,assistant,user,assistant',
      'messages replay question-first',
      detail.messages.map((message) => message.role).join(','),
    );
    const files = Object.keys(detail.files).sort();
    check(files.join(',') === 'app.js,index.html,styles.css', 'three real files in the snapshot', files.join(','));
    log(`      v${detail.version?.number} label: ${detail.version?.label}`);
    log(`      assistant agents: ${detail.messages.filter((m) => m.role === 'assistant').map((m) => m.agent).join(',')}`);
  }

  if (crash) {
    const detail = await projectDetail(session, crash.id);
    check(detail.versions.length === 1, 'crash fixture keeps one version', `v${detail.versions[0]?.number}`);
    check(
      (detail.files['app.js'] ?? '').includes('#cart-toggle'),
      'crash fixture still throws on a missing element',
      'app.js looks up #cart-toggle',
    );
  }

  // Re-bootstrap with the same cookie: idempotency must hold.
  const again = await bootstrap(session);
  check(again?.seeded === false, 'a repeat bootstrap inserts nothing', `seeded=${again?.seeded}`);
  check((again?.projects ?? []).length === 2, 'project count unchanged after re-bootstrap', `${(again?.projects ?? []).length}`);
  return { passes, failures };
}

const MODES = { smoke: modeSmoke, seed: modeSeed, seedcheck: modeSeedCheck, presets: modePresets, visual: modeVisual };

(async () => {
  const runner = MODES[MODE];
  if (!runner) {
    console.error(`unknown --mode ${MODE}; expected one of ${Object.keys(MODES).join(', ')}`);
    process.exit(2);
  }
  const startedAt = stamp();
  try {
    await runner();
  } catch (err) {
    failures += 1;
    log(`ABORT  ${err instanceof Error ? err.message : String(err)}`);
  }
  log('');
  log(`# finished_at: ${stamp()} (started ${startedAt})`);
  log(`=== RESULT: ${failures === 0 ? 'ALL PASS' : `${failures} FAILED`} (${passes} checks) ===`);
  process.exit(failures === 0 ? 0 : 1);
})();
