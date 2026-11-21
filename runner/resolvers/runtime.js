/*
 * Assembles `box.runtime` — runtime facts queried from docker (not derived from path
 * or config): whether the stack is up, and the published UI address when running.
 * This forked out of the old flat `isRunning`/`host` facts (docs/slo-18-box-refactor.md); the
 * address field was later renamed `runtime.host` → `runtime.address`.
 */
import {hostPort, isRunning} from '#runner/wrappers/docker.js'
import {COMPOSE_FILE} from '#runner/resolvers/host.js'

export async function resolveRuntime(host, uiRelay, agent) {
  const opts = {
    files: [COMPOSE_FILE],
    project: host.project,
    env: {...process.env, SLOPBOX_UI_PORT: String(uiRelay.host_port)}
  }
  const running = await isRunning({...opts, service: agent.service})
  // The published `127.0.0.1:port` address while running, else null.
  const published = running
    ? await hostPort({...opts, service: uiRelay.publish_service, port: agent.port})
    : null

  return Object.freeze({
    running,
    address: published
  })
}