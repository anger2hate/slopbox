import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

import {setProperty} from 'dot-prop'
import {parse, stringify} from 'yaml'

/*
 * Agent-side fake-credential placement, run by entrypoint.sh before `exec dsh`.
 *
 * The source of truth is the generated `agent.config.yml` manifest (read-only mounted at
 * /slopbox-agent-config.yml via SLOPBOX_AGENT_CONFIG): for every `secrets.<service>.agent`
 * slot it names the `type`/`path`/`name` the fake must be written into. The fake *values*
 * ride in the plain, non-secret `/slopbox-fakes` doc (apiKeyEnv placement name -> token),
 * which the runner generated + sealed on the host. We are the actor that resolves container
 * paths, so we resolve each `agent.path` (expand `~`) and write the fake into the slot
 * `agent.name` (e.g. `refs.DEEPINFRA_API_KEY`) — overwriting whatever was there: fakes are
 * freshly generated on every `up` and always written. The real key never reaches us; the guard
 * swaps proxy_secret -> real key on the way out.
 *
 * Each placement targets a file whose format is named by `agent.type` (or inferred from its
 * extension) and is independent of where the *real* credential was retrieved (`host.type`):
 *   - `yaml`/`yml` — a {version, refs} store (the default dsh store), dotted `name` paths.
 *   - `json`      — a JSON object, dotted `name` paths.
 *   - `env`       — a flat `KEY=value` dotenv file, `name` is the bare variable name.
 * Both inputs are parsed with the `yaml` package (JSON is a strict subset of YAML).
 */

const manifestFile = process.env.SLOPBOX_AGENT_CONFIG
const fakesFile = process.env.SLOPBOX_FAKES

// Detects a target file's format from an explicit `agent.type`, falling back to the resolved path's extension (`.json` → json, `.env` → env, else yaml).
function detectType(type, path) {
  if (type === 'yaml' || type === 'yml' || type === 'json' || type === 'env') return type
  if (typeof path === 'string' && /\.(json|env)$/i.test(path)) {
    return /\.json$/i.test(path) ? 'json' : 'env'
  }
  return 'yaml'
}

/*
 * The dotted-path write companion to util/credentials.js `getPath`: it sets the leaf named by
 * a dotted `name` (e.g. refs.DEEPINFRA_API_KEY), creating intermediate objects as needed.
 * Always overwrites the slot with `value`.
 *
 * Backed by `dot-prop` (setProperty) so its traversal semantics are shared with the runner's
 * `getPath` and cannot drift. The credential store is fail-loud on bad input, so we reject the
 * two ways a fake could be silently dropped:
 *   - `obj` must be a plain object (setProperty no-ops on primitives, which would hide a bad
 *     store); we throw a TypeError instead.
 *   - numeric path segments (e.g. `refs.0.x`) make `dot-prop` materialize an array, which
 *     YAML stringifies as a list and drops the key — out of contract for this config store, so
 *     we throw rather than write a key that would vanish on the round-trip.
 * `dot-prop` itself rejects `__proto__`/`constructor` pollution (silently), which we want.
 */
export function setPath(obj, name, value) {
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) {
    throw new TypeError('setPath: target must be a plain object')
  }
  if (typeof name !== 'string' || name === '' || /(^|\.)\d+(\.|$)/.test(name)) {
    throw new TypeError(`setPath: invalid dotted name ${JSON.stringify(name)}`)
  }
  return setProperty(obj, name, value)
}

// Resolve a manifest `agent.path` as the container sees it: expand a leading `~` to the
// process home, keep absolute paths as-is, and treat other relative paths against the cwd.
export function resolveAgentPath(p) {
  if (typeof p !== 'string' || !p) return null
  if (p === '~') return homedir()
  if (p.startsWith('~/')) return join(homedir(), p.slice(2))
  if (p.startsWith('/')) return p
  return resolve(process.cwd(), p)
}

