# TLS Interceptor (transparent HTTPS MITM)

## Status

**Implemented** — see
[`docker/guard/tls-interceptor.js`](../docker/guard/tls-interceptor.js)
(started by [`server.js`](../docker/guard/server.js) via `startInterceptor`) and
the REDIRECT rules in [`egress.sh`](../docker/guard/egress.sh). The guard
terminates the agent's TLS as a *server* and re-dials the origin as a *client*.
For **allowlisted hosts** (the model providers declared in `config.yml`
`services:`) it blind-replaces the `proxy_secret` the agent sends with the real
upstream key, keyed on the SNI/hostname; for everything else it pipes bytes raw.
Port 80 is redirected onto the TLS path (301).

Diagnostics are emitted as JSON Lines to `logs/tls.log` (mirrored to stdout) via
the guard's [`logger.js`](../docker/guard/logger.js): the resolved allowlist at
startup, every connection's `allowlisted` decision, each `proxy_secret` swap
result (`replaced: true|false`), and upstream/SNI/listen errors with their
`err.code`. This makes a silent proxy failure (host not allowlisted, missing key,
or `proxy_secret` never received) visible in one grep.

The MITM is enabled by a **per-box internal CA** (see
[`guard-proxy.md`](guard-proxy.md)): the runner generates it on first `up` and reuses
it; the guard holds the CA key (decrypted from the sealed payload) and mints a
per-SNI leaf cert on demand ([`ca-signer.js`](../docker/guard/ca-signer.js)), while
the agent trusts the CA's public cert (installed at startup via
[`entrypoint.sh`](../docker/agent/entrypoint.sh)). Upstream (client) trust uses the
system CA bundle.

This document is about the *networking* design: diverting the agent's `80/443`
to the guard and terminating TLS there.

## Objective

Make the agent talk to real provider URLs (`https://api.example.com/...`) with
**no `baseUrl` rewrite**, while the guard sits in the connection path and injects
the real upstream credentials out of band. `transparent` here means: the agent
believes it is talking directly to the origin, but the guard terminates one TLS
hop and re-originates another.

