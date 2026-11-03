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
and must keep its own outbound path: its DNS upstream, the SOCKS5 server's dial of
the real destination (fed by redsocks), and the model-provider upstream calls all
egress over this leg (the internal `proxy-net` has no internet route by design).

## services.agent

### build.args.WORKDIR

The box's own directory name, baked into the image's `WORKDIR`
(see `docker/agent/Dockerfile`) and used as the mount target below.

### environment.SLOPBOX_PROXY_KEY

The fake proxy token, injected straight into the agent's process env so the
credential-ref (`apiKeyEnv: SLOPBOX_PROXY_KEY`) resolves from `env` (the
highest-precedence source in dsh-credentials-local) — no reliance on the seeded
refs file loading in time or at all.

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

The guard is also the **egress chokepoint** (Option B transparent proxy, see
[`../docs/egress-gateway.md`](../docs/egress-gateway.md)): it holds `cap_add:
NET_ADMIN` so its `egress.sh` startup script can install an iptables `REDIRECT`
(`nat/PREROUTING`) that funnels the agent's transit TCP into `redsocks` (exposed
on `:12345`). `redsocks` is a transparent-to-SOCKS redirector, so it hands each
recovered connection to the guard's own SOCKS5 server ([`socks5.js`](guard/socks5.js),
loopback `:1080`), which performs the real outbound dial over the `guard-egress`
network. The agent's own services (DNS `:53`, HTTP `:3000`) and loopback are
exempt from that redirect; each proxied connection is logged to `conn.log`.

The guard also **publishes the agent's dsh UI** to the host (`ports:
127.0.0.1::3080`). Docker will not publish ports through the internal `proxy-net`,
so the UI port lives on the guard's `guard-egress` leg, and [`ui-relay.js`](guard/ui-relay.js)
relays the bytes to the agent over `proxy-net`. `egress.sh` exempts the guard's own
`guard-egress` address from the REDIRECT so this inbound traffic is not captured.

### environment

- `PROXY_API_KEY`: the fake key the agent authenticates with (generated per box at seed).
- `DSH_CREDENTIALS`: the real upstream credentials, base64url JSON of the master
  credentials object, injected from the host (never written into the box). The guard
  reads each provider's key out of this by its `apiKeyEnv` ref.
- `GUARD_LOG_DIR`: where audit logs (`dns.log`, and later `conn.log`) are written;
  mounted below so they persist on the host at `<box>/.slopbox/logs`.

### volumes

- The per-box routing table (`provider -> real baseURL + apiKeyEnv ref`), mounted
  read-only — it holds real upstream URLs, so it is never baked into the guard image,
  and the guard gets no other access to the box.
- Durable audit logs, writable by the guard and persisted on the host so they outlive
  the containers (readable even when the stack is down).
