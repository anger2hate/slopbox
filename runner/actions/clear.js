import {rm} from 'node:fs/promises'
import {join} from 'node:path'

import {SERVICE, COMPOSE_FILE} from '#runner/lib/box.js'
import {down, isRunning} from '#runner/wrappers/docker.js'
import {CONFIG_DIR, repoClonePath} from '#runner/config.js'
import {out} from '#runner/util/logger.js'

// Bare domain action: remove a materialized box and/or its state. `scope` is already validated by the resolver ('docker' | 'agent-repo' | undefined); undefined clears Docker AND deletes .slopbox.
export async function clear(box, {scope} = {}) {
  const opts = {file: COMPOSE_FILE, project: box.project}

  if (scope === undefined || scope === 'docker') {
    const running = await isRunning({...opts, service: SERVICE})
    if (running) {
      out(`stopping agent on ${box.path}`)
      await down(opts)
      out('agent stopped')
    } else if (scope === 'docker') {
      out(`no agent running on ${box.path}`)
    }
  }

  if (scope === undefined) {
    out(`removing slopbox state at ${join(box.path, CONFIG_DIR)}`)
    await rm(join(box.path, CONFIG_DIR), {recursive: true, force: true})
  } else if (scope === 'agent-repo') {
    out(`removing agent clone at ${repoClonePath(box.path)}`)
    await rm(repoClonePath(box.path), {recursive: true, force: true})
  }
}
