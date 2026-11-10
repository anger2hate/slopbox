import {rm} from 'node:fs/promises'

import * as docker from '#runner/wrappers/docker.js'
import {out} from '#runner/util/logger.js'
import {resolveBox} from '#runner/resolvers/box.js'

// Valid `clear` scopes. A bare `clear` tears down Docker AND deletes .slopbox.
const SCOPES = ['docker', 'agent-repo']

// Remove a materialized box and/or its state. Performs its own scope validation up front, then resolves read-only box facts.
export async function clear(scope, {path = '.'} = {}) {
  if (scope !== undefined && !SCOPES.includes(scope)) {
    throw new Error(`slopbox: unknown clear scope "${scope}" (expected "docker", "agent-repo", or nothing)`)
  }

  const box = await resolveBox({path})
  const opts = {file: box.composeFile, project: box.project}

  if (scope === undefined || scope === 'docker') {
    if (box.isRunning) {
      out(`stopping agent on ${box.path}`)
      await docker.down(opts)
      out('agent stopped')
    } else if (scope === 'docker') {
      out(`no agent running on ${box.path}`)
    }
  }

  if (scope === undefined) {
    out(`removing slopbox state at ${box.configDir}`)
    await rm(box.configDir, {recursive: true, force: true})
  } else if (scope === 'agent-repo') {
    out(`removing agent clone at ${box.clonePath}`)
    await rm(box.clonePath, {recursive: true, force: true})
  }
}
