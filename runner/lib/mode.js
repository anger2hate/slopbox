import {existsSync, statSync} from 'node:fs'
import {mkdir} from 'node:fs/promises'
import {join} from 'node:path'

import {warn} from '#runner/util/logger.js'
import {CONFIG_DIR, configPath, readConfig, writeConfig} from '#runner/config.js'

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

// Resolves the effective mode, persisting it when config.yml is missing unless `persist` is false (read-only verbs like status/list must not write state). An explicit `mode` wins; otherwise auto-detect.
export async function resolveMode(box, persist = true) {
  const exists = existsSync(configPath(box))
  const config = exists ? await readConfig(box) : null
  const requested = config?.mode

  if (typeof requested === 'string' && MODES.includes(requested)) {
    return requested
  }

  if (typeof requested === 'string' && exists) {
    warn(`slopbox: unknown mode "${requested}" in ${configPath(box)}; auto-detecting instead`)
  }

  const mode = detectMode(box)

  if (!exists && persist) {
    await mkdir(join(box, CONFIG_DIR), {recursive: true})
    await writeConfig(box, {mode})
  }

  return mode
}
