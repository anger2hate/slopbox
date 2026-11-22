# Docker Compose Reference

Notes for the settings in [`compose.yaml`](compose.yaml).

## networks.sandbox_net

A per-box **internal** network so the guard has a stable IP the agent can point its
DNS server at (guard runs the DNS forwarder/logger on `:53`). `internal: true` means
there is no bridge-NAT default route to the host/internet — the agent's only path out
is its pinned gateway (the guard), which is the whole point of the egress gateway
(see [`../docs/guard-services/egress.md`](../docs/guard-services/egress.md)). The subnet is **not**
hard-coded: the runner derives a unique `10.<x>.<y>.0/24` per box (from the box path)
and passes it as `SLOPBOX_SUBNET`, so multiple boxes can run side by side without
Docker failing on an overlapping pool ("invalid pool request: Pool overlaps with
other one on this address space").

## networks.egress_net

A second, **non-internal** bridge attached to the guard only. The guard is trusted
and must keep its own outbound path: its DNS upstream, the forwarded (MASQUERADEd)
agent egress, and the model-provider upstream calls all egress over this leg (the
internal `sandbox_net` has no internet route by design).

## services.agent

### build.args.WORKDIR

The box's own directory name, baked into the image's `WORKDIR`
(see `docker/agent/Dockerfile`) and used as the mount target for the box
clone (see `runner/lib/compose.js`, which assembles the agent `volumes:` into a
generated override).

### environment.SLOPBOX_CA_CERT (+ ca.crt mount)

The guard's internal CA cert (public only), bind-mounted read-only at
`/root/.slopbox/ca/ca.crt`; the agent's `entrypoint.sh` installs it into the OS trust store and
`NODE_EXTRA_CA_CERTS` so it accepts the per-SNI certs the interceptor mints. The CA
*key* never reaches the agent (the guard reads it from a separate read-only mount of
the box's `.slopbox/ca/` dir; the CA is not part of the encrypted secret channel).

### dns

Force the agent to resolve DNS through the guard (for domain logging). A single
entry means Docker replaces `/etc/resolv.conf` outright, so every query the agent
makes is observed by the guard's DNS forwarder. The address is the guard's per-box
IP (`SLOPBOX_GUARD_IP`), derived from the box subnet.

### networks.sandbox_net (static IP + pinned route)

The agent is assigned a static IP (`SLOPBOX_AGENT_IP`, the `.2` host of the box
subnet). Because `sandbox_net` is `internal`, the bridge has no NAT route out, and
`entrypoint.sh` pins the agent's default route to the guard (`ip route replace
default via ${SLOPBOX_GUARD_IP}`), so every connection the agent dials is sent to
the guard. Together these close the direct-internet hole: the only way out is
through the guard. (Compose has no per-service `gateway` key, so the route is set
in the entrypoint rather than in `compose.yaml`.)

## services.guard

The trusted credential-swapping gateway. The agent reaches its model providers
directly over intercepted TLS; the guard transparently substitutes the real
upstream key out of band (see
[`../docs/guard-services/README.md`](../docs/guard-services/README.md)). The real keys never
reach the agent container.

The guard is also the **egress chokepoint** (router/NAT mode, see
[`../docs/guard-services/egress.md`](../docs/guard-services/egress.md)): it holds `cap_add:
NET_ADMIN` so its `egress.sh` startup script can enable `ip_forward` and install
FORWARD + MASQUERADE rules. The guard forwards the agent's transit traffic out of
`egress_net` while NATing its source; a FORWARD REJECT blocklist keeps the
untrusted agent away from cloud metadata/link-local/loopback, and DNS is dropped
so the agent cannot bypass the guard's DNS forwarder. Flow records stream from
`conntrack -E` into `conn.log` (via `egress-log.sh`).

The guard also **publishes the agent's dsh UI** to the host (`ports:
127.0.0.1:${SLOPBOX_UI_PORT}:3080`, a deterministic ephemeral-range port derived from the
box path — the same derivation style as the subnet, so a box always lands on a stable
loopback port instead of a fresh random one each session). Docker will not publish ports
through the internal `sandbox_net`, so the UI port lives on the guard's `egress_net` leg,
and [`ui-relay.js`](guard/services/ui-relay.js) relays the bytes to the agent over `sandbox_net`.
This inbound (locally delivered) UI traffic is never matched by the FORWARD rules,
so it is not NATed or logged as egress.

### environment

- `SECRETS_ENCRYPTED`: AES-256-GCM-encrypted payload `{credentials, services}`
  (`<iv hex>.<tag hex>.<ciphertext base64url>`), injected from the host (never written
  into the box as plaintext). The guard reads the resolved allowlist out of `services`
  (each entry's `hostname`, real `key`, and `fake`) to swap credentials.
  `credentials` carries the master refs for the runner's bookkeeping. The box's
  internal CA is **not** in this payload — the guard reads key/cert from a plaintext
  read-only mount (`CA_DIR`, `/usr/local/guard/ca`) to mint per-SNI leaf certs.
- `SECRETS_KEY_FILE`: the mounted path of the AES key
  (`/usr/local/guard/secrets/secrets.key`), deleted fail-closed by the guard on first use
  so the key leaves disk after startup — if the delete fails the guard refuses to run with
  credentials (see [`../docs/guard-services/README.md`](../docs/guard-services/README.md)).
  The runner reaps the directory host-side once the agent has booted (backstop), warning
  if the key was never consumed.
- `GUARD_LOG_DIR`: where audit logs (`dns.log`, and later `conn.log`) are written;
  mounted below so they persist on the host at `<box>/.slopbox/logs`.

### volumes

- The AES key *directory* (`<box>/.slopbox/secrets`, 0700; key file `secrets.key`
  owner-only), mounted read-write — the guard deletes `secrets.key` on first use, and
  because the directory is mounted rather than the file, that `unlink` succeeds and
  actually removes the key from the host (a file bind mount would fail with `EBUSY`).
  The (by then empty or leftover) directory is reaped host-side by the runner at the
  end of `up`.
- The box's internal CA directory (`.slopbox/ca`), mounted read-only at
  `/usr/local/guard/ca` — plaintext, non-secret; the guard reads `ca.key`/`ca.crt`
  to mint per-SNI leaf certs.
- Durable audit logs, writable by the guard and persisted on the host so they outlive
  the containers (readable even when the stack is down).
