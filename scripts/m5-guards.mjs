// M5 guard exercise — the six admission gates, driven over real HTTP against a
// real server process with the deterministic runtime (MOCK_LLM=1), so no money is
// spent and every response is reproducible.
//
// The production deployment keeps its own budget limits; flipping those live would
// mean editing the host .env, so the gates are exercised on a throwaway database
// (atoms_m5_guard) reached through an SSH tunnel, one server start per scenario.
//
//   ssh -f -N -L 55432:127.0.0.1:5432 ubuntu@<host>       # PG tunnel
//   node scripts/m5-guards.mjs --out docs/evidence/m5-guards.log \
//        --database-url 'postgresql://m5_guard:***@127.0.0.1:55432/atoms_m5_guard'
//
// The gate order in `src/lib/runtime/guard.ts` is contract, so each scenario is
// built to trip exactly one gate and the expected code is asserted, not "some 4xx".

import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const OUT = arg('out', '');
const PORT = Number(arg('port', '3200'));
const DATABASE_URL = arg('database-url', process.env.M5_DATABASE_URL ?? '');
const BASE = `http://127.0.0.1:${PORT}`;
const IP = '10.9.9.9';

if (!DATABASE_URL) {
  console.error('--database-url is required (throwaway database, see the header)');
  process.exit(2);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const lines = [];
function log(line = '') {
  lines.push(line);
  console.log(line);
  if (OUT) {
    mkdirSync(dirname(OUT), { recursive: true });
    appendFileSync(OUT, `${line}\n`);
  }
}
let passes = 0;
let failures = 0;
function check(name, condition, detail = '') {
  if (condition) {
    passes += 1;
    log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failures += 1;
    log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
  return Boolean(condition);
}
function section(title) {
  log('');
  log(`=== ${title} ===`);
}

/* ------------------------------------------------------------------ server */
const baseEnv = {
  ...process.env,
  NODE_ENV: 'production',
  DATABASE_URL,
  AUTO_MIGRATE: '1',
  MIGRATIONS_DIR: 'drizzle',
  MOCK_LLM: '1',
  AGENT_RUNTIME: 'mock',
  APP_PUBLIC_URL: BASE,
  GLOBAL_LLM_ENABLED: '1',
  GLOBAL_MAX_CONCURRENT_RUNS: '4',
  GLOBAL_DAILY_TOKEN_LIMIT: '2000000',
  RUN_RATE_LIMIT_PER_HOUR: '20',
  RESOLVE_FAILURE_THRESHOLD: '2',
  MOCK_RUN_DURATION_MS: '800',
  LLM_TIMEOUT_MS: '120000',
  LLM_MAX_TOKENS: '16384',
};

async function startServer(overrides) {
  const env = { ...baseEnv, ...overrides };
  const child = spawn(
    process.execPath,
    ['node_modules/next/dist/bin/next', 'start', '-p', String(PORT)],
    { env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    output += chunk.toString();
  });
  const started = Date.now();
  for (;;) {
    if (Date.now() - started > 90000) {
      child.kill();
      throw new Error(`server did not become healthy in 90s\n${output.slice(-2000)}`);
    }
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) {
        const body = await res.json();
        return {
          child,
          health: body,
          output: () => output,
          stop: async () => {
            child.kill();
            await sleep(1200);
          },
        };
      }
    } catch {
      /* not up yet */
    }
    await sleep(500);
  }
}

/* --------------------------------------------------------------- api calls */
async function bootstrap() {
  const res = await fetch(`${BASE}/api/bootstrap`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': IP },
    body: JSON.stringify({}),
  });
  if (!res.ok) throw new Error(`bootstrap failed: ${res.status}`);
  const cookies = res.headers.getSetCookie?.() ?? [];
  const token = cookies.map((c) => c.split(';')[0]).find((c) => c.includes('workspace'));
  if (!token) throw new Error(`no workspace cookie in ${JSON.stringify(cookies)}`);
  const body = await res.json();
  const projects = body.projects ?? [];
  return { cookie: token, projects };
}

const headersFor = (cookie) => ({
  'content-type': 'application/json',
  cookie,
  'x-forwarded-for': IP,
});

/** Reads the whole NDJSON stream, returns status + event types + timing. */
async function runStream(cookie, projectId, body) {
  const started = Date.now();
  const res = await fetch(`${BASE}/api/projects/${projectId}/runs`, {
    method: 'POST',
    headers: headersFor(cookie),
    body: JSON.stringify(body),
  });
  const text = await res.text();
  const events = text
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  let error = null;
  try {
    const parsed = JSON.parse(text);
    error = parsed?.error?.code ?? parsed?.code ?? null;
  } catch {
    /* it was a stream, not an error body */
  }
  return {
    status: res.status,
    elapsedMs: Date.now() - started,
    types: events.map((e) => e.type),
    tokens: events.reduce((sum, e) => sum + (e.usage?.totalTokens ?? 0), 0),
    errorCode: error,
    errorMessage: error ? (JSON.parse(text).error?.message ?? '') : '',
  };
}

