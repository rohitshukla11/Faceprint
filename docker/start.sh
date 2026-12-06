#!/usr/bin/env bash
# Runs the render service (127.0.0.1:8402, under BASE_PATH) and the website ($PORT) side by side.
# If either one exits, the other is stopped and the container exits non-zero, so the host restarts it.
set -euo pipefail

data="${DATA_DIR:-/data}"
if [ "$(id -u)" = 0 ]; then
  # a freshly mounted disk belongs to root: give it to the node user, then drop privileges for good
  mkdir -p "$data" "${MEDIA_DIR:-$data/media}"
  [ "$(stat -c %U "$data")" = node ] || chown -R node:node "$data"
  chown node:node "${MEDIA_DIR:-$data/media}"
  exec setpriv --reuid=node --regid=node --init-groups --inh-caps=-all bash "$0" "$@"
fi

web_port="${PORT:-10000}"

(cd /app/service && exec env PORT=8402 SERVICE_HOST=127.0.0.1 node --import tsx src/index.ts) &
svc=$!
(cd /app/web && exec node_modules/.bin/next start -p "$web_port" -H 0.0.0.0) &
web=$!

stop() { kill -TERM "$svc" "$web" 2>/dev/null || true; }
trap 'stop; wait; exit 143' TERM INT

set +e
wait -n "$svc" "$web"
code=$?
set -e
if kill -0 "$svc" 2>/dev/null; then echo "website exited ($code): stopping the service" >&2; else echo "service exited ($code): stopping the website" >&2; fi
stop
wait
exit $(( code == 0 ? 1 : code ))
