# T1-07 — merge to master, Hong Kong backup, migration and release

Card: `t_f0ff7ddd` (T1-07, tier 1 / Atoms Demo). Owner: backend-forge. Reviewer: architect-atlas.

Scope of this receipt: (a) the pre-merge secret-audit gate, (b) the merge of
`feat/tier1-project-baas` into `master`, (c) the production backup on the Hong Kong
host, (d) the deploy of `c551813` onto that host, and (e) the post-deploy database
verification (`tables: 6`, zero loss in the five historical tables).

**All five items are finished.** The `git push` was refused by this worker session's
approval policy (unattended run, no user present to approve a write to a remote), so the
card was blocked for the supervisor exactly as instructed; the supervisor ran the push and
it is verified from this host by `git ls-remote` in §4. Nothing in this receipt is an
estimate: every value below was produced by a command whose transcript is archived beside
this file or quoted verbatim.

---

## 1. Baseline at the start of the card (measured, not assumed)

```
branch            : feat/tier1-project-baas @ c5518137b1272de3d62f61e6712e3f16ab7c1b76
master (local)    : 3eafa839cd7ae652e994b2975b6f9b4e13b6e794
worktree          : clean (git status --porcelain empty)
tag v1.0-submission: annotated cd5b622… -> commit 26bb50761f85aa549d148ffcaaeb8a4160fafc7b
tag v1.5-submission: annotated 79f6b91… -> commit 3eafa839cd7ae652e994b2975b6f9b4e13b6e794
divergence        : merge-base(master, feat/tier1-project-baas) == master; master 0 ahead / 8 behind
origin (ls-remote): master 3eafa83, feat/phase2-publish-memory bcc13ad
                    no feat/tier1-project-baas on origin
live site         : http://119.28.7.15/api/health -> "tables":5   (the 1.5 build)
```

---

## 2. Merge gate — m5-audit, output written **outside** the repository

Command (run from the repo root, branch `feat/tier1-project-baas` @ c551813):

```bash
node scripts/m5-audit.mjs \
  --out "E:/Hermes/profiles/backend-forge/cache/scratch/m5-t107/m5-secret-audit.log"
```

The `--out` target is deliberately outside the working tree: the log grows with every
run (this run: 9,527,688 bytes) and committing it is the mistake this project made
twice before. Nothing was added to `docs/evidence/` by this step.

```
path    : E:\Hermes\profiles\backend-forge\cache\scratch\m5-t107\m5-secret-audit.log
size    : 9,527,688 bytes
sha256  : 71b0c9fea788391e258a6fac300febbb97d11af38aafa1f3952d32e45207ccc2
exit    : 0
started : 2026-12-17T00:46:31.817Z    finished: 2026-12-17T00:47:28.163Z
```

Verdict block, verbatim from the log:

```
=== verdict ===
  PASS  value-shaped secrets: 0 hit(s)
  PASS  personal-data identifiers (name/phone shapes) in worktree + history: 0 hit(s)
  PASS  literal-pattern hits fully adjudicated: 759486/759486
  PASS  no forbidden path in the complete path history (0 found)
  PASS  RESULT: ALL PASS
```

Scan coverage recorded by the run's own header, so the gate is not a worktree-only check:

```
# head: c5518137b1272de3d62f61e6712e3f16ab7c1b76
# commits (all refs): 58
# tracked files: 412
# pattern source: F:\hand\技术文档\temp\_m5audit\patterns.txt   (outside the repo; echoed masked)
```

Because it walks **all refs**, the eight commits that were about to be merged were
inside the scanned set before the merge happened — which is the point of running it
before merging rather than after.

`gitleaks` is not installed on this host and nothing was installed; the log states that
rather than substituting silently. Sections 2 (full history), 3 (per-line
adjudication) and 4 (value shapes over worktree **and** history) cover the same ground.

### 2.1 The tracked audit log did not grow

```
docs/evidence/m5-secret-audit.log : 327,597 bytes, mtime 2026-12-16 16:10:38 +0700
git cat-file -s HEAD:docs/evidence/m5-secret-audit.log -> 327597
```

Size identical to the v1.5 baseline, mtime untouched by this card, `git status` clean.

---

## 3. Merge

```
$ git checkout master
Switched to branch 'master'
Your branch is up to date with 'origin/master'.
$ git merge --ff-only feat/tier1-project-baas
Updating 3eafa83..c551813
Fast-forward
 66 files changed, 9928 insertions(+), 11 deletions(-)
```

