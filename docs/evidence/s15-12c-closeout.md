# S15-12c — closeout two: final full-history audit, master push status, public recheck

Card: `t_a214eb4a` (【S15-12c·Atoms Demo】收尾二：全历史审计（仓库外落盘）+ 推送 master + 公网复测)
Predecessor: `t_3992af01` (S15-12b, approved — commits `132f205` + `0a3abea`)
Baseline at start of this run: `master` = `0a3abea`, working tree clean, +18 over `origin/master` = `26bb507`.
(That +18, not the +2 quoted in the original card body, is the figure the S15-12b reviewer corrected.)

Delivered here: **§1 final audit (done)**, **§4 public recheck (done)**, **§2 red lines (verified)**.
Not delivered: **§3 the master push** — blocked twice over (approval policy + reachability). See §3 for the
exact commands a human must run; nothing was routed around the block.

---

## 1. Final full-history audit — ALL PASS

### 1.1 Run

```
$ node scripts/m5-audit.mjs --out F:/hand/技术文档/temp/_m5audit-out/s15-12c-audit-full.log
```

| field | value |
|---|---|
| started | `2026-12-16T12:46:37.489Z` (finished `12:47:17.721Z`, ~40 s) |
| host | `win32 x64 / node v22.23.1` |
| repo | `F:\hand\技术文档\temp\demo` |
| audited head | `0a3abea503cbb94f1cca1d214b3aac5a80e9779e` — S15-12b: ZIP download verdict … |
| commits (all refs) | 46 |
| tracked files | 352 |
| worktree state during audit | `(clean worktree)` |
| pattern source | `F:\hand\技术文档\temp\_m5audit\patterns.txt` (outside the repo, echoed masked) |

### 1.2 Artifacts — the product of this audit lives OUTSIDE the repository

The red-line history here is a 327 KB inflated `docs/evidence/m5-secret-audit.log` that was committed during
M5. That mistake is not repeated: the audit was told to write outside the tree.

| artifact | absolute path | size | lines |
|---|---|---|---|
| **untrimmed audit (the product)** | `F:\hand\技术文档\temp\_m5audit-out\s15-12c-audit-full.log` | 9,525,138 B | 29,135 |
| committed slim copy | `docs/evidence/s15-12c-audit.log` | 12,553 B | 215 |
| public probe log (§4) | `F:\hand\技术文档\temp\_m5audit-out\s15-12c-public-probe.log` | 1,639 B | 30 |

`git check-ignore` / `git ls-files` confirm the untrimmed product is not in the repository — it resolves
outside the worktree:

```
$ git check-ignore -v F:/hand/技术文档/temp/_m5audit-out/s15-12c-audit-full.log
fatal: … 'F:/hand/技术文档/temp/_m5audit-out/s15-12c-audit-full.log' is outside repository at 'F:/hand/技术文档/temp/demo'
```

The committed copy is the same treatment as S15-05 / S15-06 / S15-07 / S15-11: section 1's matched hit lines
are removed (self-scan amplification — each committed evidence log becomes new input for the next audit's
section 1) and **every other byte is verbatim**. Parity was proven by diff, not asserted:

```
$ diff <(sed -n '1,21p'  s15-12c-audit-full.log) <(sed -n '1,21p'  docs/evidence/s15-12c-audit.log)   -> identical
$ diff <(sed -n '28949,$p' s15-12c-audit-full.log) <(sed -n '30,$p' docs/evidence/s15-12c-audit.log)   -> identical
```

so header + section 0 + section 1 heading/count, and sections 2→7 + verdict, are byte-identical; the only
difference is the 28,927 omitted hit lines, replaced by an 8-line note naming the out-of-repo path.

### 1.3 Verdict (copied verbatim from the committed copy)

```
=== verdict ===
  PASS  value-shaped secrets: 0 hit(s)
  PASS  personal-data identifiers (name/phone shapes) in worktree + history: 0 hit(s)
  PASS  literal-pattern hits fully adjudicated: 487610/487610
  PASS  no forbidden path in the complete path history (0 found)
  PASS  RESULT: ALL PASS
# finished_at: 2026-12-16T12:47:17.721Z
```

Adjudication split (section 3, residual must be 0):

```
total matching lines adjudicated: 487610 / 487610
personal-data hits among them (never adjudicable, counted as residual): 0
  269346  documentation prose with no value
  170455  env-var-name-only
   17627  pattern-description prose
   23572  placeholder value (allowlisted non-secret literal)
     730  source code referencing a variable name
    5880  word-boundary false positive (e.g. "queue-microtask" contains sk-)
unadjudicated: 0
```

Section 3b — the owner's own identifiers, zero tolerance, worktree **and** every commit:
`alt#1/2/3: worktree hits = 0, history hits = 0 at 0 commit(s)`; `personal-data total: 0`.

### 1.4 Why the adjudicated total is 487,610 and not the 371,901 recorded at S15-11

Not a regression and not new prose: section 2 sums the hit count **per commit**, so it grows with commit
count while prose stays flat. The identity checks out exactly:

