import {rm} from 'node:fs/promises'

import * as docker from '#runner/wrappers/docker.js'
import * as report from '#runner/actions/reports/clear.js'
import {resolveBox} from '#runner/resolvers/box.js'

// Valid `clear` scopes. A bare `clear` tears down Docker AND deletes the box store.
const SCOPES = ['docker', 'workdir']

// Remove a materialized box and/or its store; validates the scope before resolving box facts.
export async function clear(scope, {path = '.'} = {}) {
  if (scope !== undefined && !SCOPES.includes(scope)) {
    throw new Error(`slopbox: unknown clear scope "${scope}" (expected "docker", "workdir", or nothing)`)
  }

  const box = await resolveBox({path})
  const opts = {files: [box.host.compose_path, box.host.compose_volumes_path], project: box.host.project}

  if (scope === undefined || scope === 'docker') {
    if (box.runtime.running) {
      report.stoppingAgent(box)
      await docker.down(opts)
      report.agentStopped()
    } else if (scope === 'docker') {
      report.noAgentRunning(box)
    }
  }

  if (scope === undefined) {
    report.removingStore(box)
    await rm(box.host.store_path, {recursive: true, force: true})
    // Also drop the project-local symlink view; a pre-migration real dir is left for the user.
    await rm(`${box.host.path}/.slopbox`, {recursive: false, force: true})
  } else if (scope === 'workdir') {
    report.removingWorkdir(box)
    await rm(box.host.workdir_path, {recursive: true, force: true})
  }
}
