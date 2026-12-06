#!/bin/sh
set -eu

ip route replace default via "${SLOPBOX_GUARD_IP}"
cp /run/slopbox/ca.crt /usr/local/share/ca-certificates/slopbox-ca.crt
update-ca-certificates
export NODE_EXTRA_CA_CERTS=/run/slopbox/ca.crt

if [ "${TEST_DIND:-false}" = "true" ]; then
  # Match the production entrypoint: point inner containers at the guard DNS proxy, not
  # Docker's 8.8.8.8 default, which is unreachable under egress=off.
  dockerd --storage-driver=vfs --dns "${SLOPBOX_GUARD_IP}" >/tmp/dockerd.log 2>&1 &
fi

exec tail -f /dev/null
