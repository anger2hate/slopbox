import {basename} from 'node:path'

// The agent service in docker/compose.yaml, and the agent port it serves.
export const SERVICE = 'agent'
export const AGENT_PORT = 3080

// Re-export the container-side mount targets (single source: runner/util/agent-paths.js).
export {AGENT_CA_CERT, AGENT_MANIFEST, AGENT_DIR} from '#runner/util/agent-paths.js'

// The container WORKDIR: the box's directory name, rooted at /.
export function containerWorkdir(box) {
  return `/${basename(box) || 'slopbox'}`
}

export function resolveAgent(host, config) {
  return Object.freeze({
    service: SERVICE,
    port: AGENT_PORT,
    // Container workdir (a path *inside the agent*), derived from the box basename.
    workdir: containerWorkdir(host.path),
    // Docker-in-Docker opt-in (agent.dind): installs dockserd, boots it, and marks the
    // container privileged. Default off; only reflected into compose/image when true.
    dind: config?.agent?.dind === true
  })
}
