import {out} from '#runner/util/logger.js'

// Bare domain action: render a resolved box's facts (running status, mode, mount, config). `box` carries the read-only facts the resolver gleaned — including `isRunning` and `host` — so this file never queries docker or the filesystem.
export async function status(box) {
  outBoxDetails(box)

  if (box.isRunning) {
    out(`Status  running${box.host ? ` — ${box.host}` : ''}`)
  } else {
    out('Status  stopped')
  }
}

// Print the static box details: path, mode, mount, and config file. Before the box is materialized (no config.yml yet) these read "auto"/"resolved", mirroring that `up` would detect + persist them.
function outBoxDetails(box) {
  out(`Box     ${box.path}`)
  out(`Mode    ${box.configExists ? box.mode : 'auto (detected on start)'}`)
  out(`Mount   ${box.configExists ? box.mount : '<resolved on start>'}`)
  out(`Config  ${box.configExists ? box.configPath : '(not written yet)'}`)
}
