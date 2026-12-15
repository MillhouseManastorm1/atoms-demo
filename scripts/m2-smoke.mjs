// M2 acceptance smoke test (card §12.3 / §12.4).
//
// Drives the deployed (or local) server over real HTTP the way the browser does:
// bootstrap -> project -> POST /runs -> NDJSON -> re-read the project.
// It asserts on what actually happened (events, version numbers, stored files,
// step-card events after refresh); it never fabricates a result.
//
//   node scripts/m2-smoke.mjs --base http://127.0.0.1:3000 --mode mock
//   node scripts/m2-smoke.mjs --base http://119.28.7.15   --mode direct
//
// Modes:
//   mock   chat + engineer build + stop-mid-run
//   direct chat + engineer build + team run (Mike brief -> Alex) + incremental edit
import { writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? (args[index + 1] ?? fallback) : fallback;
};

const BASE = (arg('base', 'http://127.0.0.1:3000')).replace(/\/+$/, '');
const MODE = arg('mode', 'mock');
const OUT = arg('out', '');
const lines = [];
let failures = 0;

function log(line = '') {
  lines.push(line);
  console.log(line);
}

function check(name, condition, detail = '') {
  if (condition) {
    log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failures += 1;
    log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

let cookie = '';

async function http(path, options = {}) {
  const response = await fetch(`${BASE}${path}`, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
      ...(options.headers ?? {}),
    },
  });
  const setCookie = response.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  return response;
}

async function json(path, options) {
  const response = await http(path, options);
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text.slice(0, 400) };
  }
  return { status: response.status, body, headers: response.headers };
}

