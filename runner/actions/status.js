import {existsSync} from 'node:fs'

import {SERVICE, AGENT_PORT, UI_PUBLISH_SERVICE, COMPOSE_FILE, projectName, mountSource} from '#runner/lib/box.js'
import {isRunning, hostPort} from '#runner/wrappers/docker.js'
import {configPath, readConfig} from '#runner/lib/config.js'
import {out} from '#runner/util/logger.js'
import {resolvePath, isDirectory} from '#runner/util/path.js'

// Show a box's session state: running status, mode, mount, and config.
export async function status({path = '.'} = {}) {
  const box = resolvePath(path)
  if (!isDirectory(box)) {
    throw new Error(`slopbox: no directory at ${box}`)
  }

  const project = projectName(box)
  const configFile = configPath(box)
  const config = existsSync(configFile) ? await readConfig(box) : null
  const mode = typeof config?.mode === 'string' ? config.mode : null

  outBoxDetails(box, mode, configFile)

  const opts = {file: COMPOSE_FILE, project}
  const running = await isRunning({...opts, service: SERVICE})
  if (running) {
    const host = await hostPort({...opts, service: UI_PUBLISH_SERVICE, port: AGENT_PORT})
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
