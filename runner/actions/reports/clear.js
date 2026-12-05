import {log} from '#runner/util/renderer.js'

export function stoppingAgent(box) {
  log.info(`stopping agent on ${box.host.path}`)
}

export function agentStopped() {
  log.success('agent stopped')
}

export function noAgentRunning(box) {
  log.info(`no agent running on ${box.host.path}`)
}

export function removingStore(box) {
  log.info(`removing slopbox store at ${box.host.store_path}`)
}

export function removingWorkdir(box) {
  log.info(`removing agent workdir at ${box.host.workdir_path}`)
}
