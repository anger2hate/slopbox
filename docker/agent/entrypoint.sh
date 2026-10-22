#!/bin/sh

set -eu

# dockerd needs a read-write cgroup2 fs to create cgroups for spawned
# containers. The OUTER runtime mounts /sys/fs/cgroup read-only, so remount
# it rw (harmless if already rw).
mount -o remount,rw /sys/fs/cgroup 2>/dev/null || true

# Start the Docker daemon in the background.
# vfs is copy-based (no mount()/overlay), which works reliably inside this
# nested DinD environment. Do NOT switch back to overlayfs here.
dockerd --storage-driver=vfs &

# TODO: Should eventually consolidate this path with wherever dsh config lives on the container.
PATCH=/usr/local/etc/dsh-relay.patch.yml
exec dsh --profile web --patch "${PATCH}" --no-open "$@"
