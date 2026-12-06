#!/bin/sh
set -eu

ip route replace default via "${SLOPBOX_GUARD_IP}"
cp /run/slopbox/ca.crt /usr/local/share/ca-certificates/slopbox-ca.crt
update-ca-certificates
export NODE_EXTRA_CA_CERTS=/run/slopbox/ca.crt

if [ "${TEST_DIND:-false}" = "true" ]; then
  dockerd --storage-driver=vfs >/tmp/dockerd.log 2>&1 &
fi

exec tail -f /dev/null
