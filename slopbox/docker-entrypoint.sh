#!/bin/sh

set -eu

DSH_PORT="${DSH_PORT:-3080}"
RELAY_PORT="${RELAY_PORT:-3090}"

# dockerd needs a read-write cgroup2 fs to create cgroups for spawned
# containers. The OUTER runtime mounts /sys/fs/cgroup read-only, so remount
# it rw (harmless if already rw).
mount -o remount,rw /sys/fs/cgroup 2>/dev/null || true

# Start the Docker daemon in the background.
# vfs is copy-based (no mount()/overlay), which works reliably inside this
# nested DinD environment. Do NOT switch back to overlayfs here.
dockerd --storage-driver=vfs &

# Wait a few seconds for the daemon to fully initialize
sleep 3

socat "TCP-LISTEN:${RELAY_PORT},fork,reuseaddr,bind=0.0.0.0" "TCP:127.0.0.1:${DSH_PORT}" 2>/dev/null &
echo "dsh-entrypoint: relay 0.0.0.0:${RELAY_PORT} -> 127.0.0.1:${DSH_PORT}"

exec dsh --profile web --no-open --port "${DSH_PORT}" "$@"
