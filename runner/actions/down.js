import {SERVICE, COMPOSE_FILE, projectName} from '#runner/lib/box.js'
import {down as downStack, isRunning} from '#runner/wrappers/docker.js'
import {out} from '#runner/util/logger.js'
import {resolvePath, isDirectory} from '#runner/util/path.js'

// Tear down the agent for this box. Idempotent: reports and exits cleanly if nothing is running.
export async function down({path = '.'} = {}) {
  const box = resolvePath(path)
  if (!isDirectory(box)) {
    throw new Error(`slopbox: no directory at ${box}`)
  }

  const project = projectName(box)
  const opts = {file: COMPOSE_FILE, project}

  if (!(await isRunning({...opts, service: SERVICE}))) {
    out(`no agent running on ${box}`)
    return
  }

  out(`taking down agent on ${box}`)
  await downStack(opts)
  out('agent down')
}
