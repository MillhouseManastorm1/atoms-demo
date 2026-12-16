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

Two runs, on purpose: run #1 against the baseline tip (`0a3abea`), run #2 against the tree as committed by
this card (`f555ffb`) — the S15-06 precedent ("re-run the secret audit against the committed tree"). The
committed slim copy is **run #2**, i.e. the scan whose subject is what actually ships.

### 1.1 Runs

```
$ node scripts/m5-audit.mjs --out F:/hand/技术文档/temp/_m5audit-out/s15-12c-audit-full.log     # run #1
$ node scripts/m5-audit.mjs --out F:/hand/技术文档/temp/_m5audit-out/s15-12c-audit-full-2.log   # run #2
```

| field | run #1 | run #2 — the committed copy |
|---|---|---|
| started / finished | `12:46:37.489Z` / `12:47:17.721Z` (~40 s) | `12:53:43.435Z` / `12:54:25.137Z` (~42 s) |
| audited head | `0a3abea503cbb94f1cca1d214b3aac5a80e9779e` — S15-12b: ZIP download verdict … | `f555ffb595e72d5a464db17943f2d16fe3cce0e1` — s15-12c: final audit ALL PASS at 0a3abea + public recheck evidence … |
| commits (all refs) | 46 | 47 |
| tracked files | 352 | 355 |
| worktree state during audit | `(clean worktree)` | `(clean worktree)` |
| verdict | ALL PASS — 487,610/487,610 adjudicated | ALL PASS — 516,550/516,550 adjudicated |
| untrimmed product | `s15-12c-audit-full.log` (§1.2) | `s15-12c-audit-full-2.log` (§1.2) |

Both runs: host `win32 x64 / node v22.23.1`, repo `F:\hand\技术文档\temp\demo`, pattern source
`F:\hand\技术文档\temp\_m5audit\patterns.txt` (outside the repo, echoed masked).

Run #1 is not padding: when it ran, `0a3abea` was the tip and the three files this card adds did not yet
exist, so it gives an uncontaminated baseline for the S15-12b tree. Run #2 then re-scans everything
*including* those three files, and is what §1.3 quotes.

### 1.2 Artifacts — the product of this audit lives OUTSIDE the repository

The red-line history here is a 327 KB inflated `docs/evidence/m5-secret-audit.log` that was committed during
M5. That mistake is not repeated: the audit was told to write outside the tree.

