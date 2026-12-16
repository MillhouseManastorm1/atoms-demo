# M6 — pre-launch QA fixes: what changed, and how each claim was checked

Source: `Atoms_Demo_上线前QA修复清单_v1.md` (pre-launch black-box QA of the deployed
build). Seven defects, all front-end; the API contract gained exactly one additive
shape (see §4). This file is the evidence index — every claim below points at a log
in this directory produced by a script in `scripts/`.

## 1. The seven fixes

| # | Defect | Fix | Where |
|---|---|---|---|
| P0#1 | optimistic bubble (`sending · this run is not committed yet`) and the finished run card stayed under the committed messages; switching project or `+ New project` carried them across, so a new project opened with the previous project's `Visual edit · h1` | a run that succeeded drops its card and its local message as soon as the committed transcript has been re-read; every switch / create / delete / remix / Home visit resets run + local messages + selection + streaming and **aborts** the in-flight request first | `src/components/WorkspaceApp.tsx` (`resetTransient`, `startRun`, `handleResolve`) |
| P0#2 | `CodePane` only ever showed the last committed snapshot, so the 8–30 s of generation was invisible even though the server streams `file.start` / `file.delta` / `file.end` | `src/lib/client/streaming.ts` folds the events into per-path content; `WorkspaceApp` buffers them and folds **once per 80 ms window**; `CodePane` renders the stream read-only, follows the file Alex is writing, announces `Alex is writing <path>…`, and disables Save / Discard until `version.created` clears it | `src/lib/client/streaming.ts`, `WorkspaceApp.tsx`, `src/components/workspace/CodePane.tsx` |
| P0#3 | no Engineer / Team control on either composer; Home submitted into the *currently open* project (hence a dropdown full of `Untitled project`); the `Engineer mode · single stage` badge could disagree with what ran | `ModeToggle` in both composers; Home creates a real project with the chosen mode and a title derived from the prompt, then runs on it; switching in the workbench persists through `PATCH /api/projects/:id`, which is the same field `POST /runs` reads | `src/components/ui.tsx`, `HomeView.tsx`, `chat/ChatPane.tsx`, `WorkspaceApp.tsx`, `src/app/api/projects/[id]/route.ts`, `src/lib/db/projects.ts` |
| P0#4 | three long Crewboard-only suggestions on every project, wrapping to four lines and squeezing the transcript to ~180 px at 720p | one horizontal scrollable row of ≤40-character pills; the model's own three (persisted with `version.created`) win, else Crewboard only on Crewboard, Crash Lab points at `Issue Report → Resolve`, everything else gets the generic three; Home uses three from-scratch examples | `src/lib/presets.ts`, `ChatPane.tsx`, `HomeView.tsx` |
| P1#5 | transcript opened at the top, newest reply and `Version N` card below the fold | `ref` + effect on project id / message count / local count / event count → `scrollTop = scrollHeight` | `ChatPane.tsx` |
| P1#6 | `Issue Report` card and the floating `+ Select element` button collided at 1280×720 | the toggle moves to the bottom-right and is not rendered at all while a runtime error is open | `src/components/workspace/PreviewPane.tsx` |
| P1#7 | details | `Mike · Team Leader` / `Alex · Engineer` (live card follows the newest `agent.switch`); Delete hidden on Home; `?p=<id>` keeps F5 on the project (unknown id falls back to the seed); version `0.1.0` incl. `/api/health`; `id`/`name` on the unnamed `select`/`textarea` | `ChatPane.tsx`, `WorkspaceApp.tsx`, `package.json`, `src/app/api/health/route.ts` |

## 2. Gates

| Gate | Result | Log |
|---|---|---|
| `npm run typecheck` | 0 errors | `m6-typecheck.log` |
| `npm test` | 111 passed, 4 skipped (DB integration needs a live PG) — 30 of them new | `m6-vitest.log` |
| `node scripts/m5-audit.mjs` | value-shaped secrets 0, personal data 0, literal hits adjudicated 1917/1917 | `m6-secret-audit.log` |

The new tests pin the state rules themselves, not the rendering:
`src/lib/client/__tests__/streaming.test.ts` (delta folding, `version.created` reset,
ignored batches must not churn state), `view-model.test.ts` (title derivation,
Mike/Alex labels, which suggestions belong to a project) and
`src/lib/__tests__/presets.test.ts` (chip priority, 40-character cap, Home examples).

