/*
 * Assembles `box.agent` — agent-container facts, including paths *inside the agent*
 * and the agent's identity. Per the path ownership rule, `workdir` is an
 * agent-container path (not a host path, even though it derives from the box
 * basename), so it lives here rather than under `box.host`.
 *
 * A pure leaf: imports name.js/topology.js; never imports `box.js`.
 */
import {containerWorkdir} from '#runner/resolvers/name.js'
import {SERVICE, AGENT_PORT} from '#runner/resolvers/topology.js'

export function resolveAgent(host) {
  return Object.freeze({
    service: SERVICE,
    port: AGENT_PORT,
    // Container workdir (a path *inside the agent*), derived from the box basename.
    workdir: containerWorkdir(host.path)
  })
}