#!/bin/sh
#
# Agent entrypoint: start the DinD daemon, then dsh.
#
# Egress note (see docs/guard-services/egress.md): the agent must reach the internet only
# through the guard. The default route is pinned here rather than in compose.yaml (compose has
# no per-service `gateway` key); the guard's NAT router (docker/guard/egress.sh) then
# forwards and logs every outbound flow, including inner DinD containers egressing through
# this namespace.

set -eu

mount -o remount,rw /sys/fs/cgroup 2>/dev/null || true

# Enforce the guard as the sole default gateway. Best-effort: a missing `ip` or
# an already-correct route must not stop the container. (sandbox_net is internal,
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

# Place the agent-side fake credentials into each service's container-resolved credential
# store. The placement logic lives in services/place-credentials.js (installed alongside this
# script); it reads the read-only-mounted manifest (/root/.slopbox/agent.config.yaml), which
# carries each service's generated fake inline, resolves each `agent.path` in-container, and
# overwrites the fake into its `agent.name` slot (fresh fake every `up`). The real key never
# reaches us; the guard swaps proxy_secret -> real key on the way out.
if [ -f /root/.slopbox/agent.config.yaml ]; then
  SLOPBOX_AGENT_CONFIG=/root/.slopbox/agent.config.yaml \
    node /usr/local/agent/services/place-credentials.js
fi

PATCH=/usr/local/etc/slopbox.patch.yaml
exec dsh --profile web --patch "${PATCH}" --no-open "$@"
