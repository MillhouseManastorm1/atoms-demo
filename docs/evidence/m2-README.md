# M2 evidence — generation pipeline, tests, dual-mode runs

All logs in this directory were produced by the commands named in each section, on
the Hong Kong host `119.28.7.15` (hostname `VM-0-6-ubuntu`) reached over the public
HTTP entry (Caddy → app:3000) unless a log says otherwise. Nothing here is a
transcript of an intention: each file is the real stdout of a real run.

## 1. Static gates

| Gate | Command | Log | Result |
| :--- | :--- | :--- | :--- |
| Typecheck | `npx tsc --noEmit` | `m2-typecheck.log` | `exit_code=0`, zero diagnostics |
| Unit tests | `npx vitest run` | `m2-vitest.log` | `exit_code=0`, 5 files / 48 tests passed |

Test coverage maps to the card's four required suites:

* `parser.test.ts` → single chunk, one-character-at-a-time
  streaming (closing tag split across chunks), `path="x"` / `path='x'` / `path=x`,
  Markdown fence stripping (including a fence split across chunks), and the missing
  closing tag case (error raised, no `file.end`, merged snapshot rejected).
* `files-merge.test.ts` → incremental merge keeps unmentioned files; traversal,
  absolute path, bad extension, per-file budget, total budget, file count and the
  "no changes" case are all rejected.
* `context.test.ts` → verbatim under 40KB, degraded to `path (N lines, M bytes) — symbols`
  over 40KB with `index.html` and focus files kept whole, last 6 messages kept,
  older turns collapsed into `Previous versions: v1 (...), v2 (...)`.
* `guard.test.ts` → workspace lock conflicts (409) and is released in `finally`,
  global concurrency (429), daily token ledger (429), per-(IP, workspace) sliding
  window (429) and draining after an hour, resolve signature circuit opens at two
  failures (409) and clears on a successful fix.
* `retry-prompt.test.ts` (extra) → the single automatic retry sends the correction
  that matches the rejection reason (truncated / protocol / validation), keeps the
  quoted excerpt short, and the Alex prompt still carries the output budget and the
  trailing tag contract.

## 2. Pre-cleanup of the M1 residue (card item 0)

`m2-preclean.log` — predicate: a workspace qualifies only when it holds **exactly two
projects and both carry a M1 seed key** (`lumen-roasters`, `crash-lab`). Every
candidate id is printed before deletion; the delete is `where id in (…)` over that
list and relies on the schema's FK cascade for projects/versions/messages. No
`DROP`, no `TRUNCATE`, no unfiltered `DELETE`.

Result: the card expected 42 test workspaces, the database actually held **43**
(one more was minted after the count was taken). All 43 matched the predicate and
none held user content, so all 43 were removed:

```
BEFORE {"workspaces":43,"projects":86,"versions":142,"messages":344}
DELETED 43 workspace rows (cascade removed their projects/versions/messages)
AFTER  {"workspaces":0,"projects":0,"versions":0,"messages":0}
ORPHANS {"orphan_projects":0,"orphan_versions":0,"orphan_messages":0}
```

## 3. `MOCK_LLM=1` — deterministic runtime, real commit path

`m2-mock-public.log` (public URL) and `m2-mock-local.log` (local dev server) —
identical outcome, both `ALL PASS`:

