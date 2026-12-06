# Network allowlist integration

Run from the repository root with Docker available:

```sh
npm run test:network-integration
```

The runner generates short-lived CAs and sealed test credentials in a temporary
directory, builds the real guard image, and starts an isolated agent/guard/
upstream topology. Agent-side checks cover custom-port TCP and streaming,
byte-exact buffered HTTP forwarding, 443 forwarding without header rewriting,
`api_proxy` precedence, DNS and destination denials, blocklist handling, and
unchanged `egress: on` behavior. It also runs a real `npm pack` and Docker
`docker pull alpine:3.20` through the allowlist, with the inner Docker daemon
trusting only the test box's public CA in addition to the normal roots.

The default test requires external access to npm, Docker Hub, its authentication
service, and its blob CDN. `NETWORK_INTEGRATION_EXTERNAL=0` skips only those two
external flows for local development. Temporary resources are removed after the
run; set `KEEP_NETWORK_INTEGRATION=1` to retain the Compose project and temporary
artifacts for debugging.
