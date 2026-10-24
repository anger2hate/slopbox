import {rm} from 'node:fs/promises'
import {join} from 'node:path'

import {down as composeDown, isRunning as composeIsRunning, projectName} from '#runner/lib/compose.js'
import {CONFIG_DIR, repoClonePath} from '#runner/lib/mode.js'
import {out} from '#runner/util/logger.js'
import {resolvePath, isDirectory} from '#runner/util/path.js'

// Valid `clear` scopes. A bare `clear` tears down Docker AND deletes .slopbox.
const SCOPES = ['docker', 'agent-repo']

// Remove a box and/or its state. `down` / `isRunning` are injectable for tests.
export async function clear(scope, {path = '.', down = composeDown, isRunning = composeIsRunning} = {}) {
  if (scope !== undefined && !SCOPES.includes(scope)) {
    throw new Error(`slopbox: unknown clear scope "${scope}" (expected "docker", "agent-repo", or nothing)`)
  }

  const box = resolvePath(path)
  if (!isDirectory(box)) {
    throw new Error(`slopbox: no directory at ${box}`)
  }

  const project = projectName(box)

  if (scope === undefined || scope === 'docker') {
    const running = await isRunning({project})
    if (running) {
      out(`stopping agent on ${box}`)
      await down({project})
      out('agent stopped')
    } else if (scope === 'docker') {
      out(`no agent running on ${box}`)
    }
  }

  if (scope === undefined) {
    out(`removing slopbox state at ${join(box, CONFIG_DIR)}`)
    await rm(join(box, CONFIG_DIR), {recursive: true, force: true})
  } else if (scope === 'agent-repo') {
    out(`removing agent clone at ${repoClonePath(box)}`)
    await rm(repoClonePath(box), {recursive: true, force: true})
  }
}
