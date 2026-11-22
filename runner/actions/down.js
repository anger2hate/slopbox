import * as docker from '#runner/wrappers/docker.js'
import {out} from '#runner/util/logger.js'
import {resolveBox} from '#runner/resolvers/box.js'

// Tear down a materialized box's agent stack; exits cleanly when nothing is running.
export async function down({path = '.'} = {}) {
  const box = await resolveBox({path})
  const opts = {files: [box.host.compose_path, box.host.compose_volumes_path], project: box.host.project}

  if (!box.runtime.running) {
    out(`no agent running on ${box.host.path}`)
    return
  }

  out(`taking down agent on ${box.host.path}`)
  await docker.down(opts)
  out('agent down')
}
