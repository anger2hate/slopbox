import * as renderer from '#runner/util/renderer.js'

export function notRunning(box) {
  renderer.log.info(`no agent running on ${renderer.style.path(box.host.path)}`)
}

export function takingDown(box, operation) {
  renderer.log.info(`taking down slopbox on ${renderer.style.path(box.host.path)}`)
  return renderer.withSpinner('taking down agent', operation, {tool: 'docker', fallback: false})
}

// Neutral detail lines (a dim glyph), not success frames — only the final line is green.
export function agentRemoved(gone) {
  resourceRemoved('agent', 'container', gone)
}

export function guardRemoved(gone) {
  resourceRemoved('guard', 'container', gone)
}

export function sandboxNetworkRemoved(gone) {
  resourceRemoved('sandbox', 'network', gone)
}

export function egressNetworkRemoved(gone) {
  resourceRemoved('egress', 'network', gone)
}

function resourceRemoved(component, type, gone) {
  if (gone) renderer.log.info(`  ${renderer.style.dim('✓')} ${renderer.style.dim(component)} ${type} removed`)
  else renderer.log.warn(`${renderer.style.dim(component)} ${type} still present after down`)
}

export function down(elapsedMs) {
  renderer.log.success(`slopbox instance down (${seconds(elapsedMs)})`)
}

// Hundredths-of-a-second precision ("3.23s").
function seconds(ms) {
  return `${(ms / 1000).toFixed(2)}s`
}
