#!/bin/sh
# M4 acceptance receipt. Read-only: every line is derived from a file in
# docs/evidence or from the live deployment. Nothing is written except stdout.
#
#   sh scripts/m4-receipt.sh > docs/evidence/m4-acceptance-receipt.log
set -u
cd "$(dirname "$0")/.." || exit 1
E=docs/evidence

say() { echo "=== $* ==="; }
# Several logs hold more than one run (a re-measurement appends), so always take
# the LAST RESULT line: that is the newest run of that gate.
last_result() { grep -o 'RESULT: .*' "$1" 2>/dev/null | tail -1; }

echo "# M4 acceptance receipt"
echo "# at: $(date -Iseconds)"
echo "# git HEAD at generation: $(git rev-parse --short HEAD) $(git log -1 --format=%s)"
echo "# (this artifact is committed one commit later, so HEAD moves by exactly that)"
echo "# worktree: $(git status --porcelain | wc -l) modified path(s)"
echo

say "item 1 — static gates"
printf '  typecheck : %s\n' "$(grep -o 'typecheck_exit=[0-9]*' "$E/m4-typecheck.log" 2>/dev/null || echo 'MISSING')"
printf '  vitest    : %s\n' "$(grep -o 'vitest_exit=[0-9]*' "$E/m4-vitest.log" 2>/dev/null || echo 'MISSING')"
grep -E "^ +Test Files|^ +Tests " "$E/m4-vitest.log" 2>/dev/null | sed 's/^/  /'
echo

say "item 2 — the showcase seed came out of the real pipeline"
sed -n '3,20p' src/lib/seed/crewboard.ts | grep -E 'deployment|runtime|build run|polish run|evidence' | sed 's/^ *\* *//; s/^/  /'
printf '  seed gate      : %s\n' "$(last_result "$E/m4-seed.log")"
printf '  seedcheck gate : %s\n' "$(last_result "$E/m4-seedcheck.log")"
printf '  stored chain   : %s version row(s) in m4-seed-versions.tsv\n' "$(wc -l < "$E/m4-seed-versions.tsv")"
grep -E '^ \*   [123]  ' src/lib/seed/crewboard.ts | sed 's/^ \*  /  chain:/'
echo

say "item 3 — the three preset prompts, each run against the live model"
printf '  presets gate   : %s\n' "$(last_result "$E/m4-presets.log")"
printf '  chips in UI    : %s\n' "$(last_result "$E/m4-browser-presets.log")"
printf '  preset 1 in UI : %s (after a real LLM timeout + Retry)\n' "$(last_result "$E/m4-browser-presetrun-retry.log")"
echo

say "item 4 — empty state and error state"
for f in m4-browser-empty m4-browser-fail m4-browser-retry; do
  printf '  %-18s: %s\n' "$f" "$(last_result "$E/$f.log")"
done
grep -o 'LLM request timed out after [0-9]*ms' "$E/m4-browser-presetrun.log" | head -1 | sed 's/^/  timeout card   : /'
echo

say "item 5 — Visual Edit, chip form"
printf '  runs in the log: %s, of which ALL PASS: %s\n' \
  "$(grep -c '^# M4 browser gate' "$E/m4-browser-visual.log")" \
  "$(grep -c 'RESULT: ALL PASS' "$E/m4-browser-visual.log")"
grep -o '"trigger":"visual_edit"' "$E/m4-browser-visual.log" | head -1 | sed 's/^/  wire  : /'
grep -o '"selector":"[^"]*"' "$E/m4-browser-visual.log" | head -1 | sed 's/^/  picked: /'
echo

say "item 6 — the 45-second review path"
grep -E "PASS +the whole review path" "$E/m4-browser-path45.log" | sed 's/^/  /'
grep -c "^# M4 browser gate" "$E/m4-browser-path45.log" | sed 's/^/  runs in this log: /'
echo

say "item 7 — evidence discipline"
printf '  secret scan layer 2:\n'
sed -n '/layer 2/,$p' "$E/m4-secret-scan.log" | grep -E 'not present|LEAK' | sed 's/^/  /'
printf '  database residue after the card: %s\n' "$(grep -o 'AFTER [0-9|]*' "$E/m4-db-cleanup-final.log" | tail -1)"
printf '  orphans: %s\n' "$(sed -n '/orphans/,$p' "$E/m4-db-cleanup-final.log" | tail -1)"
echo

say "deployed build"
echo "  image:  $(ssh -o ConnectTimeout=15 -o BatchMode=yes ubuntu@119.28.7.15 'docker inspect atoms-demo-app-1 --format "{{.Image}}"' 2>/dev/null | cut -c1-26 || echo 'unreachable')"
echo "  health: $(curl -s -m 15 http://119.28.7.15/api/health 2>/dev/null | cut -c1-120 || echo 'unreachable')"
echo

say "every RESULT line in the tree"
for f in "$E"/m4-seed.log "$E"/m4-seedcheck.log "$E"/m4-presets.log "$E"/m4-browser-*.log; do
  line=$(grep -o 'RESULT: .*' "$f" 2>/dev/null | tail -1)
  [ -n "$line" ] && printf '  %-38s %s\n' "$(basename "$f")" "$line"
done
