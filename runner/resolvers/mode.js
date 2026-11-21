import {statSync} from 'node:fs'
import {join} from 'node:path'

import {warn} from '#runner/util/logger.js'
import {configPath} from '#runner/resolvers/host.js'
import {existingConfigPath, readConfig} from '#runner/lib/config.js'

export const MODES = ['dir', 'repo']

// The detection rule is literal: a `.git` entry directly in the path means repo mode; slopbox never walks up.
export function detectMode(box) {
  try {
    statSync(join(box, '.git'))
    return 'repo'
  } catch {
    return 'dir'
  }
}

// Resolves the effective mode read-only: an explicit valid `workdir.mode` in config.yaml wins, else auto-detect. It never writes — persisting the detected mode into a missing config.yaml is `up`'s (mutating) job.
export async function resolveMode(box) {
  const found = existingConfigPath(configPath(box))
  const exists = found !== null
  const config = exists ? await readConfig(configPath(box)) : null
  const requested = config?.workdir?.mode

  if (typeof requested === 'string' && MODES.includes(requested)) {
    return requested
  }

  if (typeof requested === 'string' && exists) {
    warn(`slopbox: unknown mode "${requested}" in ${found}; auto-detecting instead`)
  }

  return detectMode(box)
}
