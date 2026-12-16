# S15-12b — Source Export ZIP: verdict on the two S15-12 acceptance failures

Task: `t_3992af01` · Date: 2026-12-16 · Author: backend-forge
Production under test: `http://119.28.7.15` (same Caddy, driven over the SSH forward
`127.0.0.1:80` because the endpoint agent blocks the browser's request to the bare IP).

## 1. The question

The S15-12 public acceptance run ended `65 passed / 2 failed`. Both failures were in §11
(Source Export ZIP), and the same log also said the endpoint itself answered correctly:

```
FAIL  Chrome reported the export download as completed — [{... "state":"inProgress","receivedBytes":5733}]
FAIL  A ZIP actually landed in the download directory — path=null
....  download never completed on disk; the same endpoint returned 5732 byte(s) to the page instead
PASS  ZIP 5732 bytes / index.html at the root / README.txt present / the archive unzips into openable files
```

## 2. Verdict

**NOT a product defect.** The export endpoint produces a correct, complete Source Export
ZIP; the download simply never reached `completed` in the harness' browser. Root cause:
Chrome does not finalise a blob download inside an **incognito** window under
`Browser.setDownloadBehavior`.

Both original assertions are therefore kept exactly as written — they are not deleted,
relaxed or inverted — and both now **PASS** with their own evidence (download state
`completed` and a real file on disk whose byte count equals the downloaded byte count).

## 3. How that was decided (measurement, not opinion)

### 3.1 Environment probe, no app code involved

`scripts/s15-12b-download-probe.mjs` → `docs/evidence/s15-12b-download-probe.log`

The probe fires a **5732-byte blob created by the page itself** (the exact size the real
export returned in S15-12) in four browser configurations, same flags as the acceptance run:

| # | Browser flavour | Download path | Final state | File on disk |
|---|---|---|---|---|
| A | incognito | Hermes TMPDIR | `inProgress` (5732/5732 bytes received) | nothing |
| B | incognito | `C:/Users/PC/Downloads/…` | `inProgress` | nothing |
| C | fresh **non-incognito** profile | Hermes TMPDIR | **`completed`** | **5732 bytes** |
| D | fresh **non-incognito** profile | `C:/Users/PC/Downloads/…` | `canceled` | nothing |

- A and B reproduce the S15-12 failure byte for byte (same `inProgress` state, same full
  byte count, nothing written) **with no app code in the loop** — so the failure follows the
  browser configuration, not the export implementation.
- C proves the workstation *can* finalise exactly this download once the window is not
  incognito.
- D shows the operator's own `Downloads` directory is not writable for a Chrome download on
  this host (a corporate endpoint agent), which is why the harness deliberately downloads
  into its own temp directory.

### 3.2 Full chain re-run with the fix

`docs/evidence/s15-12b-acceptance-rerun.log`

```
Chrome A mode: headed-incognito
Chrome B mode: headed-fresh-profile
PASS  Chrome reported the export download as completed — [{... "state":"completed","receivedBytes":5733}]
PASS  A ZIP actually landed in the download directory — path=...\crewboard-2026-internal-talk-tracker-remix-v1.zip
PASS  The ZIP on disk is the file Chrome downloaded — disk=5733 download=5733
PASS  ZIP is a non-trivial archive — bytes=5733
PASS  ZIP contains index.html at the root — ["app.js","index.html","styles.css","ARCHITECTURE.md","README.txt"]
PASS  The archive unzips into files a browser can open without the app — [...]
=== SUMMARY: 68 passed, 0 failed ===
```

68 (not 65) because exactly one check was **added** — "The ZIP on disk is the file Chrome
downloaded" (on-disk bytes == `Browser.downloadProgress.receivedBytes`). No check was removed.

## 4. What changed in the harness

All in `scripts/s15-12-acceptance.mjs`; product code untouched.

| Line | Change | Why |
|---|---|---|
| `:218` | `Browser` takes an `incognito` flag; the author browser `A` runs incognito (`:834`), the visitor/download browser `B` runs a fresh non-incognito profile | only the browser that downloads had to change (probe A/B/C: incognito never finalises the blob). Whether incognito *plus* focus emulation would also finalise was not measured — the split is the configuration with a measurement behind it |
| `:265`–`:267` | `Page.bringToFront` + `Emulation.setFocusEmulationEnabled` at launch | a background/occluded window reports `visibilityState: 'hidden'`, and CDP-injected trusted clicks are then not delivered to the page — measured: `elementFromPoint` correctly returned the target button while 4 trusted clicks never fired its handler. With focus emulation the page reports `visible` and trusted input lands. This one line also removed the old "no download after the trusted click" fallback path. |
| `:64`, `:91` | `arg()` accepts `--name=value` as well as `--name value`; `--only=<stage>` added | `--only=export` needs it |
| `:741` | §11 extracted into `runExportZip(browser, projectId, opts)` | the ZIP assertions exist once and are shared by the full chain and the segment re-run — no second copy that could drift |
| `:776` | new check: on-disk bytes == download `receivedBytes` | proves the file on disk is the download, not a leftover |
| `:781`–`:791` | the endpoint fetch kept as a **diagnostic note only** (`DIAGNOSTIC — the download was not finalised on disk`); it no longer substitutes for the download checks | an archive fetched by `fetch()` must never turn a failed download green |
| `:1305` | `exportOnlyChain()` — `--only=export` | repeatable ZIP verification without publishing/unpublishing/remixing anything |
| `:1348` | `finish()` — shared epilogue (summary, failed list, log write, exit code) | used by both entry points |

## 5. Repeatable verification (one command)

```
cd F:/hand/技术文档/temp/demo
node scripts/s15-12-acceptance.mjs --only=export --out docs/evidence/s15-12b-export-rerun.log
```

Real output of the run recorded in this commit (`docs/evidence/s15-12b-export-rerun.log`):

```
PASS  A real project with a saved version is available to export — projectId=p_wdb81462b463_crewboard currentVersion=3
PASS  Export button is enabled on the seeded Crewboard project
PASS  Export button was clicked with a trusted mouse event — {"x":575,"y":564}
PASS  Chrome reported the export download as completed — [{... "filename":"crewboard-2026-internal-talk-tracker-v3.zip","state":"completed","receivedBytes":5703}]
PASS  A ZIP actually landed in the download directory — path=...\crewboard-2026-internal-talk-tracker-v3.zip
PASS  The ZIP on disk is the file Chrome downloaded — disk=5703 download=5703
PASS  ZIP is a non-trivial archive — bytes=5703
PASS  ZIP contains index.html at the root / README.txt / unzips into openable files
=== SUMMARY: 12 passed, 0 failed ===
```

It only needs the SSH forward (`ssh -L 80:127.0.0.1:80 ubuntu@119.28.7.15`) and does not
change publication state, so it can be re-run at will.

## 6. Adjacent finding from the same root cause (§6 clipboard)

The S15-12 run's 3-click copy path went red as soon as the browsers were re-launched
unattended, while the ZIP work was going on. Cause is the same hidden-window input problem,
plus one more measured fact:

- On this **plain-HTTP** origin `document.execCommand('copy')` only succeeds from a real
  trusted user gesture. Measured with `scripts/s15-12b-download-probe.mjs`'s sibling matrix:
  identical copy code returns `true` on a secure `about:blank` and `false` on the app origin
  without activation, for the minimal, the app-exact (`opacity:0`, 1px) and the opaque
  variants alike. So a synthetic `element.click()` can never satisfy it.
- With `Emulation.setFocusEmulationEnabled` the trusted click lands again and all three
  clipboard checks pass (`strategy: exec-command`, label `Copied`, `Ctrl+V` pastes the URL).

The product behaved correctly throughout: `src/lib/client/clipboard.ts` picked
`exec-command` as designed and the UI honestly reported `Copy failed — select the link`
when the browser refused. No product change was made.

## 7. Evidence artifacts in this commit

| File | Content |
|---|---|
| `docs/evidence/s15-12b-download-probe.log` | 4-config matrix, no app code — the cause |
| `docs/evidence/s15-12b-acceptance-rerun.log` | full chain re-run, 68 passed / 0 failed |
| `docs/evidence/s15-12b-export-rerun.log` | `--only=export`, 12 passed / 0 failed (repeatable) |
| `docs/evidence/s15-12b-zip-verdict.md` | this document |
| `docs/evidence/s15-12b-typecheck.log` | `npm run typecheck` → 0 errors |
| `docs/evidence/s15-12b-test.log` | `npm test` → 235 passed / 4 skipped (239) |
