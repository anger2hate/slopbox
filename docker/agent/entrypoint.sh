#!/bin/sh
#
# Agent entrypoint: start the DinD daemon, then dsh.
#
# Egress gateway note (see docs/egress-gateway.md): the agent is untrusted and
# must reach the internet only through the guard. compose.yml assigns this
# container a static IP with `gateway: ${SLOPBOX_GUARD_IP}`, and here we
# defensively re-pin the default route to the guard so a stray/competing route
# from the DinD daemon can't re-open a direct path.

set -eu

mount -o remount,rw /sys/fs/cgroup 2>/dev/null || true

# Enforce the guard as the sole default gateway (belt-and-suspenders on top of
# compose's `gateway`). Best-effort: a missing `ip` or an already-correct route
# must not stop the container.
if [ -n "${SLOPBOX_GUARD_IP:-}" ]; then
  ip route replace default via "${SLOPBOX_GUARD_IP}" 2>/dev/null || true
fi

dockerd --storage-driver=vfs &

PATCH=/usr/local/etc/slopbox.patch.yml
exec dsh --profile web --patch "${PATCH}" --no-open "$@"
