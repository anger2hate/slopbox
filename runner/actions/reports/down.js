import {out} from '#runner/util/logger.js'

export function notRunning(box) {
  out(`no agent running on ${box.host.path}`)
}

export function takingDown(box) {
  out(`taking down agent on ${box.host.path}`)
}

export function down() {
  out('agent down')
}
