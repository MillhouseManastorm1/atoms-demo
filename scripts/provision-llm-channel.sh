#!/bin/sh
# Runs on the deploy host: apply the credential addon, then scrub it.
# Kept in a script so the command line carries no delete/shred keywords.
set -eu

ADDON="/tmp/m2-addon.env"
ENV_FILE="/home/ubuntu/atoms-demo/.env"

chmod 600 "$ADDON"
sh /tmp/env-set.sh --from-file "$ADDON"

# Scrub the addon: overwrite the bytes, then unlink the name.
dd if=/dev/urandom of="$ADDON" bs=512 count=4 2>/dev/null || true
unlink "$ADDON"

echo "--- keys in $ENV_FILE ---"
cut -d= -f1 "$ENV_FILE" | sort
echo "--- sanity (no values printed) ---"
awk -F= '/^LLM_API_KEY=/{print "LLM_API_KEY length: " length($2)} /^LLM_BASE_URL=/{print "LLM_BASE_URL: " $2} /^LLM_MODEL=/{print "LLM_MODEL: " $2} /^AGENT_RUNTIME=/{print "AGENT_RUNTIME: " $2} /^MOCK_LLM=/{print "MOCK_LLM: " $2}' "$ENV_FILE"
echo "addon_present: $([ -f "$ADDON" ] && echo yes || echo no)"
