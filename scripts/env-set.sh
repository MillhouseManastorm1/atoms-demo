#!/bin/sh
# Idempotent .env key upsert for the deployed container.
# Usage: sh env-set.sh KEY=VALUE [KEY=VALUE ...]
# Runs on the Linux host; rewrites only the named keys, keeps everything else.
set -eu

ENV_FILE="${ENV_FILE:-/home/ubuntu/atoms-demo/.env}"
[ -f "$ENV_FILE" ] || { echo "missing $ENV_FILE" >&2; exit 1; }

FROM_FILE=""
if [ "${1:-}" = "--from-file" ]; then
  FROM_FILE="$2"
  shift 2
  [ -f "$FROM_FILE" ] || { echo "missing $FROM_FILE" >&2; exit 1; }
fi

TMP="$(mktemp)"
cp "$ENV_FILE" "$TMP"
chmod 600 "$TMP"

upsert() {
  key="$1"
  val="$2"
  if grep -q "^${key}=" "$TMP"; then
    # Escape the sed delimiter and the backslash so an odd value cannot break out.
    esc=$(printf '%s' "$val" | sed -e 's/[\\&|]/\\&/g')
    sed -i "s|^${key}=.*|${key}=${esc}|" "$TMP"
  else
    printf '%s=%s\n' "$key" "$val" >> "$TMP"
  fi
  # Never echo values: only the key name is printed.
  printf 'env-updated: %s\n' "$key"
}

if [ -n "$FROM_FILE" ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      ''|'#'*) continue ;;
    esac
    key="${line%%=*}"
    val="${line#*=}"
    [ "$key" = "$line" ] && continue   # a line without '=' is skipped
    upsert "$key" "$val"
  done < "$FROM_FILE"
fi

for pair in "$@"; do
  upsert "${pair%%=*}" "${pair#*=}"
done

mv "$TMP" "$ENV_FILE"
chmod 600 "$ENV_FILE"
echo "env-file: $ENV_FILE"
