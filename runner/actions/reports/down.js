import * as logger from '#runner/util/logger.js'

export function notRunning(box) {
  logger.out(`no agent running on ${box.host.path}`)
}

export function takingDown(box) {
  logger.out(`taking down agent on ${box.host.path}`)
}

export function down() {
  logger.out('agent down')
}
