import {existsSync} from 'node:fs'

import {isRunning as composeIsRunning, hostPort as composeHostPort, projectName} from '#runner/lib/compose.js'
import {configPath, readConfig, mountSource} from '#runner/lib/mode.js'
import {resolvePath, isDirectory} from '#runner/util/path.js'
import {stringify} from 'yaml'

// `slopbox status [--path <path>]` — show a box's session state: whether the
// agent is running (and where), the resolved mode, what gets mounted, and the
// contents of <box>/.slopbox/config.yml.
//
// The box defaults to the current directory; `--path` overrides it. `status`
// is read-only: it never creates config.yml or starts the stack, so it stays
// truthful even for a box that has never been started.
export async function status({path = '.', isRunning = composeIsRunning, hostPort = composeHostPort, log = console.log} = {}) {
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

  if (config !== null) {
    const yaml = stringify(config).trimEnd()
    if (yaml) log(yaml)
  }
}
