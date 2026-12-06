#!/usr/bin/env bash
# Runs the render service (127.0.0.1:8402, under BASE_PATH) and the website ($PORT) side by side.
# If either one exits, the other is stopped and the container exits non-zero, so the host restarts it.
# Every step says what it does first, so a host that shows only the exit status still has a trail.
set -uo pipefail

log() { echo "start.sh: $*"; }
data="${DATA_DIR:-/data}"
media="${MEDIA_DIR:-$data/media}"
web_port="${PORT:-10000}"
log "uid=$(id -u) data=$data port=$web_port bash=${BASH_VERSION}"

if [ "$(id -u)" = 0 ] && [ -z "${FACEPRINT_DROPPED:-}" ]; then
  # a freshly mounted disk belongs to root: hand it to the node user, then drop privileges
  mkdir -p "$data" "$media" || log "mkdir $data failed"
  if [ "$(stat -c %U "$data" 2>/dev/null)" != node ]; then
    chown -R node:node "$data" && log "gave $data to node" || log "chown $data failed (continuing)"
  fi
  if setpriv --reuid=node --regid=node --init-groups true 2>/dev/null; then
    log "dropping to node"
    export FACEPRINT_DROPPED=1
    exec setpriv --reuid=node --regid=node --init-groups bash "$0" "$@"
  fi
  log "this host refuses to switch users: running as root"
fi

mkdir -p "$media" 2>/dev/null || true
if ! touch "$data/.write-test" 2>/dev/null; then
  log "FATAL: $data is not writable by uid $(id -u); photos, receipts and quotas cannot be stored"
  exit 1
fi
rm -f "$data/.write-test"

log "starting service on 127.0.0.1:8402 and website on :$web_port"
(cd /app/service && exec env PORT=8402 SERVICE_HOST=127.0.0.1 node --import tsx src/index.ts) &
svc=$!
(cd /app/web && exec node_modules/.bin/next start -p "$web_port" -H 0.0.0.0) &
web=$!

stop() { kill -TERM "$svc" "$web" 2>/dev/null || true; }
trap 'log "stopping (signal)"; stop; wait; exit 143' TERM INT

wait -n "$svc" "$web"
code=$?
if kill -0 "$svc" 2>/dev/null; then log "website exited ($code): stopping the service"; else log "service exited ($code): stopping the website"; fi
stop
wait
exit $(( code == 0 ? 1 : code ))
