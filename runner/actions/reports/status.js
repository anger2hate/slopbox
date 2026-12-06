import * as renderer from '#runner/util/renderer.js'
import {ROOT_CONFIG_FILE, CONFIG_DIR, LOCAL_CONFIG_DIR, CONFIG_FILE} from '#runner/resolvers/host.js'

export function status(box) {
  outBoxDetails(box)

  if (box.runtime.running) {
    renderer.output.line(`Status  ${renderer.styleOut.running('running')}${box.runtime.address ? ` — ${renderer.styleOut.path(box.runtime.address)}` : ''}`)
  } else {
    renderer.output.line(`Status  ${renderer.styleOut.stopped('stopped')}`)
  }
}

// Human-facing label for where the effective mode was resolved from (principle 5).
function originLabel(origin) {
  switch (origin) {
    case '--mode': return '--mode flag'
    case ROOT_CONFIG_FILE: return ROOT_CONFIG_FILE
    case CONFIG_FILE: return `${CONFIG_DIR}/${LOCAL_CONFIG_DIR}/${CONFIG_FILE}`
    default: return 'auto-detected'
  }
}

function outBoxDetails(box) {
  renderer.output.line(`${renderer.styleOut.key('Box')}     ${renderer.styleOut.path(box.host.path)}`)
  renderer.output.line(`${renderer.styleOut.key('Mode')}    ${renderer.styleOut.mode(box.config.mode)}  (${renderer.styleOut.dim(originLabel(box.status.mode_origin))})`)
  renderer.output.line(`${renderer.styleOut.key('Workdir')} ${box.status.config_exists ? `${renderer.styleOut.path(box.host.workdir_path)} → ${renderer.styleOut.path(box.agent.workdir)}` : '<resolved on start>'}`)
  outMounts(box)
  renderer.output.line(`${renderer.styleOut.key('Config')}  ${renderer.styleOut.path(configPaths(box))}`)
}

// Only name files that exist: either layer may be the sole source, or both may coexist.
function configPaths(box) {
  const paths = []
  if (box.status.config_layers.root) paths.push(box.host.root_config_path)
  if (box.status.config_layers.store) paths.push(box.host.config_path)
  return paths.length > 0 ? paths.join(' + ') : '(not written yet)'
}

// List declared extra mounts (agent → store, with read-onlyness); a scratch mount has no source.
function outMounts(box) {
  if (box.mounts.length === 0) return
  for (const mount of box.mounts) {
    if (mount.scratch) {
      renderer.output.line(`${renderer.styleOut.key('Mount')}   ${renderer.styleOut.path(mount.agent)}  (scratch → ${renderer.styleOut.path(mount.store_path)})`)
    } else {
      const ro = mount.read_only ? 'read-only' : 'writable'
      renderer.output.line(`${renderer.styleOut.key('Mount')}   ${renderer.styleOut.path(mount.agent)}  (${ro} ${mount.mode} → ${renderer.styleOut.path(mount.store_path)})`)
    }
  }
}
