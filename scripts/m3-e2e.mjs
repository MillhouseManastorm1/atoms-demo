// M3 acceptance sweep — Issue Report resolve loop, signature circuit, Restore, Remix.
//
// Runs against a live deployment (`--base http://127.0.0.1:3100` or the public
// host) with the app in `MOCK_LLM=1`. Every assertion is made from HTTP evidence:
// the NDJSON stream the control plane produced and the project state it stored.
// Nothing is inferred from the UI, and nothing is written that the server did not
// write itself.
//
//   node scripts/m3-e2e.mjs --base http://127.0.0.1:3100 --out docs/evidence/m3-e2e.log
//
// The two failure gates use the mock runtime's documented test-double switch
// (`MOCK_FORCE_FAILURE:<attempts>`): the injected error message makes the listed
// resolve attempts fail for real (run.failed through the same code path a broken
// model answer would take), which is what drives the server-side signature circuit.

const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const BASE = (argOf('base', 'http://127.0.0.1:3100') || '').replace(/\/$/, '');
const OUT = argOf('out', '');
const ERROR_MESSAGE = argOf(
  'error-message',
  "Cannot read properties of null (reading 'addEventListener')",
);
const ERROR_SOURCE = argOf('error-source', 'about:srcdoc');
const ERROR_LINE = Number(argOf('error-line', '17'));

const lines = [];
let failures = 0;
let passes = 0;

function log(line = '') {
  lines.push(line);
  console.log(line);
}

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

let cookie = null;

