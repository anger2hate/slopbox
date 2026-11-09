import {existsSync} from 'node:fs'

import {resolveBase} from '#runner/resolvers/resolve-base.js'
import {mountSource} from '#runner/lib/box.js'
import {configPath, readConfig} from '#runner/config.js'

// Read-only view for verbs that report on a box without touching state (`status`): the box's path/project plus whatever is actually written in config.yml. Unlike resolveBox, this never auto-detects mode, never writes a missing config.yml, never clones a repo (repo mode only reports the clone path), and never validates config — it just reflects what is on disk.
export async function resolveView({path = '.'} = {}) {
  const base = resolveBase({path})
  const file = configPath(base.path)
  const configExists = existsSync(file)
  const config = configExists ? await readConfig(base.path) : null
  const mode = typeof config?.mode === 'string' ? config.mode : null

  return Object.freeze({
    path: base.path,
    project: base.project,
    configPath: file,
    configExists,
    mode,
    mount: mode ? mountSource(base.path, mode) : null
  })
}
