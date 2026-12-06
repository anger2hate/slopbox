import * as docker from '#runner/wrappers/docker.js'
import * as report from '#runner/actions/reports/down.js'
import * as boxResolver from '#runner/resolvers/box.js'

// Tear down a materialized box's agent stack; exits cleanly when nothing is running.
export async function down({path = '.'} = {}) {
  const startedAt = performance.now()
  const box = await boxResolver.resolveBox({path})
  const opts = {files: [box.host.compose_path, box.host.compose_volumes_path], project: box.host.project}

  if (!box.runtime.running) {
    report.notRunning(box)
    return
  }

  await report.takingDown(box, (onOutput) => docker.down({...opts, onOutput}))
  report.down(performance.now() - startedAt)
}