* chat prompt → `outcome: chat_only`, version pointer unchanged, files byte-identical,
  two messages persisted (the question and Mike's answer);
* build prompt → 47 events including a **15 s heartbeat**, 39 `file.delta` chunks,
  `file.end`, `version.created` with `number = N+1`, and after a re-read the new
  version is current, the previous files are all still present, 45 step-card events
  survived, and a real diff was computed;
* second build → `Version 3`, earlier content preserved;
* Stop after 2.5 s → `run.aborted`, no version written, files untouched.

How the "refresh the page and the history / step cards / code are intact" gate is
evidenced: by re-reading `GET /api/projects/:id` after the run and asserting the
persisted records (version list, step-card events, files, diff) — the same payload
the chat pane renders, and `src/components/chat/ChatPane.tsx` plus
`src/lib/client/events.ts` are M1 code that M2 did not modify
(`git log -1 -- <file>` → `e72027a`). A browser-level repetition was attempted and
is **not** claimed: the local automation browser refused to navigate to the
plain-HTTP IP (`net::ERR_BLOCKED_BY_CLIENT`, and `https://119.28.7.15` →
`ERR_CONNECTION_CLOSED`), so no screenshot is offered here rather than a fabricated one.

## 4. `MOCK_LLM=0` — `opencode-go-2` / `deepseek-v4.1-flash`

`m2-direct-public.log` (full sweep, **ALL PASS**) and `m2-team-repeat-1..3.log`
(three consecutive team-only repetitions, all PASS).

Verified in the final sweep:

* chat → `chat_only` with real usage, no version, no file change;
* Engineer build → 241 events over 29 s, `plan` + `file.start` + 228 deltas +
  `file.end` + `version.created` **N+1**, stored snapshot gained a new `today.js`
  and updated `styles.css`, diff lists `index.html, styles.css, today.js`,
  239 step-card events survived the refresh;
* Team run → Mike's brief as a `plan` event, `agent.switch (Alex)`, Alex's file,
  `version.created` **N+1**, stored `index.html` byte-identical to the streamed
  `file.end` count (9370 B);
* incremental edit → `Version 3`, earlier content still present (`bytes=1549`);
* Stop after 2.5 s → `run.aborted` before any file block completed, no version.

### 4.1 Team mode: root cause found, fixed in the retry path

First-round Team runs were intermittent: one passed (attempt 2 of 2), one failed
both attempts. The retry event now carries the transport facts, which named the
cause immediately:

```
team retry: attempt=1 reason=unclosed <atoms_file> for index.html
            (output 7631 chars, finish_reason=length, 75227ms)
```

`deepseek-v4.1-flash` is a reasoning model and the gateway bills **reasoning
tokens against the same `max_tokens` budget** as the visible answer. Measured
directly on the channel: a 14.6 KB page cost `completion_tokens=7936` of which
`reasoning_tokens=3069` (~39 %), i.e. an 8192-token ceiling leaves only ~5 k
tokens ≈ 15 KB of file. The Team path (long brief + whole VFS) makes the model
reason longer, so the file block is cut off mid-way (`finish_reason=length`) and,
before this fix, the retry repeated the same over-long answer.

Two changes, both inside the card's "exactly one automatic retry" contract:

1. **The retry now matches the diagnosis.** `retry` events carry
   `reason + finish_reason + bytes + elapsed`, and the correction text differs per
   cause: *truncated* → "rewrite the same change smaller, stay under ~9,000
   characters"; *protocol* → "your reply must start with `<atoms_plan>` and carry
   `<atoms_file>` blocks"; *validation* → "respect the limits". Previously every
   failure got the same generic sentence.
2. **The rejected body is no longer echoed back.** The old retry sent the whole
   rejected answer (~15 KB) as an assistant turn plus a 1.2 KB excerpt, spending
   the retry's own budget on input. Now only the reason plus a short excerpt
   (≤1.2 KB, ≤0.5 KB when truncated) goes back — which is also what §4.2 asks for
   ("校验错误 + 原始输出摘要"). Alex's prompt additionally carries an explicit
   ~12,000-character output budget.

Result: 3/3 team-only repetitions passed, and the full sweep passed **including**
one run whose first attempt was truncated at 75 s and whose retry produced the
file 60 s later — the recovery path is exercised, not just the happy path.

### 4.2 Budget headroom (for the reviewer, not changed unilaterally)

The card pins `LLM_MAX_TOKENS=8192` and `LLM_TIMEOUT_MS=90000`. Measured on this
channel: visible output ≈ 3 chars/token, reasoning ≈ 39 % of the completion
budget, and one Team attempt takes 57–86 s (the successful ones). So a Team run
sits at 63–96 % of the timeout ceiling and the token ceiling is what forces the
truncate→retry path at all. Both numbers are still the card's, and every gate
passes with them; if Team runs are to stop relying on the retry, the cheap change
is `LLM_MAX_TOKENS=16384` + `LLM_TIMEOUT_MS=120000`, which needs a §10 amendment
rather than a silent edit here.

## 5. Channel provisioning (no secret ever left a 0600 file)

`scripts/hermes-provider.mjs` reads the provider block from the Hermes config,
resolves an `${...}` api_key reference against the Hermes env file, and writes a
0600 addon file; `scripts/env-set.sh --from-file` applies it on the host and the
addon is overwritten with random bytes and unlinked immediately afterwards. The
credential never appears in argv, an ssh command line, a log line, this repository
or the Kanban card.

Worktree hygiene, checked before the commit (`m2-secret-scan.log`): the only
`.env*` file git knows about is `.env.example` (placeholders); `.env` is ignored by
`.gitignore:12`. A leftover local dev `.env` from the first round was removed — it
held an **empty** `LLM_API_KEY` but a dev DB password, and the card forbids any
`.env*` inside `demo/`. The deployed host keeps its own 0600 `.env`; nothing in it
was printed, copied or committed.

Two upstream requirements were discovered from the gateway's own error and docs:
it rejects requests without `x-opencode-session` (HTTP 400 `MissingSessionID`) and
asks clients to identify themselves with their own user agent. The client now sends
`User-Agent: atoms-demo/0.1.0` and `x-opencode-session: <projectId>` (one project is
one conversation), both overridable via `LLM_USER_AGENT` / `LLM_SESSION_HEADER`.

## 6. Reproduce

```bash
# static gates
npx tsc --noEmit
npx vitest run

# end-to-end, mock runtime
node scripts/m2-smoke.mjs --base <url> --mode mock --out docs/evidence/m2-mock-public.log

# end-to-end, real model (channel must be provisioned first)
node scripts/m2-smoke.mjs --base <url> --mode direct --out docs/evidence/m2-direct-public.log

# Team path on its own, repeated (Mike brief -> Alex coding -> validate -> commit)
for n in 1 2 3; do
  node scripts/m2-smoke.mjs --base <url> --mode direct --only team --out docs/evidence/m2-team-repeat-$n.log
done

# one run with every event printed (diagnostics)
node scripts/m2-debug-run.mjs --base <url> --mode team --prompt "..."
```

The sweep prints the rejection diagnosis for every run (`retry` reason with
`finish_reason`, byte count and elapsed time, plus any `run.failed` message), so a
failing gate names its cause instead of only reporting "no version created".

## 7. Archived first-round evidence

`m2-direct-team-run.log` is the first-round team run that passed on attempt 2; it
is kept because it is the run that exposed the truncation (`unclosed
<atoms_file>`), which §4.1 then fixed. `m2-mock-local.log` is the same mock sweep
against a local dev server. Neither is a substitute for the final logs above.
