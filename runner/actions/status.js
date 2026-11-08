import {existsSync} from 'node:fs'

import {isRunning, hostPort, projectName} from '#runner/wrappers/docker.js'
import {configPath, readConfig, mountSource} from '#runner/lib/mode.js'
import {out} from '#runner/util/logger.js'
import {resolvePath, isDirectory} from '#runner/util/path.js'

// Show a box's session state: running status, mode, mount, and config.
export async function status({path = '.'} = {}) {
  const box = resolvePath(path)
  if (!isDirectory(box)) {
    throw new Error(`slopbox: no directory at ${box}`)
  }

  const project = projectName(box)
  const file = configPath(box)
  const config = existsSync(file) ? await readConfig(box) : null
  const mode = typeof config?.mode === 'string' ? config.mode : null

  outBoxDetails(box, mode, file)

  const running = await isRunning({project})
  if (running) {
    const host = await hostPort({project})
    out(`Status  running${host ? ` — ${host}` : ''}`)
  } else {
    out('Status  stopped')
  }
}

// Print the static box details: path, mode, mount, and config file.
function outBoxDetails(box, mode, file) {
  out(`Box     ${box}`)
  out(`Mode    ${mode ?? 'auto (detected on start)'}`)
  out(`Mount   ${mode ? mountSource(box, mode) : '<resolved on start>'}`)
  out(`Config  ${existsSync(file) ? file : '(not written yet)'}`)
}
