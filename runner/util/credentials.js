import {existsSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {dirname, extname, isAbsolute, join} from 'node:path'

import {getProperty} from 'dot-prop'
import {parse} from 'yaml'

/*
 * Pure credential-file readers shared by the resolver (`guard.js`) and the agent-side
 * retrieval+seeding subsystem (`agent/credentials.js`). These know how to address a real
 * key by a dotted `name` inside a yaml/json credential file, but own no policy: they are the
 * one place both consumers resolve "path + dotted name -> credential value" so the two
 * halves of the design cannot drift.
 *
 * Live here (util, a leaf) so both the resolver and agent layers can import them: util may
 * reach only node builtins + third-party packages, never an internal `#` alias, so `yaml`
 * is imported directly rather than via util/yaml.js.
 */

// Resolve a dotted path against a plain object (refs.DEEPINFRA_API_KEY -> obj.refs.DEEPINFRA_API_KEY). Returns undefined when any step is missing. Backed by `dot-prop` so the traversal semantics are shared with the agent's `setPath` (see docker/agent/place-credentials.js) and cannot drift.
export function getPath(obj, name) {
  if (!obj || typeof name !== 'string') return undefined
  return getProperty(obj, name)
}

// Expand a leading `~` (and `~user` falls back to the bare tilde) to the home directory.
export function expandHome(path) {
  if (path === '~') return homedir()
  if (typeof path === 'string' && path.startsWith('~/')) return join(homedir(), path.slice(2))
  if (typeof path === 'string' && path.startsWith('~')) return join(dirname(homedir()), path.slice(1))
  return path
}

// Credential files may be yaml or json; read whichever the path (or its .yml/.yaml/.json sibling) resolves to. Returns the parsed object, or undefined when none resolve.
export async function readCredentialFile(path) {
  const candidates = [path]
  if (!extname(path)) {
    candidates.push(`${path}.yaml`, `${path}.yml`, `${path}.json`)
  }
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue
    const text = await readFile(candidate, 'utf8')
    if (/\.json$/i.test(candidate)) return JSON.parse(text)
    return parse(text)
  }
  return undefined
}

// Resolve a credential half's real key from its `path` + dotted `name`. Returns the string value, or null when it cannot be read (callers then treat it as "no credential").
export async function resolveCredential(half) {
  const path = half?.path
  const name = half?.name
  if (typeof path !== 'string' || typeof name !== 'string') return null

  const file = expandHome(path)
  const resolved = isAbsolute(file) ? file : join(homedir(), file)
  const data = await readCredentialFile(resolved)
  const key = getPath(data, name)
  return typeof key === 'string' && key.length > 0 ? key : null
}
