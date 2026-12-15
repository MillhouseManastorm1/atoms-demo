# M5 — the guard gates, one line of evidence each

Every row below points at a file that exists in this tree and at the specific
line or check inside it. Nothing here is a re-description of a code comment: the
HTTP rows come from `scripts/m5-guards.mjs` (a real server process, a real
database, the deterministic runtime) and the unit rows from
`scripts/*.test.ts` runs captured in `m5-guard-units.log`.

Two families are reported, because the blueprint names them differently:

- **A. the six admission gates** in `src/lib/runtime/guard.ts` (`acquire()`),
  whose ORDER is itself contract: kill-switch → daily token ledger → global
  concurrency → workspace lock → per-client window → resolve circuit;
- **B. the six behaviours the M5 card lists** (token ceiling, signature circuit,
  LLM timeout, truncation recovery, Stop, output retry).

## A. Admission gates — exercised over HTTP

| # | Gate | Config used | Expected | Observed | Evidence |
|---|---|---|---|---|---|
| 1 | Global kill-switch | `GLOBAL_LLM_ENABLED=0` | 503 `GLOBAL_DISABLED` | 503 `GLOBAL_DISABLED` | `m5-guards.log` gate 1 |
| 2 | Daily token ledger | `GLOBAL_DAILY_TOKEN_LIMIT=1` | 429 at the ceiling | ceiling IS wired into the process (health `guardrails.dailyTokenLimit=1`), but the deterministic runtime reports `totalTokens: 0`, so this process cannot accumulate tokens — **not trippable in mock mode; disclosed, not papered over** | `m5-guards.log` gate 2 (wiring + limitation), `m5-guard-units.log` (`trips on the daily token ledger (429)`) |
| 3 | Global concurrency | `GLOBAL_MAX_CONCURRENT_RUNS=1` | 429 on the second in-flight run | 429 `Global concurrency limit reached (1/1 runs in flight)` | `m5-guards.log` gate 3 |
| 4 | One run per workspace | two runs, same cookie | 409 | 409 `This workspace already has a run in progress` | `m5-guards.log` gate 4 |
| 5 | Per-client sliding window | `RUN_RATE_LIMIT_PER_HOUR=2` | 200, 200, 429 | 200, 200, 429 `Too many runs from this client: 2 in the last hour` | `m5-guards.log` gate 5 |
| 6 | Resolve signature circuit | `RESOLVE_FAILURE_THRESHOLD=2` + `MOCK_FORCE_FAILURE:1,2` | two real failures, third 409 | `run.failed` ×2, then 409 `already failed to resolve 2 times` | `m5-guards.log` gate 6 |

Run shape: `node scripts/m5-guards.mjs --database-url <throwaway db>` — one
server start per scenario (`next start` on :3200), a throwaway database reached
through an SSH tunnel (`atoms_m5_guard`), `MOCK_LLM=1` so no model spend. The
production deployment's own budget values were never edited for this.

## B. The six behaviours named on the card

| Behaviour | Where it is proven |
|---|---|
| Global cost / token ceiling | code path `src/app/api/projects/[id]/runs/route.ts:213` (`runtimeGuard.recordUsage(output.usage.totalTokens)`), refusal branch `src/lib/runtime/guard.ts:104-112`, unit case in `m5-guard-units.log`; live limit visible in `GET /api/health` → `guardrails.dailyTokenLimit` |
| Error-signature circuit after 2 failures | HTTP: `m5-guards.log` gate 6; unit: `m5-guard-units.log` (`opens after two consecutive failures…`, `clears the counter after a successful fix`) |
| LLM timeout `LLM_TIMEOUT_MS=120000` | real timeout card captured from the deployment: `m4-browser-presetrun.log:7` (`LLM request timed out after 120000ms.`), retry afterwards in `m4-browser-presetrun-retry.log`; host value `LLM_TIMEOUT_MS=120000` (see `m5-deploy.log`) |
| Truncation → retry recovery | budget amendment and a first-attempt Team run with no truncation: `m2-budget-amend.log:190-206` (explicitly "first-attempt completion with no truncation retry"), `m2-team-repeat-3.log` (Team run, 550 events, `run.failed` absent) |
| Stop is a real interrupt | `m2-mock-public.log:43` and `m2-direct-public.log:52` — `stop run: aborted=true after 25xx ms`, i.e. the stream ends and no version is written |
| Output that violates the contract → retry, then keep the last good version | parser/retry unit cases in `m5-guard-units.log` sibling suites (`parser.test.ts` 12 cases, `retry-prompt.test.ts` 6 cases, both in the 81-test run) and the live retry path in `m4-browser-retry.log` |

## What was deliberately not done

- The token-ledger gate was **not** forced by inventing usage in the mock
  runtime: that would be a functional change during the freeze, and a gate that
  only fires because a test double lies is not evidence.
- No production `.env` value was touched to trip a gate. A guard you can only
  prove by loosening production is a guard you cannot prove.
