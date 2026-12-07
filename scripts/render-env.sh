#!/usr/bin/env bash
# Writes .env.render (gitignored by .env*, mode 600): ONLY the runtime secrets the hosted container needs, read from
# the local key files. Paste it into Render with "Add from .env". Never prints a value.
# Not included, on purpose: deployer key, your personal account key, the Altana admin and session keys.
# Included since 7 Dec: the brand agent's Self key (BRAND_AGENT_SELF_KEY), holding only the agent's own small USDT.
set -euo pipefail
cd "$(dirname "$0")/.."
out=.env.render
umask 077
: > "$out"
pick() { # file var
  local line; line=$(awk -v k="$2" 'index($0, k"=")==1 {print; exit}' "$1")
  [ -n "$line" ] || { echo "missing $2 in $1" >&2; rm -f "$out"; exit 1; }
  printf '%s\n' "$line" >> "$out"
}
pick .env.celo.keys SERVICE_PRIVATE_KEY      # the service's own key (ERC-8004 #10302, x402 PayTo); pays settle gas
pick .env.celo.keys MEDIA_ENCRYPTION_KEY     # encrypts reference photos and managed-agent keys on /data
pick .env.celo.keys CELO_RPC_URL             # private RPC; stays server-side
pick .env X402_FACILITATOR_API_KEY           # Celo x402 facilitator (exact scheme settle)
pick .env.celoSepolia.keys GEMINI_API_KEY    # image model; capped at 20 images and $1 a day
printf 'RENDER_REAL=1\n' >> "$out"           # real images on (VIDEO stays off: image default VIDEO_ENABLED=0, VIDEO_REAL=0)
# the brand agent's Self key (Self #269), so the live site can run it as a managed agent that pays x402 exact from
# its own USDT; the service seals it into /data on start and drops it from its environment
node -e 'const s=require("./.self/brand-agent.mainnet.session.json").secrets?.agentPrivateKey; if(!/^0x[0-9a-fA-F]{64}$/.test(s||"")) process.exit(1); process.stdout.write("BRAND_AGENT_SELF_KEY="+s+"\n")' >> "$out" \
  || { echo "missing the brand agent's Self key in .self/brand-agent.mainnet.session.json" >&2; rm -f "$out"; exit 1; }
echo "wrote $out with: $(cut -d= -f1 "$out" | tr '\n' ' ')"
