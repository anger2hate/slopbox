import {rm} from 'node:fs/promises'

import * as docker from '#runner/wrappers/docker.js'
import {out} from '#runner/util/logger.js'
import {resolveBox} from '#runner/resolvers/box.js'

// Valid `clear` scopes. A bare `clear` tears down Docker AND deletes the box state.
const SCOPES = ['docker', 'clone']

// Remove a materialized box and/or its state. Performs its own scope validation up front, then resolves read-only box facts.
export async function clear(scope, {path = '.'} = {}) {
  if (scope !== undefined && !SCOPES.includes(scope)) {
    throw new Error(`slopbox: unknown clear scope "${scope}" (expected "docker", "clone", or nothing)`)
  }

  const box = await resolveBox({path})
  const opts = {files: [box.composeFile, box.composeVolumesFile], project: box.project}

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
    out(`removing slopbox state at ${box.stateDir}`)
    await rm(box.stateDir, {recursive: true, force: true})
    // Also drop the project-local symlink view if it is a symlink (a pre-migration real directory is left for the user to clean up by hand).
    await rm(`${box.path}/.slopbox`, {recursive: false, force: true})
  } else if (scope === 'clone') {
    out(`removing agent clone at ${box.clonePath}`)
    await rm(box.clonePath, {recursive: true, force: true})
  }
}