`--ff-only` was used on purpose: the merge base was already `master`, so no merge
commit was needed and no history had to be rewritten. There was no force, no rebase,
no amend, no tag operation anywhere in this card.

```
master after merge : c5518137b1272de3d62f61e6712e3f16ab7c1b76
worktree           : clean
tags after merge   : v1.0-submission -> 26bb507 (unchanged)
                     v1.5-submission -> 3eafa83 (unchanged)
```

What the 66 files are, in one line each: the `project_records` migration
(`drizzle/0002_tier1_project_records.sql` + snapshot), the records data layer
(`src/lib/db/records.ts`), the dual REST data API (`projects/[id]/data/…`,
`public/publications/[slug]/data/…`), the Data panel (`DataPane.tsx`), the
`window.atomsDb` bridge, the e2e harness (`scripts/tier1-baas-e2e.mjs`) and the T1-01…T1-06
evidence tree. No tag, no release, no v1.6 (that belongs to T1-08b).

---

## 4. Push — the worker was refused, the supervisor pushed, verified by `ls-remote`

### 4.1 What happened in this worker session

```
$ git -c credential.helper= -c credential.helper=store push origin master feat/tier1-project-baas
BLOCKED: Command writes to a remote repository (git push to main/master (default branch))
but this single-query run (-q) was started by a Hermes turn, not by a user present to
approve it. Do not retry it by another route; leave the merge or push for the user and
report that it is waiting for them.
```

This is the approval policy, not a network or credential problem: `git ls-remote origin`
succeeds from the same shell (§1), so the remote is reachable and the credential helper
works for reads. The command was attempted **once** and not retried by any other route,
and `approvals.*` was not modified. Per the card, the task was blocked
(`kind="needs_input"`) with the exact command for the supervisor, and `master` was left at
the merge commit with nothing on top, so that `origin/master` after the push would equal
the merge commit exactly.

### 4.2 What the supervisor ran, and the result

The supervisor (default profile, user present, 2026-12-17) ran the command on this card's
behalf; the commentary on the card records `origin/master 3eafa83..c551813 (fast-forward)`
plus the new branch. Independently re-verified from this host — a **fresh** `git ls-remote`
run after the push, not a reading of the supervisor's message:

```
$ git ls-remote origin
c5518137b1272de3d62f61e6712e3f16ab7c1b76    HEAD
bcc13ade4631607f718fc7ec79fdb55657ebb6eb    refs/heads/feat/phase2-publish-memory
c5518137b1272de3d62f61e6712e3f16ab7c1b76    refs/heads/feat/tier1-project-baas   <- new ref
c5518137b1272de3d62f61e6712e3f16ab7c1b76    refs/heads/master
cd5b6227503a950e1f370d6a2599f25d30e98385    refs/tags/v1.0-submission
26bb50761f85aa549d148ffcaaeb8a4160fafc7b    refs/tags/v1.0-submission^{}
79f6b9165c5641e77640716a93008c7d9b5cc464    refs/tags/v1.5-submission
3eafa839cd7ae652e994b2975b6f9b4e13b6e794    refs/tags/v1.5-submission^{}
```

Against the expected values written down in the blocked handoff before the push:

| ref | expected | measured | verdict |
|---|---|---|---|
| `origin/master` | `c551813` (the merge commit) | `c5518137b1272…` | exact match |
| `origin/feat/tier1-project-baas` | `c551813` (new ref) | `c5518137b1272…` | exact match |
| `origin v1.0-submission` | tag obj `cd5b622` → commit `26bb507` | `cd5b622…` → `26bb507…` | unchanged |
| `origin v1.5-submission` | tag obj `79f6b91` → commit `3eafa83` | `79f6b91…` → `3eafa83…` | unchanged |

`git rev-list --left-right --count origin/master...master` → `0 0` **at that moment**: the
local branch and the remote branch were the same commit, so no history was rewritten and
nothing extra travelled with the push. `feat/phase2-publish-memory` (`bcc13ad`) was not
touched. (After the evidence commit in §4.3 the same command reads `0 1` — the one
documentation-only commit below; `origin/master` is still `c551813`.)

### 4.3 Sequencing of the evidence commit