## 3. Retest points (§3.4 of the QA list), run against the deployed build

`scripts/m6-qa.mjs`, CDP, one incognito context per phase, viewport 1280×720:

| §3.4 | Phase | Result | Log |
|---|---|---|---|
| 1 — first paint scrolled to `Version 3`, chips on one row, transcript keeps its height | `--phase first-paint` | 7/7 | `m6-qa-first-paint.log` |
| 2 — Crash Lab: zero overlap, live code while resolving, clean bubbles afterwards | `--phase crash-lab` | 13/13 | `m6-qa-crash-lab.log` |
| 3 — Home Team mode → named project → generation → F5 keeps it | `--phase home-team` | 18/18 | `m6-qa-home-team.log` |

Measured, not asserted from memory:

```
first paint : scrollTop=1111 = scrollHeight-clientHeight (1111); transcript 439 px at 720p;
              chips row height 40 px, 1 row, scrollable; version cards ["Version 2","Version 3"]
crash lab   : Issue Report at x=502 y=569 (480×136), Select-element toggle absent;
              resolve v1 -> v2; code lengths seen while running 916/277/649/1046/1132;
              note "Alex is writing index.html…"; bubbles after commit 0
home/team   : project p_6a0ee94b…, title "Interactive tip calculator with…", storedMode=team,
              badge=Team; recorded switches ["Mike · Team Leader","Alex · Engineer"], plan events 2,
              first file.start after Mike; F5 → same ?p=, same project, 2 messages, scrolled to bottom;
              workbench switch → storedMode=engineer, badge follows
```

Screenshots: `m6-01-first-paint.png`, `m6-02-crash-lab-after-resolve.png`,
`m6-03-home-team-run.png`, `m6-04-after-reload.png`.

## 4. The one additive contract change

`PATCH /api/projects/:id` with `{ "mode": "engineer" | "team" }` returns the same
body as `GET /api/projects/:id`. It exists so the workbench switch and the badge
cannot disagree with the mode the next `POST /runs` reads. Nothing else in the REST
surface changed; `version.created` now also carries `suggestions` **inside the
persisted message events** so the composer still has the model's follow-ups after a
reload (the live event already carried them).

## 5. Public path, verified separately

`scripts/m6-public-probe.mjs` (fetch + cookie jar, no browser) against
`http://119.28.7.15`:

```
health            : version 0.1.0, mode live, agentRuntime direct
run stream        : 5.8 s, {run.started:1, agent.switch:2, plan:1,
                            file.start:1, file.delta:48, file.end:1,
                            version.created:1, run.completed:1}
file.delta        : 788 characters, first delta 3231 ms after the request
version.created   : v2 with 3 suggestions, and the same 3 persisted with the message
```

`m6-public-probe.log`, 12/12 PASS.

## 6. Deployment receipt

```
tarball   : git ls-files at 6b3ec25 -> 230 entries,
            sha256 2df494f172544ffa7c5a9f9014dc370295baf824e54a51ccec741dce20de9cf4
host      : VM-0-6-ubuntu (119.28.7.15), /home/ubuntu/atoms-demo
image     : sha256:ebae9c6a4f5fd5a5fa3a24160d17f260a41a2f3a3724611884ea344268e0ad40
            created 2026-12-16T01:43:02Z
compose   : app healthy, caddy up, postgres healthy (postgres stays 127.0.0.1:5432)
.env      : 25 keys, MOCK_LLM=0 AGENT_RUNTIME=direct, LLM_MAX_TOKENS=16384,
            LLM_TIMEOUT_MS=120000 — unchanged by the deploy
```

The host has no git checkout, so the tree travelled as a `git ls-files` tarball and
was extracted before `docker compose up -d --build` — the same method as M5
(`m5-deploy.log` §1). "git pull" from the card is not applicable to this host.

## 7. One honest limit

The browser phases ran against `http://127.0.0.1:3111` — an SSH forward into the
same container (`ssh -L 3111:127.0.0.1:3000`) — because headless Edge on this
workstation refuses to load the public IP (`net::ERR_BLOCKED_BY_CLIENT` on the
Document, with and without `--no-proxy-server`; the workstation's proxy policy is
the cause, not the host). The public path is therefore evidenced by
`m6-public-probe.log` (HTTP + stream, 12/12) rather than by the screenshots, and
the screenshots are of the image that same probe measured — same container, same
image digest.
