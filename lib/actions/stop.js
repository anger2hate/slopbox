import {down, isRunning} from '#lib/compose.js'
import {resolvePath, isDirectory} from '#lib/util/path.js'

// `slopbox stop [path]` — stop the agent. Idempotent: if nothing is
// running, it says so and exits cleanly.
export async function stop(path) {
  const box = resolvePath(path)
  if (!isDirectory(box)) {
    throw new Error(`slopbox: no directory at ${box}`)
  }

  const env = {...process.env, SLOPBOX_PATH: box}

  if (!(await isRunning(env))) {
    console.log(`no agent running on ${box}`)
    return
  }

  console.log(`stopping agent on ${box}`)
  await down(env)
  console.log('agent stopped')
}
