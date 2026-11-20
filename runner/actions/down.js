import * as docker from '#runner/wrappers/docker.js'
import {out} from '#runner/util/logger.js'
import {resolveBox} from '#runner/resolvers/box.js'

// Tear down a materialized box's agent stack. Idempotent: reports and exits cleanly if nothing is running.
export async function down({path = '.'} = {}) {
  const box = await resolveBox({path})
  const opts = {files: [box.host.compose_file, box.host.compose_volumes_file], project: box.host.project}

  if (!box.runtime.running) {
    out(`no agent running on ${box.host.path}`)
    return
  }

  out(`taking down agent on ${box.host.path}`)
  await docker.down(opts)
  out('agent down')
}
