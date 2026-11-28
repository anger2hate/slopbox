import * as docker from '#runner/wrappers/docker.js'
import * as report from '#runner/actions/reports/down.js'
import {resolveBox} from '#runner/resolvers/box.js'

// Tear down a materialized box's agent stack; exits cleanly when nothing is running.
export async function down({path = '.'} = {}) {
  const box = await resolveBox({path})
  const opts = {files: [box.host.compose_path, box.host.compose_volumes_path], project: box.host.project}

  if (!box.runtime.running) {
    report.notRunning(box)
    return
  }

  report.takingDown(box)
  await docker.down(opts)
  report.down()
}
