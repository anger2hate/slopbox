# Docker Compose Reference

Notes for the settings in [`compose.yml`](compose.yml).

## networks.proxy-net

A per-box **internal** network so the guard has a stable IP the agent can point its
DNS server at (guard runs the DNS forwarder/logger on `:53`). `internal: true` means
there is no bridge-NAT default route to the host/internet — the agent's only path out
is its pinned gateway (the guard), which is the whole point of the egress gateway
(see [`../docs/egress-gateway.md`](../docs/egress-gateway.md)). The subnet is **not**
hard-coded: the runner derives a unique `10.<x>.<y>.0/24` per box (from the box path)
and passes it as `SLOPBOX_SUBNET`, so multiple boxes can run side by side without
Docker failing on an overlapping pool ("invalid pool request: Pool overlaps with
other one on this address space").

## networks.guard-egress

A second, **non-internal** bridge attached to the guard only. The guard is trusted
and must keep its own outbound path: its DNS upstream, the forwarded (MASQUERADEd)
agent egress, and the model-provider upstream calls all egress over this leg (the
internal `proxy-net` has no internet route by design).

## services.agent

### build.args.WORKDIR

The box's own directory name, baked into the image's `WORKDIR`
(see `docker/agent/Dockerfile`) and used as the mount target below.

### environment.SLOPBOX_PROXY_KEY

The fake proxy token, injected straight into the agent's process env so the
credential-ref (`apiKeyEnv: SLOPBOX_PROXY_KEY`) resolves from `env` (the
highest-precedence source in dsh-credentials-local) — no reliance on the seeded
refs file loading in time or at all.

### environment.SLOPBOX_CA_CERT (+ ca.crt mount)

The guard's internal CA cert (public only), bind-mounted read-only at
`/slopbox-ca.crt`; the agent's `entrypoint.sh` installs it into the OS trust store and
`NODE_EXTRA_CA_CERTS` so it accepts the per-SNI certs the interceptor mints. The CA
*key* never reaches the agent (it rides the guard's encrypted secret channel).

### dns

Force the agent to resolve DNS through the guard (for domain logging). A single
entry means Docker replaces `/etc/resolv.conf` outright, so every query the agent
makes is observed by the guard's DNS forwarder. The address is the guard's per-box
IP (`SLOPBOX_GUARD_IP`), derived from the box subnet.

### networks.proxy-net (static IP + pinned route)

The agent is assigned a static IP (`SLOPBOX_AGENT_IP`, the `.2` host of the box
subnet). Because `proxy-net` is `internal`, the bridge has no NAT route out, and
`entrypoint.sh` pins the agent's default route to the guard (`ip route replace
default via ${SLOPBOX_GUARD_IP}`), so every connection the agent dials is sent to
the guard. Together these close the direct-internet hole: the only way out is
through the guard. (Compose has no per-service `gateway` key, so the route is set
in the entrypoint rather than in `compose.yml`.)

## services.guard

The trusted credential-swapping gateway. The agent reaches its model through this
service with only a fake proxy key; the guard validates it and substitutes the real
upstream key before forwarding. The real keys never reach the agent container.

The guard is also the **egress chokepoint** (router/NAT mode, see
[`../docs/egress-gateway.md`](../docs/egress-gateway.md)): it holds `cap_add:
NET_ADMIN` so its `egress.sh` startup script can enable `ip_forward` and install
FORWARD + MASQUERADE rules. The guard forwards the agent's transit traffic out of
`guard-egress` while NATing its source; a FORWARD REJECT blocklist keeps the
untrusted agent away from cloud metadata/link-local/loopback, and DNS is dropped
so the agent cannot bypass the guard's DNS forwarder. Flow records stream from
`conntrack -E` into `conn.log` (via `egress-log.sh`).

The guard also **publishes the agent's dsh UI** to the host (`ports:
127.0.0.1::3080`). Docker will not publish ports through the internal `proxy-net`,
so the UI port lives on the guard's `guard-egress` leg, and
[`ui-relay.js`](guard/ui-relay.js) relays the bytes to the agent over `proxy-net`.
This inbound (locally delivered) UI traffic is never matched by the FORWARD rules,
so it is not NATed or logged as egress.

### environment

- `PROXY_API_KEY`: the fake key the agent authenticates with (generated per box at seed).
- `SECRETS_ENCRYPTED`: AES-256-GCM-encrypted payload `{credentials, ca}`
  (`<iv hex>.<tag hex>.<ciphertext base64url>`), injected from the host (never written
  into the box as plaintext). The guard reads each provider's key out of
  `credentials.refs` by its `apiKeyEnv` ref, and the box's internal CA key/cert out of
  `ca` to mint per-SNI leaf certs for the interceptor.
- `SECRETS_KEY_FILE`: the mounted path of the AES key, deleted by the guard on first
  use so the key leaves disk after startup (see
  [`../docs/guard-proxy.md`](../docs/guard-proxy.md)).
- `GUARD_LOG_DIR`: where audit logs (`dns.log`, and later `conn.log`) are written;
  mounted below so they persist on the host at `<box>/.slopbox/logs`.

### volumes

- The per-box routing table (`provider -> real baseURL + apiKeyEnv ref`), mounted
  read-only — it holds real upstream URLs, so it is never baked into the guard image,
  and the guard gets no other access to the box.
- The AES key file, mounted read-write so the guard can delete it on first use
  (`secrets.key` at `<box>/.slopbox`, owner-only on the host).
- Durable audit logs, writable by the guard and persisted on the host so they outlive
  the containers (readable even when the stack is down).
