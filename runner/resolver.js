import {basename} from 'node:path'

import {resolvePath, isDirectory} from '#runner/util/path.js'
import {resolveMode} from '#runner/lib/mode.js'
import {readConfig} from '#runner/config.js'
import {resolveServices} from '#runner/lib/services.js'
import {validateConfig} from '#runner/lib/config-schema.js'
import {projectName, containerWorkdir} from '#runner/lib/box.js'

/*
 * The single entry point that figures out the actual runtime configuration for a box.
 *
 *   const box = resolve(path)
 *   box.path        // absolute path (string)
 *   box.name        // basename
 *   box.workdir     // container WORKDIR
 *   box.project     // compose project name
 *   await box.getMode()     // 'dir' | 'repo'   (lazily resolved + cached)
 *   await box.getConfig()   // validated config.yml object
 *   await box.getServices() // normalized services allowlist
 *
 * `resolve` is synchronous: it carries the cheap, path-derived data eagerly and defers
 * the stateful, config-derived pieces behind lazy accessors, so "reading a box" never
 * hides a write to config.yml. Callers opt into side effects via await box.getMode() etc.
 */

export function resolve(path) {
  const absolute = resolvePath(path)
  if (!isDirectory(absolute)) {
    throw new Error(`slopbox: no directory at ${absolute}`)
  }

  const box = {
    path: absolute,
    name: basename(absolute) || 'slopbox',
    workdir: containerWorkdir(absolute),
    project: projectName(absolute)
  }

  // Lazy accessors — each resolved once, cached on the object.
  Object.defineProperty(box, 'getMode', {
    value: cached(() => resolveMode(absolute)),
    enumerable: false
  })
  Object.defineProperty(box, 'getConfig', {
    value: cached(async () => {
      const raw = await readConfig(absolute)
      if (raw === null || (typeof raw === 'object' && Object.keys(raw).length === 0)) {
        return {}
      }
      const {valid, config, errors} = await validateConfig(raw)
      if (!valid) {
        const lines = errors.map((line) => `  - ${line}`).join('\n')
        throw new Error(`invalid .slopbox/config.yml:\n${lines}`)
      }
      return config
    }),
    enumerable: false
  })
  Object.defineProperty(box, 'getServices', {
    value: cached(() => resolveServices(absolute)),
    enumerable: false
  })

  return Object.freeze(box)
}

// Wrap a nullary async/sync producer so it runs once and memoizes the result.
function cached(producer) {
  let done = false
  let value = undefined
  return async function () {
    if (!done) {
      value = await producer()
      done = true
    }
    return value
  }
}
