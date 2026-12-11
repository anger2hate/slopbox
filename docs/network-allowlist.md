# Network allowlist (`network.allowlist`)

**Status:** implemented v1 design.

`network.egress: off` currently lets the agent reach only the guard and
`api_proxy` origins re-dialed by it. `network.allowlist` adds declared
`host:port` exceptions for local models and package registries without sharing
credentials or enabling general egress. `api_proxy` remains the separate
credential-swap table.

## Configuration

```yaml
network:
  egress: off
  allowlist:
    - host: host.docker.internal
      ports: [11434]          # Ollama on the host bridge
    - host: 172.17.0.1
      ports: [8000]           # vLLM on a native-Linux bridge
    - host: registry.npmjs.org
      ports: [443]            # npm package downloads
```

Each entry follows these rules:

- `host` is required and must be a DNS hostname or one IPv4 address. CIDRs and
  IPv6 are not supported in v1.
- `ports` is a required, non-empty array of unique integer TCP ports. Port 53 is
  forbidden; DNS remains available only through the guard.
- Ports 80 and 443 require a hostname because admission uses `Host` or SNI.
  Other ports accept either hostnames or IPv4 addresses.
- Hostname matching is exact and case-insensitive; subdomains and redirect
  targets require their own entries. Registry policies must include every
  required registry, authentication, and blob/CDN hostname.
- Syntax errors, forbidden or missing ports, and hostnames without an IPv4
  answer fail startup loudly. Nothing silently defaults to all ports.
- The allowlist applies only when `egress: off`; `egress: on` is unchanged.

Normalize valid entries into frozen `{host, ports[]}` records. There is no
`scheme` field, port shorthand, range, or wildcard.

A local service must listen on `0.0.0.0` or another Docker-reachable interface;
listening only on host loopback (`127.0.0.1`) is not enough. On Docker Desktop,
use `host.docker.internal`; on native Linux, use the applicable bridge address
and configure the service to accept the container connection.

## Enforcement

Use two paths because ports 80/443 are already redirected to the interceptor
and cannot be enabled merely by adding FORWARD rules.

| Traffic | Path |
|---|---|
| Hostname on 443 | TLS interceptor; guard re-originates TLS without credential or header rewriting |
| Hostname on 80 | HTTP interceptor; guard re-originates the original request based on `Host` |
| Hostname/IPv4 on other allowed ports | Layer-3 FORWARD ACCEPT and NAT |
| Other destinations | Existing `egress: off` refusal remains in force |

### Layer 7: ports 80/443

For 443, an `api_proxy` match takes precedence and retains credential swapping.
Otherwise an exact network-allowlisted `host:443` uses the existing upstream
TLS path with no rewriting. This terminates and re-originates TLS using the box
CA; it is not end-to-end IP passthrough. For network entries, the guard resolves
an IPv4 upstream address on each connection, so rotating registry/CDN addresses
need no firewall TTL refresh.

For 80, an exact network-allowlisted `Host:80` is forwarded directly rather
than refused. Preserve and send the entire buffered request before piping both
directions. Requests without a usable hostname are refused. In `egress: on`
mode every `Host:80` is forwarded on this same transparent path (no HTTPS
redirect), so plain-HTTP clients work end to end.

Apply the destination blocklist to these guard-originated upstream dials as
well as to forwarded traffic. Allowing a public registry must not turn the
interceptor into general egress: all other hosts stay refused in `off` mode.

### Layer 3: other ports

Resolve hostnames used for these ports once when the guard starts, installing
ACCEPTs for every returned IPv4 address. Literal IPv4 entries need no DNS.
Changed addresses require a guard restart; unstable services should use fixed
addresses.

For each resolved `IP:port`, install an internal-to-egress-interface TCP ACCEPT
after the destination blocklist and before the terminal REJECT. Add the same
explicit `ESTABLISHED,RELATED` return-path rule used by `egress: on`, then keep
the terminal internal-interface REJECT. Deduplicate overlapping rules.

These flows keep end-to-end transport and are logged by `conntrack`, without
application-byte inspection. The existing DNS DROP rules remain ahead of any
ACCEPTs.

### Guard DNS

In `off` mode, DNS admits the union of `api_proxy` hostnames and exact
network-allowlist hostnames. Network entries must not inherit `api_proxy`'s
subdomain matching. Direct-IP destinations bypass DNS but remain subject to the
same firewall or interceptor policy.

## Wiring

- **`runner/types/config.js`:** add the schema with required `host`/`ports`,
  non-empty arrays, and no additional properties.
- **`runner/resolvers/network.js`:** validate and normalize the contract above;
  reject unsupported combinations before Compose starts.
- **`runner/lib/compose.js` and `docker/compose.yaml`:** emit compact JSON as
  `SLOPBOX_ALLOWLIST` and explicitly inject it into the guard environment.
- **Guard startup:** parse the JSON through a shared policy loader. The
  entrypoint must resolve Layer-3 addresses before installing rules; the server
  reuses the same policy for DNS and both interceptor paths.
- **`docker/guard/bin/entrypoint.sh`:** add the ordered ACCEPT, return-path, and
  terminal rules only for non-80/443 allowlisted destinations in `off` mode.
- **`docker/guard/services/dns-server.js`:** union the DNS policy without
  allowing network-entry subdomains.
- **`docker/guard/services/tls-interceptor.js`:** implement the ordered 443
  decision and the allowlisted 80 forwarding path.
- **Docs:** describe the new tier alongside `api_proxy` and list the local
  service requirement to listen on a Docker-reachable interface, not host
  loopback only.

## Verification

`npm test` covers validation, normalization, exact hostname matching,
interceptor selection, and generated rules. `npm run test:network-integration`
builds the real guard and a separate agent/upstream topology, then checks:

- Local plain HTTP on a custom port, including a streaming response.
- Allowed 80 and 443 destinations, with no credential rewrite on 443.
- `api_proxy` precedence and existing `egress: on` behavior.
- Denial of other hosts, subdomains, ports, redirect targets, and blocklisted
  destinations.
- Startup failure for missing/empty ports, forbidden ports, CIDR/IPv6, and an
  unresolvable hostname.
- Actual `npm` and `docker pull` flows with every required registry, auth, and
  blob/CDN host declared, verifying the Docker daemon trusts the box CA.

The integration runner requires a working Docker daemon and network access to
npm and Docker Hub. Set `NETWORK_INTEGRATION_EXTERNAL=0` only for local
development without those external flows. Rule-listing assertions supplement,
but never replace, real connections and return-traffic checks.

## Deferred

IPv6, CIDRs, UDP, wildcard/range ports, live Layer-3 DNS refresh, literal-IP
80/443 admission, allowlist-only `egress: on`, and application-byte logging for
custom-port flows are out of scope for v1.
