#!/bin/sh

set -eu

# Setup entrypoint (slopbox setup): the setup container runs loopback-published with no
# guard/DinD/CA/credentials, so it skips the agent entrypoint's infrastructure. But it must
# still bind dsh to a concrete, reachable address like the agent does (agent entrypoint
# rewrites the baked patch's host to SLOPBOX_AGENT_IP over sandbox_net). Docker's `-p
# 127.0.0.1::3080` DNATs host traffic to this container's eth0 address, so a loopback bind
# would be unreachable: resolve this container's own primary IPv4 and bind that instead.
PATCH=/usr/local/etc/slopbox.patch.yaml

# The container's primary global IPv4 (its eth0 address on the default bridge). Best-effort:
# if discovery fails, fall back to the baked loopback value rather than refusing to start.
AGENT_IP=$(ip -4 -o addr show scope global 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -n 1)

if [ -n "${AGENT_IP}" ]; then
  RUNTIME_PATCH=/tmp/slopbox.patch.yaml
  sed "s/host: 127.0.0.1/host: ${AGENT_IP}/" "${PATCH}" > "${RUNTIME_PATCH}"
  PATCH=${RUNTIME_PATCH}
fi

# Install the Slopbox branding bundle into the effective web profile (the bound
# master home here, so the brand propagates to every box via profile seeding).
#
# Readiness means the linked module *resolves on disk*, not that its name merely
# appears in package.json — mirroring the agent entrypoint (a seeded profile can
# name the bundle while dropping its cross-filesystem symlink).
BRANDING_PKG="@slopbox/dsh-branding"
BRANDING_DIR="/usr/local/etc/slopbox/dsh-branding"
BRANDING_LINK="${DSH_HOME}/profiles/web/node_modules/${BRANDING_PKG}"
if [ ! -r "${BRANDING_LINK}/package.json" ]; then
  dsh plugin --profile web add -w "${BRANDING_DIR}" >/dev/null 2>&1 || true
fi

# Install the setup kiosk bundle the same way. It ships disabled (its own patch
# inserts the row disabled), so a seeded box keeps the standard UI; the setup
# overlay below enables it for this session only.
SETUP_PKG="@slopbox/dsh-setup"
SETUP_DIR="/usr/local/etc/slopbox/dsh-setup"
SETUP_LINK="${DSH_HOME}/profiles/web/node_modules/${SETUP_PKG}"
if [ ! -r "${SETUP_LINK}/package.json" ]; then
  dsh plugin --profile web add -w "${SETUP_DIR}" >/dev/null 2>&1 || true
fi

# The setup overlay references the row this bundle's patch inserts, so apply it
# only once the bundle actually resolved — a transient install failure must not
# take dsh down with an "entry not found" patch error.
if [ -r "${SETUP_LINK}/package.json" ]; then
  exec dsh --profile web --patch "${PATCH}" --patch /usr/local/etc/slopbox-setup.patch.yaml --no-open "$@"
else
  exec dsh --profile web --patch "${PATCH}" --no-open "$@"
fi