This is the natural evolution of the idea recorded in
[`proxy-ideas.md`](proxy-ideas.md) ("Diving 80 & 443 to the guard, terminating
TLS, proxy through"), and the item deliberately listed as "deferred" in
[`egress-gateway.md`](egress-gateway.md).

## Relationship to the existing router mode

Router mode (see [`egress-gateway.md`](egress-gateway.md)) keeps the guard at
**Layer 3**: `FORWARD` + `MASQUERADE`, packets only, a destination blocklist, and
`conntrack -E` flow logs. The interceptor moves the guard into the **Layer 7**
connection path *for `80/443` specifically*:

| axis             | router mode (today)                         | + interceptor (this doc)                        |
|------------------|---------------------------------------------|--------------------------------------------------|
| guard data path  | kernel FORWARD (packets)                    | user-space TLS proxy for 80/443                  |
| agent `baseUrl`  | n/a (no model proxy leg)                    | real provider URL, no rewrite                     |
| protocol coverage | all IP (TCP/UDP/ICMP)                       | 80/443 intercepted; everything else still FORWARD |
| secret placement | n/a                                         | guard interceptor (allowlist-keyed `Authorization` swap) |
| failure mode     | packets dropped (safe)                       | guard process crash breaks intercepted flows      |

Nothing in this design removes router mode. The two coexist: `80/443` is REDIRECT'd
into the interceptor, and all *other* traffic keeps flowing through the ordinary
FORWARD/MASQUERADE path. That preserves the property that arbitrary TCP/UDP keeps
working even while the model APIs get the transparent-TLS treatment.

## Architecture

```
 agent ──(default route → guard)──► guard
                                      │
                        iptables PREROUTING (nat, -i proxy-net)
                          80  → REDIRECT :8080
                          443 → REDIRECT :8443
                                      │
                                   kernel preserves original dst
                                   (SO_ORIGINAL_DST)
                                      │
                        ┌─────────────▼──────────────┐
                        │  tls-interceptor (Node)     │
                        │  - read SNI from ClientHello│
                        │  - terminate TLS as a server │
                        │  - swap Authorization (allowlist)│
                        │  - dial real origin (TLS)    │
                        │  - pipe client ↔ upstream    │
                        └─────────────▲──────────────┘
                                      │
                              guard-egress (own path out,
                              NOT re-match'd by PREROUTING)
                                      ▼
                                  internet
```

Because `PREROUTING` matches only `-i ${INTERNAL_IF}`, the interceptor's own
upstream dials (which egress over `guard-egress`) are **not** re-diverted. That
is what breaks the self-loop that bit the earlier Option B: the diversion is
keyed to the *ingress interface*, not to `--dport 80/443` globally.

## The diversion

```sh
# nat/PREROUTING — only traffic *from the agent's internal leg* is diverted, so
# the guard's own outbound (guard-egress) never loops back into the interceptor.
iptables -t nat -A PREROUTING -i "${INTERNAL_IF}" -p tcp --dport 80  -j REDIRECT --to-port 8080
iptables -t nat -A PREROUTING -i "${INTERNAL_IF}" -p tcp --dport 443 -j REDIRECT --to-port 8443
```

Key properties:

- `-i "${INTERNAL_IF}"` scopes the diversion to the agent's leg. The guard's
  upstream connections use `guard-egress`, so no loop.
- `REDIRECT` rewrites the destination to the guard's loopback but the kernel
  records the **original** destination. The interceptor recovers it with
  `SO_ORIGINAL_DST` — this is how it learns where the agent *actually* wanted to
  go, which no in-band data (other than SNI) would otherwise tell it at L3.
- `PREROUTING` (nat table) runs before routing, so the diversion is invisible to
  the agent: it dialed `api.example.com:443`, and that is what it still believes
  it is connected to.

`${INTERNAL_IF}` is the guard's interface on `proxy-net`, already computed by
[`egress.sh`](../docker/guard/egress.sh) via its subnet prefix-match. These two
rules belong in that same script, immediately after the existing FORWARD/NAT
setup (see [Integration](#integration) below).

## The interceptor (implemented)

The guard terminates TLS as a *server* and re-dials the origin as a *client*.
For an allowlisted host it blind-replaces the `proxy_secret` literal with the real
key before forwarding (a raw pipe for everything else). The source of truth is
[`tls-interceptor.js`](../docker/guard/tls-interceptor.js) plus
[`ca-signer.js`](../docker/guard/ca-signer.js); the flow:

1. `SNICallback` asks the CA signer for a per-SNI leaf cert (minted + cached on
   demand) and presents it to the agent — so the agent's handshake succeeds only
   if it trusts the box CA. Without CA material the handshake is refused.
2. The `client` socket's `upstreamHost` is the SNI (falling back to
   `SO_ORIGINAL_DST`, still a stub); `swapFor()` resolves the allowlisted service
   (hostname → `{key, proxySecret}`) from the host lookup built from the runner's
   resolved `services:` allowlist.
3. A TLS client dials the real origin (system CA trust); on connect, allowlisted
   hosts go through `forwardWithRewrite` (buffer the request head, swap
   `proxy_secret` → real key, then pipe), everything else raw-pipes.

### Handling port 80 (plain HTTP)

The interceptor primarily targets HTTPS. Port 80 can be handled one of three
ways, to be chosen at implementation time:

1. **Redirect** 80 → 443 (respond `301 https://…`), forcing everything onto the
   TLS path. Cleanest, and model APIs are HTTPS anyway.
2. **Plain-HTTP passthrough**: terminate HTTP as a normal `http` server and
   forward to the origin's port 80. Useful for non-TLS endpoints in the
   `config.yml` allowlist (see below) that are genuinely HTTP.
3. **Raw forward** without termination (no secrets can be minted on the
   cleartext leg; treat it like the router-mode FORWARD path, keyed by IP).

For the model-API use case, (1) is the default, with (2) reserved for explicitly
allowlisted plain-HTTP endpoints.

## Two scoping decisions

### Decide what gets intercepted vs. what forwards raw

`REDIRECT` unconditionally diverts *all* agent `80/443`. The interceptor then has
a policy choice on a per-hostname basis:

- **Terminate** for a known/allowlisted set of hosts (the model providers) —
  rewrites the outbound `Authorization` header with the real key.
- **Pass through raw** (no termination, byte-for-byte pipe like the SNI proxy in
  [`egress-proxy.md`](egress-proxy.md)) for everything else.

Implemented: **terminate only the allowlisted set; pipe the rest raw.** This
bounds the MITM surface to the hosts where the guard actually needs to mint a
credential, and keeps arbitrary agent HTTPS (GitHub, NPM, web fetches) on the
simple SNI-forward path. A raw pass-through also avoids having to present a
forged cert for *every* domain the agent touches.

### The agent must trust the interceptor's CA

Terminating the agent's TLS requires the agent to accept the guard's certificate.
This is the one hard coupling this design introduces (now **implemented** via the
per-box CA + agent trust-store install described in
[`guard-proxy.md`](guard-proxy.md)):

- A **CA cert (public only)** is installed into the agent's trust store (for
  Node tooling: `NODE_EXTRA_CA_CERTS`, or `SSL_CERT_FILE`; for OS: the trust
  bundle) — **not** the CA *key*.
- The **CA key** stays on the guard and is what lets the interceptor mint
  per-host certs for arbitrary SNI names. It is a new secret surface, distinct
  from the model keys: whoever holds it can transparently impersonate any HTTPS
  host *to the agent*.

The consequence to acknowledge: extracting the CA key would let an attacker
silently MITM the agent. With the namespaces as they are (`egress-proxy.md`
isolation table — no shared fs/pid/socket), that extract is not possible, but it
is a genuinely new credential the design adds.

## Failure modes (why user-space MITM matters here)

Router mode fails safe (packets drop). The interceptor is user-space, so its
failure modes are different and must be designed for:

1. **Guard process crash** during an intercepted flow drops that connection — and
   only intercepted flows. Non-80/443 egress (router mode) is unaffected.
2. **Self-loop / re-diversion** — prevented by scoping `PREROUTING` to
   `-i ${INTERNAL_IF}`; the guard's own upstream dials egress `guard-egress`.
3. **SNI vs. destination mismatch** — the agent may dial an IP with a different
   SNI; interceptor must prefer/validate SNI and reconcile with
   `SO_ORIGINAL_DST` (see `originalDst`).
4. **Data-before-handshake race** — the interceptor is the TLS *server*, so the
   agent's ClientHello is guaranteed to arrive before any application bytes; no
   buffering race like the old SNI proxy.

## Integration

```text
docker/compose.yml     — expose 8080/8443 on guard; (existing internal 80/443 REDIRECT happens in-kernel)
docker/guard/egress.sh — add the two PREROUTING REDIRECT rules after the FORWARD/NAT block
docker/guard/server.js — import ./tls-interceptor.js alongside dns-server.js and ui-relay.js
docker/guard/Dockerfile— (optional) add native helper for SO_ORIGINAL_DST if used
```

`egress.sh` changes (two lines, scoped to the internal interface):

```sh
# after the MASQUERADE rule:
iptables -t nat -A PREROUTING -i "${INTERNAL_IF}" -p tcp --dport 80  -j REDIRECT --to-port 8080
iptables -t nat -A PREROUTING -i "${INTERNAL_IF}" -p tcp --dport 443 -j REDIRECT --to-port 8443
```

## Deferred (still open)

Cert material and agent trust **are now implemented** end-to-end (per-box CA
generated by the runner, CA key delivered to the guard over the encrypted channel,
per-SNI leaf certs minted on demand, CA cert installed into the agent at startup —
see [`guard-proxy.md`](guard-proxy.md)). The allowlist is **now sourced** from
`config.yml` `services:` (resolved by the runner into the sealed payload). What
remains open:

- **`baseURL` reconciliation** — interception keys on the `endpoint` hostname; the
  agent profile's provider `baseURL` is left as-is. If they disagree on hostname, the
  swap won't fire for the host the agent actually dials.
- **Body-carried credentials / non-Bearer auth** — only the request head is buffered
  and rewrote; body- or non-standard-header credentials are not swapped.
- **Cert rotation** — the CA is long-lived and reused; rotation is not yet wired.

Credential swapping itself **is** implemented: the interceptor blind-replaces the
`proxy_secret` literal with the real key (keyed on SNI/host) for allowlisted hosts,
using the resolved services allowlist decrypted in
[`server.js`](../docker/guard/server.js).

## Open questions

- `SO_ORIGINAL_DST` has no first-class Node binding; decide native helper vs.
  conntrack/`ss` lookup vs. relying on SNI alone (acceptable for 443, not 80).
- Confirm `REDIRECT` on a Docker *internal* bridge (`proxy-net`) preserves the
  original dst across the DNAT (it is a prerequisite of this whole approach).
- Whether the interceptor terminates only allowlisted hosts (recommended) or all
  `80/443`; this decides the scope of the CA the agent must trust.