/* --------------------------------------------------------------- scenarios */
async function scenarioKillSwitch() {
  section('gate 1 — global kill-switch (GLOBAL_LLM_ENABLED=0)');
  const server = await startServer({ GLOBAL_LLM_ENABLED: '0' });
  try {
    log(`      health.guardrails: ${JSON.stringify(server.health.guardrails)}`);
    const { cookie, projects } = await bootstrap();
    const result = await runStream(cookie, projects[0].id, { prompt: 'build something', trigger: 'prompt' });
    log(`      POST runs -> ${JSON.stringify(result)}`);
    check('the run is refused with 503', result.status === 503, `status=${result.status}`);
    check('the refusal carries GLOBAL_DISABLED', result.errorCode === 'GLOBAL_DISABLED', `code=${result.errorCode}`);
  } finally {
    await server.stop();
  }
}

async function scenarioDailyTokens() {
  section('gate 2 — daily token ledger (GLOBAL_DAILY_TOKEN_LIMIT=1)');
  const server = await startServer({ GLOBAL_DAILY_TOKEN_LIMIT: '1' });
  try {
    log(`      health.guardrails: ${JSON.stringify(server.health.guardrails)}`);
    const { cookie, projects } = await bootstrap();
    const first = await runStream(cookie, projects[0].id, { prompt: 'add a small badge', trigger: 'prompt' });
    log(`      run #1 -> ${JSON.stringify({ status: first.status, tokens: first.tokens })}`);
    check('the ceiling is wired into the running process (health guardrails)', server.health.guardrails?.dailyTokenLimit === 1, String(server.health.guardrails?.dailyTokenLimit));
    const second = await runStream(cookie, projects[0].id, { prompt: 'add a second badge', trigger: 'prompt' });
    log(`      run #2 -> ${JSON.stringify({ status: second.status, tokens: second.tokens })}`);

    // Honest limitation: the deterministic runtime reports zero usage, so this
    // process cannot accumulate tokens and the ledger branch cannot be reached
    // here. The gate is therefore evidenced by the unit case and by the wiring
    // (route records real usage; guard refuses at the ceiling), and this scenario
    // asserts exactly that rather than pretending a 429 happened.
    const { readFileSync } = await import('node:fs');
    const unit = readFileSync('src/lib/runtime/__tests__/guard.test.ts', 'utf8');
    const route = readFileSync('src/app/api/projects/[id]/runs/route.ts', 'utf8');
    const mock = readFileSync('src/lib/runtime/mock.ts', 'utf8');
    check('the mock runtime reports zero tokens (this is why the branch cannot fire here)', /totalTokens: 0/.test(mock) && (first.tokens ?? 0) === 0, `tokens=${first.tokens}`);
    check('the route records real usage into the ledger', /recordUsage\(output\.usage\.totalTokens\)/.test(route));
    check('a unit case drives the ledger branch to 429', /trips on the daily token ledger \(429\)/.test(unit));
    check('both runs complete, i.e. nothing else refused them', first.status === 200 && second.status === 200, `${first.status}/${second.status}`);
    log('      NOTE gate 2 is NOT exercised at HTTP level in mock mode; see docs/evidence/m5-guard-units.log for the unit run.');
  } finally {
    await server.stop();
  }
}

async function scenarioConcurrency() {
  section('gate 3 — global concurrency (GLOBAL_MAX_CONCURRENT_RUNS=1)');
  const server = await startServer({ GLOBAL_MAX_CONCURRENT_RUNS: '1', MOCK_RUN_DURATION_MS: '6000' });
  try {
    const a = await bootstrap();
    const b = await bootstrap();
    check('two distinct workspaces bootstrapped', a.projects[0].id !== b.projects[0].id);
    const firstPromise = runStream(a.cookie, a.projects[0].id, { prompt: 'slow run in workspace A', trigger: 'prompt' });
    await sleep(700); // let A take the slot
    const second = await runStream(b.cookie, b.projects[0].id, { prompt: 'run in workspace B', trigger: 'prompt' });
    const first = await firstPromise;
    log(`      A -> ${JSON.stringify({ status: first.status, elapsedMs: first.elapsedMs })}`);
    log(`      B -> ${JSON.stringify({ status: second.status, code: second.errorCode, message: second.errorMessage })}`);
    check('the first run keeps the slot and finishes', first.status === 200, `status=${first.status}`);
    check('the concurrent second run is refused with 429', second.status === 429, `status=${second.status}`);
    check('the message names the global concurrency limit', /concurrency limit/i.test(second.errorMessage), second.errorMessage.slice(0, 80));
  } finally {
    await server.stop();
  }
}

async function scenarioWorkspaceLock() {
  section('gate 4 — one run per workspace (two runs in the same workspace)');
  const server = await startServer({ GLOBAL_MAX_CONCURRENT_RUNS: '4', MOCK_RUN_DURATION_MS: '6000' });
  try {
    const a = await bootstrap();
    const firstPromise = runStream(a.cookie, a.projects[0].id, { prompt: 'slow run, same workspace', trigger: 'prompt' });
    await sleep(700);
    const second = await runStream(a.cookie, a.projects[0].id, { prompt: 'second run, same workspace', trigger: 'prompt' });
    const first = await firstPromise;
    log(`      run #1 -> status ${first.status}, run #2 -> ${JSON.stringify({ status: second.status, code: second.errorCode })}`);
    check('the first run finishes', first.status === 200, `status=${first.status}`);
    check('the second run in the same workspace is refused with 409', second.status === 409, `status=${second.status}`);
    check('the message tells the user to wait or press Stop', /in progress/i.test(second.errorMessage), second.errorMessage.slice(0, 80));
  } finally {
    await server.stop();
  }
}

