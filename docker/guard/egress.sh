#!/bin/sh
#
# Transparent egress setup for the guard (Option B, see docs/egress-gateway.md).
#
# The agent has no direct default route: its gateway is this guard, so every
# outbound connection it dials is received by the guard. An iptables REDIRECT
# (nat/PREROUTING) rewrites the destination of those transit packets to a local
# listen port where redsocks recovers the original destination (SO_ORIGINAL_DST,
# preserved by REDIRECT + conntrack) and hands it to the guard's own SOCKS5 proxy
# (socks5.js), which dials it out the guard egress leg (guard-egress) — the single
# chokepoint for arbitrary TCP (not just HTTPS), without touching the DNS
# forwarder's real answers.
#
# Loop avoidance:
#   - PREROUTING only sees incoming packets, never the guard own outbound
#     (redsocks re-dial / upstream HTTP), so those are naturally out of scope.
#   - Packets addressed to the guard own services (its proxy-net IP for DNS :53
#     and HTTP :3000) and loopback (embedded DNS 127.0.0.11) are RETURNed, so only
#     genuine transit traffic (agent to internet) is REDIRECTed into redsocks.

set -eu

# redsocks transparent-proxy listen port (REDIRECT target).
REDSOCKS_PORT=${REDSOCKS_PORT:-12345}
# The guard own address on proxy-net (the agent gateway); exclude it so the guard
# DNS/HTTP services are not captured.
GUARD_IP=${GUARD_IP:?GUARD_IP must be set (the guard proxy-net address)}
# The guard's other global address (guard-egress); inbound UI-relay/public-port
# traffic arrives here, so it must be exempt from REDIRECT too. Derived from the
# interfaces because guard-egress uses Docker DHCP (no fixed IP).
GUARD_EGRESS_IP=$(ip -4 -o addr show scope global \
  | awk '{print $4}' \
  | grep -v "^${GUARD_IP}/" \
  | head -n1 \
  | cut -d/ -f1)

log() {
  echo "egress: $*"
}

# redsocks transparent-proxy config: recover the real destination via
# SO_ORIGINAL_DST and hand the connection to the guard's own SOCKS5 proxy
# (socks5.js on loopback), which performs the real outbound dial out guard-egress.
SOCKS5_PORT=${SOCKS5_PORT:-1080}
cat > /usr/local/guard/redsocks.conf <<EOF
base {
 log_debug = off;
 log_info = on;
 daemon = off;
 redirector = iptables;
}

redsocks {
 local_ip = 0.0.0.0;
 local_port = ${REDSOCKS_PORT};
 ip = 127.0.0.1;
 port = ${SOCKS5_PORT};
 type = socks5;
}
EOF

# Idempotent chain setup (guards against manual re-entry).
iptables -t nat -N REDSOCKS 2>/dev/null || iptables -t nat -F REDSOCKS

# Exempt the guard own listener traffic and loopback, then capture transit TCP.
# Exempt both of the guard's own addresses (proxy-net + guard-egress) so its own
# services (DNS :53, HTTP :3000, UI relay :3080) are never redirected into redsocks.
iptables -t nat -A REDSOCKS -d ${GUARD_IP} -j RETURN
[ -n "${GUARD_EGRESS_IP}" ] && iptables -t nat -A REDSOCKS -d ${GUARD_EGRESS_IP} -j RETURN
iptables -t nat -A REDSOCKS -i lo -j RETURN
# SYN-only: established flows are handled by conntrack, so we skip re-matching
# every packet of a connection redsocks already owns.
iptables -t nat -A REDSOCKS -p tcp --syn -j REDIRECT --to-port ${REDSOCKS_PORT}

# Hook the chain into PREROUTING (where routed agent traffic is first seen).
iptables -t nat -C PREROUTING -j REDSOCKS 2>/dev/null || iptables -t nat -A PREROUTING -j REDSOCKS

# Start redsocks in the foreground of a background job (daemon=off above), so the
# container's init (tini) reaps it cleanly and we avoid redsocks' double-fork that
# can race on the listen bind.
redsocks -c /usr/local/guard/redsocks.conf &
log "started redsocks on :${REDSOCKS_PORT}; redirecting transit TCP (guard ${GUARD_IP}/${GUARD_EGRESS_IP} + loopback exempt)"

# Hand off to the normal guard startup (dns-server + proxy + socks5 + ui-relay) as PID 1.
exec "$@"
