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
  out(`Mode    ${box.status.config_exists ? box.config.mode : 'auto (detected on start)'}`)
  out(`Workdir ${box.status.config_exists ? `${box.host.workdir_path} → ${box.agent.workdir}` : '<resolved on start>'}`)
  outMounts(box)
  out(`Config  ${box.status.config_exists ? box.host.config_path : '(not written yet)'}`)
}

// List declared extra mounts (agent → store, with read-onlyness); a scratch mount has no source.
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