function readDoc(file, {required = false} = {}) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return required ? null : {}
  }
  try {
    const doc = parse(text)
    return doc && typeof doc === 'object' ? doc : {}
  } catch {
    return null // unparseable: treat as "leave it alone" upstream
  }
}

// Reads (or initializes) a yaml/json target file as the requested format. Returns the in-memory store to merge fakes into; a dotenv file is handled losslessly by `writeEnv` instead.
function readStore(file, type) {
  const doc = readDoc(file, {required: true})
  let store = doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : {}
  if (type === 'yaml' || type === 'yml') {
    if (typeof store.refs !== 'object' || store.refs === null || Array.isArray(store.refs)) {
      store.refs = {}
    }
    store.version = store.version ?? 1
  }
  return store
}

// Writes an env store losslessly: preserve every existing line verbatim except lines whose key is one of the placed fakes (those are replaced), then append any placed keys that were absent.
function writeEnv(file, raw, placements) {
  const seen = new Set()
  const lines = raw === '' ? [] : String(raw).split(/\r?\n/)
  // Drop a trailing newline artifact so append logic stays simple; we always re-terminate.
  if (lines.length && lines[lines.length - 1] === '') lines.pop()

  const out = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      out.push(line)
      continue
    }
    const eq = line.indexOf('=')
    if (eq <= 0) {
      out.push(line)
      continue
    }
    const key = line.slice(0, eq).trim()
    const placement = placements.find((p) => p.name === key)
    if (placement) {
      seen.add(key)
      out.push(`${key}=${placement.fake}`)
    } else {
      out.push(line)
    }
  }
  for (const p of placements) {
    if (!seen.has(p.name)) out.push(`${p.name}=${p.fake}`)
  }
  mkdirSync(dirname(file), {recursive: true, mode: 0o700})
  writeFileSync(file, out.join('\n') + (out.length ? '\n' : ''), {mode: 0o600})
}

function main() {
  // Unreadable manifest: leave the transparent path off, don't block boot.
  const manifest = readDoc(manifestFile, {required: true})
  if (manifest == null) return 0
  const fakes = readDoc(fakesFile)

  // Group placements by resolved target file so each store is merged + written once. The format is per-file, so a service may retrieve from a yaml file yet place into a .env file (and vice versa).
  const byFile = new Map() // resolvedPath -> {type, placements: [{name, fake}]}
  for (const [serviceName, spec] of Object.entries(manifest?.secrets || {})) {
    const agent = spec && typeof spec === 'object' ? spec.agent : undefined
    if (!agent || typeof agent.name !== 'string') continue
    // The fake is keyed by the service identity (secrets.<name>); agent.name is only the slot, not an identity (see docs/ideas/fakes-identity.md).
    const fake = fakes[serviceName]
    if (typeof fake !== 'string' || !fake) continue // no generated fake to place
    const file = resolveAgentPath(agent.path)
    if (!file) continue
    const type = detectType(agent.type, file)
    if (!byFile.has(file)) byFile.set(file, {type, placements: []})
    byFile.get(file).placements.push({name: agent.name, fake})
  }

  for (const [file, {type, placements}] of byFile) {
    if (type === 'env') {
      // dotenv: a flat, lossless KEY=value rewrite (see writeEnv).
      let raw = ''
      try {
        raw = readFileSync(file, 'utf8')
      } catch {
        /* absent: start empty */
      }
      writeEnv(file, raw, placements)
      continue
    }

    // Read any existing store (a prior boot's output, dsh's own store, or a human's); merge the fresh fakes over it and always rewrite. A store that exists but won't parse means it's not this tool's format — start fresh and overwrite so the fake lands.
    const store = readStore(file, type)
    for (const {name, fake} of placements) {
      setPath(store, name, fake)
    }

    mkdirSync(dirname(file), {recursive: true, mode: 0o700})
    writeFileSync(file, type === 'json' ? JSON.stringify(store, null, 2) + '\n' : stringify(store), {mode: 0o600})
  }

  return 0
}

// Run only when executed directly (`node place-credentials.js`), not when imported by tests.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main()
}
