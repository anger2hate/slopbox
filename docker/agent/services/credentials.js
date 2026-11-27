/*
 * Agent-side fake-credential placement, run by entrypoint.sh before `exec dsh`.
 *
 * The source of truth is the generated `agent/manifest.json` runtime contract (read-only
 * mounted at /root/.slopbox/agent/manifest.json via SLOPBOX_AGENT_MANIFEST): for every
 * `secrets.<service>.agent` slot it names the `type`/`path`/`name` the fake must be written
 * into, and the generated fake value rides inline in the same entry's
 * `secrets.<service>.fake` field. We are the actor that resolves container paths, so we
 * resolve each `agent.path` (expand `~`) and write the fake into the slot `agent.name`
 * (e.g. `refs.DEEPINFRA_API_KEY`) — overwriting whatever was there: fakes are freshly
 * generated on every `up` and always written. The real key never reaches us; the guard swaps
 * fake -> real key on the way out.
 */

import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {dirname, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

import {stringify} from 'yaml'

import {resolveAgentPath} from '../util/agent-path.js'
import {setPath} from '../util/set-path.js'
import {detectType, readEnvStore, readStore, stringifyEnv} from '../util/stores.js'

// Re-export the leaf helpers so tests key off one public surface (as the runner exports `getPath`).
export {resolveAgentPath, setPath}

const manifestFile = process.env.SLOPBOX_AGENT_MANIFEST

// Read the JSON manifest; unreadable/unparseable returns null (placement backs off gracefully).
function readManifest(file) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return null
  }
  try {
    const doc = JSON.parse(text)
    return doc && typeof doc === 'object' ? doc : {}
  } catch {
    return null
  }
}

function main() {
  // Unreadable manifest: leave the transparent path off, don't block boot.
  const manifest = readManifest(manifestFile)
  if (manifest == null) return 0

  // Group placements by resolved file so each store is merged + written once (format per file).
  const byFile = new Map() // resolvedPath -> {type, placements: [{name, fake}]}
  for (const spec of Object.values(manifest?.secrets || {})) {
    const agent = spec && typeof spec === 'object' ? spec.agent : undefined
    if (!agent || typeof agent.name !== 'string') continue
    // The fake rides inline in the manifest entry, keyed by the same service identity.
    const fake = spec && typeof spec === 'object' && typeof spec.fake === 'string' ? spec.fake : null
    if (!fake) continue // no generated fake to place
    const file = resolveAgentPath(agent.path)
    if (!file) continue
    const type = detectType(agent.type, file)
    if (!byFile.has(file)) byFile.set(file, {type, placements: []})
    byFile.get(file).placements.push({name: agent.name, fake})
  }

  for (const [file, {type, placements}] of byFile) {
    if (type === 'env') {
      // dotenv: parse flat store, merge fakes, rewrite wholesale (formatting not preserved).
      const store = readEnvStore(file)
      for (const {name, fake} of placements) {
        store[name] = fake
      }
      mkdirSync(dirname(file), {recursive: true, mode: 0o700})
      writeFileSync(file, stringifyEnv(store), {mode: 0o600})
      continue
    }

    // Merge fresh fakes over any existing store and rewrite; an unparseable store starts fresh.
    const store = readStore(file, type)
    for (const {name, fake} of placements) {
      setPath(store, name, fake)
    }

    mkdirSync(dirname(file), {recursive: true, mode: 0o700})
    writeFileSync(file, type === 'json' ? JSON.stringify(store, null, 2) + '\n' : stringify(store), {mode: 0o600})
  }

  return 0
}

// Run only when executed directly (`node credentials.js`), not when imported by tests.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main()
}
