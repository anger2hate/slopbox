import {existsSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {dirname, extname, isAbsolute, join} from 'node:path'

import {readConfig} from '#runner/lib/mode.js'
import {readYaml} from '#runner/util/yaml.js'

/*
 * Resolves the box's `config.yml` `services:` table into the normalized allowlist the
 * guard consumes. This is the *bare minimum* configuration surface for LLM inference
 * proxying: each service names its real upstream endpoint (whose hostname keys SNI
 * interception), its auth method (header), where its real credential lives (path +
 * name — relative to what we can read on the host), and a `proxy_secret` the agent
 * holds in place of the real key.
 *
 * Example:
 *   services:
 *     deepinfra:
 *       endpoint: https://api.deepinfra.com
 *       auth: header
 *       credentials:
 *         type: yaml
 *         path: ~/.dsh/.credentials
 *         name: refs.DEEPINFRA_API_KEY
 *       proxy_secret: this-is-fake
 */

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

// Resolve a service's real upstream key from its credentials path + name. Returns null when it cannot be read (the guard then falls back to no swap for that host).
async function resolveKey(credentials) {
  const path = credentials?.path
  const name = credentials?.name
  if (typeof path !== 'string' || typeof name !== 'string') return null

  const file = expandHome(path)
  const resolved = isAbsolute(file) ? file : join(homedir(), file)
  const data = await readCredentialFile(resolved)
  const key = getPath(data, name)
  return typeof key === 'string' && key.length > 0 ? key : null
}

// Normalize a single service entry; `name` here is the service key (e.g. "deepinfra").
async function resolveService(name, raw) {
  const endpoint = typeof raw?.endpoint === 'string' ? raw.endpoint : null
  const auth = typeof raw?.auth === 'string' ? raw.auth : 'header'
  const proxySecret = typeof raw?.proxy_secret === 'string' ? raw.proxy_secret : null

  let hostname = null
  if (endpoint) {
    try {
      hostname = new URL(endpoint).hostname.toLowerCase()
    } catch {
      hostname = null
    }
  }

  const apiKeyEnv = apiKeyEnvFor(raw?.credentials?.name)
  const key = await resolveKey(raw?.credentials)

  return {name, endpoint, hostname, auth, apiKeyEnv, proxySecret, key}
}

/* Reads config.yml's `services:` table from the box and resolves each entry to
   {name, hostname, ...} plus the resolved real key. Returns [] when config.yml or
   `services:` is absent. */
export async function resolveServices(box) {
  const config = await readConfig(box)
  const services = config?.services
  if (!services || typeof services !== 'object') return []

  const out = []
  for (const [name, raw] of Object.entries(services)) {
    const resolved = await resolveService(name, raw)
    if (resolved.hostname && resolved.endpoint) out.push(resolved)
  }
  return out
}
