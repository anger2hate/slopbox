import {resolveCredential} from '#runner/util/credentials.js'
import {readMergedConfig} from '#runner/lib/config.js'
import {configPath, rootConfigPath} from '#runner/resolvers/host.js'
import {log} from '#runner/util/renderer.js'

// The guard service in docker/compose.yaml (the egress router).
export const SERVICE = 'guard'

/*
 * Resolves the box's `local.yaml` `api_proxy:` table into the normalized table the
 * guard consumes, pairing each entry with its `secrets:` block (shared credential registry)
 * by matching key. Each entry names its real upstream endpoint (hostname keys SNI
 * interception), its auth method, where its real credential lives (the `secrets:` `host`
 * half), where the generated fake is written (the `agent` half), and the literal `fake` the
 * agent holds in place of the real key.
 */

// Merges a secrets half: top-level type/path/name defaults under per-side overrides (side wins).
function mergedHalf(entry, side) {
  const top = {}
  for (const field of ['type', 'path', 'name']) {
    if (typeof entry?.[field] !== 'undefined') top[field] = entry[field]
  }
  const override = entry?.[side] ?? {}
  return {...top, ...override}
}

// Dotted credential name: last segment is the env slot; the full path locates the real key.
export function apiKeyEnvFor(name) {
  if (typeof name !== 'string') return null
  const last = name.split('.').pop()
  return last ? last : null
}

// Normalizes one api_proxy entry and its `secrets:` match; boxPath anchors relative host.path.
async function resolveService(name, raw, secret, boxPath) {
  const endpoint = typeof raw?.endpoint === 'string' ? raw.endpoint : null
  const auth = typeof raw?.auth === 'string' ? raw.auth : 'header'

  // A human-supplied literal fake (the "manual entry" case) wins over generation.
  const manualFake = typeof secret?.agent?.fake === 'string' ? secret.agent.fake : null

  // Short custom fakes risk swap-collision (schema floors 16; warn <32): tokens cannot collide.
  if (manualFake !== null && manualFake.length < 32) {
    log.warn(`api_proxy.${name} fake is ${manualFake.length} chars — ` +
      'use >=32 chars (or omit it for a random 32-byte token) so the guard\'s ' +
      'substring swap cannot collide with real keys or header content')
  }

  const hostHalf = mergedHalf(secret, 'host')
  const agentHalf = mergedHalf(secret, 'agent')

  let hostname = null
  if (endpoint) {
    try {
      hostname = new URL(endpoint).hostname.toLowerCase()
    } catch {
      hostname = null
    }
  }

  const apiKeyEnv = apiKeyEnvFor(hostHalf.name)
  const key = await resolveCredential(hostHalf, boxPath)

  return {
    name,
    endpoint,
    hostname,
    auth,
    api_key_env: apiKeyEnv,
    fake: manualFake,
    key,
    host: hostHalf,
    agent: agentHalf,
    secret_transform: secret?.secret_transform ?? 'default'
  }
}

/*
 * `box.guard` — guard-container facts: paths/values *inside* the guard container.
 * Today this is an empty namespace (the resolved `api_proxy` table is config-derived
 * and lives at `box.api_proxy`), kept as documentation of intent so the path
 * ownership rule has a third, symmetrical home for future guard-container
 * paths/ports.
 */
export function resolveGuard() {
  return Object.freeze({})
}

/* Reads the merged config's `api_proxy:` table from the box and resolves each entry to
   {name, hostname, ...} plus the resolved real key. Each entry pairs with its credential
   spec by key: an inline `api_proxy.<name>.secret` wins, else the matching top-level
   `secrets:<name>` entry. Returns [] when no layer or `api_proxy:` is absent. */
export async function resolveApiProxy(box) {
  const boxPath = typeof box === 'string' ? box : box?.path
  const config = await readMergedConfig(configPath(box), rootConfigPath(box))
  const entries = config?.api_proxy
  const secrets = config?.secrets
  if (!entries || typeof entries !== 'object') return []

  // box is the absolute box root, so relative `host.path` values resolve against it.
  const out = []
  for (const [name, raw] of Object.entries(entries)) {
    const registry = (secrets && typeof secrets === 'object') ? secrets?.[name] : undefined
    // Inline spec wins over the shared registry; both support the full credential shape.
    const secret = raw?.secret ?? registry
    const resolved = await resolveService(name, raw, secret, boxPath)
    if (resolved.hostname && resolved.endpoint) out.push(resolved)
  }
  return out
}
