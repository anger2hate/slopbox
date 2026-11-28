import * as logger from '#runner/util/logger.js'

export function stoppingAgent(box) {
  logger.out(`stopping agent on ${box.host.path}`)
}

export function agentStopped() {
  logger.out('agent stopped')
}

export function noAgentRunning(box) {
  logger.out(`no agent running on ${box.host.path}`)
}

export function removingStore(box) {
  logger.out(`removing slopbox store at ${box.host.store_path}`)
}

export function removingWorkdir(box) {
  logger.out(`removing agent workdir at ${box.host.workdir_path}`)
}