async function http(path, init = {}) {
  const headers = { Accept: 'application/json', ...(init.headers ?? {}) };
  if (cookie) headers.cookie = cookie;
  if (init.body) headers['content-type'] = 'application/json';
  const response = await fetch(`${BASE}${path}`, { ...init, headers, redirect: 'manual' });
  const setCookie = response.headers.getSetCookie?.() ?? [];
  if (setCookie.length > 0) {
    cookie = setCookie[0].split(';')[0];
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

/** POSTs a run and returns its status plus every NDJSON event. */
async function run(projectId, body) {
  const headers = { 'content-type': 'application/json', Accept: 'application/x-ndjson' };
  if (cookie) headers.cookie = cookie;
  const response = await fetch(`${BASE}/api/projects/${projectId}/runs`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const text = await response.text();
  const events = [];
  if (response.ok) {
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        events.push(JSON.parse(trimmed));
      } catch {
        events.push({ type: 'client.parse_error', raw: trimmed.slice(0, 120) });
      }
    }
  }
  let errorBody = null;
  if (!response.ok) {
    try {
      errorBody = JSON.parse(text);
    } catch {
      errorBody = { error: { code: 'UNPARSEABLE', message: text.slice(0, 300) } };
    }
  }
  return { status: response.status, events, error: errorBody };
}

const resolvePayload = (message) => ({
  trigger: 'resolve',
  prompt: 'Fix the runtime error captured from the preview.',
  runtimeError: {
    message,
    source: ERROR_SOURCE,
    line: ERROR_LINE,
    column: 3,
    stack: `TypeError: ${message}\n    at initCart (${ERROR_SOURCE}:${ERROR_LINE}:3)`,
  },
});

const versionCreated = (events) => events.find((event) => event.type === 'version.created');
const runFailed = (events) => events.find((event) => event.type === 'run.failed');

async function main() {
  log(`=== M3 sweep — ${new Date().toISOString()} ===`);
  log(`base=${BASE} mock_llm=1 expected`);

  const health = await http('/api/health');
  check(health.status === 200 && health.body?.mode === 'mock', 'health reports mode=mock', `status=${health.status} mode=${health.body?.mode}`);

  const boot = await http('/api/bootstrap', { method: 'POST' });
  check(boot.status === 200, 'bootstrap 200', `status=${boot.status}`);
  const workspaceId = boot.body?.workspaceId ?? '';
  log(`workspace=${workspaceId}`);
  check(typeof workspaceId === 'string' && workspaceId.startsWith('w_'), 'workspace id minted');

  const list = await http('/api/projects');
  const projects = list.body?.projects ?? [];
  const crash = projects.find((project) => project.seedKey === 'crash-lab');
  check(Boolean(crash), 'crash-lab fixture project present', `projects=${projects.length}`);
  if (!crash) throw new Error('the crash-lab fixture is missing from this workspace');

  const projectId = crash.id;
  const before = (await http(`/api/projects/${projectId}`)).body;
  check(before.files['app.js']?.includes("querySelector('#cart-toggle')") === true, 'fixture still contains the unguarded lookup');
  const versionCountBefore = before.versions.length;
  log(`project=${projectId} version=${before.project.currentVersionNumber} files=${Object.keys(before.files).length}`);

  /* ------------------------------------------------------------------ gate 1 */
  log('');
  log('--- gate 1: Issue Report resolve fixes the fixture in one click ---');
  const resolveRun = await run(projectId, resolvePayload(ERROR_MESSAGE));
  check(resolveRun.status === 200, 'resolve run accepted', `status=${resolveRun.status}`);
  const created1 = versionCreated(resolveRun.events);
  check(Boolean(created1), 'resolve emitted version.created');
  check(runFailed(resolveRun.events) === undefined, 'resolve did not emit run.failed');
  const after1 = (await http(`/api/projects/${projectId}`)).body;
  check(after1.versions.length === versionCountBefore + 1, 'version count grew by one', `${versionCountBefore} -> ${after1.versions.length}`);
  check(after1.versions.at(-1)?.number === created1?.number, 'streamed version number matches the stored one', `stream=${created1?.number} stored=${after1.versions.at(-1)?.number}`);
  check(after1.project.currentVersionId === created1?.versionId, 'current_version_id points at the new version');
  check(
    after1.files['app.js']?.includes('if (!toggle) return;') === true,
    'stored app.js now carries the null guard',
  );
  check(after1.diff?.files?.some((file) => file.path === 'app.js') === true, 'a real diff was computed for the fix');

  /* ------------------------------------------------------------------ gate 2 */
  log('');
  log('--- gate 2: two failed resolves open the signature circuit (409) ---');
  const breakerMessage = 'MOCK_FORCE_FAILURE:1,2 breaker-gate injected';
  const breaker1 = await run(projectId, resolvePayload(breakerMessage));
  check(breaker1.status === 200 && Boolean(runFailed(breaker1.events)), 'attempt 1 failed for real', `status=${breaker1.status} code=${runFailed(breaker1.events)?.code}`);
  const breaker2 = await run(projectId, resolvePayload(breakerMessage));
  check(breaker2.status === 200 && Boolean(runFailed(breaker2.events)), 'attempt 2 failed for real', `status=${breaker2.status} code=${runFailed(breaker2.events)?.code}`);
  const versionsAfterFailures = ((await http(`/api/projects/${projectId}`)).body?.versions ?? []).length;
  check(versionsAfterFailures === after1.versions.length, 'failed resolves wrote no version');

  const breaker3 = await run(projectId, resolvePayload(breakerMessage));
  check(breaker3.status === 409, 'attempt 3 is rejected with 409', `status=${breaker3.status} code=${breaker3.error?.error?.code}`);
  check(breaker3.error?.error?.code === 'CONFLICT', 'the 409 body carries code=CONFLICT');
  check(
    /failed to resolve|describe the intended fix manually/i.test(breaker3.error?.error?.message ?? ''),
    'the 409 message tells the user to describe the fix manually',
    (breaker3.error?.error?.message ?? '').slice(0, 120),
  );

  /* ------------------------------------------------------------------ gate 3 */
  log('');
  log('--- gate 3: a success clears the counter (plan 1,3 proves the reset) ---');
  const clearMessage = 'MOCK_FORCE_FAILURE:1,3 clear-gate injected';
  const clear1 = await run(projectId, resolvePayload(clearMessage));
  check(clear1.status === 200 && Boolean(runFailed(clear1.events)), 'attempt 1 failed (counter = 1)', `code=${runFailed(clear1.events)?.code}`);
  const clear2 = await run(projectId, resolvePayload(clearMessage));
  check(clear2.status === 200 && Boolean(versionCreated(clear2.events)), 'attempt 2 succeeded and cleared the counter', `status=${clear2.status}`);
  const clear3 = await run(projectId, resolvePayload(clearMessage));
  check(clear3.status === 200 && Boolean(runFailed(clear3.events)), 'attempt 3 failed (counter = 1, not 3)', `code=${runFailed(clear3.events)?.code}`);
  const clear4 = await run(projectId, resolvePayload(clearMessage));
  check(
    clear4.status === 200,
    'attempt 4 is allowed — the success reset the counter (it would be 409 otherwise)',
    `status=${clear4.status}`,
  );
  check(Boolean(versionCreated(clear4.events)), 'attempt 4 committed a version');

  /* ------------------------------------------------------------------ gate 4 */
  log('');
  log('--- gate 4: append-only Restore ---');
  const beforeRestore = (await http(`/api/projects/${projectId}`)).body;
  const targetVersion = beforeRestore.versions[0];
  const numbersBefore = beforeRestore.versions.map((version) => version.number);
  const restore = await http(`/api/projects/${projectId}/versions/${targetVersion.id}/restore`, {
    method: 'POST',
  });
  check(restore.status === 200, 'restore accepted', `status=${restore.status}`);
  check(restore.body?.version?.number === Math.max(...numbersBefore) + 1, 'restore appended N+1', `n=${restore.body?.version?.number} max_before=${Math.max(...numbersBefore)}`);
  check(restore.body?.version?.source === 'restore', 'restore version source is "restore"');
  check(restore.body?.restoredFrom?.id === targetVersion.id, 'restore reports the snapshot it copied');
  const afterRestore = (await http(`/api/projects/${projectId}`)).body;
  check(
    JSON.stringify(afterRestore.versions.map((v) => v.number)) ===
      JSON.stringify([...numbersBefore, restore.body?.version?.number].sort((a, b) => a - b)),
    'every earlier version is still stored',
    afterRestore.versions.map((v) => v.number).join(','),
  );
  check(afterRestore.project.currentVersionId === restore.body?.version?.id, 'current_version_id moved to the restore version');

  const restoreAgain = await http(`/api/projects/${projectId}/versions/${targetVersion.id}/restore`, {
    method: 'POST',
  });
  check(
    restoreAgain.body?.version?.number === restore.body?.version?.number + 1,
    'a second restore keeps numbering monotonic (no reuse)',
    `${restore.body?.version?.number} -> ${restoreAgain.body?.version?.number}`,
  );

  /* ------------------------------------------------------------------ gate 5 */
  log('');
  log('--- gate 5: Remix forks an isolated project ---');
  const beforeRemix = (await http(`/api/projects/${projectId}`)).body;
  const remix = await http(`/api/projects/${projectId}/remix`, {
    method: 'POST',
    body: JSON.stringify({ versionId: beforeRemix.project.currentVersionId }),
  });
  check(remix.status === 201, 'remix created a project', `status=${remix.status}`);
  const forked = remix.body;
  check(forked?.project?.id && forked.project.id !== projectId, 'the remix has its own project id', `${projectId} -> ${forked?.project?.id}`);
  check(forked?.versions?.length === 1 && forked.versions[0].number === 1, 'the remix starts at Version 1');
  check(forked?.versions?.[0]?.source === 'remix', 'the remix version source is "remix"');
  check(forked?.messages?.length === 0, 'the remix has an empty conversation', `messages=${forked?.messages?.length}`);
  check(JSON.stringify(forked?.files) === JSON.stringify(beforeRemix.files), 'the remix snapshot equals the source snapshot');

  // Modify + regenerate the fork, then prove the source is byte-identical.
  const forkSave = await http(`/api/projects/${forked.project.id}/files`, {
    method: 'POST',
    body: JSON.stringify({
      files: { ...forked.files, 'styles.css': 'body { color: rebeccapurple; }' },
      label: 'remix edit',
    }),
  });
  check(forkSave.status === 200, 'the fork accepts a manual edit', `status=${forkSave.status}`);
  const forkRun = await run(forked.project.id, { prompt: 'add a colour theme section', trigger: 'prompt' });
  check(Boolean(versionCreated(forkRun.events)), 'the fork accepts a real generation run');

  const afterRemixSource = (await http(`/api/projects/${projectId}`)).body;
  const fingerprint = (detail) =>
    JSON.stringify({
      files: detail.files,
      current: detail.project.currentVersionId,
      versions: detail.versions.map((version) => ({
        id: version.id,
        number: version.number,
        source: version.source,
        label: version.label,
      })),
    });
  check(fingerprint(afterRemixSource) === fingerprint(beforeRemix), 'the source project is byte-identical after editing the fork');

  /* ---------------------------------------------------------------- cleanup */
  log('');
  log('--- cleanup ---');
  const removed = await http(`/api/projects/${forked.project.id}`, { method: 'DELETE' });
  check(removed.status === 200, 'the throwaway remix project was deleted', `status=${removed.status}`);
  const finalList = await http('/api/projects');
  check(
    (finalList.body?.projects ?? []).every((project) => project.id !== forked.project.id),
    'the remix project is gone from the project list',
  );

  log('');
  log(`workspace_created_by_this_run=${workspaceId}`);
  log(`=== RESULT: ${failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`} (${passes} checks) ===`);

  if (OUT) {
    const { writeFileSync, mkdirSync } = await import('node:fs');
    const { dirname } = await import('node:path');
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, `${lines.join('\n')}\n`, 'utf8');
    console.log(`\nwrote ${OUT}`);
  }

  if (failures > 0) process.exitCode = 1;
}

main().catch((error) => {
  log('');
  log(`FATAL ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  log(`=== RESULT: FAILED (${passes} checks passed, ${failures} failed) ===`);
  if (OUT) {
    import('node:fs').then(({ writeFileSync, mkdirSync }) => {
      import('node:path').then(({ dirname }) => {
        mkdirSync(dirname(OUT), { recursive: true });
        writeFileSync(OUT, `${lines.join('\n')}\n`, 'utf8');
      });
    });
  }
  process.exitCode = 1;
});