The three evidence files in this directory are committed **after** the push, on top of
`c551813`, in a separate documentation-only commit. That keeps `origin/master == the
merge commit` — the acceptance criterion — while the receipt itself still lands in the
repository's history as the card requires. The evidence commit is therefore local-only at
handoff and is listed in the card's completion metadata rather than being pushed here (a
write to the remote from an unattended session is exactly what the policy refuses).

---

## 5. Hong Kong host — backup before anything was touched

Host `119.28.7.15` (`VM-0-6-ubuntu`), app root `/home/ubuntu/atoms-demo`. Identity was
printed on every session before it acted (`hostname`). The host has **no git checkout**
(no `.git` in the app root), so source travels as a tarball — this is the established
method on this host, documented in `docs/evidence/m5-deploy.log` §1 and
`docs/evidence/m6-README.md` §6 ("git pull from the card is not applicable to this host").

Compose topology at backup time, observed not assumed:

```
SERVICE    STATUS                   PORTS
app        Up 13 hours (healthy)   127.0.0.1:3000->3000/tcp
caddy      Up 33 hours             0.0.0.0:80->80/tcp, 0.0.0.0:443->443/tcp
postgres   Up 31 hours (healthy)   127.0.0.1:5432->5432/tcp      image postgres:16-alpine
database atoms_demo (user atoms)    AUTO_MIGRATE=1  MIGRATIONS_DIR=/app/drizzle
```

### 5.1 Backup files

```
/home/ubuntu/backups/atoms_demo_pre-T1-07_20261217T084857.dump
   pg_dump -Fc, custom format, taken from inside the running container
   244,453 bytes
   sha256 d3eb362a096005dd0a4f1965525e23f6873abf46d65f24e1da4d4229caa5901d

/home/ubuntu/backups/atoms-demo-src-pre-T1-07_20261217T084857.tar.gz
   whole app tree (excluding node_modules/ and .next/), the rollback material
   5,934,828 bytes
   sha256 d068d844312f93b1f88672be2d7334a291ff4d85618eecdd61f5bd88ef6a36b3
```

### 5.2 How the dump was verified (not "it exited 0")

Two independent checks, both against the file itself:

1. **Structure.** `pg_restore -l` over the archive lists 6 `TABLE DATA` entries — the
   five historical tables plus Drizzle's own migration bookkeeping — and 33 numbered
   entries in total:

```
3508; 0 16387 TABLE DATA drizzle __drizzle_migrations atoms
3509; 0 16395 TABLE DATA public messages atoms
3510; 0 16404 TABLE DATA public projects atoms
3511; 0 16416 TABLE DATA public versions atoms
3512; 0 16429 TABLE DATA public workspaces atoms
3513; 0 17328 TABLE DATA public publications atoms
```

2. **Row counts read out of the archive.** `pg_restore -a -f -` streams the data as SQL;
   the `COPY` blocks were counted per table. This is the archive's own content, not the
   live database:

```
BACKUP_FILE_ROWS messages     = 498
BACKUP_FILE_ROWS projects     = 157
BACKUP_FILE_ROWS publications = 24
BACKUP_FILE_ROWS versions     = 313
BACKUP_FILE_ROWS workspaces   = 62
```

Those five numbers are the row-count baseline that §7 compares against after the deploy.
The temporary container-side copy used for these two checks was removed afterwards
(`/tmp/t107_backup_verify.dump`; the transcript ends with `ls` finding nothing and
`(container temp copy confirmed absent)`).

---

## 6. Deploy of `c551813`

### 6.1 The tree that travelled

```
$ git ls-files -z | tar --null -T - -cf atoms-t107.tar     # in the repo, master @ c551813
entries  : 412       (== the tracked-file count the audit reported)
size     : 18,944,000 bytes
sha256   : 04b06389f16beeccd1f4f3cbee07abf56b328cab4883b96b34ff4b8b460c7272
scp      : ubuntu@119.28.7.15:/tmp/atoms-t107.tar
host sha : 04b06389f16beeccd1f4f3cbee07abf56b328cab4883b96b34ff4b8b460c7272   (identical)
```

`git ls-files` is what makes this safe: the archive can only contain files **tracked at
HEAD**, so `.env`, `node_modules`, `.next` and anything workstation-local cannot leak in,
and the host's own `.env` is never part of the transfer.

The tarball was checked for the payload before shipping: it carries
`drizzle/0002_tier1_project_records.sql` and `src/lib/db/records.ts`, i.e. the feature
this card is delivering.

### 6.2 Extract and rebuild

