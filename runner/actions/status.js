import {out} from '#runner/util/logger.js'
import {resolveBox} from '#runner/resolvers/box.js'

export async function status({path = '.'} = {}) {
  const box = await resolveBox({path})
  outBoxDetails(box)

  if (box.runtime.running) {
    out(`Status  running${box.runtime.address ? ` — ${box.runtime.address}` : ''}`)
  } else {
    out('Status  stopped')
  }
}

function outBoxDetails(box) {
  out(`Box     ${box.host.path}`)
  out(`Mode    ${box.state.config_exists ? box.config.mode : 'auto (detected on start)'}`)
  out(`Workdir ${box.state.config_exists ? `${box.host.workdir_path} → ${box.agent.workdir}` : '<resolved on start>'}`)
  outMounts(box)
  out(`Config  ${box.state.config_exists ? box.host.config_path : '(not written yet)'}`)
}

// Lists every declared extra mount (agent → store path, with its resolved read-onlyness). A
// scratch mount has no source dir, only a store path.
function outMounts(box) {
  if (box.mounts.length === 0) return
  for (const mount of box.mounts) {
    if (mount.scratch) {
      out(`Mount   ${mount.agent}  (scratch → ${mount.store_path})`)
    } else {
      const ro = mount.read_only ? 'read-only' : 'writable'
      out(`Mount   ${mount.agent}  (${ro} ${mount.mode} → ${mount.store_path})`)
    }
  }
}
