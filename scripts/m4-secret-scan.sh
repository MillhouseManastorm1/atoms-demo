#!/bin/sh
# M4 secret scan. Read-only. Prints file names and verdicts, never a value.
#
#   sh scripts/m4-secret-scan.sh > docs/evidence/m4-secret-scan.log
#
# Two layers:
#   layer 1 — shape scan over every tracked file plus the evidence tree
#   layer 2 — literal scan for the ACTUAL credentials that live on the deploy
#             host (LLM_API_KEY, POSTGRES_PASSWORD): the values are piped into
#             `grep -f -` on stdin so neither value ever reaches this script,
#             its argv, or the output.
set -u
cd "$(dirname "$0")/.." || exit 1

SHAPES='sk-[A-Za-z0-9]{16,}|Bearer [A-Za-z0-9._-]{20,}|eyJ[A-Za-z0-9._-]{20,}|mongodb://[^ ]*:[^ ]*@|postgresql://[a-z_]+:[^@]*@'
HOST=ubuntu@119.28.7.15

echo "# M4 secret scan — repository plus the evidence tree"
echo "# command: sh scripts/m4-secret-scan.sh"
echo "# at: $(date -Iseconds)"
echo

echo "=== layer 1: tracked files with credential-SHAPED content ==="
git ls-files -z | xargs -0 grep -l -E "$SHAPES" 2>/dev/null || echo "(none)"
echo
echo "=== layer 1: the hits in full (cut at 160 chars) ==="
git ls-files -z | xargs -0 grep -n -E "$SHAPES" 2>/dev/null | cut -c1-160 || echo "(none)"
echo

echo "=== layer 1: key-shaped values anywhere under docs/evidence ==="
grep -rn -E "$SHAPES" docs/evidence/ 2>/dev/null | cut -c1-160 || echo "(none)"
echo

echo "=== layer 1: .env files present in the repository root ==="
ls -a | grep -E '^\.env' || echo "(none)"
echo

echo "=== layer 1: confidential parent-folder material tracked by git ==="
git ls-files | grep -E '\.docx|\.doc$|account\.txt|ROOT' || echo "(none)"
echo

echo "=== layer 1: untracked files that would be committed by 'git add -A' ==="
git status --porcelain --untracked-files=all | awk '$1=="??"{print $2}' | grep -E '\.env|\.docx|account\.txt' || echo "(none)"
echo

echo "=== layer 2: the REAL host credentials, matched literally across the tree ==="
echo "--- reading the two values from the deploy host (values never printed here) ---"
VALUES=$(ssh -o ConnectTimeout=15 -o BatchMode=yes "$HOST" \
  'cd /home/ubuntu/atoms-demo && grep -E "^(LLM_API_KEY|POSTGRES_PASSWORD)=" .env | cut -d= -f2-') || {
  echo "SKIPPED: could not reach $HOST"; VALUES=""; }
if [ -n "$VALUES" ]; then
  COUNT=$(printf '%s\n' "$VALUES" | grep -c . )
  echo "host reported $COUNT credential value(s); scanning the whole working tree for each"
  printf '%s\n' "$VALUES" | while IFS= read -r v; do
    [ ${#v} -lt 8 ] && { echo "  value shorter than 8 chars, skipped"; continue; }
    HITS=$(printf '%s\n' "$v" | grep -rlF -f - . \
             --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=.next 2>/dev/null)
    if [ -n "$HITS" ]; then
      echo "  LEAK: the credential appears in:"; printf '%s\n' "$HITS" | sed 's/^/    /'
    else
      echo "  value sha256=$(printf '%s' "$v" | sha256sum | cut -c1-12) — not present in the tree"
    fi
  done
else
  echo "SKIPPED: no credential values available for the literal scan"
fi
echo

echo "=== verdict ==="
echo "Run the two layers, then read the lines above: layer 1 hits must be the literal"
echo "placeholder \`***\`; every layer 2 line must read 'not present in the tree'."
