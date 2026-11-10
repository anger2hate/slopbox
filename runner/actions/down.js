import {COMPOSE_FILE} from '#runner/lib/box.js'
import {down as downStack} from '#runner/wrappers/docker.js'
import {out} from '#runner/util/logger.js'

// Bare domain action: tear down a materialized box's agent stack. Idempotent: reports and exits cleanly if nothing is running (`box.isRunning` was resolved read-only by the resolver).
export async function down(box) {
  const opts = {file: COMPOSE_FILE, project: box.project}

  if (!box.isRunning) {
    out(`no agent running on ${box.path}`)
    return
  }

  out(`taking down agent on ${box.path}`)
  await downStack(opts)
  out('agent down')
}
