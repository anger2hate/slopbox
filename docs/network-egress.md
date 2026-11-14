# Network egress (`network.egress`)

`network.egress` is a box-level switch that governs whether the **agent** may
reach the network at all. It does not affect the **guard** — the guard is the
trusted broker and always keeps its own outbound path.

```yaml
# .slopbox/config.yml
network:
    egress: on | off   # optional — default: on
```

## The two states

| Setting | What the agent may reach |
|---------|--------------------------|
| `on` (default) | The open internet (through the guard's NAT router), subject to the guard's hard-coded destination blocklist (cloud metadata, link-local, loopback, invalid ranges). |
| `off` | **Nothing**, except the guard and the hosts declared under `guard.api_proxy:`. |

`on` is the default and preserves today's behavior exactly: the agent's
internet traffic funnels through the guard (see
[`guard-services/egress.md`](guard-services/egress.md)), where a destination
blocklist keeps it away from cloud metadata and loopback, but otherwise egress is
open.

`off` is a hard boundary. The agent can no longer:

- download packages from `docker.com`, GitHub, npm, PyPI, or any other public host;
- reach **anything on the local network** (host LAN, sibling boxes, the Docker
  host's services) — only the guard remains reachable;
- make general outbound connections of any kind.

## What `off` keeps working

Two paths stay open, because both are the guard doing its trusted job:

1. **The guard itself** — the agent's dsh UI is still published by the guard.
   The guard's DNS forwarder still answers, but in `off` mode it **refuses**
   lookups for anything outside the `guard.api_proxy` allowlist, so DNS cannot
   be used to resolve (or exfiltrate to) arbitrary domains.

2. **`guard.api_proxy` hosts** — the transparent TLS interceptor and credential
   swap continue to work: the agent can still dial the endpoints named under
   `guard.api_proxy:` (e.g. `api.deepinfra.com`) and have its fake `proxy_secret`
   swapped for the real upstream key. Model calls still succeed, and the DNS
   forwarder still resolves these hostnames.

```yaml
network:
    egress: off
guard:
    api_proxy:
        deepinfra:
            endpoint: https://api.deepinfra.com
            # ... credentials + proxy_secret
```

So `off` is not "the agent goes dark". It is "the agent may talk to **its
allowlisted model providers** (via the interceptor) and **nothing else**."
Everything outside `guard.api_proxy` — including bare-IP dials, DNS resolution
of arbitrary domains (and DNS exfiltration), and LAN probing — is cut.

## How it is enforced

`off` is enforced at three cooperating layers in the guard, either of which is
authoritative on its own for the traffic it sees:

1. **`iptables` FORWARD — the hard packet boundary.** Because every outbound
   packet from the agent crosses FORWARD (the agent's default route is pinned to
   the guard, and `sandbox_net` is `internal` with no route of its own), a terminal
   REJECT in FORWARD cannot be bypassed by dialing an IP directly, resolving out
   of band, or hardcoding a host→IP map. In `off` mode `egress.sh` installs
   `-A FORWARD -i <internal-if> -j REJECT` in place of the usual ACCEPT rules,
   dropping **all** forwarded traffic — public internet and RFC1918 LAN alike.

2. **The TLS interceptor — closes the only TCP port hole FORWARD can't see.**
   `80/443` traffic is REDIRECTed into `tls-interceptor.js` *before* it would be
   forwarded; for allowlisted hosts it re-dials the origin from the guard's own
   outbound (`egress_net`), which is the guard's traffic, never forwarded. So in
   `off` mode the interceptor must also refuse hosts **not** in `guard.api_proxy`
   instead of raw-piping them — otherwise a non-allowlisted `80/443` dial would
   ride out the guard's own egress and slip past the FORWARD REJECT. (The plain-HTTP
   80 listener likewise refuses outright in `off` mode instead of 301-redirecting.)

3. **The DNS forwarder — closes the resolution/exfiltration channel.** DNS is
   `DROP`ed in FORWARD so the agent cannot reach a public resolver directly; the
   only DNS path is the guard's forwarder. In `off` mode that forwarder REFUSES
   lookups for any domain not on the `guard.api_proxy` allowlist, so DNS cannot be
   used to resolve arbitrary hosts or to tunnel data out through queried
   subdomains.

What stays reachable in `off`:

- **The guard's own listeners** — the TLS interceptor (80/443) and the UI relay
  are destinations *on the guard itself* (delivered as `INPUT`, not `FORWARD`),
  so the terminal FORWARD REJECT does not touch them. The DNS forwarder also
  stays reachable, but refuses non-allowlisted lookups (see above).
- **`guard.api_proxy` hosts** — interceptor-terminated and re-dialed by the
  guard out `egress_net`, so they never pass through FORWARD.

The combined result: the agent can dial its allowlisted providers and the guard,
and every other destination is unreachable — whether it is reached by hostname,
bare IP, or an arbitrary port.

## Relationship to `guard.api_proxy`

`guard.api_proxy` is a **credential-swap** table, not an egress policy. It answers
"whose credentials do we swap in?", independently of whether those hosts are
reachable. `network.egress` is the orthogonal question: "may the agent make
network connections at all, and to whom?".

- `egress: on` — api_proxy hosts are intercepted+swapped; any other host is piped
  through raw (today's behavior).
- `egress: off` — api_proxy hosts are still intercepted+swapped **and remain the
  only reachable destinations**; all other hosts are unreachable.

This is the intended sharpening of the trust boundary: an agent with `egress: off`
can run inference against its allowlisted providers and edit the directory it was
given, but cannot exfiltrate that directory, download arbitrary code, or probe the
host's network.

## Known limits: same-bridge neighbors are outside the guard's reach

`off` only governs traffic the guard **forwards**. Anything the agent can reach on
its own L2 segment — the `sandbox_net` `/29` itself — never crosses FORWARD, so the
guard cannot see or block it. In practice this means two addresses remain
visible to a probing agent even with `egress: off`:

- The **bridge gateway** at `.base+1` (e.g. for subnet `10.17.10.176/29`, the host
  `10.17.10.177`). This is the Docker bridge interface living in the host's (or
  the Docker VM's) network namespace, so any service *there* that listens on
  `0.0.0.0` is reachable from the agent.
- Any other container accidentally attached to the same `sandbox_net`.

On macOS (Colima/Docker Desktop), `.base+1` commonly exposes the guest VM's
`sshd` (e.g. `OpenSSH_9.6p1 Ubuntu` for Colima) on port 22. This is **not a
practical risk**: the VM is a disposable Linux guest isolated from the macOS host
by Apple's hypervisor, and the agent holds no SSH key or password for it, so the
port is enumerable but not exploitable — a scanner sees "SSH open," an attacker
gets a refused auth. It is also transport-hardened (post-quantum hybrid KEX,
AEAD ciphers, ed25519), so there is no broken algorithm to leverage.

If you want to silence the enumeration, scope the guest sshd to its management
interface (e.g. `ListenAddress` in the VM's `sshd_config`) rather than `0.0.0.0`;
this is a host/VM-side concern and deliberately not managed by slopbox, which
would otherwise have to reach into the Docker backend's networking to close it.

## Default and back-compat

`network.egress` defaults to `on` when omitted, so existing boxes (which have no
`network:` block) are unchanged. The switch is additive: introducing it does not
alter the current blocklist behavior, and only a box that explicitly sets
`egress: off` tightens its boundary.
