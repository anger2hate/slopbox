import {down, isRunning, projectName} from '#runner/lib/compose.js'
import {out} from '#runner/util/logger.js'
import {resolvePath, isDirectory} from '#runner/util/path.js'

// Stop the agent for this box. Idempotent: reports and exits cleanly if nothing is running.
export async function stop({path = '.'} = {}) {
  const box = resolvePath(path)
  if (!isDirectory(box)) {
    throw new Error(`slopbox: no directory at ${box}`)
  }

  const project = projectName(box)
  const opts = {project}

  if (!(await isRunning(opts))) {
    out(`no agent running on ${box}`)
    return
  }

  out(`stopping agent on ${box}`)
  await down(opts)
  out('agent stopped')
}
