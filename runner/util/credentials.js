import {existsSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {dirname, extname, isAbsolute, join} from 'node:path'

import {getProperty} from 'dot-prop'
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

// Parses a dotenv `KEY=value` body into a flat object of strings, preserving only the first definition of a repeated key (dotenv semantics). Lines that are blank, comments (leading `#`), or lack an unquoted `=` are ignored.
function parseEnv(text) {
  const out = {}
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    let key = line.slice(0, eq).trim()
    let value = line.slice(eq + 1).trim()
    // Strip matching surrounding quotes (dotenv supports single/double).
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith('\'') && value.endsWith('\''))) {
      if (value.length >= 2) value = value.slice(1, -1)
    }
    if (!key) continue
    if (!(key in out)) out[key] = value
  }
  return out
}

// Detects the credential file format from an explicit `type` hint, falling back to the path's extension (`.json` → json, `.env` → env, anything else → yaml).
function detectType(type, path) {
  if (type === 'env' || type === 'json' || type === 'yaml' || type === 'yml') return type
  if (typeof path === 'string' && /\.(json|env)$/i.test(path)) {
    return /\.json$/i.test(path) ? 'json' : 'env'
  }
  return 'yaml'
}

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

// Credential files may be yaml, json, or dotenv `.env`; read whichever the path (or its .yml/.yaml/.json/.env sibling) resolves to, honoring an explicit `type` when the filename is ambiguous (e.g. an environment file with no `.env` extension). Returns the parsed object, or undefined when none resolve.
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
    if (fmt === 'env') return parseEnv(text)
    return parse(text)
  }
  return undefined
}

// Resolve a credential half's real key from its `path` + `name` (dotted into a yaml/json object, flat for a dotenv `.env`). Returns the string value, or null when it cannot be read (callers then treat it as "no credential").
export async function resolveCredential(half) {
  const path = half?.path
  const name = half?.name
  if (typeof path !== 'string' || typeof name !== 'string') return null

  const file = expandHome(path)
  const resolved = isAbsolute(file) ? file : join(homedir(), file)
  const type = detectType(half?.type, resolved)
  const data = await readCredentialFile(resolved, half?.type)
  // A dotenv file is flat: the `name` is the bare variable name, not a dotted path.
  const key = type === 'env' ? (data && typeof data === 'object' ? data[name] : undefined) : getPath(data, name)
  return typeof key === 'string' && key.length > 0 ? key : null
}
