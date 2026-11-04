# Egress Proxy

> **Status:** egress is implemented with **router (NAT) mode** — the guard is a
> NAT router (FORWARD + MASQUERADE) plus a DNS forwarder. The actual wiring and
> rationale live in [`egress-gateway.md`](egress-gateway.md). The earlier
> "Option B" (transparent proxy — DNS forwarder + `iptables REDIRECT` +
> `redsocks` + a loopback SOCKS5 server) was superseded; this file keeps the
> options/tradeoff analysis below for reference.

## Threat model

The `agent` container is **untrusted**: it runs arbitrary (possibly adversarial)
tooling as part of a coding agent.

The `guard` container is **trusted** and holds real secrets — inference API keys,
auth for chat, and other credentials — on its own filesystem and in memory.

The invariant this feature protects:

> The agent must never be able to read the guard's secrets, and must never be
> able to reach the open network except through the guard.

Egress proxying (DNS + TCP logging) is one service the guard provides. It is
secondary to the primary concern: the guard is a secrets vault that the agent
must be kept out of.

## Isolation axes (what actually keeps secrets safe)

Namespaces are separate from filesystem and process isolation:

| Axis | What it shares | Shares secrets? |
|------|----------------|-----------------|
| `network_mode: service:guard` | network stack only | No |
| shared volume / `/secrets` mount | filesystem | **Yes — do not do this** |
| `pid: service:guard` | process list | **Yes — do not do this** |
| Docker socket mount | daemon control | **Yes — do not do this** |

The secrets live on guard's filesystem/memory, and are **not** exposed over
loopback (nothing listens there except services intentionally offered to the
agent). Therefore sharing the *network* namespace does not expose secrets. The
network/topology choice should be made on its own merits (setup complexity, log
attribution, IP separation) — not on "untrusted agent shares a stack with the
secrets holder," because that stack never held the secrets.

The only mechanisms that would actually leak secrets are filesystem/pid/socket
sharing, which are explicitly forbidden here.

## Architecture: guard as a trusted broker

The agent has **no route to the internet**. Its only network surface is the
guard. The guard brokers everything the agent needs:

```
agent ──(DNS query)──> guard DNS resolver ──> upstream
agent ──(sensitive call)──> guard broker ──> upstream (guard attaches keys)
agent ──(outbound TCP)──> guard egress ──> internet
```

Because the agent's sensitive calls (chat, inference) already go through a
service the guard offers, the broker/chokepoint model already exists. Egress
proxying is just one more broker service.

> Note: this section originally described egress as an *explicit-proxy* only.
> The implementation is **router (NAT) mode**: the guard runs `NET_ADMIN` +
> `ip_forward` + FORWARD/MASQUERADE and is a packet-level chokepoint for all IP
> traffic, with a destination blocklist. The broker model below still applies to
> sensitive calls; transparent TCP egress is handled at the packet level. See
> [`egress-gateway.md`](egress-gateway.md).

- Agent has no default route to the outside; its pinned gateway is the guard.
- Agent can reach guard only (one controlled hop).
- Guard authenticates/whitelists, attaches its keys, forwards, returns results.
- Egress: guard runs `NET_ADMIN` + `ip_forward` + FORWARD/MASQUERADE (router
  mode) with a destination blocklist and DNS forced through the forwarder.

### Agent hardening checklist

These are the controls that actually protect against the untrusted agent,
regardless of topology:

- [ ] `cap_drop: ALL` (no `NET_ADMIN`, no privileged, no raw sockets).
- [ ] No `/var/run/docker.sock` mount.
- [ ] No shared volume carrying secrets.
- [ ] No `pid: service:guard`.
- [ ] Internal network only (`internal: true`), no default route to outside.
- [ ] DNS forced to the guard (real answers or hijack as chosen below).

## Egress options

Two ways to handle the agent's outbound TCP. Pick one.

### Option A — DNS hijack + SNI/TLS proxy (HTTPS-only)

The DNS server answers every A query with the guard's IP, so all connections
land on the guard, which parses the TLS ClientHello to recover the destination.

- Pro: simple, no iptables, no extra privileges.
- Con: **HTTPS/TLS only** — arbitrary TCP has no in-band destination to read,
  so non-TLS traffic cannot be routed.

