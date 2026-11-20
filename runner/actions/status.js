import {out} from '#runner/util/logger.js'
import {resolveBox} from '#runner/resolvers/box.js'

export async function status({path = '.'} = {}) {
  const box = await resolveBox({path})
  outBoxDetails(box)

  if (box.runtime.running) {
    out(`Status  running${box.runtime.host ? ` — ${box.runtime.host}` : ''}`)
  } else {
    out('Status  stopped')
  }
}

function outBoxDetails(box) {
  out(`Box     ${box.host.path}`)
  out(`Mode    ${box.state.config_exists ? box.config.mode : 'auto (detected on start)'}`)
  out(`Mount   ${box.state.config_exists ? box.host.mount : '<resolved on start>'}`)
  out(`Config  ${box.state.config_exists ? box.host.config_path : '(not written yet)'}`)
}
