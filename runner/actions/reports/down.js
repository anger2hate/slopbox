import {log} from '#runner/util/renderer.js'

export function notRunning(box) {
  log.info(`no agent running on ${box.host.path}`)
}

export function takingDown(box) {
  log.info(`taking down agent on ${box.host.path}`)
}

export function down() {
  log.success('agent down')
}
