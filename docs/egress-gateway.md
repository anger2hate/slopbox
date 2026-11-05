# Egress Gateway

## Objective

Route **all** of the `agent` container's internet egress through the `guard`,
making the guard the agent's default gateway and the single chokepoint for
outbound traffic.

This is implemented as a **router (NAT) mode**: the guard is a Layer-3 NAT
router for the agent's traffic, plus a DNS **forwarder** (real answers, logs
domain names). There is no user-space proxy in the data path — redsocks and the
SOCKS5 relay were dropped in favour of kernel forwarding, which is simpler,
handles *all* IP traffic (not just TCP), and removes the failure modes of a
user-space relay.

Model/API calls stay on the explicit key-swapping broker (`guard:3000`) — the
guard forwards those with the real upstream key. "SSL termination on the guard /
transparent model calls" remains a separate, later milestone.

## Architecture: guard as NAT router

```
                     proxy-net (internal)          guard-egress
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

The pieces:

- The agent's default route is pinned to the guard (in `agent/entrypoint.sh`);
  `proxy-net` is `internal`, so the agent has no direct route out.
- The guard enables `ip_forward`, accepts the transit traffic in FORWARD, and
  MASQUERADEs it out `guard-egress` — exactly how a home router NATs a LAN.
- A destination **blocklist** (FORWARD REJECT rules) keeps the untrusted agent
  away from cloud metadata / link-local / loopback.
- DNS is **dropped** in FORWARD so the agent cannot resolve via a public
  resolver and bypass the `dns-server.js` domain logger; the only DNS path is
  the forwarder.
- Flow records are streamed from `conntrack -E` into `conn.log` (via
  `egress-log.sh` / `egress-log.js`), rather than `-j LOG` into the host kernel
  ring buffer, which the container cannot read and which would carry no domain
  name anyway.

### Why router mode, not a transparent user-space proxy (the earlier "Option B")

Option B (`iptables REDIRECT` + `redsocks` + a loopback SOCKS5 server) put the
guard in the *connection* path — it terminated the agent's TCP, recovered the
destination via `SO_ORIGINAL_DST`, and re-dialed it in user space. That worked,
but:

- it only captured TCP (UDP egress other than DNS, and ICMP, were silently
  dropped),
- it introduced a user-space relay that had to be bug-free (a duplicated write
  corrupted every proxied byte; a runaway self-dial cascade DoS'd the guard),
- it added two extra processes and a second language in the data path.

Router mode moves the chokepoint from the connection to the packet: simpler,
faster, and protocol-agnostic. The tradeoff is that the guard now sees only
IP/port flow records, not application bytes or the domain — domain attribution
comes from the DNS forwarder (`dns.log`) correlated against the resolved IP,
which is "best-effort" (CDNs, many-domains-per-IP).

## Threat model

The `agent` container is **untrusted** (runs arbitrary/adversarial tooling); the
`guard` is **trusted** and holds real secrets (inference keys, auth). The
invariant:

> The agent must never read the guard's secrets, and must never reach the open
> network except through the guard.

Egress routing is one service the guard provides, secondary to being a secrets
vault (see [`egress-proxy.md`](egress-proxy.md) for the full isolation-axes
table). Only filesystem/pid/socket sharing actually leaks secrets; routing the
network through the guard does not.

## DinD (Docker-in-Docker) inner-container egress

The agent runs `dockerd` as a **separate** daemon. Its inner containers live in
that inner daemon's own bridge, a separate network namespace — but their
internet-bound traffic **egresses through the agent's own namespace** on the way
out. Because that egress is what we route through the guard, inner-container
traffic is by default also pulled through the guard (and logged as the agent's
own flows).

- Inner containers have no direct host route; their outbound path funnels through
  the agent's default route to the guard.
- Residual work is **attribution/logging** of inner-container flows (the inner
  `dockerd` may NAT/source-mangle such that the guard logs them only as the
  agent's flows), and the special case of `--network host` inner containers
  (which land on the agent namespace and are *easier* to constrain).
- Inner-container flow **verification and attribution** is a documented follow-up.

## Changes

### 1. `docker/compose.yml`

- `proxy-net` is `internal`; the agent gets a static IP and its default route
  pinned to the guard (no per-service `gateway` key exists, so the route is set
  in the entrypoint).
- Guard gains `cap_add: NET_ADMIN` (for `ip_forward` + FORWARD/NAT rules).
- The agent's dsh UI is published through the guard: Docker will not publish a
  port through the `internal` `proxy-net`, so `127.0.0.1::3080` lives on the
  guard's `guard-egress` leg and `ui-relay.js` relays it to the agent.

### 2. Guard image/setup (`docker/guard/`)

- `Dockerfile`: install `iptables` + `iproute2` + `conntrack`.
- `egress.sh` (entrypoint) turns on `ip_forward`, installs the FORWARD blocklist
  + DNS-drop + ACCEPT rules, MASQUERADEs out `guard-egress`, and starts the flow
  logger.
- `egress-log.sh` + `egress-log.js` stream `conntrack -E` NEW flows into
  `conn.log`.
- `dns-server.js` stays the **forwarder** (real answers, logged); it never loops
  to itself (`DNS_UPSTREAM` defaults to `127.0.0.11`, the embedded resolver).

### 3. `docker/agent/entrypoint.sh`

- Pins the default route to the guard; keeps `dockerd` + `dsh` startup intact.

### 4. Docs + tests

- `docs/egress-proxy.md` keeps the options/tradeoff analysis; it marks router
  mode as the implementation and describes the earlier Option B for reference.

## Decisions

- **Egress**: router (NAT) mode — kernel forwarding + MASQUERADE + a destination
  blocklist, with flow records from `conntrack -E`.
- **Model routes**: keep the explicit `http://guard:3000/api/providers/<name>`
  key-swapping broker; egress routing does not touch it.
- **Nested Docker**: scope this pass to the agent's own namespace egress;
  inner-container flow attribution is a follow-up.

## Deferred (separate milestones)

- **SSL termination on the guard + transparent model calls**: terminate TLS on
  the guard, validate the fake proxy key, substitute the real key, re-encrypt
  upstream — so the agent's `baseUrl` is no longer rewritten. This requires the
  guard back in the *connection* path (TPROXY/redsocks), not just the packet
  path. See [`tls-interceptor.md`](tls-interceptor.md) and
  [`proxy-ideas.md`](proxy-ideas.md).
- **Inner-container (DinD) egress attribution/verification.**
- **Destination blocklist hardening**: uncommenting the RFC1918 REJECT rules in
  `egress.sh` to seal off host-LAN reachability entirely (currently only
  metadata/link-local/loopback are blocked).
