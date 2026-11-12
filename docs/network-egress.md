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

1. **The guard itself** — the agent's DNS is still answered by the guard's
   forwarder, and the guard still publishes the agent's dsh UI.

2. **`guard.api_proxy` hosts** — the transparent TLS interceptor and credential
   swap continue to work: the agent can still dial the endpoints named under
   `guard.api_proxy:` (e.g. `api.deepinfra.com`) and have its fake `proxy_secret`
   swapped for the real upstream key. Model calls still succeed.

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
Everything outside `guard.api_proxy` — including bare-IP dials, DNS exfiltration
to other resolvers, and LAN probing — is cut.

## How it is enforced

`off` is enforced at two cooperating layers in the guard, either of which is
authoritative on its own for the traffic it sees:

1. **`iptables` FORWARD — the hard packet boundary.** Because every outbound
   packet from the agent crosses FORWARD (the agent's default route is pinned to
   the guard, and `proxy-net` is `internal` with no route of its own), a terminal
   REJECT in FORWARD cannot be bypassed by dialing an IP directly, resolving out
   of band, or hardcoding a host→IP map. In `off` mode `egress.sh` installs
   `-A FORWARD -i <internal-if> -j REJECT` in place of the usual ACCEPT rules,
   dropping **all** forwarded traffic — public internet and RFC1918 LAN alike.

2. **The TLS interceptor — closes the only hole FORWARD can't see.** `80/443`
   traffic is REDIRECTed into `tls-interceptor.js` *before* it would be forwarded;
   for allowlisted hosts it re-dials the origin from the guard's own outbound
   (`guard-egress`), which is the guard's traffic, never forwarded. So in `off`
   mode the interceptor must also refuse hosts **not** in `guard.api_proxy`
   instead of raw-piping them — otherwise a non-allowlisted `80/443` dial would
   ride out the guard's own egress and slip past the FORWARD REJECT.

What stays reachable in `off`:

- **The guard's own listeners** — DNS forwarder, TLS interceptor (80/443), and
  the UI relay are destinations *on the guard itself* (delivered as `INPUT`, not
  `FORWARD`), so the terminal FORWARD REJECT does not touch them.
- **`guard.api_proxy` hosts** — interceptor-terminated and re-dialed by the
  guard out `guard-egress`, so they never pass through FORWARD.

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

## Default and back-compat

`network.egress` defaults to `on` when omitted, so existing boxes (which have no
`network:` block) are unchanged. The switch is additive: introducing it does not
alter the current blocklist behavior, and only a box that explicitly sets
`egress: off` tightens its boundary.
