import {log, style} from '#runner/util/renderer.js'

export function notRunning(box) {
  log.info(`no agent running on ${style.path(box.host.path)}`)
}

export function takingDown(box) {
  log.info(`taking down agent on ${style.path(box.host.path)}`)
}

export function down() {
  log.success('agent down')
}
