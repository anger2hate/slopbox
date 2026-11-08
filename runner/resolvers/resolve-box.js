import {basename} from 'node:path'

import {resolvePath, isDirectory} from '#runner/util/path.js'
import {resolveMode} from '#runner/lib/mode.js'
import {ensureRepoClone} from '#runner/lib/clone.js'
import {mountSource, projectName, containerWorkdir} from '#runner/lib/box.js'
import {readConfig} from '#runner/config.js'
import {resolveServices} from '#runner/lib/services.js'
import {validateConfig} from '#runner/lib/config-schema.js'

/*
 * The shared input adapter: one path + CLI opts + config + runtime facts → one fully
 * materialized `box`. It resolves `mode` and `mount` eagerly (they gate the repo clone),
 * reads + schema-validates `config`, and resolves the `services` allowlist — all into plain
 * values on a frozen object, so the bare actions never call an accessor or reach back up.
 */

// Merge raw config (validated, defaults-filled) or fail closed on an invalid config.yml.
async function readValidatedConfig(boxPath) {
  const raw = await readConfig(boxPath)
  if (raw === null || raw === undefined) return {}
  if (Array.isArray(raw)) return {}
  const {valid, config, errors} = await validateConfig(raw)
  if (!valid) {
    const lines = errors.map((line) => `  - ${line}`).join('\n')
    throw new Error(`invalid .slopbox/config.yml:\n${lines}`)
  }
  return config
}

// Resolve `path` into a materialized box. `persist` controls whether mode resolution may write a missing config.yml (up does; read-only verbs like status/list must not).
export async function resolveBox({path = '.', persist = true} = {}) {
  const absolute = resolvePath(path)
  if (!isDirectory(absolute)) {
    throw new Error(`slopbox: no directory at ${absolute}`)
  }

  const mode = await resolveMode(absolute, persist)
  const mount = mode === 'repo' ? await ensureRepoClone(absolute) : mountSource(absolute, mode)

  return Object.freeze({
    path: absolute,
    name: basename(absolute) || 'slopbox',
    workdir: containerWorkdir(absolute),
    project: projectName(absolute),
    mode,
    mount,
    config: await readValidatedConfig(absolute),
    services: await resolveServices(absolute)
  })
}
