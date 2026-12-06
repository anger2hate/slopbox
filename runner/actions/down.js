import * as docker from '#runner/wrappers/docker.js'
import * as report from '#runner/actions/reports/down.js'
import {resolveBox} from '#runner/resolvers/box.js'
import {withSpinner} from '#runner/util/renderer.js'

// Tear down a materialized box's agent stack; exits cleanly when nothing is running.
export async function down({path = '.'} = {}) {
  const startedAt = performance.now()
  const box = await resolveBox({path})
  const opts = {files: [box.host.compose_path, box.host.compose_volumes_path], project: box.host.project}

  if (!box.runtime.running) {
    report.notRunning(box)
    return
  }

  report.takingDown(box)
  await withSpinner('taking down agent', (onOutput) => docker.down({...opts, onOutput}), {
    tool: 'docker',
    fallback: false
  })
  report.down(performance.now() - startedAt)
}
