import {existsSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {dirname, extname, isAbsolute, join, resolve as resolvePath} from 'node:path'

import {getProperty} from 'dot-prop'
import dotenv from 'dotenv'
import {parse} from 'yaml'

/*
 * Pure credential-file readers shared by the resolver (`guard.js`) and the agent-side
 * retrieval+seeding subsystem (`agent/credentials.js`). These know how to address a real
 * key by a dotted `name` inside a yaml/json credential file, or by a flat `name` inside a
 * dotenv `.env` file, but own no policy: they are the one place both consumers resolve
 * "path + name -> credential value" so the two halves of the design cannot drift.
 *
 * Live here (util, a leaf) so both the resolver and agent layers can import them: util may
 * reach only node builtins + third-party packages, never an internal `#` alias, so `yaml`
 * is imported directly rather than via util/yaml.js.
 */

// Detects credential format from a `type` hint, else the extension (.json, .env, else yaml).
function detectType(type, path) {
  if (type === 'env' || type === 'json' || type === 'yaml' || type === 'yml') return type
  if (typeof path === 'string' && /\.(json|env)$/i.test(path)) {
    return /\.json$/i.test(path) ? 'json' : 'env'
  }
  return 'yaml'
}

// Resolves a dotted path against an object via dot-prop (shared with the agent's setPath).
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

// Reads a credential file (or .yml/.yaml/.json/.env sibling); undefined when none resolves.
export async function readCredentialFile(path, type) {
  const candidates = [path]
  if (!extname(path)) {
    candidates.push(`${path}.yaml`, `${path}.yml`, `${path}.json`, `${path}.env`)
  }
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue
    const text = await readFile(candidate, 'utf8')
    const fmt = detectType(type, candidate)
    if (fmt === 'json') return JSON.parse(text)
    if (fmt === 'env') return dotenv.parse(text)
    return parse(text)
  }
  return undefined
}

// Resolves a half's key from path+name (dotted for yaml/json, flat for env); null when unreadable.
export async function resolveCredential(half, baseDir) {
  const path = half?.path
  const name = half?.name
  if (typeof path !== 'string' || typeof name !== 'string') return null

  const file = expandHome(path)
  let resolved
  if (isAbsolute(file)) {
    resolved = file
  } else if (typeof baseDir === 'string' && baseDir) {
    resolved = resolvePath(baseDir, file)
  } else {
    resolved = join(homedir(), file)
  }
  const type = detectType(half?.type, resolved)
  const data = await readCredentialFile(resolved, half?.type)
  // A dotenv file is flat: the `name` is the bare variable name, not a dotted path.
  const key = type === 'env' ? (data && typeof data === 'object' ? data[name] : undefined) : getPath(data, name)
  return typeof key === 'string' && key.length > 0 ? key : null
}
