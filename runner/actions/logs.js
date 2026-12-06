import * as docker from '#runner/wrappers/docker.js'
import {resolveBox} from '#runner/resolvers/box.js'
import {SERVICE as AGENT_SERVICE} from '#runner/resolvers/agent.js'
import {SERVICE as GUARD_SERVICE} from '#runner/resolvers/guard.js'
import {UserError} from '#runner/util/user-error.js'
import {COMPOSE_PATH} from '#runner/resolvers/host.js'

/*
 * `slopbox logs [service] [-f]` — capture or follow a running container's logs (spec §1).
 * Resolve the box, map the positional to a compose service (`agent` default, `guard`),
 * gate on `box.runtime.running`, then delegate verbatim to `docker compose logs [--follow]`,
 * inheriting stdio and exiting with docker's own status. One-shot by default (safe in
 * scripts); `-f`/`--follow` streams.
 */

const SERVICES = {
  agent: AGENT_SERVICE,
  guard: GUARD_SERVICE
}

// Map the positional to a compose service; `agent` is the default, anything else is a usage error.
function resolveService(positional) {
  if (positional === undefined) return AGENT_SERVICE
  if (positional in SERVICES) return SERVICES[positional]
  throw new UserError(`unknown service "${positional}" (expected "agent" or "guard")`)
}

/* Resolve the box and enforce the running precondition: never fall through to a
   `docker compose logs` against a dead stack (spec §2). */
async function resolveRunningBox({path}) {
  const box = await resolveBox({path})
  if (!box.runtime.running) {
    throw new UserError('the box isn\'t running — run `slopbox up`')
  }
  return box
}

export async function logs(service, {path = '.', follow = false} = {}) {
  const target = resolveService(service)
  const box = await resolveRunningBox({path})
  const {code, signal} = await docker.logsPassthrough({
    files: [COMPOSE_PATH],
    project: box.host.project,
    service: target,
    follow
  })
  process.exitCode = signal ? 1 : (code ?? 1)
}
