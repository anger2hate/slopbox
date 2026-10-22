#!/bin/sh

set -eu

mount -o remount,rw /sys/fs/cgroup 2>/dev/null || true

dockerd --storage-driver=vfs &

PATCH=/usr/local/etc/dsh-relay.patch.yml
exec dsh --profile web --patch "${PATCH}" --no-open "$@"
