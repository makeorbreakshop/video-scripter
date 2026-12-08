#!/bin/sh
# Keep ChannelSmith's Qdrant up: com.mfm.channelsmith-qdrant runs this every 15 minutes.
#
# 2026-12-08: the channelsmith colima VM failed every start for two days with
# "error starting vm: exit status 1". The lima log said why: 'failed to run attach disk
# "colima-channelsmith", in use by instance "colima-channelsmith"'. The VM had stopped
# uncleanly, leaving the data disk's in_use_by lock behind, and lima refuses to attach a locked
# disk even to its own instance. The old one-liner just retried the same failing start.
#
# Recovery, in order:
#   1. VM running and Qdrant answering /readyz -> nothing to do.
#   2. VM running, container down -> start the container.
#   3. VM stopped -> if no lima host agent is alive for the instance, clear a stale disk lock;
#      then colima start. On failure, force-stop and try once more.
# Never touches any other colima profile, and never changes the global docker context
# (the profile's colima.yaml has autoActivate: false; every docker call names its context).
set -u
PROFILE=channelsmith
INSTANCE="colima-$PROFILE"
CONTAINER=channelsmith-qdrant
CTX="colima-$PROFILE"
URL="${QDRANT_URL:-http://localhost:6333}"
export LIMA_HOME="${LIMA_HOME:-$HOME/.colima/_lima}"
DISK_LOCK="$LIMA_HOME/_disks/$INSTANCE/in_use_by"
ts() { date '+%Y-%m-%dT%H:%M:%S%z'; }
say() { echo "$(ts) $*"; }

ready() { curl -fsS -m 5 "$URL/readyz" >/dev/null 2>&1; }

wait_ready() {
  i=0
  while [ $i -lt 30 ]; do ready && return 0; sleep 2; i=$((i + 1)); done
  return 1
}

host_agent_alive() {
  # A lima host agent owns the VM while it runs. pgrep only reads the process table.
  pgrep -f "limactl hostagent .*/$INSTANCE/ha.pid" >/dev/null 2>&1
}

clear_stale_lock() {
  if [ -L "$DISK_LOCK" ] || [ -e "$DISK_LOCK" ]; then
    if host_agent_alive; then
      say "disk lock held and a host agent is alive; leaving it"
    else
      say "clearing stale disk lock ($DISK_LOCK -> $(readlink "$DISK_LOCK" 2>/dev/null))"
      limactl disk unlock "$INSTANCE" 2>&1 || true
    fi
  fi
}

start_container() {
  docker --context "$CTX" start "$CONTAINER" >/dev/null 2>&1 || {
    say "container start failed; recreating with qdrant-up.sh"
    DOCKER_CONTEXT="$CTX" "$(dirname "$0")/qdrant-up.sh" || return 1
  }
}

if colima status "$PROFILE" >/dev/null 2>&1; then
  ready && exit 0
  say "VM up, Qdrant not ready; starting container"
  start_container && wait_ready && { say "Qdrant ready"; exit 0; }
  say "Qdrant still not ready after container start"; exit 1
fi

say "VM $PROFILE not running; recovering"
clear_stale_lock
if ! colima start "$PROFILE"; then
  say "start failed; force-stopping and retrying once"
  colima stop --force "$PROFILE" >/dev/null 2>&1 || true
  clear_stale_lock
  colima start "$PROFILE" || { say "VM start failed twice"; exit 1; }
fi
start_container
if wait_ready; then say "Qdrant ready"; exit 0; fi
say "VM started but Qdrant not ready"; exit 1
