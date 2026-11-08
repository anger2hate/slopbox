import {resolveBase} from '#runner/resolvers/resolve-base.js'
import {clear as clearAction} from '#runner/actions/clear.js'

// Valid `clear` scopes. A bare `clear` tears down Docker AND deletes .slopbox.
const SCOPES = ['docker', 'agent-repo']

// Adapter for the `clear` verb: validate `scope`, resolve the box, then run the bare action.
export async function clear(scope, {path = '.'} = {}) {
  if (scope !== undefined && !SCOPES.includes(scope)) {
    throw new Error(`slopbox: unknown clear scope "${scope}" (expected "docker", "agent-repo", or nothing)`)
  }

  const box = resolveBase({path})
  return clearAction(box, {scope})
}
