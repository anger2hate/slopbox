# Egress Gateway

Route **all** of the `agent` container's internet egress through the `guard`,
making the guard the agent's default gateway and the single chokepoint for
outbound traffic. See [`README.md`](README.md) for the threat model and the
other guard services.

## Architecture: guard as NAT router

The guard is a Layer-3 NAT router for the agent's traffic, plus a DNS forwarder
(real answers, domain names logged). There is no user-space proxy in the data
path — kernel forwarding handles all IP traffic (TCP, UDP, ICMP).

```
                     sandbox_net (internal)          egress_net
agent ──────┐
            │  default route → guard (.10)
            ▼
          guard  ── ip_forward=1 ──────────────────────────► internet
                     FORWARD (blocklist + DNS-drop + ACCEPT)
                     POSTROUTING MASQUERADE
            ▲
            │  DNS (real answers, logged)
guard dns-server.js (forwarder)
```

- The agent's default route is pinned to the guard (set in `agent/bin/entrypoint.sh`);
  `sandbox_net` is `internal`, so the agent has no direct route out.
- The guard enables `ip_forward`, accepts transit traffic in FORWARD, and
  MASQUERADEs it out `egress_net` — like a home router NATing a LAN.
- A destination **blocklist** (FORWARD REJECT rules) keeps the agent away from
  cloud metadata / link-local / loopback.
- DNS is **dropped** in FORWARD so the agent cannot resolve via a public resolver
  and bypass the DNS forwarder; the only DNS path is the forwarder.
- Flow records stream from `conntrack -E` into `conn.log` (via `egress-log.sh` /
  `egress-log.js`).

Model/API calls ride the guard's transparent TLS interceptor (see
[`README.md`](README.md)); they are not part of the packet path described here.

### Layer 3 vs Layer 7

Router mode keeps the guard at **Layer 3** (packets, no application bytes).
Domain attribution is therefore best-effort: it comes from the DNS forwarder's
`dns.log` correlated against the resolved IP, which is not 1:1 for CDNs and
many-domains-per-IP. The `80/443` paths are the exception — there the interceptor
moves the guard up to Layer 7.

When `network.egress: off`, `network.allowlist` can admit specific custom TCP
ports at Layer 3. The guard resolves all declared hostnames at startup, places
TCP ACCEPTs after the blocklist/DNS drops, and adds an ESTABLISHED,RELATED return
rule before the terminal REJECT. These flows retain end-to-end transport without
application-byte inspection. Ports 80/443 instead use the exact-host interceptor
paths described in [`network-allowlist.md`](network-allowlist.md).

## DinD (Docker-in-Docker) inner-container egress

The agent runs `dockerd` as a **separate** daemon. Its inner containers live in
that daemon's own bridge (a separate network namespace), but their
internet-bound traffic **egresses through the agent's own namespace** on the way
out, so it is pulled through the guard and logged as the agent's flows.

- Inner containers have no direct host route; their outbound path funnels through
  the agent's default route to the guard.
- Flow **attribution/logging** of inner-container flows is a documented follow-up:
  the inner `dockerd` may NAT/source-mangle such that they log only as the agent's
  flows.

## Wiring

### `docker/compose.yaml`

- `sandbox_net` is `internal`; the agent gets a static IP and its default route
  pinned to the guard (no per-service `gateway` key exists, so the route is set
  in the entrypoint).
- Guard gains `cap_add: NET_ADMIN` (for `ip_forward` + FORWARD/NAT rules).
- The agent's dsh UI is published through the guard: Docker will not publish a
  port through the `internal` `sandbox_net`, so `127.0.0.1:${SLOPBOX_UI_PORT}:3080`
  (a deterministic, path-derived ephemeral port) lives on the guard's `egress_net`
  leg and `ui-relay.js` relays it to the agent.

### Guard image (`docker/guard/`)

- `Dockerfile`: install `iptables` + `iproute2` + `conntrack`.
- `egress.sh` (entrypoint): enables `ip_forward`, installs the FORWARD blocklist +
  DNS-drop + ACCEPT rules, MASQUERADEs out `egress_net`, and starts the flow
  logger.
- `egress-log.sh` + `egress-log.js`: stream `conntrack -E` NEW flows into `conn.log`.
- `dns-server.js`: the forwarder (real answers, logged); never loops to itself
  (`DNS_UPSTREAM` defaults to `127.0.0.11`, the embedded resolver).

### `docker/agent/bin/entrypoint.sh`

Pins the default route to the guard; keeps `dockerd` + `dsh` startup intact.

## Follow-up work

- **Inner-container (DinD) egress attribution/verification.**
- **Destination blocklist hardening**: uncommenting the RFC1918 REJECT rules in
  `egress.sh` to seal off host-LAN reachability entirely (currently only
  metadata/link-local/loopback are blocked). Note: setting `network.egress: off`
  already seals the LAN via the terminal FORWARD REJECT; this item is about sealing LAN
  reachability in the *default* `on` mode.
