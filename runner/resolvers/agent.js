import {basename} from 'node:path'

// The agent service in docker/compose.yaml, and the agent port it serves.
export const SERVICE = 'agent'
export const AGENT_PORT = 3080

// The container WORKDIR: the box's directory name, rooted at /.
export function containerWorkdir(box) {
  return `/${basename(box) || 'slopbox'}`
}

export function resolveAgent(host) {
  return Object.freeze({
    service: SERVICE,
    port: AGENT_PORT,
    // Container workdir (a path *inside the agent*), derived from the box basename.
    workdir: containerWorkdir(host.path)
  })
}
