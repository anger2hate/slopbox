import {wrap} from '#runner/resolvers/wrap.js'
import {resolveBox} from '#runner/resolvers/resolve-box.js'

// Valid `clear` scopes. A bare `clear` tears down Docker AND deletes .slopbox.
const SCOPES = ['docker', 'agent-repo']

// Functional wrapper for the `clear` verb: validate `scope`, resolve the full box facts, then run the injected bare action.
export const clear = wrap(async (clearAction, scope, {path = '.'} = {}) => {
  if (scope !== undefined && !SCOPES.includes(scope)) {
    throw new Error(`slopbox: unknown clear scope "${scope}" (expected "docker", "agent-repo", or nothing)`)
  }

  return clearAction(await resolveBox({path}), {scope})
})
