# Guard egress allowlist (domain + IP)

Status: design proposal (not yet implemented).

## Problem

The guard currently enforces **no configurable allowlist** on what the agent may
reach. Today:

- The `services:` / `guard.api_proxy` table is a **credential-swap** table only —
  non-listed hosts are piped through raw, never blocked.
- A hard-coded destination **blocklist** in `egress.sh` rejects only cloud
  metadata (`169.254.0.0/16`), loopback, the invalid `0.0.0.0/8`, and direct DNS
  egress. The RFC1918 LAN block is commented out.
- `dns-server.js` is a forwarder/logger: it returns real answers and only
  observes, it never blocks.

So the agent can currently reach anything non-blocklisted. We want a configurable
**domain allowlist** and an **IP/CIDR allowlist**.

## Threat-model framing (the important part up front)

A domain allowlist enforced only in the DNS server or the TLS interceptor is
**advisory**, not a hard boundary: a determined agent can dial a bare IP, resolve
out-of-band (over a non-53 port), or use a hardcoded host→IP map to bypass any
hostname check. A domain allowlist is only *enforceable* if it is backed by an
IP-level rule.

Therefore the design treats the **IP/CIDR allowlist as the real boundary** and
the **domain allowlist as a convenience/first-order gate** layered on top.

## Layers

```
agent → DNS resolver (domain gate, advisory)
      → TLS interceptor (domain gate, advisory)
      → iptables FORWARD (IP/CIDR gate, authoritative)
```

- **iptables (authoritative).** Every forwarded packet, regardless of how the
  agent chose the destination, must pass FORWARD. This is the layer that cannot
  be bypassed by IP-dialing or out-of-band resolution.
- **DNS + interceptor (advisory).** Fast, human-friendly rejections with good
  log/error messages; block the naive/accidental case before it ever reaches the
  wire.

## Config surface

Lives under the existing `guard` namespace (see
[`api-proxy-config-rename.md`](api-proxy-config-rename.md)), as a sibling of
`api_proxy` — **not** inside it:

```yaml
# .slopbox/config.yml
guard:
  api_proxy:
    deepinfra: { ... }

  egress:
    mode: allowlist            # allowlist (default-deny) | blocklist (default-allow) | off (default)
    ip:
      allow: ["34.80.0.0/15"]  # CIDRs the agent may reach (authoritative)
      block: []                # always-blocked CIDRs (SSRF metadata, LAN, etc.)
    domains:
      allow:                   # advisory hostname allowlist
        - api.deepinfra.com
        - "*.githubusercontent.com"
      block: []                # always-blocked hostnames
```

### Semantics

| Field | Meaning |
|-------|---------|
| `egress.mode` | `allowlist` → default-deny (only listed reachable); `blocklist` → default-allow (deny list only); `off` → today's behavior. |
| `egress.ip.allow` / `block` | CIDRs enforced in `iptables FORWARD`. Authoritative. |
| `egress.domains.allow` / `block` | Hostnames (suffix/wildcard match) enforced in DNS + interceptor. Advisory. |

## How each layer enforces

### 1. IP/CIDR (authoritative) — `egress.sh`

Replace the hard-coded blocklist with rules feed from the resolved config. The
FORWARD chain is already the correct, single chokepoint.

- Always keep the SSRF/metadata/loopback/invalid rejects (never user-overridable).
- In `allowlist` mode, add a terminal `REJECT` after the `allow` rules so anything
  not explicitly allowed is dropped.
- **Guard-exempt paths must never be re-diverted or blocked:** the guard's own
  upstream dials egress `guard-egress`, not proxy-net, so scoping rules to
  `-i ${INTERNAL_IF}` (as today) keeps the guard's own outbound clear. DNS to
  `dns-server.js` and the 80/443 REDIRECT into the interceptor must be exempted
  from the egress REJECT as well.

### 2. Domain gate (advisory) — `dns-server.js`

Match each queried domain against `allow`/`block` before forwarding:

- `mode: allowlist` + no match → NXDOMAIN/REFUSED, log `event: dns-denied`.
- `block` match → same.
- Otherwise forward as today.

Shortcoming (acceptable, documented): only governs domains the agent resolves
through the guard's DNS; direct-IP traffic and hardcoded host→IP maps bypass it.
The IP layer is the real boundary.

### 3. Domain gate (advisory) — `tls-interceptor.js`

In `serveTls`, after `swapFor(hostname)` (or before the raw-pipe fallback), check
the SNI host against the domain policy:

- `block` match, or `allowlist` mode without a match → destroy the socket
  (optionally respond with a small TLS alert / `403` on the plain-HTTP path).
- Log `event: tls-denied`.

The domain list is keyed on the SNI/host the interceptor already resolves at
[`tls-interceptor.js` L142–163](guard/tls-interceptor.js) — no new plumbing to
recover the hostname.

## Shipping the policy to the guard

The allowlist contains **no secrets** — only domains and CIDRs — so it should
**not** ride inside `SECRETS_ENCRYPTED` (which is reserved for credentials and is
security-sensitive). Instead:

- Ship as a plain env var (e.g. `GUARD_EGRESS_POLICY`, JSON) or a read-only
  bind-mounted file, like the CA cert.
- This keeps secret-handling code untouched and lets the policy be edited/rebuilt
  without touching the sealed channel.

## Resolution chain (runner side)

Mirror the existing `services` resolver pattern:

1. `runner/types/config.js` — add `guard.egress` schema.
2. `runner/resolvers/` — new `egress.js` (or extend `services.js`) that reads
   `config.guard.egress` and normalizes CIDRs + domain patterns
   (`*.example.com` → suffix rules).
3. `runner/lib/build.js` → pass the normalized policy to compose env
   (unsealed), or write the policy file to `<box>/.slopbox/egress-policy.json`
   and bind-mount it.
4. `docker/compose.yml` — mount the policy / set the env on the guard service.

## Difficulty

| Piece | Effort | Notes |
|-------|--------|-------|
| Config schema + resolver | Easy | Mirrors `services.js`; small, well-isolated. |
| Shipping policy (env/mount) | Easy | No secret-channel changes. |
| **IP allowlist** (iptables) | Easy–medium | Extend `egress.sh`; scoping + guard exemptions are the careful part. |
| **Domain allowlist** (DNS + interceptor) | Medium | Advisory only; wildcard/suffix matching + deny responses. |
| Airtight domain enforcement | **Hard / not attempted** | Would require DNS-pinning + IP re-resolution + TTL expiry — out of scope here; the IP layer provides the actual boundary. |

## Open questions

1. **Default mode.** `off` (back-compat) or `blocklist` (keep current metadata
   block, still default-allow egress)? Recommend `off` initially with the
   metadata block preserved as unconditional.
2. **Wildcard syntax** for domains (`*.example.com` vs suffix match by default).
3. **IPv6** — today's rules are IPv4-only; decide whether `ip.allow` must also
   take IPv6 CIDRs.
4. **Dynamic IPs.** CDN-backed providers (DeepInfra, OpenAI) publish large,
   rotating ranges; a strict IP allowlist is a maintenance cost. Document that
   `domains.allow` + an open-but-logged IP posture is the pragmatic default for
   such providers, reserving strict `ip.allow` for metadata/LAN isolation.