See the [corrected DNS responder](#corrected-dns-responder) and
[SNI proxy](#sni-proxy) below.

### Option B — Transparent proxy (all TCP) — superseded

If the agent needs arbitrary TCP (not just HTTPS), the DNS hijack alone cannot
work: hijacking to a single IP erases the real destination, and only
TLS/HTTP carry a recoverable destination string in-band.

The original Option B used `redsocks` + `iptables` DNAT/REDIRECT inside the
guard, plus a DNS **forwarder** (real answers, not hijack) that logs domain
names:

- Pro: genuinely protocol-agnostic, logs `dest_ip:dest_port` for everything.
- Con: more setup — `redsocks` + `iptables` + `NET_ADMIN` on guard; domain↔IP
  mapping is best-effort (CDNs, many-domains-per-IP make it non-1:1).

> Superseded: the implementation now uses **router (NAT) mode** instead (see
> [`egress-gateway.md`](egress-gateway.md)) — kernel `FORWARD` + `MASQUERADE`
> with a destination blocklist and `conntrack -E` flow logging. This drops the
> user-space `redsocks` + SOCKS5 relay (and its failure modes) and, unlike Option
> B, forwards UDP and ICMP too. The original transparent-proxy description is kept
> here only as a historical tradeoff reference.

Logging tradeoff:

- Option A logs **domains** (from SNI) + the resolved IP.
- Option B logs **real IPs + ports** for everything, and domain names only
  where the DNS forwarder also logs them; IP → domain is not 1:1.

## Reference implementation (Option A snippets)

Corrected DNS responder, fixing the AAAA/flag/qtype issues in the original:

```js
// ==========================================
// 1. DNS SERVER: Log domains & hijack traffic
// ==========================================
const GUARD_IP = '172.30.0.10'
const TTL = 60

function logDNS(fields) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), ...fields }))
}

const dnsServer = dns2.createServer({
  udp: true,
  handle: (request, send, rinfo) => {
    const [question] = request.questions
    if (!question) {
      const empty = dns2.Packet.createResponseFromRequest(request)
      empty.header.rcode = dns2.Packet.RCODE.FORMERR
      return send(empty)
    }

    const domain = question.name
    const qtype = dns2.Packet.TYPE[question.type] || question.type

    const response = dns2.Packet.createResponseFromRequest(request)
    response.header.qr = 1
    response.header.aa = 1
    response.header.ra = 0
    response.header.rcode = dns2.Packet.RCODE.NOERROR

    if (question.type === dns2.Packet.TYPE.A) {
      response.answers.push({
        name: domain,
        type: dns2.Packet.TYPE.A,
        class: dns2.Packet.CLASS.IN,
        ttl: TTL,
        address: GUARD_IP,
      })

      logDNS({ event: 'dns', qtype, domain, action: 'hijack', answer: GUARD_IP, client: rinfo.address })
    } else if (question.type === dns2.Packet.TYPE.AAAA) {
      // Empty NOERROR => "IPv6 not available", forcing IPv4 fallback.
      logDNS({ event: 'dns', qtype, domain, action: 'empty', answer: null, client: rinfo.address })
    } else {
      logDNS({ event: 'dns', qtype, domain, action: 'empty', answer: null, client: rinfo.address })
    }

    send(response)
  },
})

dnsServer.listen(53, '0.0.0.0', () => {
  console.log('[GUARD] DNS Server listening on UDP 53')
})
```

SNI/TLS proxy, fixing the data-before-connect race and error handling:

```js
// ==========================================
// 2. SNI PROXY: Log real IP & forward traffic
// ==========================================
import net from 'net'
import { promises as dns } from 'dns'
import sni from 'sni'

const sniServer = net.createServer((clientSocket) => {
  let serverSocket = null

  const route = (data) => {
    try {
      const domain = sni(data)
      if (!domain) {
        console.log('[SNI LOG] Dropped connection: No SNI present')
        return clientSocket.end()
      }

      dns.resolve4(domain).then((addresses) => {
        const realIp = addresses[0]
        console.log(JSON.stringify({ event: 'connect', domain, ip: realIp }))

        serverSocket = net.connect(443, realIp)
        serverSocket.on('error', () => clientSocket.end())
        serverSocket.on('connect', () => {
          serverSocket.write(data)
          clientSocket.pipe(serverSocket)
          serverSocket.pipe(clientSocket)
        })
      }).catch((err) => {
        console.error('[GUARD] DNS error:', err.message)
        clientSocket.end()
      })
    } catch (err) {
      console.error('[GUARD] Error routing connection:', err.message)
      clientSocket.end()
    }
  }

  clientSocket.on('data', route)
  clientSocket.on('error', () => {
    if (serverSocket) serverSocket.end()
  })
})

sniServer.listen(443, '0.0.0.0', () => {
  console.log('[GUARD] SNI Proxy listening on TCP 443')
})
```

## Compose (Option A)

```yaml
networks:
  proxy-net:
    internal: true
    ipam:
      config:
        - subnet: 172.30.0.0/24
  public-net:
    driver: bridge

services:
  guard:
    build: ./guard
    networks:
      proxy-net:
        ipv4_address: 172.30.0.10
      public-net:
    dns:
      - 8.8.8.8

  agent:
    build: ./agent
    cap_drop:
      - ALL
    networks:
      - proxy-net
    dns:
      - 172.30.0.10
    depends_on:
      - guard
```

Notes on the Compose changes from the original:

- Removed the incorrect `expose` block — it does not publish anything and is
  not what makes services reachable. Containers on a shared network already
  reach each other on any port. `expose` is documentation-only.
- `public-net` now has a `driver`, so guard actually has internet egress.
- Guard gets its own upstream `dns` so its `dns.resolve4` calls don't loop.
- `cap_drop: ALL` on the agent (hardening).
