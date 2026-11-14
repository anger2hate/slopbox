#!/bin/sh
#
# Egress router for the guard (router mode, see docs/guard-services/egress.md).
#
# The agent's gateway is this guard, so every outbound packet lands here. This script
# turns the guard into a NAT router:
#   - FORWARD accept + ESTABLISHED/RELATED reply, MASQUERADE out egress_net
#   - a destination blocklist (cloud metadata, loopback, link-local, invalid)
#   - DNS egress DROP'd so the agent cannot bypass the dns-server.js domain logger
#   - 80/443 REDIRECT'd into tls-interceptor.js (see docs/guard-services/README.md)
#
# Flow records come from `conntrack -E` via egress-log.sh (no `-j LOG` — that writes
# to the host dmesg ring buffer this container can't read).

set -eu

# The guard's own address on sandbox_net (the agent's gateway).
GUARD_IP=${GUARD_IP:?GUARD_IP must be set (the guard sandbox_net address)}

# The guard's other global address (egress_net); inbound UI-relay/public-port
# traffic arrives here. Not strictly required for forwarding, but surfaced for
# symmetry with the DNS/HTTP listeners and for the optional LAN blocklist.
GUARD_EGRESS_IP=$(ip -4 -o addr show scope global \
  | awk '{print $4}' \
  | grep -v "^${GUARD_IP}/" \
  | head -n1 \
  | cut -d/ -f1)

# ip_forward must be 1 (router mode). It is normally enabled by the compose
# `sysctls:` entry (net.ipv4.ip_forward=1) from the host side, because a
# non-privileged container's /proc/sys is mounted read-only — NET_ADMIN alone
# cannot raise it. Best-effort self-assert (for non-compose/privileged runs),
# then verify — fail loud with the fix if still off.
if [ -w /proc/sys/net/ipv4/ip_forward ]; then
  echo 1 > /proc/sys/net/ipv4/ip_forward
fi
[ "$(cat /proc/sys/net/ipv4/ip_forward)" = "1" ] || {
  echo "egress: net.ipv4.ip_forward is 0 — set sysctls: [net.ipv4.ip_forward=1] on the guard service" >&2
  exit 1
}

# Discover interfaces by subnet rather than guessing eth0/eth1. (compose attaches
# networks in list order — sandbox_net first, egress_net second — but relying on
# the index is fragile, so match by address instead.) `ip -o` prints the address
# as `A.B.C.D/24`, so we prefix-match `GUARD_IP` + "/" (the "/" also disambiguates
# .10 from .100).
# Both interfaces must be up before we can install FORWARD/NAT rules. In compose
# they are attached before the entrypoint runs, but the second network can lag on
# a manual `docker network connect`, so wait (bounded) for both to appear.
for _ in $(seq 1 30); do
  INTERNAL_IF=$(ip -4 -o addr show | awk -v want="${GUARD_IP}" 'index($4, want "/") == 1 {print $2}')
  EGRESS_IF=$(ip -4 -o addr show scope global \
    | awk -v guard="${GUARD_IP}" 'index($4, guard "/") != 1 && $2 != "lo" {print $2}' \
    | head -n1)
  [ -n "${INTERNAL_IF}" ] && [ -n "${EGRESS_IF}" ] && break
  sleep 0.2
done
: "${INTERNAL_IF:?egress: could not find the sandbox_net interface}"
: "${EGRESS_IF:?egress: could not find the egress_net interface}"

log() {
  echo "egress: $*"
}

# Egress policy: 'on' (default) = today's default-allow-through-the-guard router; 'off' =
# the agent may reach only the guard and guard.api_proxy hosts (no internet, no LAN).
# `off` is a hard boundary sealed in FORWARD — api_proxy hosts ride the TLS interceptor
# (guard re-dials their origins out egress_net, so those flows are the guard's own, never
# forwarded), and the guard's DNS/80/443/UI listeners are destinations on the guard itself
# (INPUT, never FORWARD). So a terminal FORWARD REJECT lets only the guard remain reachable.
EGRESS_MODE=${SLOPBOX_EGRESS:-on}

# ---- destination policy: block what an untrusted agent must never reach ----
# These live in FORWARD — one clean place — instead of a user-space dialer.
iptables -A FORWARD -i "${INTERNAL_IF}" -d 169.254.0.0/16 -j REJECT   # cloud/link-local metadata (SSRF)
iptables -A FORWARD -i "${INTERNAL_IF}" -d 127.0.0.0/8      -j REJECT   # loopback
iptables -A FORWARD -i "${INTERNAL_IF}" -d 0.0.0.0/8        -j REJECT   # invalid host range

# ---- DNS must go to the forwarder (dns-server.js), never bypass it ----
iptables -A FORWARD -i "${INTERNAL_IF}" -o "${EGRESS_IF}" -p udp --dport 53 -j DROP
iptables -A FORWARD -i "${INTERNAL_IF}" -o "${EGRESS_IF}" -p tcp --dport 53 -j DROP

if [ "${EGRESS_MODE}" = "off" ]; then
  # Hard boundary: reject EVERYTHING the agent forwards out (all ports, all destinations,
  # including RFC1918/LAN and public IPs). The guard's own listeners (DNS/80/443/UI) are
  # reached as INPUT and stay reachable; api_proxy origins are re-dialed by the guard out
  # egress_net, so they stay reachable too. No per-destination allow rules are needed.
  iptables -A FORWARD -i "${INTERNAL_IF}" -j REJECT
  log "egress=off: terminal FORWARD REJECT installed — agent may reach only the guard (+ api_proxy hosts via the interceptor)"
else
  # ---- forward + NAT the rest ----
  iptables -A FORWARD -i "${INTERNAL_IF}" -o "${EGRESS_IF}" -j ACCEPT
  iptables -A FORWARD -i "${EGRESS_IF}" -o "${INTERNAL_IF}" -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
fi

# MASQUERADE is necessary, not redundant: the forwarded source is the agent's
# sandbox_net address (10.x.x.x), which is NOT in the egress_net bridge subnet, so
# the host's own MASQUERADE (matching src 172.x/16) would not rewrite it. The
# guard rewrites the source to its egress_net IP, which Docker then MASQs to the
# host's public IP. Double-NAT, but that's how a nested bridge is NAT'd end to end.
iptables -t nat -A POSTROUTING -o "${EGRESS_IF}" -j MASQUERADE

# ---- transparent TLS interception (see docs/guard-services/README.md) ----
# Divert the agent's 80/443 into the user-space tls-interceptor. Keyed to the
# *ingress* interface so the guard's own upstream dials (which egress egress_net)
# never loop back through the interceptor. REDIRECT rewrites the destination to the
# guard's loopback but the kernel records the original dst (SO_ORIGINAL_DST), which
# the interceptor reads to learn where the agent actually wanted to go.
iptables -t nat -A PREROUTING -i "${INTERNAL_IF}" -p tcp --dport 80  -j REDIRECT --to-port 8080
iptables -t nat -A PREROUTING -i "${INTERNAL_IF}" -p tcp --dport 443 -j REDIRECT --to-port 8443

# Start the flow logger (conntrack -> conn.log) then hand off to the guard app
# (dns-server + proxy + ui-relay) as PID 1.
/usr/local/guard/bin/egress-log/egress-log.sh &

log "egress=${EGRESS_MODE} (guard ${GUARD_IP}, egress ip ${GUARD_EGRESS_IP}), destination blocklist + DNS-drop installed"

exec "$@"
