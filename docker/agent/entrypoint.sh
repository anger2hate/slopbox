#!/bin/sh
#
# Agent entrypoint: start the DinD daemon, then dsh.
#
# Egress note (see docs/egress-gateway.md): the agent is untrusted and must reach
# the internet only through the guard. The default route is pinned here rather
# than in compose.yml (compose has no per-service `gateway` key). The guard runs a
# NAT router (see docker/guard/egress.sh), so every outbound flow the agent dials
# — including inner DinD containers egressing through this namespace — is
# forwarded, rewritten and logged by the guard.

set -eu

mount -o remount,rw /sys/fs/cgroup 2>/dev/null || true

# Enforce the guard as the sole default gateway. Best-effort: a missing `ip` or
# an already-correct route must not stop the container. (proxy-net is internal,
# so the bridge's own .1 gateway is a dead end anyway — this route is what makes
# the guard the real exit.)
if [ -n "${SLOPBOX_GUARD_IP:-}" ]; then
  ip route replace default via "${SLOPBOX_GUARD_IP}" 2>/dev/null || true
fi

# Install the guard's internal CA cert (public only) so the agent trusts the certs the
# interceptor mints for intercepted TLS. Mounted read-only at SLOPBOX_CA_CERT; the CA key
# never reaches the agent. Best-effort: a missing cert just leaves the transparent path off.
if [ -n "${SLOPBOX_CA_CERT:-}" ] && [ -f "${SLOPBOX_CA_CERT}" ]; then
  cp "${SLOPBOX_CA_CERT}" /usr/local/share/ca-certificates/slopbox-ca.crt
  update-ca-certificates 2>/dev/null || true
  export NODE_EXTRA_CA_CERTS="${SLOPBOX_CA_CERT}"
fi

dockerd --storage-driver=vfs &

PATCH=/usr/local/etc/slopbox.patch.yml
exec dsh --profile web --patch "${PATCH}" --no-open "$@"
