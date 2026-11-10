import {out} from '#runner/util/logger.js'
import {resolveBox} from '#runner/resolvers/box.js'

export async function status({path = '.'} = {}) {
  const box = await resolveBox({path})
  outBoxDetails(box)

  if (box.isRunning) {
    out(`Status  running${box.host ? ` — ${box.host}` : ''}`)
  } else {
    out('Status  stopped')
  }
}

function outBoxDetails(box) {
  out(`Box     ${box.path}`)
  out(`Mode    ${box.configExists ? box.mode : 'auto (detected on start)'}`)
  out(`Mount   ${box.configExists ? box.mount : '<resolved on start>'}`)
  out(`Config  ${box.configExists ? box.configPath : '(not written yet)'}`)
}
