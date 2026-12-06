#!/usr/bin/env bash
# Fails if anything other than packages/chain/src/tagged.ts can send a
# transaction, batch, user operation or deployment, or if any script
# broadcasts outside it (forge --broadcast, cast send).
# Usage: scripts/check-tags.sh [root]   (root defaults to the repo root)
set -euo pipefail

ROOT="${1:-$(cd "$(dirname "$0")/.." && pwd)}"
cd "$ROOT"

ALLOWED='^\./packages/chain/(src/tagged\.ts|test/tagged\.test\.ts):'
EXCLUDES=(--exclude-dir=node_modules --exclude-dir=dist --exclude-dir=.next --exclude-dir=".next-*" --exclude-dir=out
  --exclude-dir=cache --exclude-dir=broadcast --exclude-dir=lib --exclude-dir=.git)

SEND_RE='\b(sendTransaction|sendRawTransaction|writeContract|sendUserOperation|sendCalls|deployContract)'
code_hits=$(grep -rnIE "$SEND_RE" "${EXCLUDES[@]}" \
  --include='*.ts' --include='*.tsx' --include='*.mts' --include='*.cts' \
  --include='*.js' --include='*.jsx' --include='*.mjs' --include='*.cjs' . \
  | grep -vE "$ALLOWED" || true)

# Altana intents are tagged by Altana itself (appCode): only altana.ts may use its SDK.
ALTANA_ALLOWED='^\./packages/chain/src/altana\.ts:'
altana_hits=$(grep -rnIE "@altananetwork/sdk" "${EXCLUDES[@]}" \
  --include='*.ts' --include='*.tsx' --include='*.mts' --include='*.js' --include='*.mjs' . \
  | grep -vE "$ALTANA_ALLOWED" || true)

BROADCAST_RE='(--broadcast|cast[[:space:]]+(send|publish))'
script_hits=$(grep -rnIE "$BROADCAST_RE" "${EXCLUDES[@]}" \
  --include='*.sh' --include='*.json' --include='*.toml' --include='*.yml' --include='*.yaml' --include='Makefile' . \
  | grep -v '^\./scripts/check-tags\.sh:' || true)

status=0
if [[ -n "$code_hits" ]]; then
  echo "check-tags: tx-sending call outside packages/chain/src/tagged.ts:" >&2
  echo "$code_hits" >&2
  status=1
fi
if [[ -n "$altana_hits" ]]; then
  echo "check-tags: Altana SDK used outside packages/chain/src/altana.ts:" >&2
  echo "$altana_hits" >&2
  status=1
fi
if [[ -n "$script_hits" ]]; then
  echo "check-tags: broadcast outside the tagged sender (use deployTagged):" >&2
  echo "$script_hits" >&2
  status=1
fi
[[ $status -eq 0 ]] && echo "check-tags: ok (all sends go through tagged.ts)"
exit $status
