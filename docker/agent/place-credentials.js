import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {dirname, join, resolve} from 'node:path'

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
 * Both inputs are parsed with the `yaml` package (JSON is a strict subset of YAML). The store
 * is serialized back as its canonical {version, refs} shape.
 */

const manifestFile = process.env.SLOPBOX_AGENT_CONFIG
const fakesFile = process.env.SLOPBOX_FAKES

/*
 * The dotted-path write companion to util/credentials.js `getPath`: it sets the leaf named by
 * a dotted `name` (e.g. refs.DEEPINFRA_API_KEY), creating intermediate objects as needed.
 * Always overwrites the slot with `value`.
 */
function setPath(obj, name, value) {
  const parts = name.split('.')
  let cur = obj
  for (let i = 0; i < parts.length - 1; i += 1) {
    const part = parts[i]
    if (cur[part] == null || typeof cur[part] !== 'object') cur[part] = {}
    cur = cur[part]
  }
  cur[parts[parts.length - 1]] = value
}

// Resolve a manifest `agent.path` as the container sees it: expand a leading `~` to the
// process home, keep absolute paths as-is, and treat other relative paths against the cwd.
function resolveAgentPath(p) {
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

function main() {
  // Unreadable manifest: leave the transparent path off, don't block boot.
  const manifest = readDoc(manifestFile, {required: true})
  if (manifest == null) return 0
  const fakes = readDoc(fakesFile)

  // Group placements by resolved target file so each store is merged + written once
  // (services commonly share the default ~/.dsh/.credentials.yaml).
  const byFile = new Map() // resolvedPath -> [{name, fake}]
  for (const spec of Object.values(manifest?.secrets || {})) {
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
    // Read any existing store as YAML (it could be a prior boot's output, dsh's own store, or
    // a human's); merge the freshly generated fakes over it and always rewrite. A store that
    // exists but won't parse means it's not this tool's {version, refs} format — start fresh and
    // overwrite: the fake must land, and a stale/foreign value would desync the guard's swap.
    const doc = readDoc(file, {required: true})
    let store = doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : {}
    if (typeof store.refs !== 'object' || store.refs === null || Array.isArray(store.refs)) {
      store.refs = {}
    }
    store.version = store.version ?? 1

    for (const {name, fake} of placements) {
      setPath(store, name, fake)
    }

    mkdirSync(dirname(file), {recursive: true, mode: 0o700})
    writeFileSync(file, stringify(store), {mode: 0o600})
  }

  return 0
}

process.exitCode = main()
