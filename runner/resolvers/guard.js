import {resolveCredential} from '#runner/util/credentials.js'
import {readConfig} from '#runner/lib/config.js'
import {configPath} from '#runner/resolvers/host.js'

/*
 * Resolves the box's `config.yaml` `guard.api_proxy:` table into the normalized table the
 * guard consumes, pairing each entry with its `secrets:` block (shared credential registry)
 * by matching key. Each entry names its real upstream endpoint (hostname keys SNI
 * interception), its auth method, where its real credential lives (the `secrets:` `host`
 * half), where the generated fake is written (the `agent` half), and the `proxy_secret`
 * the agent holds in place of the real key.
 */

// The real-key retrieval half of a `secrets:` entry, merged from the compact top-level `type`/`path`/`name` defaults and any per-side overrides. `host` overrides win for the host side, `agent` overrides win for the agent side.
function mergedHalf(entry, side) {
  const top = {}
  for (const field of ['type', 'path', 'name']) {
    if (typeof entry?.[field] !== 'undefined') top[field] = entry[field]
  }
  const override = entry?.[side] ?? {}
  return {...top, ...override}
}

// One credential `name` may be a dotted path into the credential file (e.g. refs.DEEPINFRA_API_KEY); the *last* segment is the apiKeyEnv slot the agent's provider block references, while the full dotted path locates the real key inside the credential object.
export function apiKeyEnvFor(name) {
  if (typeof name !== 'string') return null
  const last = name.split('.').pop()
  return last ? last : null
}

// Normalize a single service entry; `name` here is the service key (e.g. "deepinfra"), and `secret` is the matched `secrets:` entry (or undefined when no key matches). `boxPath` is the box root, against which a relative `host.path` (e.g. `./config.yaml`) resolves.
async function resolveService(name, raw, secret, boxPath) {
  const endpoint = typeof raw?.endpoint === 'string' ? raw.endpoint : null
  const auth = typeof raw?.auth === 'string' ? raw.auth : 'header'

  // A human-supplied literal fake (the "manual entry" case) wins over generation.
  const manualProxySecret = typeof secret?.agent?.proxy_secret === 'string' ? secret.agent.proxy_secret : null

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
    apiKeyEnv,
    proxySecret: manualProxySecret,
    key,
    host: hostHalf,
    agent: agentHalf,
    secretTransform: secret?.secret_transform ?? 'default'
  }
}

/*
 * `box.guard` — guard-container facts: paths/values *inside* the guard container.
 * Today this is an empty namespace (the only guard-owned facts are the resolved
 * `api_proxy` table, which stays under `box.config`), kept as documentation of intent
 * so the path ownership rule has a third, symmetrical home for future guard-container
 * paths/ports.
 */
export function resolveGuard() {
  return Object.freeze({})
}

/* Reads config.yaml's `guard.api_proxy:` table from the box and resolves each entry to
   {name, hostname, ...} plus the resolved real key, pairing each with its `secrets:`
   entry by key. Returns [] when config.yaml or `guard.api_proxy:` is absent. */
export async function resolveApiProxy(box) {
  const config = await readConfig(configPath(box))
  const entries = config?.guard?.api_proxy
  const secrets = config?.secrets
  if (!entries || typeof entries !== 'object') return []

  // box is the absolute box root path (from resolveBase), so relative `host.path` values resolve against it.
  const boxPath = typeof box === 'string' ? box : box?.path
  const out = []
  for (const [name, raw] of Object.entries(entries)) {
    const secret = (secrets && typeof secrets === 'object') ? secrets?.[name] : undefined
    const resolved = await resolveService(name, raw, secret, boxPath)
    if (resolved.hostname && resolved.endpoint) out.push(resolved)
  }
  return out
}
