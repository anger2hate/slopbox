#!/bin/sh

set -eu

# dsh binds the web server to all interfaces inside the container (via
# docker/agent/relay.patch.yml); the compose port map gates access on the host.
# No socat relay is needed — dsh listens on 3090 directly.
PATCH=/usr/local/etc/dsh-relay.patch.yml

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

exec dsh --profile web --no-open --patch "${PATCH}" "$@"
