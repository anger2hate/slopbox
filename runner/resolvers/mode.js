import {statSync} from 'node:fs'
import {join} from 'node:path'

import {warn} from '#runner/util/logger.js'
import {CONFIG_FILE, ROOT_CONFIG_FILE} from '#runner/resolvers/host.js'
import {isMode} from '#runner/util/mode.js'
import {mergeConfigs} from '#runner/lib/config.js'

export {MODES} from '#runner/util/mode.js'

// Detects mode literally: `.git` directly in the path → repo, else dir; never walks up.
export function detectMode(box) {
  try {
    statSync(join(box, '.git'))
    return 'repo'
  } catch {
    return 'dir'
  }
}

/* Resolves the effective mode and whether it was explicitly declared from config layers
   already read by the caller. `detectedMode` remains separate: an explicit mode changes
   provisioning, not the physical repo fact used by the declaration gate. */
export function resolveModeFacts({flag, store, root, detectedMode}) {
  if (flag !== undefined && !isMode(flag)) {
    throw new Error(`slopbox: unknown mode "${flag}" (expected "dir" or "repo")`)
  }
  if (isMode(flag)) return {mode: flag, declared: true}

  const merged = mergeConfigs(root, store)
  const requested = merged?.workdir?.mode
  if (isMode(requested)) return {mode: requested, declared: true}

  warnInvalidMode(requested, store, root)
  return {mode: detectedMode, declared: false}
}

/* The origin label of the effective mode for `status` (principle 5): the flag, the local
   (machine-local) file, the root file, or auto-detection from `.git`. Local wins, so the
   local layer is checked first. Pure and read-only. */
export function modeOrigin({flag, store, root}) {
  if (isMode(flag)) return '--mode'
  if (isMode(store?.workdir?.mode)) return CONFIG_FILE
  if (isMode(root?.workdir?.mode)) return ROOT_CONFIG_FILE
  return 'detected'
}

// Warn for a present-but-invalid workdir.mode, attributing the layer that set it.
function warnInvalidMode(value, store, root) {
  if (value === undefined || value === null) return
  const source = (store?.workdir && 'mode' in store.workdir) ? CONFIG_FILE : ROOT_CONFIG_FILE
  if (typeof value === 'string') {
    warn(`slopbox: unknown mode "${value}" in ${source}; auto-detecting instead`)
  } else {
    warn(`slopbox: unknown mode ${JSON.stringify(value)} in ${source}; auto-detecting instead`)
  }
}