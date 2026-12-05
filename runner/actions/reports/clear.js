import {log, style} from '#runner/util/renderer.js'

export function stoppingAgent(box) {
  log.info(`stopping agent on ${style.path(box.host.path)}`)
}

export function agentStopped() {
  log.success('agent stopped')
}

export function noAgentRunning(box) {
  log.info(`no agent running on ${style.path(box.host.path)}`)
}

export function removingStore(box) {
  log.info(`removing slopbox store at ${style.path(box.host.store_path)}`)
}

export function removingWorkdir(box) {
  log.info(`removing agent workdir at ${style.path(box.host.workdir_path)}`)
}
