# Guard Services

The `guard` is the trusted broker between the **agent** (untrusted — it runs
arbitrary, possibly adversarial tooling) and the outside world. Everything the
agent needs from the network flows through the guard, and the guard holds the
real credentials so the agent never sees them.

The guard provides three services:

1. **Transparent TLS interceptor** — terminates the agent's HTTPS and swaps the
   fake `proxy_secret` for the real upstream API key on allowlisted model
   providers. See [Transparent TLS interceptor](#transparent-tls-interceptor).
2. **Egress routing** — acts as the agent's NAT gateway, so every outgoing
   connection is a chokepoint the guard can log and block. See
   [`egress.md`](egress.md).
3. **Secret handling** — decrypts the runner's sealed payload once, in memory,
   and holds the resolved api_proxy table (whose per-service keys are real
   secrets). The interceptor mints certs from the box CA, read from a plaintext
   mount. See [Secret handling](#secret-handling).

## Threat model

The invariant everything below protects:

> The agent must never read the guard's secrets, and must never reach the open
> network except through the guard.

Sharing the *network* namespace with the agent does not leak secrets — the
secrets live on the guard's filesystem and in memory, not on the network stack.
The only mechanisms that actually leak secrets are filesystem, PID, or Docker
socket sharing, all of which are forbidden:

| Axis | Shares | Leaks secrets? |
|------|--------|----------------|
| `network_mode: service:guard` | network stack | No |
| shared volume / secret mount | filesystem | **Yes — forbidden** |
| `pid: service:guard` | process list | **Yes — forbidden** |
| Docker socket mount | daemon control | **Yes — forbidden** |

## Transparent TLS interceptor

The agent dials real provider URLs (`https://api.example.com/...`) with **no
`baseUrl` rewrite**. The guard sits in the connection path: it terminates the
agent's TLS as a server, re-dials the origin as a client, and — for allowlisted
hosts — blind-replaces the `proxy_secret` the agent sent with the real upstream
key, keyed on the SNI/hostname. All other hosts are piped through raw.

Source of truth: [`docker/guard/tls-interceptor.js`](../../docker/guard/tls-interceptor.js),
started by [`server.js`](../../docker/guard/server.js). The allowlisted path
feeds the decrypted socket into a Node `http.Server` forwarded by
`http-proxy-middleware`; Node's HTTP client re-frames the request correctly and
`on.proxyReq` performs the `proxy_secret` → real-key swap.

### Diversion

Two `iptables` rules redirect the agent's `80/443` into the interceptor. They are
scoped to the agent's internal interface so the guard's own outbound (which
egresses a different leg) is never re-diverted:

```sh
iptables -t nat -A PREROUTING -i "${INTERNAL_IF}" -p tcp --dport 80  -j REDIRECT --to-port 8080
iptables -t nat -A PREROUTING -i "${INTERNAL_IF}" -p tcp --dport 443 -j REDIRECT --to-port 8443
```

`REDIRECT` rewrites the destination to the guard's loopback, but the kernel
records the original destination; the interceptor recovers it via
`SO_ORIGINAL_DST` (falling back to SNI). Port 80 is answered with a `301` redirect
to HTTPS.

### CA trust

The agent must trust a CA the guard controls (the interceptor MITMs its TLS).
That CA is generated **per box** on first `slopbox up`, via
[`ensureBoxCa`](../../runner/lib/ca.js), and reused across restarts:

- The **CA key + cert** are plaintext on the host at `<box>/.slopbox/ca/` and
  bind-mounted read-only into the guard (see `docker/compose.yaml`); the guard reads
  them at startup to mint a per-SNI leaf cert on demand
  ([`ca-signer.js`](../../docker/guard/ca-signer.js)). The CA is **not** part of the
  encrypted secrets payload — the certs have no intrinsic value and only the real
  upstream credentials warrant encryption.
- The **CA cert (public only)** is bind-mounted read-only into the agent and
  installed into its trust store + `NODE_EXTRA_CA_CERTS` at startup. The agent
  never sees the CA key.
- The guard's client half verifies the real origin against the system CA bundle.

The CA key can impersonate any HTTPS host *to the agent*, but it is not a credential
and carries no secret upstream data, so it lives on the box's own filesystem (already
the trust boundary) rather than in the encrypted channel.

## Secret handling

Real upstream credentials reach the guard as follows, on every `slopbox up`:

1. The runner reads the box's `.slopbox/config.yaml` `guard.api_proxy:` table
   ([`guard.js`](../../runner/resolvers/guard.js)) and resolves each entry's real
   upstream key from its `credentials` (path + dotted name, `~` expanded). The
   agent side keeps the fed-in profile + credentials verbatim; the `proxy_secret`
   value in `config.yaml` is the literal the agent sends in place of the real key.
2. The runner **AES-256-GCM-encrypts** `{credentials, api_proxy}` with a fresh
   key + IV ([`sealSecrets`](../../runner/lib/build.js)) into a single
   `SECRETS_ENCRYPTED` env blob (`<iv hex>.<tag hex>.<ciphertext base64url>`). The
   box CA is **not** encrypted — it reaches the guard as plaintext via a read-only
   mount (see [CA trust](#ca-trust)).
3. The raw AES key is written owner-only to `<box>/.slopbox/secrets/secrets.key`
   (the `secrets/` dir is 0700; the key file is 0600) and that **directory** is bound
   read-write into the guard at `/usr/local/guard/secrets`. The directory (not the file)
   is mounted so the guard's delete-on-use is an ordinary `unlink` on a directory entry
   that actually removes the key from the host — a file bind mount would make `unlink`
   fail with `EBUSY` and leave the key behind (see
   [secret-key-mount.md](secret-key-mount.md)).
4. On startup the guard decrypts `SECRETS_ENCRYPTED` and **deletes the key file,
   fail-closed** — if the unlink cannot delete the key, the guard refuses to run with
   credentials rather than keep a raw key on disk. Plaintext credentials live only in its
   memory until it stops.
5. At the end of `up`, once the agent has booted, the runner **reaps the whole
   `secrets/` dir host-side** as a backstop ([`reapSecretsKey`](../../runner/lib/secrets.js)).
   The guard-side delete is the primary scrub (synchronous with key consumption);
   the runner-side step is immune to container mount-point semantics and also warns
   loudly when it finds a leftover key — a key still on disk at that point means the
   guard is running **without credentials**.
6. The interceptor builds a hostname → `{key, proxySecret}` lookup from the
   resolved allowlist and performs the swap described above.

The real keys never reach the agent or any shared filesystem.

### Provider configuration (`guard.api_proxy:`)

The `guard.api_proxy:` table declares, per service, the real endpoint, the auth
method (`header` by default; `sigv4` and others later), and where the credential
lives:

```yaml
guard:
  api_proxy:
    deepinfra:
      endpoint: https://api.deepinfra.com/api/providers/deepinfra
      auth: header          # default (only `header` is honored today)
      credentials:
        type: yaml          # yaml | yml | json | env
        path: ~/.dsh/.credentials
        name: refs.DEEPINFRA_API_KEY
      proxy_secret: this-is-fake
```

The default `auth` mode substitutes by blindly replacing every `proxy_secret`
literal in the request head with the real key, for an allowlisted host.

## Current limits

- **`baseURL` reconciliation** — interception keys on the `endpoint` hostname; the
  agent profile's provider `baseURL` is left as-is. If they disagree on hostname,
  the swap won't fire for the host the agent actually dials.
- **Body-carried / non-Bearer credentials** — only the request head is buffered
  and rewritten; a secret that must travel in the body, `Proxy-Authorization`, or
  `sigv4` is not yet swapped.
- **Cert rotation** — the CA is long-lived and reused; rotation is not wired.
