# Network allowlist (`network.allowlist`) and local-LLM reachability

**Status:** proposed design (not implemented).

This document specifies how the box gains a *top-level network allowlist* —
a list of `host`/`port` destinations the agent may reach while `network.egress:
off`. It is driven by a concrete gap: local LLMs (Ollama, vLLM, LM Studio,
llama.cpp server, …) are almost always served over **plain HTTP on non-80/443
ports** from the host Docker bridge or the LAN, and today's `egress: off`
seals all of that off. This design makes local models usable **while keeping
the network-isolation posture the product is built on**.

## Why today's pieces don't cover this

The current allowlist-shaped surface is `api_proxy:`. Three facts matter, and
they are the whole reason this needs a new concept rather than a tweak:

1. **`api_proxy:` is a credential-swap table, not a network allowlist.** Each
   entry requires a real upstream `endpoint` and a matching `secrets:` key so
   the guard can blind-replace the agent's `fake` with the real key. It keys on
   SNI/hostname. See [`README.md`](README.md) and
   [`runner/resolvers/guard.js`](../../runner/resolvers/guard.js).

2. **`network.egress: off` is a single terminal rule at the *packet* layer.**
   `entrypoint.sh` installs `iptables -A FORWARD -i $INTERNAL_IF -j REJECT` —
   every forwarded packet, every port, every protocol, LAN and public, is
   refused in one rule. There are **no per-destination ACCEPT rules**; the
   "allowlist" is not encoded in FORWARD at all. See
   [`docker/guard/bin/entrypoint.sh`](../../docker/guard/bin/entrypoint.sh).

3. **Non-80/443 ports are never intercepted.** The 80/443 `REDIRECT` into
   `tls-interceptor.js` is the only Layer-7 path, and
   `servePlainHttp` *refuses* plain HTTP outright in `off` mode. A local model
   on `11434`, `8000`, `8001`, or `8080` (Ollama/vLLM/LM Studio defaults) is
   never diverted, keyed, or allowed. See
   [`tls-interceptor.js`](../../docker/guard/services/tls-interceptor.js).

The user's premise ("local LLMs don't use HTTPS, so egress-off can't work") is
half right and half misplaced. The blocker isn't really HTTPS-vs-HTTP — it's
that **the only reachability mechanism in `off` mode is a hostname+credential
swap table on port 443**, and a local model has no hostname-to-SNI-match, no
TLS, no credential, and a nonstandard port. So "network isolation" and "local
LLM" are currently mutually exclusive by construction.

### The one narrow exception today

A local model *can* be reached under `egress: off` only if it is served from the
guard's own reachable surface or routed through a declared `api_proxy` host — a
forcing function, not a supported feature. The design below makes it a first
class capability.

## Design: a network allowlist, orthogonal to the credential table

### The shape

```yaml
network:
  egress: off
  allowlist:
    - host: host.docker.internal   # Docker Desktop/Colima host bridge
      ports: [11434]               # Ollama
    - host: 172.17.0.1             # native-Linux bridge, or a LAN IP
      ports: [8000, 8001]          # vLLM
    - host: 10.0.0.5               # a LAN machine running LM Studio
      ports: [1234]
```

Rules that shape every entry:

- **`host`** is a hostname **or** an IP (v4/v6) **or** a CIDR block. It is the
  DNS allowlist predicate's input and resolves to the IP(s) the FORWARD rules
  ACT on.
- **`ports`** is an array of destination ports (or a single port). These are
  named explicitly because a local-LLM endpoint is `host:port`, not just a
  host, and default-allowing all ports of an allowlisted host would reopen
  exactly the reachability this feature exists to close.
- **Plain HTTP, non-80/443 ports:** the allowlisted path **raw-pipes** through
  the guard without MITM — the agent dials the real host/port directly, the
  guard forwards it as a Layer-3 router (as in `egress.md`), and the flow is
  **logged by `conntrack`** (`egress-log.js`) rather than a Layer-7 proxy. There
  is nothing to swap (no credential), so there is nothing to terminate.

### Relationship to `api_proxy` (additive)

`network.allowlist` and `api_proxy` answer two different questions and both are
honored simultaneously under `egress: off`:

| Concern | `api_proxy:` | `network.allowlist:` |
|---|---|---|
| What it means | "which upstreams does the guard re-dial, swapping a real key" | "which host:port destinations may the agent's own packets reach" |
| Layer | 7 — TLS termination + header rewrite | 3 — FORWARD ACCEPT + DNS allow + raw pipe |
| Enforced where | `tls-interceptor.js` (+ `dns-server.js` by hostname) | `entrypoint.sh` FORWARD rules + `dns-server.js` predicate |
| Carry channel | sealed secret payload (`secrets.api_proxy`) — it holds real keys | plain env var (non-secret network policy) — like `SLOPBOX_EGRESS` |
| Requires a credential? | yes (host+agent half, `fake`) | no |
| Port | 443 (80 redirect only) | any named port |

