import {existsSync} from 'node:fs'

import {resolveBase} from '#runner/resolvers/resolve-base.js'
import {status as statusAction} from '#runner/actions/status.js'
import {mountSource} from '#runner/lib/box.js'
import {configPath, readConfig} from '#runner/config.js'

// Adapter for the `status` verb: resolve a read-only view of the box, then render it. Unlike `up`, this never auto-detects mode or writes state — it only reports what is.
export async function status({path = '.'} = {}) {
  const base = resolveBase({path})
  const file = configPath(base.path)
  const exists = existsSync(file)
  const config = exists ? await readConfig(base.path) : null
  const mode = typeof config?.mode === 'string' ? config.mode : null

  return statusAction({
    path: base.path,
    project: base.project,
    configPath: file,
    configExists: exists,
    mode,
    mount: mode ? mountSource(base.path, mode) : null
  })
}
