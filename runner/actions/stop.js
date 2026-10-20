import {down, isRunning, projectName} from '#runner/lib/compose.js'
import {resolvePath, isDirectory} from '#runner/util/path.js'

// `slopbox stop [--path <path>]` — stop the agent for this box. Idempotent:
// if nothing is running, it says so and exits cleanly.
export async function stop({path = '.'} = {}) {
  const box = resolvePath(path)
  if (!isDirectory(box)) {
    throw new Error(`slopbox: no directory at ${box}`)
  }

  const project = projectName(box)
  const opts = {project}

  if (!(await isRunning(opts))) {
    console.log(`no agent running on ${box}`)
    return
  }

  console.log(`stopping agent on ${box}`)
  await down(opts)
  console.log('agent stopped')
}
