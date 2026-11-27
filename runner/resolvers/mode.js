import {statSync} from 'node:fs'
import {join} from 'node:path'

import {warn} from '#runner/util/logger.js'
import {configPath, rootConfigPath, CONFIG_FILE, ROOT_CONFIG_FILE} from '#runner/resolvers/host.js'
import {isMode} from '#runner/util/mode.js'
import {readMergedConfig, readConfigLayers, mergeConfigs} from '#runner/lib/config.js'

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

/* Resolves the effective mode read-only: an explicit valid declaration wins in precedence
   order (flag → merged config `workdir.mode`), else detection (`.git` directly inside →
   repo, otherwise dir). An auto-detected `dir` is not itself rejected here — the dir-mode
   gate (lib/gate.js) turns an *undeclared* dir into an error before provisioning. This
   resolver never writes; nothing is persisted anywhere (docs/config-layering.md). */
export async function resolveMode(box, {flag} = {}) {
  if (isMode(flag)) return flag

  const {store, root} = await readConfigLayers(configPath(box), rootConfigPath(box))
  const merged = mergeConfigs(root, store)
  const declared = merged?.workdir?.mode
  if (isMode(declared)) return declared

  warnInvalidMode(declared, store, root)
  return detectMode(box)
}

/* Returns the explicitly-declared mode ('dir' | 'repo') in precedence order — flag, then
   merged config `workdir.mode` — or null when none is set. This is the gate's declaration
   check: null on a non-repo path means dir mode is undeclared. */
export async function resolveDeclared(box, {flag} = {}) {
  if (isMode(flag)) return flag

  const config = await readMergedConfig(configPath(box), rootConfigPath(box))
  const requested = config?.workdir?.mode
  return isMode(requested) ? requested : null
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