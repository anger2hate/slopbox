# Docker Compose Reference

Notes for the settings in [`compose.yml`](compose.yml).

## networks.proxy-net

A per-box internal network so the guard has a stable IP the agent can point its
DNS server at (guard runs the DNS forwarder/logger on `:53`). The subnet is **not**
hard-coded: the runner derives a unique `172.<x>.0.0/24` per box (from the box path)
and passes it as `SLOPBOX_SUBNET`, so multiple boxes can run side by side without
Docker failing on an overlapping pool ("invalid pool request: Pool overlaps with
other one on this address space").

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

## services.guard

The trusted credential-swapping gateway. The agent reaches its model through this
service with only a fake proxy key; the guard validates it and substitutes the real
upstream key before forwarding. The real keys never reach the agent container.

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
