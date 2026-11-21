import {statSync} from 'node:fs'
import {join} from 'node:path'

import {warn} from '#runner/util/logger.js'
import {configPath, stateDir} from '#runner/resolvers/host.js'
import {existingConfigPath, readConfig} from '#runner/lib/config.js'
import {isMode, readDeclaredMode} from '#runner/util/mode.js'

export {MODES} from '#runner/util/mode.js'

// The detection rule is literal: a `.git` entry directly in the path means repo mode; slopbox never walks up.
export function detectMode(box) {
  try {
    statSync(join(box, '.git'))
    return 'repo'
  } catch {
    return 'dir'
  }
}

/* Resolves the effective mode read-only: an explicit valid declaration wins in precedence
   order (flag → config `workdir.mode` → runner-managed state record), else detection (`.git`
   directly inside → repo, otherwise dir). An auto-detected `dir` is not itself rejected here —
   the dir-mode gate (lib/gate.js) turns an *undeclared* dir into an error before provisioning.
   This resolver never writes — persisting the resolved mode is `up`'s (mutating) job. */
export async function resolveMode(box, {flag} = {}) {
  const requested = await resolveDeclared(box, {flag})
  if (requested !== null) return requested

  // No valid declaration: warn about a present-but-invalid config value, then auto-detect.
  const found = existingConfigPath(configPath(box))
  const config = found ? await readConfig(configPath(box)) : null
  const invalid = config?.workdir?.mode
  if (typeof invalid === 'string') {
    warn(`slopbox: unknown mode "${invalid}" in ${found}; auto-detecting instead`)
  }

  return detectMode(box)
}

/* Returns the explicitly-declared mode ('dir' | 'repo') in precedence order — flag, then
   config `workdir.mode`, then the runner-managed state record — or null when none is set.
   This is the gate's declaration check: null on a non-repo path means dir mode is undeclared. */
export async function resolveDeclared(box, {flag} = {}) {
  if (isMode(flag)) return flag

  const config = await readConfig(configPath(box))
  const requested = config?.workdir?.mode
  if (isMode(requested)) return requested

  const recorded = readDeclaredMode(stateDir(box))
  if (recorded !== null) return recorded

  return null
}
