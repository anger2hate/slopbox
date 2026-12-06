# Network allowlist v1 remediation

**Status:** proposed remediation for the implementation reviewed at `79cd5ec`.

This hardens the existing [`network.allowlist`](guard-services/network-allowlist.md)
without changing its public schema or v1 scope. The first two fixes close
pre-existing isolation bugs on paths this feature relies on; the rest fix its
implementation and verification gaps. All are required before launch.

## 1. Bind `api_proxy` requests to the admitted SNI

**Severity:** isolation bypass.

TLS admission currently trusts `api_proxy` SNI, but the decrypted HTTP proxy
independently routes on `Host`. An unlisted `Host` becomes an upstream URL,
allowing arbitrary guard-originated HTTPS egress.

In `docker/guard/services/tls-interceptor.js`:

- Associate the admitted `api_proxy` service with the TLS socket.
- For every request on that socket, parse and normalize the HTTP authority and
  require its hostname to equal the admitted service hostname. Accept valid
  explicit HTTPS ports; reject missing, malformed, and mismatched authorities.
- Route only to that bound service. Remove `return 'https://' + host` and every
  other fallback that can derive an upstream from an unvalidated request host.
- Fail with a client/proxy error before any upstream DNS lookup or connection.
  Missing lookups in `router` or `on.proxyReq` must also abort, never pass through.
- Use the same binding for every request on a reused TLS connection. Preserve
  ordinary matching-host requests, fake-to-real swaps, and streaming.

**Acceptance:** allowlisted SNI plus an unlisted, alternate-service, literal-IP,
or blocklisted `Host` gets no upstream connection. Matching SNI/`Host` still
selects `api_proxy` and swaps exactly that service's credential.

## 2. Fail closed on malformed or unreadable configuration

**Severity:** isolation bypass.

`readConfig` currently converts read and YAML parse errors to `null`, which later
means "configuration absent" and therefore `egress: on`.

In `runner/lib/config.js` and its callers:

- Return `null` only when neither the configured file nor its legacy sibling
  exists.
- Throw for every existing-file read or parse failure. Include the effective
  path and original cause, without dumping configuration contents.
- Propagate that error through validation, policy resolution, and command error
  reporting before Compose starts any workload. Both root and local layers must
  follow this rule; `resolveApiProxy` must not reintroduce a null fallback.
- Preserve existing valid local-wins merging and defaults only for genuinely
  absent files.

**Acceptance:** malformed root YAML, malformed local YAML, and an unreadable
existing file all surface an error and never produce an `egress: on` runtime.
Missing configuration still produces the documented defaults.

## 3. Bound incomplete HTTP request heads

**Severity:** guard memory/CPU denial of service.

In `docker/guard/services/tls-interceptor.js`, impose a **16 KiB maximum on an
incomplete HTTP/1.x head**, applying in both egress modes:

- Reject and close once the delimiter is still absent beyond that limit.
- Once the delimiter is found, preserve and forward every already-buffered byte,
  including a body or pipelined data in the same chunk. Do not reject merely
  because that complete buffer exceeds 16 KiB.
- Never dial an upstream for an oversized or malformed head.

**Acceptance:** an unterminated stream cannot grow the retained buffer past the
limit; large valid buffered bodies and streaming responses remain byte-exact.

## 4. Cancel network dials when the agent disconnects

**Severity:** upstream connection leak.

The network 80/443 paths currently await DNS before installing client-close
cleanup. In both paths:

- Track client closure from before the first asynchronous resolution.
- After resolution and before dialing, stop if the client is destroyed.
- Install two-way error/close/end cleanup immediately when creating the
  upstream, including destruction when the client closed during setup.
- Preserve the existing buffered request, half-close behavior, and streaming.
  DNS work that cannot itself be cancelled must have no dialing side effects.

**Acceptance:** deferred-DNS tests for both protocols cover disconnect before
resolution, between resolution and connection, and while connecting. No dial
occurs after an early abort, and every created upstream is destroyed.

## 5. Normalize authorities consistently

**Severity:** incorrect precedence and failed credential swaps.

Use one hostname canonicalization rule for `api_proxy` map construction,
lookups, SNI selection, network matching, and HTTP authority comparison:
lowercase and remove one trailing DNS root dot. Do not broaden exact network
matching to subdomains.

**Acceptance:** `service.example.` reaches an `api_proxy` entry for
`service.example`. If both tables name that service, `api_proxy` still wins and
performs its credential swap. Already-normalized behavior remains unchanged.

## 6. Preserve legacy `egress: on` HTTP parsing

**Severity:** compatibility regression.

The strict hostname parser belongs only to off-mode network admission. Restore
the pre-feature on-mode `Host` parsing and redirect behavior, including legacy
underscore and IPv6-literal authorities and prior explicit-port handling. Apart
from the new resource bound in fix 3, `egress: on` behavior must remain unchanged.

**Acceptance:** regression tests reproduce the old redirects for
`Host: service_name`, `Host: [::1]`, and previously accepted explicit ports.
Off-mode network admission remains exact and follows the v1 schema.

## 7. Repair and complete integration verification

### Fixture correctness

In `test/integration/network-allowlist/upstream.cjs`, register the declared
`inspect` handler for all four servers. Executing or importing the fixture for
startup must not raise `onRequest is not defined`.

### DinD coverage

The fixture must exercise the production `dockerd --dns "$SLOPBOX_GUARD_IP"`
behavior rather than starting an unconfigured daemon. `docker pull` alone tests
only the outer daemon and is insufficient. Add checks for:

- DNS inside an inner container on the default bridge.
- DNS through embedded DNS on a user-defined network.
- DNS during a Dockerfile `RUN` instruction.
- Both an allowlisted name resolving successfully and an unlisted name being
  refused under `egress: off`.

### Release gate

Run `npm test`, read-only lint checks, and
`NETWORK_INTEGRATION_EXTERNAL=0 npm run test:network-integration`, then run the
full external integration command. The latter must complete the real `npm` and
Docker Hub flows, not stop at image builds. Add unit reproductions for every
behavior above; pure selection tests alone are insufficient for socket safety
and SNI/`Host` binding.

## Completion criteria

All seven fixes are covered by regression tests, both integration modes pass,
no unknown upstream dial is possible after rejected admission, and malformed
configuration cannot silently relax isolation. No live Layer-3 DNS refresh,
IPv6/CIDR expansion, wildcard ports, or unrelated proxy refactors are included.
