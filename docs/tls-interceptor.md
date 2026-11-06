# TLS Interceptor (transparent HTTPS MITM)

## Status

**Implemented as a pure forwarding proxy** — see
[`docker/guard/tls-interceptor.js`](../docker/guard/tls-interceptor.js)
(imported by [`server.js`](../docker/guard/server.js)) and the REDIRECT rules in
[`egress.sh`](../docker/guard/egress.sh). The guard terminates the agent's TLS
as a *server* and re-dials the origin as a *client*, then pipes bytes between
the two. Port 80 is redirected onto the TLS path (301).

It does **not** yet swap keys or inject credentials: the intercept path is a
byte-for-byte pipe, and until cert material lands it refuses the handshake
rather than impersonating any host. Three things remain **deferred** until a
later pass (placeholders left inline so the reader can see exactly where they
slot in):

1. How real secrets end up on the guard container — see
   [`guard-proxy.md`](guard-proxy.md), which documents the secret-deployment
   path this milestone will use.
2. How the fake credentials the agent presents are created.
3. How token/credential swapping occurs at the proxy.

This document is about the *networking* design: diverting the agent's `80/443`
to the guard and terminating TLS there.

## Objective

Make the agent talk to real provider URLs (`https://api.example.com/...`) with
**no `baseUrl` rewrite**, while the guard sits in the connection path so it can
later inject the real upstream credentials out of band (the deferred item).
`transparent` here means: the agent believes it is talking directly to the
origin, but the guard terminates one TLS hop and re-originates another.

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
| agent `baseUrl`  | must use `http://guard:3000/api/providers/…` | real provider URL, no rewrite                     |
| protocol coverage | all IP (TCP/UDP/ICMP)                       | 80/443 intercepted; everything else still FORWARD |
| secret placement | guard broker (`server.js`)                   | guard interceptor (deferred — see [Deferred](#deferred)) |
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
                        │  - [deferred: swap creds]    │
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

## The interceptor (sketch, pure proxy)

The guard terminates TLS as a *server* and re-dials the origin as a *client*.
The sketch below terminates and pipes bytes; the three deferred steps are marked
with `// DEFERRED:` comments.

```js
// docker/guard/tls-interceptor.js (sketch — pure forwarding, no key swap yet)
import net from 'node:net'
import tls from 'node:tls'

// A cert/key presented for the *server* half of the interceptor. The agent must
// trust the CA that signed these, otherwise every intercepted handshake fails.
// DEFERRED (how secrets reach the guard): where the CA key/cert material comes
// from and how it is mounted into the guard are a later milestone.
import {SERVER_CERT, SERVER_KEY, UPSTREAM_CA} from './tls-material.js' // placeholder

const TLS_SERVER_PORT = Number(process.env.TLS_SERVER_PORT || 8443)   // 443 REDIRECT
const HTTP_SERVER_PORT = Number(process.env.HTTP_SERVER_PORT || 8080) // 80  REDIRECT

// Recover the original destination from a REDIRECT'd socket. On Linux this is
// available as SO_ORIGINAL_DST via getsockname on the accepted socket.
function originalDst(socket) {
  // Implementation note: Node does not expose SO_ORIGINAL_DST directly; recover
  // it with a native/IP_TRANSPARENT helper or from `ss -tn`/conntrack lookup keyed
  // on (src,sport). Left as a TODO tied to the implementation milestone.
  return {host: null, port: null}
}

function serveTls(port) {
  const server = tls.createServer({
    SNICallback: (servername, cb) => {
      // DEFERRED (token swapping): for now, validate the servername and hand it
      // a per-host cert so the agent's handshake succeeds. Later this is where
      // the guard selects which upstream credential to attach.
      cb(null, tls.createSecureContext({cert: SERVER_CERT, key: SERVER_KEY}))
    }
  }, (client) => {
    const {host, port} = originalDst(client)
    // SNI is the authoritative target when available (and the only target for
    // port-443 flows); SO_ORIGINAL_DST is the fallback and the tie-breaker for
    // the non-SNI / port-80 case.
    const servername = client.servername
    const upstreamHost = servername || host
    const upstreamPort = port || 443

    if (!upstreamHost) {
      client.destroy()
      return
    }

    // DEFERRED (token swapping): attach the real Authorization/credential header
    // to the upstream request here, from the guard's secret store, keyed on
    // upstreamHost. Everything between this comment and `upstream.connect` is the
    // seam where the swap will live.
    const upstream = tls.connect({
      host: upstreamHost,
      port: upstreamPort,
      servername: upstreamHost,
      ca: UPSTREAM_CA // trust upstream's real cert
    }, () => {
      client.pipe(upstream)
      upstream.pipe(client)
    })

    upstream.on('error', () => client.destroy())
    client.on('error', () => upstream.destroy())
    client.on('close', () => upstream.destroy())
    upstream.on('close', () => client.destroy())
  })

  server.listen(port, '0.0.0.0')
}

serveTls(TLS_SERVER_PORT)
```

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
  this is where deferred secret-swapping will apply.
- **Pass through raw** (no termination, byte-for-byte pipe like the SNI proxy in
  [`egress-proxy.md`](egress-proxy.md)) for everything else.

Recommendation: **terminate only the allowlisted set; pipe the rest raw.** This
bounds the MITM surface to the hosts where the guard actually needs to mint a
credential, and keeps arbitrary agent HTTPS (GitHub, NPM, web fetches) on the
simple SNI-forward path. A raw pass-through also avoids having to present a
forged cert for *every* domain the agent touches.

### The agent must trust the interceptor's CA

Terminating the agent's TLS requires the agent to accept the guard's certificate.
This is the one hard coupling this design introduces:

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

## Deferred (explicitly out of scope for this pass)

These are the seams the sketch names but does not fill in:

1. **How real secrets end up on the guard** — `SERVER_CERT`/`SERVER_KEY`/
   `UPSTREAM_CA` sourcing, mounting, and rotation. The secret-deployment model
   (encrypt at the host, decrypt in the guard's memory, drop the key on startup)
   is documented in [`guard-proxy.md`](guard-proxy.md); wiring it up is this
   milestone.
2. **How the fake credentials the agent presents are created** — the mechanism by
   which the agent authenticates to the interceptor without seeing the real keys.
3. **How token/credential swapping occurs** — reading the real upstream credential
   and rewriting the outbound `Authorization` (or equivalent) header, keyed on the
   SNI/upstream host.

Each is marked with a `DEFERRED:` comment in the sketch so the implementation
can be completed in one place when those details are decided.

> Note on item 3: today the credential swap already happens, but in the *other*
> guard path — the explicit broker in
> [`server.js`](../docker/guard/server.js) (`http://guard:3000/api/providers/<name>`),
> keyed on the provider name from `providers.json` rather than on SNI/host. The
> interceptor is the transparent alternative to that broker, not an addition to
> it; reaching the [Objective](#objective) means migrating the swap from the
> provider-name key to the SNI/host key the interceptor recovers.

## Open questions

- `SO_ORIGINAL_DST` has no first-class Node binding; decide native helper vs.
  conntrack/`ss` lookup vs. relying on SNI alone (acceptable for 443, not 80).
- Confirm `REDIRECT` on a Docker *internal* bridge (`proxy-net`) preserves the
  original dst across the DNAT (it is a prerequisite of this whole approach).
- Whether the interceptor terminates only allowlisted hosts (recommended) or all
  `80/443`; this decides the scope of the CA the agent must trust.
