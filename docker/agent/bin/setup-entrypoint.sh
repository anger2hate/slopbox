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

exec dsh --profile web --patch "${PATCH}" --no-open "$@"
