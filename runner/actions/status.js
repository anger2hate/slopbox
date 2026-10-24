import {existsSync} from 'node:fs'

import {isRunning as composeIsRunning, hostPort as composeHostPort, projectName} from '#runner/lib/compose.js'
import {configPath, readConfig, mountSource} from '#runner/lib/mode.js'
import {out} from '#runner/util/logger.js'
import {resolvePath, isDirectory} from '#runner/util/path.js'

// Show a box's session state: running status, mode, mount, and config.
export async function status({path = '.', isRunning = composeIsRunning, hostPort = composeHostPort, log = out} = {}) {
  const box = resolvePath(path)
  if (!isDirectory(box)) {
    throw new Error(`slopbox: no directory at ${box}`)
  }

  const project = projectName(box)
  const file = configPath(box)
  const config = existsSync(file) ? await readConfig(box) : null
  const mode = typeof config?.mode === 'string' ? config.mode : null

  log(`Box     ${box}`)
  log(`Mode    ${mode ?? 'auto (detected on start)'}`)
  log(`Mount   ${mode ? mountSource(box, mode) : '<resolved on start>'}`)
  log(`Config  ${existsSync(file) ? file : '(not written yet)'}`)

  const running = await isRunning({project})
  if (running) {
    const host = await hostPort({project})
    log(`Status  running${host ? ` — ${host}` : ''}`)
  } else {
    log('Status  stopped')
  }
}
