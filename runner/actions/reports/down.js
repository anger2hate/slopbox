import * as renderer from '#runner/util/renderer.js'

export function notRunning(box) {
  renderer.log.info(`no agent running on ${renderer.style.path(box.host.path)}`)
}

export function takingDown(box, operation) {
  renderer.log.info(`taking down agent on ${renderer.style.path(box.host.path)}`)
  return renderer.withSpinner('taking down agent', operation, {tool: 'docker', fallback: false})
}

export function down(elapsedMs) {
  renderer.log.success(`agent down (${seconds(elapsedMs)})`)
}

// Hundredths-of-a-second precision ("3.23s").
function seconds(ms) {
  return `${(ms / 1000).toFixed(2)}s`
}
