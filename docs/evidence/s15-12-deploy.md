# S15-12 — production backup, additive migration, deploy and verification

Host: `ubuntu@119.28.7.15` (Tencent Cloud, `VM-0-6-ubuntu`), reached with the
`~/.ssh` key. **`account.txt` was never opened, printed or copied** — it lives at
`F:\hand\技术文档\temp\99_敏感本地文件_勿入库\account.txt` and plays no part in this run.

Deploy root: `~/atoms-demo` (compose project `atoms-demo`: `app` + `caddy` +
`postgres`). Database: `atoms_demo`, role `atoms`.

## 1. Backup before anything was touched

| # | What | File | Size | sha256 |
|---|---|---|---|---|
| ① | PostgreSQL, `pg_dump -Fc`, taken before the first S15-12 deploy | `~/backups/atoms_demo_pre-deploy_S15-12_20261216T181844.dump` | 154,524 B | `4514b5f989514f58ed0481ec16087fc89cc5ebf849239bf486249350ed11e450` |
| ② | PostgreSQL, before the second deploy (a11y redeploy) | `~/backups/atoms_demo_pre-S15-12b_20261216T200235.dump` | 172,901 B | `6c753b217a9e85e724403cd54a1643bae3ea81866159f379c61e18ac1728afcb` |
| ③ | Source tree, before the first deploy | `~/backups/atoms-demo-src-pre-S15-12_20261216T181934.tar.gz` | 4,992,672 B | — |
| ④ | Source tree, before the second deploy | `~/backups/atoms-demo-src-pre-S15-12b_20261216T200301.tar.gz` | 5,920,188 B | — |

Archive index of backup ① (`pg_restore -l`), i.e. the **baseline before the
migration**:

```
; Archive created at 2026-12-16 10:18:44 UTC
3492; 0 16387 TABLE DATA drizzle __drizzle_migrations atoms
3493; 0 16395 TABLE DATA public messages atoms
3494; 0 16404 TABLE DATA public projects atoms
3495; 0 16416 TABLE DATA public versions atoms
3496; 0 16429 TABLE DATA public workspaces atoms
```

Four public tables = `messages`, `projects`, `versions`, `workspaces`; no
`publications`. That is the pre-migration baseline.

## 2. Deploy

```
cd ~/atoms-demo && docker compose up -d --build app
```

The app container runs `drizzle-kit migrate` on start (the entrypoint), so the
migration is *additive and idempotent*: it creates `publications` and its
indexes/FKs, and never touches the four existing tables.

Images on the host after both deploys:

```
atoms-demo-app:latest        f1abe16f039e   2026-12-16 20:03:50 +0800   (S15-12 + a11y fix)
atoms-demo-app:pre-s15-12    1dd07a2431eb   2026-12-16 10:05:19 +0800   (rollback target)
```

## 3. Verification

`/api/health` (from the host, and again from the workstation over the public
URL):

```json
{"status":"ok","service":"atoms-demo","version":"0.1.0","mode":"live",
 "agentRuntime":"direct","mockLlm":false,
 "db":{"driver":"postgres.js","ok":true,"latencyMs":1,"tables":5,"error":null},
 "guardrails":{"llmEnabled":true,"maxConcurrentRuns":4,"dailyTokenLimit":2000000}}
```

Tables present after the migration:

```
messages,projects,publications,versions,workspaces
```

### 3.1 Historical data integrity — proved against the backup, not by eye

Backup ① was restored into a **scratch database on the same instance**
(`atoms_verify_s1512`), then every primary key of the four baseline tables was
compared with production:

| table | rows in the pre-deploy dump | rows in production | pre-deploy rows missing in production | new rows since |
|---|---|---|---|---|
| projects | 79 | 83 | **0** | 4 |
| versions | 164 | 174 | **0** | 10 |
| workspaces | 33 | 35 | **0** | 2 |
| messages | 287 | 301 | **0** | 14 |

The comparison was a set difference over the full id list (`comm -23`), not a row
count: zero baseline rows disappeared, and the extra rows are exactly the projects
/ versions / workspaces / messages the acceptance run itself created afterwards.
The scratch database was dropped afterwards (only `atoms_demo` + template
databases remain).

### 3.2 Rollback is an image rollback only

`publications` is a **new, additive** table: backup ① (taken before the migration)
does not contain it, and the running app writes only to it for publish state. Going
back to `atoms-demo-app:pre-s15-12` therefore reverts the *code* only — the table
and its rows stay where they are, and the previous image simply does not read them.
No destructive migration ever ran, so no `DOWN` step exists to undo the schema.

## 4. Known environment limitation found by this run (not an app defect)

The `↓ Export Project` button does everything up to the last step: the trusted click
fires, `GET /api/projects/<id>/export` answers 200, Chrome begins the blob download
and reports **5733 bytes received** — and then the download never leaves
`inProgress`, and no file is written to the download directory:

```
downloads observed by the browser: [{"filename":"…-remix-v1.zip","state":"inProgress","receivedBytes":5733}]
```

A **control probe with no app code involved** — a 26-byte `text/plain` blob created
by the page itself, same Chrome binary and flags — behaves identically
(`docs/evidence/s15-12-download-control.log`):

```
control download events: [{…"state":"inProgress","received":26}, …]
control download dir: []
```

So *no* browser download finalises on this workstation (the corporate endpoint
agent is installed as a force-installed extension in both Chrome and Edge, and its
web filter also refuses the public IP outright — `net::ERR_BLOCKED_BY_CLIENT` while
`curl` from the same shell returns 200). The archive itself is still verified end to
end: the same endpoint returned 5732 bytes to the page, and
`docs/evidence/s15-12-export-sample.zip` unzips to
`app.js / index.html / styles.css / ARCHITECTURE.md / README.txt` with
`index.html` a standalone document and an 830-character `README.txt`
(`docs/evidence/s15-12-export-sample-listing.txt`).

The acceptance log keeps those two items as FAIL on purpose — that is the honest
record of what the download plumbing did.
