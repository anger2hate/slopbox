import {out} from '#runner/util/logger.js'

export function stoppingAgent(box) {
  out(`stopping agent on ${box.host.path}`)
}

export function agentStopped() {
  out('agent stopped')
}

export function noAgentRunning(box) {
  out(`no agent running on ${box.host.path}`)
}

export function removingStore(box) {
  out(`removing slopbox store at ${box.host.store_path}`)
}

export function removingWorkdir(box) {
  out(`removing agent workdir at ${box.host.workdir_path}`)
}
