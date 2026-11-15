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

# Place the agent-side fake credentials into each service's container-resolved credential
# store. The source of truth is the generated `agent.config.yml` manifest (read-only mounted
# at /slopbox-agent-config.yml): for every `secrets.<service>.agent` slot it names the
# `type`/`path`/`name` the fake must be written into. The fake *values* ride in the plain,
# non-secret `/slopbox-fakes` doc (apiKeyEnv placement name -> token), which the runner
# generated + sealed on the host. We are the actor that resolves container paths, so we
# resolve each `agent.path` (expand `~`) and write the fake into the slot `agent.name`
# (e.g. `refs.DEEPINFRA_API_KEY`) — write-if-absent: an existing non-empty value wins and is
# never clobbered. The real key never reaches us; the guard swaps proxy_secret -> real key on
# the way out. Uses node's stdlib JSON only (no standalone `yaml` module in the agent image);
# the manifest and stores are JSON (a strict subset of YAML) so dsh's loader reads them.
if [ -f /slopbox-agent-config.yml ]; then
  SLOPBOX_AGENT_CONFIG=/slopbox-agent-config.yml SLOPBOX_FAKES=/slopbox-fakes node - <<'NODE'
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const manifestFile = process.env.SLOPBOX_AGENT_CONFIG
const fakesFile = process.env.SLOPBOX_FAKES

// The dotted-path write companion to the design's getPath, with write-if-absent: it sets the
// leaf named by a dotted `name` (e.g. refs.DEEPINFRA_API_KEY) only when absent/empty, creating
// intermediate objects as needed. Returns true when it wrote a value.
function setPathIfAbsent(obj, name, value) {
  const parts = name.split('.')
  let cur = obj
  for (let i = 0; i < parts.length - 1; i += 1) {
    const part = parts[i]
    if (cur[part] == null || typeof cur[part] !== 'object') cur[part] = {}
    cur = cur[part]
  }
  const leaf = parts[parts.length - 1]
  const existing = cur[leaf]
  if (typeof existing === 'string' && existing.length > 0) return false
  cur[leaf] = value
  return true
}

// Resolve a manifest `agent.path` as the container sees it: expand a leading `~` to the
// process home, keep absolute paths as-is, and treat other relative paths against the cwd.
function resolveAgentPath(p) {
  if (typeof p !== 'string' || !p) return null
  if (p === '~') return os.homedir()
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2))
  if (p.startsWith('/')) return p
  return path.resolve(process.cwd(), p)
}

let manifest
let fakes
try {
  manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'))
} catch {
  process.exit(0) // unreadable manifest: leave the transparent path off, don't block boot
}
try {
  fakes = JSON.parse(fs.readFileSync(fakesFile, 'utf8')) || {}
} catch {
  fakes = {}
}

// Group placements by resolved target file so each store is merged + written once (services
// commonly share the default ~/.dsh/.credentials.yaml).
const byFile = new Map() // resolvedPath -> [{name, fake}]
for (const [serviceName, spec] of Object.entries(manifest?.secrets || {})) {
  const agent = spec && typeof spec === 'object' ? spec.agent : undefined
  if (!agent || typeof agent.name !== 'string') continue
  const placementName = agent.name.split('.').pop()
  const fake = fakes[placementName]
  if (typeof fake !== 'string' || !fake) continue // no generated fake to place
  const file = resolveAgentPath(agent.path)
  if (!file) continue
  if (!byFile.has(file)) byFile.set(file, [])
  byFile.get(file).push({name: agent.name, fake})
}

for (const [file, placements] of byFile) {
  // A pre-existing store the agent persists across boots is our own JSON (valid YAML), so
  // JSON.parse round-trips it. A non-JSON (human-authored) store means "human wins" — leave it.
  let doc = null
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    if (fs.existsSync(file)) continue // human-authored store: don't touch it
    doc = null
  }
  if (!doc || typeof doc !== 'object') doc = {}
  if (typeof doc.refs !== 'object' || doc.refs === null || Array.isArray(doc.refs)) doc.refs = {}
  doc.version = doc.version ?? 1

  let changed = false
  for (const {name, fake} of placements) {
    if (setPathIfAbsent(doc, name, fake)) changed = true
  }

  if (changed) {
    fs.mkdirSync(path.dirname(file), {recursive: true, mode: 0o700})
    fs.writeFileSync(file, JSON.stringify(doc) + '\n', {mode: 0o600})
  }
}
NODE
fi

PATCH=/usr/local/etc/slopbox.patch.yml
exec dsh --profile web --patch "${PATCH}" --no-open "$@"
