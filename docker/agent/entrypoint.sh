#!/bin/sh
#
# Agent entrypoint: start the DinD daemon, then dsh.
#
# Egress note (see docs/guard-services/egress.md): the agent must reach the internet only
# through the guard. The default route is pinned here rather than in compose.yml (compose has
# no per-service `gateway` key); the guard's NAT router (docker/guard/egress.sh) then
# forwards and logs every outbound flow, including inner DinD containers egressing through
# this namespace.

set -eu

mount -o remount,rw /sys/fs/cgroup 2>/dev/null || true

# Enforce the guard as the sole default gateway. Best-effort: a missing `ip` or
# an already-correct route must not stop the container. (sandbox_net is internal,
# so the bridge's own .1 gateway is a dead end anyway — this route is what makes
# the guard the real exit.)
if [ -n "${SLOPBOX_GUARD_IP:-}" ]; then
  ip route replace default via "${SLOPBOX_GUARD_IP}" 2>/dev/null || true
fi

# Install the guard's internal CA cert (public only) so the agent trusts the certs the
# interceptor mints for intercepted TLS. Mounted read-only at SLOPBOX_CA_CERT; the CA key
# never reaches the agent. Best-effort: a missing cert just leaves the transparent path off.
if [ -n "${SLOPBOX_CA_CERT:-}" ] && [ -f "${SLOPBOX_CA_CERT}" ]; then
  cp "${SLOPBOX_CA_CERT}" /usr/local/share/ca-certificates/slopbox-ca.crt
  update-ca-certificates 2>/dev/null || true
  export NODE_EXTRA_CA_CERTS="${SLOPBOX_CA_CERT}"
fi

dockerd --storage-driver=vfs &

# Place the agent-side fake credentials into dsh's resolved credential store. The runner
# generated + sealed these fakes on the host and delivered them in a plain read-only
# document at /slopbox-fakes (a JSON map keyed by each service's apiKeyEnv placement name;
# JSON is valid YAML, so dsh's loader reads it). We are the actor that resolves container
# paths, so we write each fake into $DSH_HOME/.credentials.yaml under refs.<NAME> —
# write-if-absent: a non-empty value already present (e.g. a human-declared credential) wins
# and is never clobbered. The real key never reaches us; the guard swaps proxy_secret ->
# real key on the way out. Uses node's stdlib JSON only (no standalone `yaml` module in the
# agent image).
if [ -f /slopbox-fakes ]; then
  SLOPBOX_FAKES=/slopbox-fakes node - <<'NODE'
const fs = require('node:fs')
const path = require('node:path')

const fakesFile = process.env.SLOPBOX_FAKES
const home = process.env.DSH_HOME || '/root/.dsh'
const storePath = path.join(home, '.credentials.yaml')

let fakes
try {
  fakes = JSON.parse(fs.readFileSync(fakesFile, 'utf8'))
} catch {
  process.exit(0) // unreadable fakes: leave the transparent path off, don't block boot
}

// The store is only ever written here as JSON (valid YAML); a pre-existing store the agent
// persists across boots is JSON, so JSON.parse round-trips it. A non-JSON (human-authored)
// store means "human wins" — leave it untouched.
let store = {version: 1, refs: {}}
try {
  const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'))
  if (parsed && typeof parsed === 'object') store = parsed
} catch {
  if (fs.existsSync(storePath)) process.exit(0) // human-authored store: don't touch it
}
if (typeof store.refs !== 'object' || store.refs === null || Array.isArray(store.refs)) store.refs = {}
store.version = store.version ?? 1

let changed = false
for (const [name, fake] of Object.entries(fakes || {})) {
  if (typeof fake !== 'string' || !fake) continue
  const existing = store.refs[name]
  if (typeof existing === 'string' && existing.length > 0) continue // write-if-absent
  store.refs[name] = fake
  changed = true
}

if (changed) {
  fs.mkdirSync(home, {recursive: true, mode: 0o700})
  fs.writeFileSync(storePath, JSON.stringify(store) + '\n', {mode: 0o600})
}
NODE
fi

PATCH=/usr/local/etc/slopbox.patch.yml
exec dsh --profile web --patch "${PATCH}" --no-open "$@"
