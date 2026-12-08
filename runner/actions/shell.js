import {existsSync} from 'node:fs'
import {constants} from 'node:os'

import * as docker from '#runner/wrappers/docker.js'
import {resolveBox} from '#runner/resolvers/box.js'
import {SERVICE as AGENT_SERVICE} from '#runner/resolvers/agent.js'
import {SERVICE as GUARD_SERVICE} from '#runner/resolvers/guard.js'
import {UserError} from '#runner/util/user-error.js'
import {COMPOSE_PATH} from '#runner/resolvers/host.js'

/*
 * `slopbox shell [service]` — open an interactive shell in a running container (spec §1).
 * Resolve the box the way `status`/`up`/`git` do, map the positional to a compose service
 * (`agent` default, `guard`); reject anything else with the same "unknown" framing `clear`
 * uses. Gate on `box.runtime.running`, then delegate verbatim to `docker compose exec bash`,
 * inheriting stdio and exiting with docker's own status. The service's `.bashrc` renders the
 * `service@project cwd` prompt from `SLOPBOX_PROMPT_SERVICE`/`SLOPBOX_PROMPT_PROJECT`.
 */

const SERVICES = new Map([
  ['agent', AGENT_SERVICE],
  ['guard', GUARD_SERVICE]
])

// Map the positional to a compose service; `agent` is the default, anything else is a usage error.
function resolveService(positional) {
  if (positional === undefined) return AGENT_SERVICE
  if (SERVICES.has(positional)) return SERVICES.get(positional)
  throw new UserError(`unknown service "${positional}" (expected "agent" or "guard")`)
}

/* Resolve the box and enforce the running precondition: never fall through to a
   `docker compose exec` against a dead stack (spec §2). */
async function resolveRunningBox({path}) {
  const box = await resolveBox({path})
  if (!box.status.provisioned && !existsSync(box.host.store_path)) {
    throw new UserError('not a box here')
  }
  if (!box.runtime.running) {
    throw new UserError('the box isn\'t running — run `slopbox up`')
  }
  return box
}

// Preserve a signal-only child termination as the conventional 128 + signal exit status.
function delegatedExitStatus({code, signal}) {
  const status = signal ? 128 + constants.signals[signal] : (code ?? 1)
  return Number.isInteger(status) ? status : 1
}

export async function shell(service, {path = '.'} = {}) {
  const target = resolveService(service)
  const box = await resolveRunningBox({path})
  const {code, signal} = await docker.exec({
    files: [COMPOSE_PATH],
    project: box.host.project,
    service: target,
    // Prompt framing: `target` is the service, `host.name` the project basename.
    envPairs: [
      `SLOPBOX_PROMPT_SERVICE=${target}`,
      `SLOPBOX_PROMPT_PROJECT=${box.host.name}`
    ]
  })
  process.exitCode = delegatedExitStatus({code, signal})
}
