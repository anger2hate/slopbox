
import {out} from '#runner/util/logger.js'

export async function status(box) {
  out(`Box     ${box.path}`)
  out(`Mode    ${box.mode ?? 'auto (detected on start)'}`)
  out(`Mount   ${box.mount ?? '<resolved on start>'}`)
  out(`Config  ${box.configExists ? box.configPath : '(not written yet)'}`)

  if (box.isRunning) {
    out(`Status  running${box.host ? ` — ${box.host}` : ''}`)
  } else {
    out('Status  stopped')
  }
}
