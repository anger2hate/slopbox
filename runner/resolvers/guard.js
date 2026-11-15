import {existsSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {dirname, extname, isAbsolute, join} from 'node:path'

import {readConfig} from '#runner/lib/config.js'
import {readYaml} from '#runner/util/yaml.js'
import {configPath} from '#runner/resolvers/layout.js'

/*
 * Resolves the box's `config.yml` `guard.api_proxy:` table into the normalized table the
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

// Resolve a dotted path against a plain object (refs.DEEPINFRA_API_KEY -> obj.refs.DEEPINFRA_API_KEY). Returns undefined when any step is missing.
function getPath(obj, name) {
  if (!obj || typeof name !== 'string') return undefined
  let cur = obj
  for (const part of name.split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined
    cur = cur[part]
  }
  return cur
}

// Expand a leading `~` (and `~user` falls back to the bare tilde) to the home directory.
function expandHome(path) {
  if (path === '~') return homedir()
  if (typeof path === 'string' && path.startsWith('~/')) return join(homedir(), path.slice(2))
  if (typeof path === 'string' && path.startsWith('~')) return join(dirname(homedir()), path.slice(1))
  return path
}

// Credential files may be yaml or json; read whichever the path (or its .yml/.yaml/.json sibling) resolves to.
async function readCredentialFile(path) {
  const candidates = [path]
  if (!extname(path)) {
    candidates.push(`${path}.yaml`, `${path}.yml`, `${path}.json`)
  }
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue
    const text = await readFile(candidate, 'utf8')
    if (/\.json$/i.test(candidate)) return JSON.parse(text)
    return await readYaml(candidate)
  }
  return undefined
}

// Resolve a credential half's real key from its path + name. Returns null when it cannot be read (the guard then falls back to no swap for that host).
async function resolveKey(half) {
  const path = half?.path
  const name = half?.name
  if (typeof path !== 'string' || typeof name !== 'string') return null

  const file = expandHome(path)
  const resolved = isAbsolute(file) ? file : join(homedir(), file)
  const data = await readCredentialFile(resolved)
  const key = getPath(data, name)
  return typeof key === 'string' && key.length > 0 ? key : null
}

// Normalize a single service entry; `name` here is the service key (e.g. "deepinfra"), and `secret` is the matched `secrets:` entry (or undefined when no key matches).
async function resolveService(name, raw, secret) {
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
  const key = await resolveKey(hostHalf)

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

/* Reads config.yml's `guard.api_proxy:` table from the box and resolves each entry to
   {name, hostname, ...} plus the resolved real key, pairing each with its `secrets:`
   entry by key. Returns [] when config.yml or `guard.api_proxy:` is absent. */
export async function resolveApiProxy(box) {
  const config = await readConfig(configPath(box))
  const entries = config?.guard?.api_proxy
  const secrets = config?.secrets
  if (!entries || typeof entries !== 'object') return []

  const out = []
  for (const [name, raw] of Object.entries(entries)) {
    const secret = (secrets && typeof secrets === 'object') ? secrets?.[name] : undefined
    const resolved = await resolveService(name, raw, secret)
    if (resolved.hostname && resolved.endpoint) out.push(resolved)
  }
  return out
}
