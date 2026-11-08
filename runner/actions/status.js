import {SERVICE, AGENT_PORT, UI_PUBLISH_SERVICE, COMPOSE_FILE} from '#runner/lib/box.js'
import {isRunning, hostPort} from '#runner/wrappers/docker.js'
import {out} from '#runner/util/logger.js'

// Bare domain action: render a materialized box's session state (running status, mode, mount, config). `view` carries the read-only facts the resolver gleaned; this file never touches the filesystem.
export async function status(view) {
  outBoxDetails(view)

  const opts = {file: COMPOSE_FILE, project: view.project}
  const running = await isRunning({...opts, service: SERVICE})
  if (running) {
    const host = await hostPort({...opts, service: UI_PUBLISH_SERVICE, port: AGENT_PORT})
    out(`Status  running${host ? ` — ${host}` : ''}`)
  } else {
    out('Status  stopped')
  }
}

// Print the static box details: path, mode, mount, and config file.
function outBoxDetails(view) {
  out(`Box     ${view.path}`)
  out(`Mode    ${view.mode ?? 'auto (detected on start)'}`)
  out(`Mount   ${view.mount ?? '<resolved on start>'}`)
  out(`Config  ${view.configExists ? view.configPath : '(not written yet)'}`)
}
