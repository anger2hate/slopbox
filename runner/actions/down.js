import * as docker from '#runner/wrappers/docker.js'
import * as report from '#runner/actions/reports/down.js'
import * as boxResolver from '#runner/resolvers/box.js'
import {SERVICE as GUARD_SERVICE} from '#runner/resolvers/guard.js'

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

  // Probe each piece so the report's confirmation reflects the stack's real post-down state.
  const agentGone = !(await docker.isRunning({...opts, service: box.agent.service}))
  report.agentRemoved(agentGone)
  const guardGone = !(await docker.isRunning({...opts, service: GUARD_SERVICE}))
  report.guardRemoved(guardGone)
  const sandboxGone = !(await docker.networkExists({name: `${box.host.project}_sandbox_net`}))
  report.sandboxNetworkRemoved(sandboxGone)
  const egressGone = !(await docker.networkExists({name: `${box.host.project}_egress_net`}))
  report.egressNetworkRemoved(egressGone)

  report.down(performance.now() - startedAt)
}
