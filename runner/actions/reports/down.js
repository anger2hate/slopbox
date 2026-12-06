import {log, style} from '#runner/util/renderer.js'

export function notRunning(box) {
  log.info(`no agent running on ${style.path(box.host.path)}`)
}

export function takingDown(box) {
  log.info(`taking down agent on ${style.path(box.host.path)}`)
}

export function down(elapsedMs) {
  log.success(`agent down (${seconds(elapsedMs)})`)
}

// Hundredths-of-a-second precision ("3.23s").
function seconds(ms) {
  return `${(ms / 1000).toFixed(2)}s`
}
