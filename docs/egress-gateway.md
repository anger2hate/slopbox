# Egress Gateway

## Objective

Route **all** of the `agent` container's internet egress through the `guard`,
making the guard the agent's default gateway and the single chokepoint for
outbound traffic.

This is implemented with **Option B** from [`egress-proxy.md`](egress-proxy.md):
a DNS **forwarder** (real answers) plus `iptables` `REDIRECT` plus `redsocks` —
protocol-agnostic, so *arbitrary TCP* (not just HTTPS) flows through the guard.

Model/API calls stay on the explicit key-swapping broker for now. "SSL
termination on the guard / transparent model calls" is a separate, later
milestone.

## Current state

- `docker/compose.yml` puts both services on one `proxy-net` and points the
  agent's `dns` at the guard (`${SLOPBOX_GUARD_IP}`). The network is **not**
  `internal`, so the agent currently has a **direct route to the internet** —
  that is the hole this feature closes.
- `docker/guard/dns-server.js` is already a cooperative DNS **forwarder**
  (returns real answers, logs domains) — exactly the prerequisite for Option B,
  with a comment that "traffic hijack + IP-capture is a later phase."
- `docker/agent/entrypoint.sh` runs `dockerd` (Docker-in-Docker), then `dsh`.

## Threat model

The `agent` container is **untrusted** (runs arbitrary/adversarial tooling); the
`guard` is **trusted** and holds real secrets (inference keys, auth). The
invariant:

> The agent must never read the guard's secrets, and must never reach the open
> network except through the guard.

Egress proxying is one service the guard provides, secondary to being a secrets
vault (see [`egress-proxy.md`](egress-proxy.md) for the full isolation-axes
table). Only filesystem/pid/socket sharing actually leaks secrets; sharing the
*network* namespace / routing through the guard does not.

## Approach: transparent proxy (Option B)

The full, protocol-agnostic chain:

```
DNS (forwarder, real answers → agent learns real IP)
  → agent dials real IP:port
  → iptables REDIRECT in guard → redsocks (reads SO_ORIGINAL_DST)
  → redsocks dials real dest out of guard → internet
```

### Why not DNS hijack + SNI proxy (Option A)

Option A lies in DNS (every A record → guard IP) and recovers the destination
from the TLS `ClientHello` SNI. That only works for **HTTPS/TLS**: plain TCP has
no in-band destination, so it cannot be routed. Since the requirement is "all
internet traffic," Option A is insufficient.

### What each piece does

- **DNS forwarder** (already in `dns-server.js`): returns **real** answers. This
  is required — hijacking would erase the destination IP for non-TLS traffic.
- **`iptables` REDIRECT**: intercepts the packet and rewrites its destination to
  a local listen port inside the guard's namespace.
- **`redsocks`**: a transparent-proxy daemon that, per intercepted connection,
  recovers the *original* destination via `getsockopt(SO_ORIGINAL_DST)`
  (preserved by the REDIRECT + conntrack), dials that real destination **out of
  the guard**, and relays bytes. This is the piece that makes iptables REDIRECT
  work for arbitrary TCP — it is effectively "transparent SOCKS."

So the correct tool for "all traffic" is: **DNS forwarder (real answers) +
iptables REDIRECT + redsocks.** No DNS hijack, no SNI parsing.

## DinD (Docker-in-Docker) inner-container egress

The agent runs `dockerd` as a **separate** daemon (not the host daemon). Its
inner containers live in that inner daemon's own bridge, a separate network
namespace — but their internet-bound traffic **egresses through the agent's own
namespace** on the way out. Because that egress is what we route through the
guard, inner-container traffic is by default also pulled through the guard.

Notes:

- Inner containers have no direct host route; their outbound path funnels through
  the agent's default route, which this feature changes to the guard.
- The real residual work is **attribution/logging** of inner-container flows
  (the inner `dockerd` may NAT/source-mangle such that the guard can't cleanly
  attribute them), and the special case of `--network host` inner containers
  (which actually land on the agent namespace and are *easier* to constrain).
- This pass scopes to making the agent's namespace (and anything egressing
  through it) flow through the guard; inner-container flow **verification and
  attribution** is a documented follow-up.

## Changes

### 1. `docker/compose.yml`

- Make the agent's network funnel through the guard: the agent gets **no**
  direct default route; its gateway is `${SLOPBOX_GUARD_IP}`.
- Guard gains `cap_add: NET_ADMIN` (for iptables/REDIRECT) and the ability to
  run the redirect rules. Add `redsocks` (and `iptables`) to the guard image.
- Expose the redsocks listen port on the guard.
- Publish the agent's dsh UI through the guard. Docker will not publish a port
  through the `internal` `proxy-net`, so the UI port (`127.0.0.1::3080`) moves to
  the guard's `guard-egress` leg and a relay (`docker/guard/ui-relay.js`) forwards
  it to the agent over `proxy-net`. The REDIRECT rules exempt the guard's own
  `guard-egress` address so this inbound traffic is not captured.

### 2. Guard image/setup (`docker/guard/`)

- `Dockerfile`: install `iptables` + `redsocks`; add a startup script that
  configures the REDIRECT → redsocks rules and starts redsocks.
- Keep `dns-server.js` as the **forwarder** (real answers). Ensure the guard's
  own upstream resolver is not itself (loop avoidance), and that the guard's own
  egress bypasses the agent-targeted REDIRECT rules.

### 3. `docker/agent/entrypoint.sh`

- Enforce the guard-default-gateway route; keep `dockerd` + `dsh` startup intact.
- Document (not necessarily solve) inner-container egress attribution.

### 4. Docs + tests

- Update `docs/egress-proxy.md` and `docker/README.md`.
- Add/adjust tests for any new gateway/derivation logic in
  `runner/lib/compose.js`; keep `npm test` and `npm run lint` green.

## Decisions

- **Model routes**: keep the explicit `http://guard:3000/api/providers/<name>`
  key-swapping broker for model calls; use transparent egress for everything
  else.
- **Nested Docker**: scope this pass to the agent's own namespace egress;
  inner-container flow attribution is a follow-up.

## Deferred (separate milestones)

- **SSL termination on the guard + transparent model calls**: terminate TLS on
  the guard, validate the fake proxy key, substitute the real key, re-encrypt
  upstream — so the agent's `baseUrl` is no longer rewritten. See
  [`proxy-ideas.md`](proxy-ideas.md).
- **Inner-container (DinD) egress attribution/verification.**