The union is: in `off` mode the agent may reach **the guard itself**, **every
`api_proxy` upstream (re-dialed by the guard)**, and **every `network.allowlist`
host:port (raw-piped by the guard as a router)**. Nothing else.

## Tier-by-tier wiring

This is a *network* policy, so — unlike the credential table — it rides a plain
env var and is enforced in `iptables`, not in the sealed payload. Four tiers
change:

### 1. Config schema — `runner/types/config.js`

Add `network.allowlist` under the existing `network` object:

```js
'network': {
  'properties': {
    'egress': { /* unchanged */ },
    'allowlist': {
      'type': 'array',
      'items': {
        'type': 'object',
        'additionalProperties': false,
        'required': ['host'],
        'properties': {
          'host':    { 'type': 'string' },           // hostname | IP | CIDR
          'ports':   { 'type': 'array', 'items': { 'type': 'integer', 'minimum': 1, 'maximum': 65535 } },
          'scheme':  { 'type': 'string', 'enum': ['http', 'https'], 'default': 'http' } // open: which to pipe raw vs intercept
        }
      }
    }
  }
}
```

`ports` is required for real use but left un-`required` in schema for the
"hostname only, all ports" degenerate case; the resolver normalizes the
ambiguity away (see below).

### 2. Resolver — `runner/resolvers/network.js`

- Normalize `network.allowlist` into a frozen `box.network.allowlist`, each
  entry resolved to `{host, ports[]}` (missing `ports` → explicit `[]` meaning
  "resolved name only, no port admission — effectively unusable for TCP", so a
  malformed entry surfaces rather than silently defaulting to all ports).
- Validate each `host` parses as hostname/IP/CIDR (reuse the `new URL` / `net`
  logic already in `guard.js`/`credentials.js` for hostname extraction) and that
  ports are integers in range.
- Fold it into `resolveNetwork`'s returned object, next to `egress`.

### 3. Env plumbing — `runner/lib/compose.js`

Emit `SLOPBOX_ALLOWLIST` (a compact JSON string, matching how `SLOPBOX_EGRESS`
is a scalar because a single env var cannot expand into a compose sequence):

```js
SLOPBOX_ALLOWLIST: JSON.stringify(box.network.allowlist)
```

The guard parses it at startup. This is the same non-secret channel `egress`
already uses (a network policy, not a credential).

### 4. Guard enforcement — `docker/guard/`

**`bin/entrypoint.sh` (Layer 3 — the actual seal, and the decisive change):**
when `EGRESS_MODE=off`, replace the terminal `-j REJECT` with
*per-destination ACCEPT rules derived from the allowlist, followed by the
terminal REJECT*:

```sh
# for each allowlist entry's resolved IP + port:
iptables -A FORWARD -i "${INTERNAL_IF}" -d <ip-or-cidr> -p tcp --dport <port> -j ACCEPT
iptables -A FORWARD -i "${INTERNAL_IF}" -j REJECT   # still terminal
```

The ACCEPT rules sit **above** the terminal REJECT. DNS for allowlisted names is
resolved at guard start (or cached), so the guard knows the concrete IP(s) to
accept. This is the piece that makes a host-bridge IP (`172.17.0.1`) or a LAN
IP reachable while everything else stays sealed.

