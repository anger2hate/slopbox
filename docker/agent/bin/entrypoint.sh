#!/bin/sh

set -eu

# Docker-in-Docker opt-in (agent.dind): only when enabled, remount cgroup read-write
# (dockerd is the sole consumer) and start the daemon before dsh.
if [ "${SLOPBOX_DIND:-false}" = "true" ]; then
  mount -o remount,rw /sys/fs/cgroup 2>/dev/null || true
  # Point inner containers at the guard's DNS proxy, not Docker's 8.8.8.8 default, which is
  # unreachable under egress=off. SLOPBOX_GUARD_IP is the agent's default gateway (see below).
  if [ -n "${SLOPBOX_GUARD_IP:-}" ]; then
    dockerd --storage-driver=vfs --dns "${SLOPBOX_GUARD_IP}" &
  else
    dockerd --storage-driver=vfs &
  fi
fi

# Enforce the guard as the sole default gateway.
if [ -n "${SLOPBOX_GUARD_IP:-}" ]; then
  ip route replace default via "${SLOPBOX_GUARD_IP}" 2>/dev/null || true
fi

# Install the guard's internal CA cert (public only) so the agent trusts the certs
if [ -n "${SLOPBOX_CA_CERT:-}" ] && [ -f "${SLOPBOX_CA_CERT}" ]; then
  cp "${SLOPBOX_CA_CERT}" /usr/local/share/ca-certificates/slopbox-ca.crt
  update-ca-certificates 2>/dev/null || true
  export NODE_EXTRA_CA_CERTS="${SLOPBOX_CA_CERT}"
fi

# Place the agent-side fake credentials into each service's container-resolved credential store.
if [ -f /root/.slopbox/agent/manifest.json ]; then
  SLOPBOX_AGENT_MANIFEST=/root/.slopbox/agent/manifest.json \
    node /usr/local/agent/services/credentials.js
fi

PATCH=/usr/local/etc/slopbox.patch.yaml

# dsh ≥ 0.2.1 rejects a wildcard `webserver.host` (0.0.0.0) at load; it must be one
# concrete address of a local interface. The baked patch defaults to loopback (for
# `slopbox setup`'s loopback-only container); here the agent serves over sandbox_net,
# so bind its own static IP there — the guard relays the host UI to it.
if [ -n "${SLOPBOX_AGENT_IP:-}" ]; then
  RUNTIME_PATCH=/tmp/slopbox.patch.yaml
  sed "s/host: 127.0.0.1/host: ${SLOPBOX_AGENT_IP}/" "${PATCH}" > "${RUNTIME_PATCH}"
  PATCH=${RUNTIME_PATCH}
fi

# Install the Slopbox branding bundle into the effective web profile.
#
# Readiness means the linked module *resolves on disk*, not that its name merely
# appears in package.json. A profile seeded from the setup master home can list the
# bundle (and its `link:` dependency) while profile seeding (runner copyTree) dropped
# the cross-filesystem symlink, leaving a dangling name that `dsh` cannot load. So we
# re-add whenever the module is missing; `dsh plugin add` re-links it idempotently.
#
# Best-effort: a transient pnpm/link failure never blocks dsh boot.
BRANDING_PKG="@slopbox/dsh-branding"
BRANDING_DIR="/usr/local/etc/slopbox/dsh-branding"
BRANDING_LINK="${DSH_HOME}/profiles/web/node_modules/${BRANDING_PKG}"
if [ ! -r "${BRANDING_LINK}/package.json" ]; then
  dsh plugin --profile web add -w "${BRANDING_DIR}" >/dev/null 2>&1 || true
fi

# Install the setup kiosk bundle too, so the disabled row it inserts stays
# resolvable in seeded boxes. It remains disabled here: only setup enables it.
SETUP_PKG="@slopbox/dsh-setup"
SETUP_DIR="/usr/local/etc/slopbox/dsh-setup"
SETUP_LINK="${DSH_HOME}/profiles/web/node_modules/${SETUP_PKG}"
if [ ! -r "${SETUP_LINK}/package.json" ]; then
  dsh plugin --profile web add -w "${SETUP_DIR}" >/dev/null 2>&1 || true
fi

exec dsh --profile web --patch "${PATCH}" --no-open "$@"