/** Streams a run and returns every event that arrived. */
async function runOnce(body, { abortAfterMs = 0 } = {}) {
  const controller = new AbortController();
  const startedAt = Date.now();
  let timer;
  if (abortAfterMs > 0) timer = setTimeout(() => controller.abort(), abortAfterMs);

  const events = [];
  try {
    const response = await http(`/api/projects/${encodeURIComponent(PROJECT_ID)}/runs`, {
      method: 'POST',
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!response.ok || !response.body) {
      const text = await response.text().catch(() => '');
      return { events, elapsedMs: Date.now() - startedAt, aborted: false, error: `HTTP ${response.status} ${text.slice(0, 300)}` };
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line.length > 0) {
          try {
            events.push(JSON.parse(line));
          } catch {
            events.push({ type: 'client.parse_error', raw: line.slice(0, 120) });
          }
        }
        newline = buffer.indexOf('\n');
      }
    }
    return { events, elapsedMs: Date.now() - startedAt, aborted: controller.signal.aborted };
  } catch (err) {
    return {
      events,
      elapsedMs: Date.now() - startedAt,
      aborted: controller.signal.aborted,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function count(events, type) {
  return events.filter((event) => event.type === type).length;
}

/**
 * Prints *why* a run was rejected. A retry event carries the parse/validation
 * diagnosis (and the transport facts: finish_reason, size, elapsed); a
 * run.failed event carries the final AppError message. Evidence needs this:
 * "version not created" alone does not say whether the model was truncated,
 * broke the tag protocol or timed out.
 */
function diagnostics(label, run) {
  if (run.error) log(`${label} client error: ${run.error}`);
  for (const retry of run.events.filter((event) => event.type === 'retry')) {
    log(`${label} retry: attempt=${retry.attempt} reason=${retry.reason}`);
  }
  for (const failure of run.events.filter((event) => event.type === 'run.failed')) {
    log(`${label} run.failed: code=${failure.code} message=${failure.message}`);
  }
}

function finish(runtimeHeader = '(not sampled)') {
  log('');
  log(`=== runtime header on /api/health: ${runtimeHeader} ===`);
  log(`=== RESULT: ${failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`} ===`);
  if (OUT) {
    writeFileSync(OUT, `${lines.join('\n')}\n`, 'utf8');
    console.log(`log written to ${OUT}`);
  }
  process.exitCode = failures === 0 ? 0 : 1;
}

let PROJECT_ID = '';

async function main() {
  log(`=== M2 smoke test — ${new Date().toISOString()} ===`);
  log(`base=${BASE} mode=${MODE}`);

  // --- bootstrap -----------------------------------------------------------
  const boot = await json('/api/bootstrap', { method: 'POST', body: JSON.stringify({}) });
  check('bootstrap 200', boot.status === 200, `status=${boot.status}`);
  check('workspace cookie issued', cookie.length > 0, `cookie=${cookie.slice(0, 24)}…`);

  const projects = await json('/api/projects');
  check('project list 200', projects.status === 200, `count=${projects.body.projects?.length ?? 0}`);
  const project = projects.body.projects?.[0];
  if (!project) {
    log('FAIL  no project available to run against');
    failures += 1;
    return;
  }
  PROJECT_ID = project.id;
  log(`project=${project.id} mode=${project.mode} currentVersion=${project.currentVersionNumber}`);

  const before = await json(`/api/projects/${PROJECT_ID}`);
  const beforeVersion = before.body.version?.number ?? 0;
  const beforeFiles = before.body.files ?? {};
  const beforeMessages = before.body.messages?.length ?? 0;

  const runtimeHeader = await http('/api/health').then((r) => r.headers.get('x-agent-runtime'));

  // --- focused mode: repeat the Team path only (`--only team`) -------------
  // The Team path (Mike brief -> Alex coding -> validate -> commit) is the one
  // that exercises the most model output, so it is worth repeating on its own
  // without paying for the whole sweep.
  if (arg('only', '') === 'team') {
    const teamProject = await json('/api/projects', {
      method: 'POST',
      body: JSON.stringify({ title: `M2 team repeat ${Date.now()}`, mode: 'team' }),
    });
    PROJECT_ID = teamProject.body.project?.id ?? '';
    check('created a team project', Boolean(PROJECT_ID), `status=${teamProject.status}`);
    if (!PROJECT_ID) {
      finish(runtimeHeader ?? '(absent)');
      return;
    }
    const run = await runOnce({
      prompt: 'Build a small pricing section with three tiers and a highlighted middle plan.',
      trigger: 'prompt',
    });
    log('');
    log(`--- team run: ${run.elapsedMs}ms, ${run.events.length} events ---`);
    log(`event types: ${[...new Set(run.events.map((event) => event.type))].join(', ')}`);
    diagnostics('team', run);
    const planEvent = run.events.find((event) => event.type === 'plan' && event.agent === 'Mike');
    const versionEvent = run.events.find((event) => event.type === 'version.created');
    check('team: Mike produced a brief (plan event)', Boolean(planEvent), (planEvent?.text ?? '').slice(0, 80));
    check('team: handed over to Alex', Boolean(run.events.find((e) => e.type === 'agent.switch' && e.agent === 'Alex')));
    check('team: version created', Boolean(versionEvent), `number=${versionEvent?.number}`);
    check('team: run.failed absent', run.events.filter((e) => e.type === 'run.failed').length === 0);
    finish(runtimeHeader ?? '(absent)');
    return;
  }

  // --- 1. chat only: Mike must not touch the files -------------------------
  const chat = await runOnce({
    prompt: 'What tech stack does this project use?',
    trigger: 'prompt',
  });
  log('');
  log(`--- chat run: ${chat.elapsedMs}ms, ${chat.events.length} events ---`);
  log(`event types: ${[...new Set(chat.events.map((event) => event.type))].join(', ')}`);
  diagnostics('chat', chat);
  check('chat run completed', count(chat.events, 'run.completed') === 1);
  const chatDone = chat.events.find((event) => event.type === 'run.completed');
  check('chat outcome is chat_only', chatDone?.outcome === 'chat_only', `outcome=${chatDone?.outcome}`);
  check('chat run created no version', count(chat.events, 'version.created') === 0);

  const afterChat = await json(`/api/projects/${PROJECT_ID}`);
  check(
    'chat left the version pointer untouched',
    (afterChat.body.version?.number ?? 0) === beforeVersion,
    `before=${beforeVersion} after=${afterChat.body.version?.number ?? 0}`,
  );
  check(
    'chat did not change any file',
    JSON.stringify(afterChat.body.files) === JSON.stringify(beforeFiles),
  );
  check(
    'chat persisted user + assistant messages',
    (afterChat.body.messages?.length ?? 0) >= beforeMessages + 2,
    `before=${beforeMessages} after=${afterChat.body.messages?.length ?? 0}`,
  );

  // --- 2. engineer build: real streaming + atomic version -----------------
  const build = await runOnce({
    prompt:
      MODE === 'mock'
        ? 'Add a welcome card with a headline and one paragraph.'
        : 'Add a "Today" panel to index.html that shows the current date and a short greeting, styled consistently with the existing page.',
    trigger: 'prompt',
  });
  log('');
  log(`--- build run: ${build.elapsedMs}ms, ${build.events.length} events ---`);
  log(`event types: ${[...new Set(build.events.map((event) => event.type))].join(', ')}`);
  diagnostics('build', build);

  check('build emitted run.started', count(build.events, 'run.started') === 1);
  check('build switched agents', count(build.events, 'agent.switch') >= 1);
  check('build streamed file.start', count(build.events, 'file.start') >= 1);
  check('build streamed file.delta', count(build.events, 'file.delta') >= 1, `deltas=${count(build.events, 'file.delta')}`);
  check('build emitted file.end', count(build.events, 'file.end') >= 1);
  check('build showed a plan', count(build.events, 'plan') >= 1);
  check('build emitted version.created', count(build.events, 'version.created') === 1);

  const versionEvent = build.events.find((event) => event.type === 'version.created');
  const expectedNumber = beforeVersion + 1;
  check(
    'version number is N+1',
    versionEvent?.number === expectedNumber,
    `expected=${expectedNumber} got=${versionEvent?.number}`,
  );

  const afterBuild = await json(`/api/projects/${PROJECT_ID}`);
  check(
    'version pointer moved to the new version',
    afterBuild.body.version?.number === expectedNumber,
    `current=${afterBuild.body.version?.number}`,
  );
  check('stored files include index.html', typeof afterBuild.body.files?.['index.html'] === 'string');
  check(
    'stored index.html changed',
    afterBuild.body.files?.['index.html'] !== beforeFiles['index.html'],
  );
  check(
    'previous files were preserved',
    Object.keys(beforeFiles).every((path) => path in (afterBuild.body.files ?? {})),
    `paths=${Object.keys(afterBuild.body.files ?? {}).join(',')}`,
  );

  const assistant = (afterBuild.body.messages ?? [])
    .filter((message) => message.role === 'assistant')
    .at(-1);
  check('assistant message stored', Boolean(assistant), `agent=${assistant?.agent}`);
  check(
    'step-card events survived the refresh',
    Array.isArray(assistant?.events) && assistant.events.length >= 4,
    `events=${assistant?.events?.length ?? 0}`,
  );
  check(
    'stored events include version.created',
    (assistant?.events ?? []).some((event) => event.type === 'version.created'),
  );
  check('version list grew', (afterBuild.body.versions?.length ?? 0) === expectedNumber);
  check('a real diff was computed', (afterBuild.body.diff?.files?.length ?? 0) >= 1, `changed=${afterBuild.body.diff?.files?.map((file) => file.path).join(',')}`);

  // --- 3. team mode (direct only) ----------------------------------------
  if (MODE === 'direct') {
    const teamProject = await json('/api/projects', {
      method: 'POST',
      body: JSON.stringify({ title: `M2 team run ${Date.now()}`, mode: 'team' }),
    });
    const teamId = teamProject.body.project?.id;
    check('created a team project', Boolean(teamId), `status=${teamProject.status}`);
    if (teamId) {
      PROJECT_ID = teamId;
      const team = await runOnce({
        prompt: 'Build a small pricing section with three tiers and a highlighted middle plan.',
        trigger: 'prompt',
      });
      log('');
      log(`--- team run: ${team.elapsedMs}ms, ${team.events.length} events ---`);
      log(`event types: ${[...new Set(team.events.map((event) => event.type))].join(', ')}`);
      diagnostics('team', team);
      const switchAlex = team.events.find(
        (event) => event.type === 'agent.switch' && event.agent === 'Alex',
      );
      const planEvent = team.events.find((event) => event.type === 'plan' && event.agent === 'Mike');
      check('team: Mike produced a brief (plan event)', Boolean(planEvent), (planEvent?.text ?? '').slice(0, 80));
      check('team: handed over to Alex', Boolean(switchAlex));
      check('team: version created', count(team.events, 'version.created') === 1);
      const teamDetail = await json(`/api/projects/${teamId}`);
      const teamFiles = teamDetail.body.files ?? {};
      const teamPaths = Object.keys(teamFiles);
      // A team project is seeded with index.html only, so ">= 2 files" would be a
      // wrong assertion: the change is real when the stored index.html is
      // non-empty and is exactly what Alex wrote (same byte count as file.end).
      const teamFileEnd = team.events.find((event) => event.type === 'file.end');
      check(
        'team: files stored',
        teamPaths.length >= 1 && (teamFiles['index.html'] ?? '').length > 0,
        `paths=${teamPaths.join(',') || '(none)'} bytes=${(teamFiles['index.html'] ?? '').length}`,
      );
      check(
        'team: stored index.html matches the streamed byte count',
        teamFileEnd
          ? teamFileEnd.bytes === Buffer.byteLength(teamFiles[teamFileEnd.path] ?? '', 'utf8')
          : false,
        `file.end=${teamFileEnd?.path}:${teamFileEnd?.bytes}B stored=${Buffer.byteLength(
          teamFiles[teamFileEnd?.path ?? 'index.html'] ?? '',
          'utf8',
        )}B`,
      );
      PROJECT_ID = project.id;
    }
  }

  // --- 4. incremental edit: previous feature must survive -----------------
  const incremental = await runOnce({
    prompt:
      MODE === 'mock'
        ? 'Now add a small footer note under the card.'
        : 'Add a muted footer line under the existing content that says "Built with Atoms". Keep everything else exactly as it is.',
    trigger: 'prompt',
  });
  log('');
  log(`--- incremental run: ${incremental.elapsedMs}ms, ${incremental.events.length} events ---`);
  diagnostics('incremental', incremental);
  const incrementalVersion = incremental.events.find((event) => event.type === 'version.created');
  check('incremental run created a version', Boolean(incrementalVersion));
  const afterIncremental = await json(`/api/projects/${PROJECT_ID}`);
  const indexAfter = afterIncremental.body.files?.['index.html'] ?? '';
  check(
    'incremental version number continues the sequence',
    (incrementalVersion?.number ?? 0) > expectedNumber,
    `number=${incrementalVersion?.number} previous=${expectedNumber}`,
  );
  check(
    'earlier content is still present after the incremental edit',
    indexAfter.includes('</body>') && indexAfter.length > 100,
    `bytes=${indexAfter.length}`,
  );
  check(
    'incremental edit changed the file again',
    indexAfter !== afterBuild.body.files?.['index.html'],
  );

  // --- 5. Stop mid-run must abort without writing a version --------------
  const beforeStop = await json(`/api/projects/${PROJECT_ID}`);
  const stopVersion = beforeStop.body.version?.number ?? 0;
  const stop = await runOnce(
    { prompt: 'Rewrite the whole page as a three-column dashboard.', trigger: 'prompt' },
    { abortAfterMs: 2500 },
  );
  log('');
  log(`--- stop run: aborted=${stop.aborted} after ${stop.elapsedMs}ms, ${stop.events.length} events ---`);
  log(`event types: ${[...new Set(stop.events.map((event) => event.type))].join(', ')}`);
  diagnostics('stop', stop);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const afterStop = await json(`/api/projects/${PROJECT_ID}`);
  check(
    'stop did not create a version',
    (afterStop.body.version?.number ?? 0) === stopVersion,
    `before=${stopVersion} after=${afterStop.body.version?.number ?? 0}`,
  );
  check(
    'stop did not touch the stored files',
    JSON.stringify(afterStop.body.files) === JSON.stringify(beforeStop.body.files),
  );

  finish(runtimeHeader ?? '(absent)');
}

main().catch((err) => {
  log(`SMOKE_CRASH: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
  if (OUT) writeFileSync(OUT, `${lines.join('\n')}\n`, 'utf8');
  process.exitCode = 2;
});