**`services/dns-server.js` (DNS allowlist):** under `off` mode, extend the
`isAllowedDomain` predicate to also admit `network.allowlist` hostnames (exact
or subdomain, reusing the existing `endsWith` logic in
[`isAllowedDomain`](../../docker/guard/services/dns-server.js)). IP/CIDR entries
skip the DNS gate (they don't resolve) and rely on FORWARD ACCEPT alone.

**`services/tls-interceptor.js` (Layer 7, mostly a no-op):** allowlisted
non-80/443 ports are *not* intercepted — they flow at Layer 3 and are logged by
`conntrack`, not the HTTP proxy. The interceptor's `egressMode === 'off'` refuse
paths stay; they simply never see allowlisted non-80/443 traffic because that
traffic is not `REDIRECT`ed onto their ports. If we later decide an allowlisted
`https` host on 443 should also raw-pipe (rather than MITM+swap, which is
`api_proxy`'s domain), that fork is surfaced explicitly in the schema
(`scheme`) rather than guessed.

### What does **not** change

- **The sealed `api_proxy` path** — it keeps carrying real keys and keeps owning
  443 credential-swap. Allowlist entries carry no secrets and are never sealed.
- **`egress: on` behavior** — the allowlist is only consulted in `off` mode;
  `on` stays default-allow-through-the-guard (the allowlist is a *tightening*, so
  it is inert when egress is already permissive).
- **The destination blocklist** (metadata/link-local/loopback) still applies in
  both modes; an allowlisted destination that collides with the blocklist stays
  blocked (the blocklist is ordered first).

## Interaction with the threat model

The invariant in [`README.md`](README.md) is: *the agent never reads the guard's
secrets and never reaches the open network except through the guard.* An
allowlist does not weaken the first half (no secrets involved), and it honors
the second half *more precisely*: instead of a binary `off`, the boundary becomes
"the guard, the `api_proxy` upstreams, and exactly these `host:port` endpoints."

The security properties to preserve and state explicitly:

- **No LAN-fan-out-by-default.** Every allowlisted destination is a *declared*
  host (or CIDR) *and* a declared port. Omitting `ports` is the degenerate "no
  port admitted" case, not "all ports."
- **Plain-HTTP MITM is opt-in, out of scope now.** Raw-piping an allowlisted port
  means the guard sees the flow (via `conntrack`) but not application bytes. That
  is acceptable for local models (nothing to swap) and keeps the interceptor
  unchanged. If byte-level visibility on allowlisted HTTP is later required, it
  becomes a `scheme: http` interception path — a separate design, not folded in
  here.
- **Stay-behind-`egress: off`.** The feature only tightens `off`; it never widens
  `on`. A future "allowlist defines the *only* reachable set even in `on` mode"
  is possible but is explicitly out of scope to avoid changing default behavior.

## Why "local LLM via plain HTTP" is the anchor use case

Concretely, this makes the common setups work under `egress: off`:

| Local backend | Typical endpoint | Allowlist entry |
|---|---|---|
| Ollama | `http://host.docker.internal:11434` | `{host: host.docker.internal, ports: [11434]}` |
| vLLM (OpenAI-compatible) | `http://<ip>:8000/v1` | `{host: <ip>, ports: [8000]}` |
| LM Studio | `http://<ip>:1234/v1` | `{host: <ip>, ports: [1234]}` |
| llama.cpp server | `http://<ip>:8080` | `{host: <ip>, ports: [8080]}` |

Each is plain HTTP on a non-80/443 port from the bridge/LAN — exactly the case
the current `api_proxy`/`egress: off` combination excludes and that this design
admits without giving up isolation.

## Open forks still to settle before implementation

The spec above resolves the main shape, but three choices are worth confirming
against real topologies before coding:

1. **Ports: required or wildcard-able?** This doc makes `ports` effectively
   required (missing → no port admitted). A `ports: [*]` wildcard for "any port
   on this host" is a safety lever worth a decision — it is *not* in the schema
   above on purpose.
2. **Hostname resolution timing:** `entrypoint.sh` needs IPs to install FORWARD
   rules, but DNS answers can change (CDN, DHCP). Resolve-at-start with a TTL
   refresh is the default; a moving IP is an acknowledged limitation.
3. **Should `network.allowlist` also be honored in `on` mode** as a *shrink* of
   the default-allow boundary (turning `on` into "allowlist-only")? Kept out of
   scope here to avoid changing default behavior.

## Change-by-change implementation checklist

- [ ] `runner/types/config.js` — add `network.allowlist` schema.
- [ ] `runner/resolvers/network.js` — `resolveAllowlist(config)` → `box.network.allowlist`; validate + normalize.
- [ ] `runner/lib/compose.js` — emit `SLOPBOX_ALLOWLIST` env.
- [ ] `docker/guard/server.js` — parse `SLOPBOX_ALLOWLIST`, pass to the DNS + (via env/script) FORWARD tiers.
- [ ] `docker/guard/bin/entrypoint.sh` — per-destination `-j ACCEPT` above the terminal `-j REJECT` when `off`.
- [ ] `docker/guard/services/dns-server.js` — extend the `off` predicate with allowlist hostnames.
- [ ] Tests — `test/suites/egress.js` (resolve), `test/suites/dns-server.js` (predicate), a new FORWARD-rule test, and config-schema/layering tests.
- [ ] Docs — update [`egress.md`](egress.md) and [`README.md`](README.md) to describe the allowlist tier alongside `api_proxy`.

## Not covered (follow-up, not in scope)

- Byte-level logging of allowlisted plain-HTTP flows (needs a plain-HTTP
  interception path; today they are IP flows only).
- CIDR allowlist with port ranges (`ports: 8000-8010`).
- Allowlist-as-default-boundary in `on` mode.
- DinD inner-container flows addressed specifically to allowlisted endpoints
  (they already funnel through the agent's default route and would be covered,
  but attribution is the existing TODO in `egress.md`).
