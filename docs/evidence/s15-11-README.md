# S15-11 — branch push and final audit confirmation

Batch C step 1 and 2 of the handoff document (`§四.2`): push `feat/phase2-publish-memory`
to `origin`, then re-run the full-history secret audit and confirm `ALL PASS` without
committing an untrimmed (bloated) audit log into the repository.

## 1. Push

```
$ git -c credential.helper= -c credential.helper=store push origin feat/phase2-publish-memory
To https://github.com/MillhouseManastorm1/atoms-demo.git
   84b130b..851403e  feat/phase2-publish-memory -> feat/phase2-publish-memory
exit 0
```

The four commits the handoff names, as they exist on the branch tip that was pushed:

| commit | subject |
| :-- | :-- |
| `471d4ed` | S15-08: public Remix in Workbench with CSRF, 20/h IP limiter, dual-branch workspace and 15-project cap |
| `90acc18` | S15-09: Source Export ZIP (fflate) with ASCII Content-Disposition, traversal guard and CodePane button |
| `b6894c1` | S15-10: UI and a11y polish (Plan badge, chips scrollbar, named form controls, PublishPopover project reset) |
| `851403e` | S15-10: Batch B closing evidence (HTTP E2E 44/44, Chrome CDP 16/16, 239 tests, prod build) |

Post-push receipt, verbatim:

```
$ git -c credential.helper= -c credential.helper=store ls-remote origin refs/heads/feat/phase2-publish-memory
851403e90d1429ab6d6793f0df24ff67d2a3f3e4	refs/heads/feat/phase2-publish-memory
```

Nothing else on the remote moved — the same `ls-remote origin` run reports:

```
851403e90d1429ab6d6793f0df24ff67d2a3f3e4	refs/heads/feat/phase2-publish-memory
26bb50761f85aa549d148ffcaaeb8a4160fafc7b	refs/heads/master
cd5b6227503a950e1f370d6a2599f25d30e98385	refs/tags/v1.0-submission
26bb50761f85aa549d148ffcaaeb8a4160fafc7b	refs/tags/v1.0-submission^{}
```

`master` is still `26bb507`, the annotated tag object of `v1.0-submission` still points at
`26bb507`, no force-push was used and no history was rewritten.

## 2. Final audit

`node scripts/m5-audit.mjs --out <path outside the repository>` at `HEAD = 851403e` with a
clean worktree (42 commits on all refs, 325 tracked files):

```
=== verdict ===
  PASS  value-shaped secrets: 0 hit(s)
  PASS  personal-data identifiers (name/phone shapes) in worktree + history: 0 hit(s)
  PASS  literal-pattern hits fully adjudicated: 371901/371901
  PASS  no forbidden path in the complete path history (0 found)
  PASS  RESULT: ALL PASS
```

Process exit code `0`, wall time 65 s. Adjudication breakdown of the 371,901 literal hits:
205,301 documentation prose with no value · 130,039 env-var-name-only · 13,447
pattern-description prose · 17,984 placeholder value · 642 source code referencing a
variable name · 4,488 word-boundary false positive · **0 unadjudicated**.

The untrimmed log is kept outside the repository:

```
F:\hand\技术文档\temp\_m5audit-out\s15-11-audit-full.log
  29,122 lines, 9,523,856 bytes
  sha256 e22cdef056eb69363e75ef5dfc5189488e6fd665e0b9f0f05d9410578b978e10
```

## 3. Credentials

The token was read by git itself from the user-level credential store. It was not printed,
not echoed by any command, and not written into `.git/config` or any other file. The
credential helper is reset per invocation (`-c credential.helper= -c credential.helper=store`)
because the Git for Windows helper selector otherwise blocks for ~60 s. No credential value
appears in this document, the audit log, or any artifact of this card.

## 4. Disclosures

1. **`s15-11-audit.log` is trimmed, and says so in-line.** `scripts/m5-audit.mjs` section 1
   runs `git grep` over the whole working tree; every evidence log committed in an earlier
   milestone matches the literal pattern (the logs discuss secret handling and quote the
   pattern they searched for). Publishing those matched lines is what previously took
   `m5-secret-audit.log` from ~1.3k to 29,112 lines. The committed copy therefore keeps the
   header, section 0, sections 2–7 and the verdict byte-for-byte and replaces section 1's
   28,919 matched lines with a count plus a note naming the untrimmed file. The transformation
   is a checked-in generator, `scripts/s15-11-evidence.mjs`, not a hand edit.
2. **This evidence commit is local-only, created *after* the push.** Committing it first would
   have changed the pushed tip, and the card requires the remote ref to be exactly `851403e`.
   So the order was: audit → push → verify `ls-remote` → write and commit this evidence. The
   local `feat/phase2-publish-memory` tip is therefore one commit ahead of `origin`; it contains
   no code, only these three files, and it rides into `master` with the S15-12 merge.
3. **`docs/evidence/m5-secret-audit.log` was not touched.** It stays at its committed
   `26bb507` content (1,503 lines). The audit run wrote only to the outside path above, so no
   bloated log was committed into any branch.
4. **`gitleaks` is not installed on this host** and nothing was installed for it. The audit
   states this itself in section 7 and records what substitute coverage it provides (full-commit
   content scan, value-shaped scan over worktree *and* history, per-hit adjudication).

## 5. Reproduce

```sh
# 1. audit at the pushed tip, log outside the repository
node scripts/m5-audit.mjs --out "F:/hand/技术文档/temp/_m5audit-out/s15-11-audit-full.log"

# 2. the committed copy (drops section 1's matched lines only; refuses if the shape changes)
node scripts/s15-11-evidence.mjs \
  --full "F:/hand/技术文档/temp/_m5audit-out/s15-11-audit-full.log" \
  --out  docs/evidence/s15-11-audit.log \
  --note-path "F:\\hand\\技术文档\\temp\\_m5audit-out\\s15-11-audit-full.log"

# 3. the push and its receipt
git -c credential.helper= -c credential.helper=store push origin feat/phase2-publish-memory
git -c credential.helper= -c credential.helper=store ls-remote origin refs/heads/feat/phase2-publish-memory
```