```
host  : VM-0-6-ubuntu   identity printed before acting
cd /home/ubuntu/atoms-demo && tar xf /tmp/atoms-t107.tar
  -> drizzle/0002_tier1_project_records.sql   925 bytes
  -> src/lib/db/records.ts                  24,603 bytes
  -> src/components/workspace/DataPane.tsx  18,924 bytes
  -> drizzle/meta/_journal.json references 0002_tier1_project_records
nohup docker compose up -d --build app > /tmp/t107-build.log 2>&1 < /dev/null &
```

The build was started detached with stdin redirected, because the link to this host
dropped twice during the session (`kex_exchange_identification: read: Connection reset
by peer`, twice, plus one `Connection timed out`). The extract had to be re-issued: the
first two attempts died before `tar` ran, confirmed by checking the three new files
after each attempt — none of them existed, so no half-extracted tree was left behind.
On the third attempt the extract completed and the files above were confirmed present.

Build result, from the host-side log:

```
 app  Built
 Container atoms-demo-postgres-1  Running
 Container atoms-demo-app-1  Recreate
 Container atoms-demo-app-1  Recreated
 Container atoms-demo-postgres-1  Waiting  ->  Healthy
 Container atoms-demo-app-1  Starting  ->  Started
```

Only the `app` service was rebuilt. `postgres` and `caddy` containers were not removed,
recreated or restarted. No container was force-deleted at any point.

```
image before : atoms-demo-app f1abe16f039e   (13 hours old)
image after  : atoms-demo-app sha256:beb0472dbdeadcc45b4a06190736dadd72d6208d829f64d3aceaf6c66a02101f
               (previous release kept as atoms-demo-app:pre-s15-12 = 1dd07a24…)
```

The image id changing is the evidence that the build really consumed the new tree rather
than reusing a cached image.

### 6.3 Host `.env` untouched

```
.env  747 bytes  mtime 2026-12-16 05:14:45.311040631 +0800    (unchanged by this deploy)
```

It is gitignored on both sides and is not part of the tarball, so the host keeps its own
secrets and knobs (`AUTO_MIGRATE=1` among them).

---

## 7. Post-deploy verification

### 7.1 Health, through Caddy on the public port

Before (recorded in §1): `"tables":5`. After:

```json
{"status":"ok","service":"atoms-demo","version":"0.1.0","mode":"live","agentRuntime":"direct","mockLlm":false,"db":{"driver":"postgres.js","ok":true,"latencyMs":1,"tables":6,"error":null},"guardrails":{"llmEnabled":true,"maxConcurrentRuns":4,"dailyTokenLimit":2000000},"uptimeSeconds":101,"timestamp":"2026-12-17T00:55:03.323Z","requestId":"1bffc157-9f48-42b6-b87a-1f09aecdc14a"}
```

`"tables":6`, `"ok":true`, latency 1 ms. A second probe minutes later returned
`"ok":true`, `"tables":6`, `"uptimeSeconds":154` — the process stayed up across the two
probes rather than flapping.

### 7.2 Tables

```
messages
project_records      <- new
projects
publications
versions
workspaces
```

`information_schema` count in the app schema: **6**.

### 7.3 The five historical tables lost nothing

| table | before deploy | after deploy | delta |
|---|---|---|---|
| projects | 157 | 157 | 0 |
| versions | 313 | 313 | 0 |
| messages | 498 | 498 | 0 |
| workspaces | 62 | 62 | 0 |
| publications | 24 | 24 | 0 |

The "before" column is the pre-deploy `count(*)` **and** independently the per-table row
count read out of the backup archive (§5.2). The "after" column is `count(*)` on the live
database after the rebuild.

### 7.4 `project_records` exists and is the expected shape

```
                     Table "public.project_records"
   Column   |           Type           | Nullable | Default
------------+--------------------------+----------+---------
 id         | text                     | not null |
 project_id | text                     | not null |
 scope      | text                     | not null |
 collection | text                     | not null |
 data_json  | jsonb                    | not null |
 created_at | timestamp with time zone | not null | now()
 updated_at | timestamp with time zone | not null | now()
Indexes:
    "project_records_pkey" PRIMARY KEY, btree (id)
    "project_records_project_scope_collection_created_idx" btree (project_id, scope, collection, created_at DESC)
Check constraints:
    "project_records_collection_check" CHECK (collection ~ '^[a-z0-9_-]{1,40}$'::text)
    "project_records_scope_check" CHECK (scope = ANY (ARRAY['preview'::text, 'public'::text]))
Foreign-key constraints:
    "project_records_project_id_projects_id_fk" FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
```