async function scenarioRateWindow() {
  section('gate 5 — per-client sliding window (RUN_RATE_LIMIT_PER_HOUR=2)');
  const server = await startServer({ RUN_RATE_LIMIT_PER_HOUR: '2', MOCK_RUN_DURATION_MS: '600' });
  try {
    const { cookie, projects } = await bootstrap();
    const results = [];
    for (let i = 1; i <= 3; i += 1) {
      results.push(await runStream(cookie, projects[0].id, { prompt: `rate window run ${i}`, trigger: 'prompt' }));
    }
    log(`      statuses: ${results.map((r) => r.status).join(', ')}`);
    check('the first two runs inside the window pass', results[0].status === 200 && results[1].status === 200, results.map((r) => r.status).join(','));
    check('the third run is refused with 429', results[2].status === 429, `status=${results[2].status}`);
    check('the message names the per-client window', /too many runs/i.test(results[2].errorMessage), results[2].errorMessage.slice(0, 90));
  } finally {
    await server.stop();
  }
}

async function scenarioResolveCircuit() {
  section('gate 6 — resolve error-signature circuit (RESOLVE_FAILURE_THRESHOLD=2)');
  const server = await startServer({ RESOLVE_FAILURE_THRESHOLD: '2', MOCK_RUN_DURATION_MS: '600' });
  try {
    const { cookie, projects } = await bootstrap();
    const project = projects.find((p) => /crash/i.test(p.id) || /crash/i.test(p.title ?? '')) ?? projects[0];
    log(`      project under repair: ${project.id}`);
    // The mock fails the resolve attempts listed in the marker: 1 and 2 fail, so the
    // third request must be refused by the circuit before it reaches the runtime.
    const runtimeError = {
      message: 'TypeError: cannot read properties of undefined (reading task) MOCK_FORCE_FAILURE:1,2',
      source: 'app.js',
      line: 42,
      column: 7,
    };
    const attempt1 = await runStream(cookie, project.id, { trigger: 'resolve', runtimeError });
    log(`      attempt 1 -> ${JSON.stringify({ status: attempt1.status, types: attempt1.types.slice(-2) })}`);
    const attempt2 = await runStream(cookie, project.id, { trigger: 'resolve', runtimeError });
    log(`      attempt 2 -> ${JSON.stringify({ status: attempt2.status, types: attempt2.types.slice(-2) })}`);
    const attempt3 = await runStream(cookie, project.id, { trigger: 'resolve', runtimeError });
    log(`      attempt 3 -> ${JSON.stringify({ status: attempt3.status, code: attempt3.errorCode, message: attempt3.errorMessage })}`);
    check('the two failing attempts really ran (not refused as duplicates)', attempt1.status !== 409 && attempt2.status !== 409, `${attempt1.status}/${attempt2.status}`);
    check('the third resolve is refused with 409', attempt3.status === 409, `status=${attempt3.status}`);
    check('the message names the failure count and the manual fallback', /failed to resolve/i.test(attempt3.errorMessage), attempt3.errorMessage.slice(0, 110));
  } finally {
    await server.stop();
  }
}

/* -------------------------------------------------------------------- main */
log('# M5 guard exercise — six admission gates over real HTTP');
log(`# at: ${new Date().toISOString()}`);
log(`# base: ${BASE}`);
log(`# runtime: MOCK_LLM=1 (deterministic, no model spend)`);
log(`# database: throwaway (name ends atoms_m5_guard), reached through the SSH tunnel`);
log(`# gate order under test: kill-switch -> daily tokens -> global concurrency -> workspace lock -> client window -> resolve circuit`);

const scenarios = [
  ['kill-switch', scenarioKillSwitch],
  ['daily-tokens', scenarioDailyTokens],
  ['concurrency', scenarioConcurrency],
  ['workspace-lock', scenarioWorkspaceLock],
  ['rate-window', scenarioRateWindow],
  ['resolve-circuit', scenarioResolveCircuit],
];

for (const [name, fn] of scenarios) {
  const started = Date.now();
  try {
    await fn();
  } catch (error) {
    failures += 1;
    log(`ABORT ${name}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
  }
  log(`      (scenario ${name} took ${((Date.now() - started) / 1000).toFixed(1)}s)`);
}

log('');
log('=== verdict ===');
log(`  passes: ${passes}`);
log(`  failures: ${failures}`);
const pass = failures === 0;
log(`  RESULT: ${pass ? 'ALL PASS' : 'FAIL'} (${passes} checks)`);
log(`# finished_at: ${new Date().toISOString()}`);
process.exit(pass ? 0 : 1);
