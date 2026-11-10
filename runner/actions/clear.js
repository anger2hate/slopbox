import {rm} from 'node:fs/promises'

import * as docker from '#runner/wrappers/docker.js'
import {out} from '#runner/util/logger.js'

// Bare domain action: remove a materialized box and/or its state. `scope` is already validated by the resolver ('docker' | 'agent-repo' | undefined); undefined clears Docker AND deletes .slopbox. `box.isRunning`/`box.configDir`/`box.clonePath` are resolved read-only facts.
export async function clear(box, {scope} = {}) {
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