Row count: **0** — it is a new table, and the additive migration did not backfill or
touch the existing rows.

### 7.5 The migration really ran, and only the additive one applied

```
$ docker compose logs app | grep -i migrat
[atoms] drizzle migrations applied from /app/drizzle

$ select id, hash, created_at from drizzle.__drizzle_migrations order by id
1|02a66aee88128003efa188ea87c8ff7d0fc86f8d8db3f262aba7ed1c08c5c584|1797348269891
2|9413e76fa3824ef77ffc8f031d6566f7ce43a79722353ec21a1e6da14b3cf64f|1797399376105
3|ad8caeeca63da377b56f44797a68a45c102dbdab0e5fdc3cff647a9a6267aa94|1797442324743
```

Three journal entries: the two historical migrations plus the new
`0002_tier1_project_records`, applied at container start by `AUTO_MIGRATE=1`. The
migration is additive by construction (new table + indexes + constraints only).

### 7.6 Raw transcripts

The two blocks above are quoted for readability; the untruncated command transcripts are
archived beside this file so a reviewer can check them without re-running anything:

```
docs/evidence/tier1-07-verify.log   80 lines  post-deploy verification (health through Caddy,
                                               compose ps, table list, six row counts,
                                               \d project_records, drizzle journal, app image,
                                               host .env stat) with every command echoed
docs/evidence/tier1-07-backup.log   48 lines  backup verification (both files + sizes + sha256,
                                               src tarball entry count, pg_restore -l TOC,
                                               row counts read out of the archive, temp-copy removal)
```

Both were produced with `set -x` on the host, so the values in this receipt can be traced
to the command that produced them.

### 7.7 Re-check at handoff (same process, nothing drifted)

A final read-only pass immediately before this card was handed to review, so the numbers
above are not only post-deploy but still true at handoff:

```
$ ssh ubuntu@119.28.7.15 'cd /home/ubuntu/atoms-demo && hostname && date -Is && for t in ...; do ...'
VM-0-6-ubuntu
2026-12-17T09:11:08+08:00
projects=157
versions=313
messages=498
workspaces=62
publications=24
project_records=0
```

Simultaneously, `GET http://119.28.7.15/api/health` returned `"tables":6`, `"ok":true`,
`"uptimeSeconds":1043` — the same app process as the 08:56 probe (§7.1), i.e. no restart
and no re-migration happened in between, and the row counts are still the pre-deploy
values.

---

## 8. Honest limits and disclosures

1. **The push was executed by the supervisor, not by this worker.** §4.1–4.2: this worker's
   attempt was refused by the approval policy (once, no alternate route, `approvals.*`
   untouched); the supervisor ran the same command with the user present, and the result is
   re-verified here by a fresh `git ls-remote` rather than by repeating the supervisor's
   message.
2. **The evidence commit is local-only.** §4.3: it sits on top of `c551813` so that
   `origin/master` still equals the merge commit, which is what the acceptance criterion
   requires. Its hash is recorded in the card's completion metadata; pushing it is a
   supervisor action if the repository is to carry the receipt on the remote.
3. **The link to the host is flaky.** Three connection-level failures during the session
   (two `kex_exchange_identification: read: Connection reset by peer`, one
   `Connection timed out`). Each retry was preceded by a state check, and the one
   command that could have left a partial result (`tar xf`) was proven not to have run
   before it was re-issued.
4. **`pg_restore -l -` (stdin) is not supported by this PG 16 build** — the archive was
   inspected by copying it into the postgres container and reading it there
   (`pg_restore -l`, `pg_restore -a -f -`), then removing the copy.
5. **`gitleaks` is not installed on the workstation**; the audit log states this
   explicitly instead of substituting silently. Coverage argument is in §2.
6. **Scope untouched:** `feat/tier2-fullstack-sandbox` was not checked out, `atoms_tier2_poc`
   was not touched, no v1.6 tag was created, and
   `99_敏感本地文件_勿入库/account.txt` was never opened or copied.
7. **Functional acceptance of the new feature over the public URL is not this card's
   scope** — it is T1-08a (`t_2d876839`, backend-audit). This receipt proves the
   deployment and the data-preservation half of T1-D8 only.