| artifact | absolute path | size | lines |
|---|---|---|---|
| **untrimmed audit, run #1 (product)** | `F:\hand\技术文档\temp\_m5audit-out\s15-12c-audit-full.log` | 9,525,138 B | 29,135 |
| **untrimmed audit, run #2 (product)** | `F:\hand\技术文档\temp\_m5audit-out\s15-12c-audit-full-2.log` | 9,526,214 B | 29,145 |
| committed slim copy (= run #2) | `docs/evidence/s15-12c-audit.log` | 12,792 B | 219 |
| public probe log (§4) | `F:\hand\技术文档\temp\_m5audit-out\s15-12c-public-probe.log` | 1,639 B | 30 |

Line counts above are the logs' own ("the untrimmed run is N lines"); `wc -l` reports one less
(29,134 / 29,144 / 218) because the final newline is not counted as a line.

`git check-ignore` confirms the untrimmed product is not in the repository — it resolves outside the
worktree (same answer for both full logs):

```
$ git check-ignore -v F:/hand/技术文档/temp/_m5audit-out/s15-12c-audit-full.log
fatal: … 'F:/hand/技术文档/temp/_m5audit-out/s15-12c-audit-full.log' is outside repository at 'F:/hand/技术文档/temp/demo'
```

The committed copy is the same treatment as S15-05 / S15-06 / S15-07 / S15-11: section 1's matched hit lines
are removed (self-scan amplification — each committed evidence log becomes new input for the next audit's
section 1) and **every other byte is verbatim**. Parity was proven by diff, not asserted:

```
$ diff <(sed -n '1,21p'    s15-12c-audit-full-2.log) <(sed -n '1,21p'  docs/evidence/s15-12c-audit.log)   -> identical
$ diff <(sed -n '28956,$p' s15-12c-audit-full-2.log) <(sed -n '30,$p' docs/evidence/s15-12c-audit.log)   -> identical
```

so header + section 0 + section 1 heading/count, and sections 2→7 + verdict, are byte-identical; the only
difference is the 28,934 omitted hit lines, replaced by an 8-line note naming the out-of-repo path.

### 1.3 Verdict (copied verbatim from the committed copy — run #2 at `f555ffb`)

```
=== verdict ===
  PASS  value-shaped secrets: 0 hit(s)
  PASS  personal-data identifiers (name/phone shapes) in worktree + history: 0 hit(s)
  PASS  literal-pattern hits fully adjudicated: 516550/516550
  PASS  no forbidden path in the complete path history (0 found)
  PASS  RESULT: ALL PASS
# finished_at: 2026-12-16T12:54:25.137Z
```

Adjudication split (section 3, residual must be 0):

```
total matching lines adjudicated: 516550 / 516550
personal-data hits among them (never adjudicable, counted as residual): 0
  285370  documentation prose with no value
  180559  env-var-name-only
   18672  pattern-description prose
   24969  placeholder value (allowlisted non-secret literal)
     752  source code referencing a variable name
    6228  word-boundary false positive (e.g. "queue-microtask" contains sk-)
unadjudicated: 0
```

Section 3b — the owner's own identifiers, zero tolerance, worktree **and** every commit:
`alt#1/2/3: worktree hits = 0, history hits = 0 at 0 commit(s)`; `personal-data total: 0`.

### 1.4 Reading the big totals — and what the final scan cannot cover

**(a) 487,610 → 516,550 is commit count, not new prose.** Section 2 sums the hit count **per commit**, so it
grows linearly with the number of commits while the tree's prose stays flat. The identity holds exactly for
both runs:

```
run #2: 516,550 = 28,933 (section 1, worktree) + 487,617 (section 2, sum over 47 commits)
run #1: 487,610 = 28,926 (section 1, worktree) + 458,684 (section 2, sum over 46 commits)
```

One extra commit (`f555ffb`) therefore adds ~28.9 k to the total — exactly the observed `+28,940`. Per-commit
counts are printed in the log precisely so this is checkable rather than suspicious; the low numbers at the
bottom are the early commits (`2401` at `26bb507`, `4808`, `9622`), and the maximum is the tip itself.

**(b) versus S15-11's 371,901**: same explanation. `371,901 = 28,919 + 342,982` over 42 commits; four commits
were added since (`84ae486`, `132f205`, `0a3abea`, `bcc13ad`), each carrying the ~28.9 k-hit tree.

**(c) Disclosure — the self-reference limit of run #2.** Run #2 scanned `f555ffb`. The commit that carries
this audit log and the text you are reading necessarily post-dates it, so those exact bytes are not inside
run #2's own scan. Unavoidable (each audit log changes the tree it audits), and the same position taken at
S15-05 / S15-06 / S15-07 / S15-11. The residual delta is precisely two files — this audit log and this
markdown — and neither was left unchecked: both were hand-scanned for value shapes before being staged
(`sk-`, `ghp_`, `github_pat_`, `AKIA`, `Bearer`, `password=`, 13-digit phone shapes → 0 hits), and the next
audit re-scans them as history anyway.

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
| inflated audit log not regenerated in-repo | §1.2 | both full runs (~9.5 MB each) written outside the tree; the only in-repo copy is the 12.8 KB slim one |
| `account.txt` untouched | — | never read, never staged (it is ignored at `.gitignore:25` and lives in `99_敏感本地文件_勿入库\`) |
| only `master` in scope | — | no other branch or tag was pushed **by this worker**, and no push was made by this worker at all (§3). Correction added after the fact: the orchestrator's relay push (see §6.1) also advanced `feat/phase2-publish-memory` `851403e..bcc13ad`. Flagged to Atlas in the review handoff — this is a deviation from the card's "只推 master" line, made outside this worker's control and not undone (reverting a pushed branch would need a force-push, a bigger red line) |

---

## 3. Master push — NOT DONE by this worker, blocked twice over

> **Superseded — see §6.** This section records the wall as it stood when this file was written. The push
> was subsequently performed by the orchestrator (profile `default`) over a relay host, and §6 records the
> independent post-push verification captured from this workstation at `2026-12-16T13:05:59Z`. Kept
> verbatim so the blocker history stays auditable.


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
* the evidence commits that follow §1/§4 make it **+20** (`0a3abea`, `f555ffb`, and the re-run commit that
  carries this text) — check with `git rev-list --count origin/master..master`.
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
  `s15-12-01…08-*.png`, `s15-12b-*` and the S15-12b verdict. Those artifacts describe `0a3abea`, and no
  application code has changed since — S15-12b and S15-12c add evidence, docs and a harness only.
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

## 5. What this card leaves open — both items now CLOSED, see §6

1. ~~The two push blockers in §3~~ — closed (§6.1): the orchestrator pushed over a relay host after the
   worker-side walls (§3) held. `origin/master` is now `073ab13` and verified from this workstation (§6.2–§6.4).
2. ~~Once pushed, `origin/master` should read `git rev-parse HEAD`~~ — done (§6.4): SHA, tree SHA, parent and
   subject all match; `v1.0-submission` untouched, still dereferencing to `26bb507` (§6.5).

One item is raised for Atlas to rule on, not resolved here: the relay push also advanced
`feat/phase2-publish-memory` to `bcc13ad` while this card's red line said "master only" (§2, row 7).

---

## 6. Post-push verification — captured after the fact, from this workstation

Raw output, committed byte-identical to what the script printed: `s15-12c-remote-verify.log`
(captured `2026-12-16T13:05:59Z` → `13:06:47Z`). Script kept outside the repo at
`E:\Hermes\profiles\backend-forge\cache\scratch\s15-12c-verify.sh`; it only reads (no push, no write into
the tree).

### 6.1 Who pushed, and how (not this worker)

`git push` from this worker is still refused by the approval gate (§3.1), and `github.com:443` is **still
unreachable from this host** at verification time (§6.2). The orchestrator (profile `default`) therefore
pushed from a relay host via a `git bundle`, using the PAT over stdin — no token on disk in the repo, no
`.git/config` change, no force, no history rewrite. Relay-side `git ls-remote` output, as quoted in the
orchestrator's card comment:

```
To https://github.com/MillhouseManastorm1/atoms-demo.git
   851403e..bcc13ad  origin/feat/phase2-publish-memory -> feat/phase2-publish-memory
   26bb507..073ab13  origin/master -> master
```

That is the push's own report; §6.3–§6.5 is this worker's independent check of what the remote actually
holds now, which is the part that matters.

### 6.2 `git ls-remote` from this workstation — still impossible, stated plainly

```
$ timeout 60 git -c credential.helper= ls-remote origin refs/heads/master
fatal: unable to access 'https://github.com/MillhouseManastorm1/atoms-demo.git/':
       Failed to connect to github.com:443 after 21498 ms: Could not connect to server
exit=128
$ curl -s -m 20 -o /dev/null -w '%{http_code}' https://github.com
http=000
```

So acceptance criterion 2 is **not** evidenced by `git ls-remote`, and this file does not pretend it is.
`api.github.com` *is* reachable (HTTP 200, and the repo is public so no credential is involved), and the
GitHub REST API reads the same refs `git ls-remote` would read — so the remote side is verified from the
remote itself, over a different endpoint (§6.3–§6.5).

### 6.3 Remote refs, read from the remote (GitHub REST API, unauthenticated, public repo)

```
refs/heads/master                           073ab138144268363f43cd3c8858c3b5742362b4
refs/heads/feat/phase2-publish-memory       bcc13ade4631607f718fc7ec79fdb55657ebb6eb
refs/tags/v1.0-submission                   cd5b6227503a950e1f370d6a2599f25d30e98385  (type: tag)
```

Matches the relay push report in §6.1 ref-for-ref.

### 6.4 Remote `master` == local `HEAD` — matched on four independent fields

The ref SHA alone would already answer the criterion, but a same-SHA check is only as good as the SHA being
the right object, so the commit's content fields were compared too:

| field | local (`git`) | remote (API) | verdict |
|---|---|---|---|
| commit SHA | `073ab138144268363f43cd3c8858c3b5742362b4` | `073ab138144268363f43cd3c8858c3b5742362b4` | **MATCH** |
| tree SHA | `21095c8fa3f57803fbee0831259875b8ad4bf08e` | `21095c8fa3f57803fbee0831259875b8ad4bf08e` | **MATCH** — identical content, not just an identical label |
| parent | `f555ffb595e72d5a464db17943f2d16fe3cce0e1` | `f555ffb595e72d5a464db17943f2d16fe3cce0e1` | **MATCH** |
| subject | `s15-12c evidence: re-run the full-history audit against the committed tree (f555ffb) - ALL PASS 516550/516550` | identical | **MATCH** |

Local side:

```
$ git log --oneline -2
073ab13 s15-12c evidence: re-run the full-history audit against the committed tree (f555ffb) - ALL PASS 516550/516550
f555ffb s15-12c: final audit ALL PASS at 0a3abea + public recheck evidence (master push blocked pending approval)
$ git status --porcelain
(empty — clean)
```

### 6.5 The push was a fast-forward, and the tag did not move

```
$ git merge-base --is-ancestor 26bb507 HEAD   -> yes (26bb507 is an ancestor of HEAD)
$ git rev-list --count 26bb507..HEAD          -> 20
$ git tag -l                                  -> v1.0-submission            (the only tag)
$ git tag -l --points-at 26bb507              -> v1.0-submission
$ git rev-parse cd5b622^{commit}              -> 26bb50761f85aa549d148ffcaaeb8a4160fafc7b
$ git cat-file -t cd5b622                     -> tag
local tag object = cd5b6227503a950e1f370d6a2599f25d30e98385
remote tag object = cd5b6227503a950e1f370d6a2599f25d30e98385  -> MATCH (tag object unchanged)
```

`26bb507..073ab13` is an ancestor→descendant move (fast-forward), i.e. no `--force` and no history rewrite;
and the annotated tag object on the remote is byte-identical to the local one, still dereferencing to
`26bb507`, so `v1.0-submission` did not move.

### 6.6 Public recheck, re-run at verification time — still green

`http://119.28.7.15`, read-only, `2026-12-16T13:06:45Z`:

```
$ curl http://119.28.7.15/api/health
{"status":"ok","service":"atoms-demo","version":"0.1.0","mode":"live","agentRuntime":"direct",
 "mockLlm":false,"db":{"driver":"postgres.js","ok":true,"latencyMs":1,"tables":5,"error":null},
 "guardrails":{"llmEnabled":true,"maxConcurrentRuns":4,"dailyTokenLimit":2000000},
 "uptimeSeconds":3771,"timestamp":"2026-12-16T13:06:45.595Z",
 "requestId":"badc0285-e85d-4c7b-8529-4fc65b2bf46f"}
http=200 time_total=0.065517s

$ curl http://119.28.7.15/p/rULEL0TYfvMJ5oEX
http=200 size=20871 time_total=0.509583s
<title>Crewboard 2026 — internal talk tracker · Atoms Demo</title>
HTTP/1.1 200 OK
Cache-Control: private, no-cache, no-store, max-age=0, must-revalidate
```

`tables: 5`, `db.ok: true`, `status: ok`, `mode: live`; `/p/` `200` with the expected title and the
no-store policy. Same host, same size (`20871`) as §4; `uptimeSeconds 2692 → 2954 → 3771` across the three
probes, i.e. the deployment served throughout without a restart. Scope of this probe is exactly that
(HTTP-level liveness + the published slug) — §4.3 stands unchanged for what is deliberately not re-run.

### 6.7 Evidence hygiene re-checked at verification time

```
$ git check-ignore F:/hand/技术文档/temp/_m5audit-out/s15-12c-audit-full-2.log
fatal: ... is outside repository at 'F:/hand/技术文档/temp/demo'   (i.e. the untrimmed product is out of tree)
$ grep -n 'helper\|credential' .git/config
(no match, exit 1)
```

No token in the repo, in `.git/config`, in this log, or in the card. The committed `s15-12c-audit.log`
stays the 12.8 KB slim copy; both ~9.5 MB products remain outside the tree.

## 7. Final native verification — `ls-remote` captured, not just REST

`2026-12-16T13:29:22Z`. §6 had to infer the remote side from GitHub REST because `git ls-remote` could not
connect from this workstation. In this run the egress answered intermittently — one attempt in four — so the
refs below are a **live native `ls-remote`**, byte-copied from the command's own redirect
(`…\_m5audit-out\_refs-ok.txt`) into `docs/evidence/s15-12c-lsremote-verify.log` by `cp`, `cmp`-identical to
the product. Nothing here is hand-transcribed.

```
$ git -c credential.helper= ls-remote origin refs/heads/master refs/heads/feat/phase2-publish-memory refs/tags/v1.0-submission*
bcc13ade4631607f718fc7ec79fdb55657ebb6eb	refs/heads/feat/phase2-publish-memory
2de9a6c4936fb1e3deadff388e5ef15437d36214	refs/heads/master
cd5b6227503a950e1f370d6a2599f25d30e98385	refs/tags/v1.0-submission
26bb50761f85aa549d148ffcaaeb8a4160fafc7b	refs/tags/v1.0-submission^{}
$ git rev-parse HEAD
2de9a6c4936fb1e3deadff388e5ef15437d36214
```

`refs/heads/master` == local `HEAD`. GitHub REST (`13:18:00Z`, `13:29:22Z`) returns the same `sha`, the same
commit **tree** `918a4b64…` and the same **parent** `073ab13…` as `git cat-file -p HEAD`, so the agreement is
on content, not on a label. `v1.0-submission` is still the annotated object `cd5b622` dereferencing to
`26bb507`; `git merge-base --is-ancestor 26bb507 HEAD` exits `0`, so the batch was a fast-forward and
nothing was rewritten. Full captured log: `docs/evidence/s15-12c-lsremote-verify.log`.

### 7.1 Egress reality on this host

`github.com:443` advertises a flapping path from this workstation: connect hangs ~21 s and returns
`Failed to connect to github.com:443 after 21495 ms: Could not connect to server` or
`Recv failure: Connection was reset`, for 20 consecutive attempts in one window, then answers. `api.github.com`
answered on every attempt, which is why §6 could verify at all. `curl https://github.com` returned `200` in
10.3 s at `13:13:41Z` in the same window that `ls-remote` succeeded.

### 7.2 One deviation, still open for the reviewer

The relay push that carried `master` to `073ab13` also advanced `feat/phase2-publish-memory`
`851403e..bcc13ad`, while this card's body says *only master*. Reverting a pushed branch would need a
force-push — a bigger red line than the deviation — so it was left intact and is reported here rather than
quietly repaired. Ruling requested from the reviewer.

### 7.3 Position after this commit

This section and the captured log are one docs/evidence-only commit on top of the verified tip:

- remote `refs/heads/master` = `2de9a6c…` — the commit whose sha/tree/parent/subject were verified above
- local `HEAD` = `2de9a6c…` + 1 — this commit, containing no app code, no config, no dependency change

No push was attempted by this worker: the headless approval gate refuses `git push` to a default branch
before any network I/O (§3 records the verbatim refusal), and the network path is the flapping one described
in §7.1. The equality proof therefore applies to the pushed tip; the trailing commit is evidence-only and
needs one more relay push to make `ls-remote` equal `HEAD` again. Stating this plainly rather than leaving
the equality claim to imply a state that does not exist.

