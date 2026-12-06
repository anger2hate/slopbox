import * as renderer from '#runner/util/renderer.js'

export function stoppingAgent(box) {
  renderer.log.info(`stopping agent on ${renderer.style.path(box.host.path)}`)
}

export function agentStopped() {
  renderer.log.success('agent stopped')
}

export function noAgentRunning(box) {
  renderer.log.info(`no agent running on ${renderer.style.path(box.host.path)}`)
}

export function removingStore(box) {
  renderer.log.info(`removing slopbox store at ${renderer.style.path(box.host.store_path)}`)
}

export function removingWorkdir(box) {
  renderer.log.info(`removing agent workdir at ${renderer.style.path(box.host.workdir_path)}`)
}
