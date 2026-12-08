import * as renderer from '#runner/util/renderer.js'

export function notRunning(box) {
  renderer.log.info(`no agent running on ${renderer.style.path(box.host.path)}`)
}

export function takingDown(box, operation) {
  renderer.log.info(`taking down agent on ${renderer.style.path(box.host.path)}`)
  return renderer.withSpinner('taking down agent', operation, {tool: 'docker', fallback: false})
}

// One teardown confirmation per stack piece; `gone` is the action's verified post-`down` state.
export function agentStopped(gone) {
  resourceStopped('agent container', gone)
}

export function guardStopped(gone) {
  resourceStopped('guard container', gone)
}

export function sandboxNetworkStopped(gone) {
  resourceStopped('sandbox network', gone)
}

export function egressNetworkStopped(gone) {
  resourceStopped('egress network', gone)
}

function resourceStopped(label, gone) {
  if (gone) renderer.log.success(`${label} stopped`)
  else renderer.log.warn(`${label} still present after down`)
}

export function down(elapsedMs) {
  renderer.log.success(`slopbox instance down (${seconds(elapsedMs)})`)
}

// Hundredths-of-a-second precision ("3.23s").
function seconds(ms) {
  return `${(ms / 1000).toFixed(2)}s`
}
