import * as docker from '#runner/wrappers/docker.js'
import {out} from '#runner/util/logger.js'
import {resolveBox} from '#runner/resolvers/box.js'

// Tear down a materialized box's agent stack. Idempotent: reports and exits cleanly if nothing is running.
export async function down({path = '.'} = {}) {
  const box = await resolveBox({path})
  const opts = {files: [box.composeFile, box.composeVolumesFile], project: box.project}

  if (!box.isRunning) {
    out(`no agent running on ${box.path}`)
    return
  }

  out(`taking down agent on ${box.path}`)
  await docker.down(opts)
  out('agent down')
}
