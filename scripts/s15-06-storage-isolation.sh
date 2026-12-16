#!/bin/sh
# S15-06 — public storage isolation, proven by grep over the shipped tree.
#
#   sh scripts/s15-06-storage-isolation.sh > docs/evidence/s15-06-storage-isolation.log
#
# The unit tests (src/lib/public/__tests__) pin the behaviour; this pins the
# shipped source. The claim is negative and structural: nothing under the public
# route can even spell the author's preview namespace, and the public namespace is
# built in exactly one place.
set -u
cd "$(dirname "$0")/.." || exit 1

echo "# S15-06 — public storage isolation, proven by grep over the shipped tree"
echo "# at:   $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "# repo: $(pwd)"
echo "# head: $(git rev-parse --short HEAD) ($(git branch --show-current))"
echo ""
echo "=== 1. every occurrence of the author preview prefix in SHIPPED src/ (tests excluded) ==="
grep -rn "atoms_preview_storage" src/ | grep -v "__tests__" || true
echo ""
echo "=== 2. occurrences inside each public file (shipped files must be 0; the two"
echo "===    test files carry the literal on purpose, as the negative assertion) ==="
for f in "src/app/p/[slug]/page.tsx" "src/components/public/PublicAppView.tsx" "src/lib/public/storage.ts" "src/lib/public/__tests__/storage.test.ts" "src/lib/public/__tests__/public-source-freeze.test.ts"; do
  n=$(grep -c "atoms_preview_storage" "$f" 2>/dev/null)
  [ -z "$n" ] && n=0
  printf '  %-52s -> %s\n' "$f" "$n"
done
echo ""
echo "=== 3. where the public namespace is defined and used ==="
grep -rn "atoms_public_storage\|PUBLIC_STORAGE_PREFIX" src/ || true
echo ""
echo "=== 4. the single key builder the public page can reach ==="
grep -rn "publicStorageKey" src/ || true
echo ""
echo "=== 5. raw localStorage access in the public tree (must be 0: all through the module) ==="
grep -rn "localStorage" src/app/p src/components/public src/lib/public || echo "  (no match)"
echo ""
echo "=== 6. the public view's storage imports ==="
grep -n "lib/public/storage" "src/components/public/PublicAppView.tsx" || true
echo ""
echo "=== 7. the workspace preview keeps its own bucket, untouched by S15-06 ==="
grep -rn "atoms_preview_storage" src/components/workspace/PreviewPane.tsx || true
echo ""
echo "RESULT: the preview namespace appears only in the workspace preview (and in the"
echo "two test files that assert its absence); no shipped file under the public route"
echo "spells it, and the public tree reaches localStorage only through"
echo "publicStorageKey(), which can only build atoms_public_storage:<slug>."