```
487,610 = 28,926 (section 1, worktree) + 458,684 (section 2, sum over 46 commits)
```

`371,901 = 28,919 + 342,982` at S15-11 (42 commits). Four commits were added since, each carrying the
~28,925-hit tree: `84ae486`, `132f205`, `0a3abea` and `bcc13ad` → `+4 × ~28,925 ≈ +115,7xx`. Per-commit
counts are printed in the log to prove every commit was walked, not just the tip (max is 28,926 at the tip;
the low numbers are early commits: `2401` at `26bb507`, `4808`, `9622`).

`gitleaks` is still not installed on this host; the log records that fact and the substitution (sections 2–4)
rather than papering over it — unchanged from S15-05…S15-11.

---

## 2. Red lines — verified, nothing moved

| red line | check | result |
|---|---|---|
| tag `v1.0-submission` must not move | `git tag -l --points-at 26bb507` | `v1.0-submission` — still on `26bb507` |
| no force-push | `git reflog -3` | `0a3abea HEAD@{0}: commit (amend): S15-12b …` over `fbf762e HEAD@{1}: commit: S15-12b …` — a local amend from S15-12b; **no reset, no force-push, no push at all** |
| `origin/master` untouched by me | last successful `git ls-remote` (start of this run) | `26bb50761f85aa549d148ffcaaeb8a4160fafc7b  refs/heads/master` |
| no credential in `.git/config` | `grep -n "helper\|credential" .git/config` | no match (exit 1) — the URL there is the bare `https://github.com/MillhouseManastorm1/atoms-demo.git`, no token |
| inflated audit log not regenerated in-repo | §1.2 | full run 9.5 MB / 29,135 lines, written outside the tree |
| `account.txt` untouched | — | never read, never staged (it is ignored at `.gitignore:25` and lives in `99_敏感本地文件_勿入库\`) |
| only `master` in scope | — | no other branch or tag was pushed or proposed |

---

## 3. Master push — NOT DONE, blocked twice over

### 3.1 Blocker A — approval policy (the hard one)

The command the card specifies was issued exactly once and was refused **before** any network I/O:

```
$ git -c credential.helper= -c credential.helper=store push origin master
BLOCKED: Command writes to a remote repository (git push to main/master (default branch)) but this
single-query run (-q) was started by a Hermes turn, not by a user present to approve it. Do not retry it
by another route; leave the merge or push for the user and report that it is waiting for them. To allow
remote repository writes in single-query mode, set approvals.single_query_mode: approve in config.yaml.
```

Grounded in config, not guessed: `E:\Hermes\profiles\backend-forge\config.yaml:134-136`

```yaml
approvals:
  destructive_slash_confirm: false
  mode: smart
```

and no `single_query_mode` key anywhere in the profile config — so the default (`block`) applies and there
is no human in the loop of a dispatcher-spawned run to approve it. Per the refusal's own instruction, **no
alternative route was tried**: no `push --force`, no `master:master` refspec workaround, no `--dry-run`
substitute passed off as a push, no editing of `approvals.*` to self-approve. The credential helper was
never added to `.git/config` either (helper was passed per-command, as the card required).

### 3.2 Blocker B — `github.com:443` is currently unreachable from this host

Even a read-only remote read fails now, though it succeeded at the start of this run:

```
$ git ls-remote origin refs/heads/master
fatal: unable to access 'https://github.com/MillhouseManastorm1/atoms-demo.git/':
Failed to connect to github.com:443 after 21494 ms: Could not connect to server      (retry #1: 21520 ms)
… retry #2: fatal: … Recv failure: Connection was reset
```

```
$ curl -sS -o /dev/null -w '%{http_code} …' --max-time 20 https://github.com
curl: (28) Connection timed out after 20005 milliseconds        -> github_https=000
```

Not a DNS or local-proxy problem, and not a general egress outage:

| control | result |
|---|---|
| `nslookup github.com` | `20.205.243.166` (resolved, via 192.168.31.1) |
| `nslookup codeload.github.com` | `20.247.166.65` (resolved) |
| `curl https://www.tencentcloud.com` | `200` in `0.54 s` |
| `env | grep -i proxy` / `git config --get-regexp http.*proxy` | none / none |
| `curl http://119.28.7.15/api/health` (§4) | `200` in `0.05 s` |

So: DNS is fine, other HTTPS egress is fine, and GitHub specifically times out or gets reset. This is an
environment/network condition on the workstation, outside what a worker can fix.

### 3.3 State to hand over

* local `master` = `0a3abea` at the moment of the refusal, tree clean, +18 over `origin/master` = `26bb507`.
* the evidence commit that follows §1/§4 makes it **+19** (`0a3abea` + this evidence commit).
* nothing on the remote has changed; `v1.0-submission` is still `26bb507`.

**Human action, in order** (either path, then re-dispatch this card so §2 can be closed with a real
`ls-remote` == `HEAD` paste):

1. restore GitHub reachability from the workstation, **and**
2. either set `approvals.single_query_mode: approve` in `E:\Hermes\profiles\backend-forge\config.yaml`, or
   run the push by hand from `F:\hand\技术文档\temp\demo`:

```
git -c credential.helper= -c credential.helper=store push origin master
git ls-remote origin refs/heads/master      # must equal: git rev-parse HEAD
git tag -l --points-at 26bb507              # must still print: v1.0-submission
```

---

## 4. Public recheck — `http://119.28.7.15` (read-only, no server state touched)

Raw output: `s15-12c-public-probe.log` (committed alongside this file, byte-identical to the out-of-repo
original), captured `2026-12-16T12:48:44Z`. Re-run five minutes later immediately before this file was
written, to a second out-of-repo log
(`F:\hand\技术文档\temp\_m5audit-out\s15-12c-public-probe-rerun.log`, `12:53:08Z`): `/api/health` `200`,
`tables: 5`, `db.ok: true`, `mode: live`; `/p/rULEL0TYfvMJ5oEX` `200`, `size=20871`, same `<title>`.
`uptimeSeconds` moved `2692 -> 2954` (+262 s over the 264 s gap) — the same process, no restart, so the
deployment did not flap between the two probes.

### 4.1 `GET /api/health`

```
http=200 time_total=2.229045s
{"status":"ok","service":"atoms-demo","version":"0.1.0","mode":"live","agentRuntime":"direct",
 "mockLlm":false,"db":{"driver":"postgres.js","ok":true,"latencyMs":0,"tables":5,"error":null},
 "guardrails":{"llmEnabled":true,"maxConcurrentRuns":4,"dailyTokenLimit":2000000},
 "uptimeSeconds":2692,"timestamp":"2026-12-16T12:48:46.707Z",
 "requestId":"f4bfae24-d30d-48c1-8df5-307ea763e3cd"}
```

Matches the card's requirement: `tables: 5`, `db.ok: true`, `status: ok`; also `mode: live`,
`mockLlm: false`, `agentRuntime: direct` — i.e. the real LLM channel is configured, not the mock.
`uptimeSeconds: 2692` (~45 min) is the deployed process age at probe time.

### 4.2 `GET /p/rULEL0TYfvMJ5oEX`

```
http=200 time_total=0.505276s size=20871
HTTP/1.1 200 OK
Cache-Control: private, no-cache, no-store, max-age=0, must-revalidate
Content-Type: text/html; charset=utf-8
Date: Wed, 16 Dec 2026 12:48:47 GMT
Link: </_next/static/css/19e47552d328abce.css>; rel=preload; as="style"
Vary: rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch, Accept-Encoding
Via: 1.1 Caddy
Transfer-Encoding: chunked

<title>Crewboard 2026 — internal talk tracker · Atoms Demo</title>
```

`Cache-Control: private, no-cache, no-store` matches the force-dynamic + no-store contract for the public
page (a published page must not be cached stale after an update/unpublish).

### 4.3 Scope of this recheck — what it does and does not cover

Covered: liveness and correctness of the deployed build at the HTTP layer — process healthy, Postgres
reachable with all 5 tables, live (non-mock) agent runtime, the previously published slug still serving
`200` with the expected title and caching policy.

**Not** re-run (deliberately, per the card — no need to replay the whole chain):

* the publish → update → unpublish → 404 chain, the in-iframe interaction/persistence checks, the Remix
  flow and the export/ZIP download: last proven end-to-end in `s15-12-acceptance.log`,
  `s15-12-01…08-*.png`, `s15-12b-*` and the S15-12b verdict. Those artifacts still describe the tree now
  being pushed (`0a3abea`), and no application code changed in S15-12b/S15-12c (evidence + harness only).
* in-browser assertions (opaque-origin iframe, `srcDoc` CSP blocking `fetch()`): last proven in
  `s15-06-browser.log` §3–§4. Recorded here so nobody reads §4.2 as proof of them.

One clarification, because the probe begs the question: **`/p/` serves no `Content-Security-Policy`
response header, and that is by design, not a regression.** The "strict CSP" committed to in S15-06 is the
CSP *inside* the sandboxed `srcDoc` iframe (`src/lib/preview/srcdoc.ts:199`, `PREVIEW_CSP`), which the S15-06
README already pinned down: *"sandbox and CSP are proven in the browser probe, not in the HTML"*
(`docs/evidence/s15-06-README.md:68`). Confirmed now: the served HTML is the Next.js shell (the frame is
client-rendered), and the sandbox/CSP assertions belong to the browser evidence above, not to this HTTP probe.
No `allow-same-origin` appears in the served markup.

---

## 5. What this card leaves open

1. The two push blockers in §3 (`approvals.single_query_mode` and GitHub reachability). Until they clear,
   acceptance criterion "remote == local HEAD" cannot be evidenced, so this card is blocked rather than
   handed to review.
2. Once pushed, `origin/master` should read `git rev-parse HEAD` of the last commit on this card, and
   `v1.0-submission` must still point at `26bb507` (tag not pushed, not moved).
