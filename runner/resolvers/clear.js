import {resolveBase} from '#runner/resolvers/resolve-base.js'

// Valid `clear` scopes. A bare `clear` tears down Docker AND deletes .slopbox.
const SCOPES = ['docker', 'agent-repo']

// Functional wrapper for the `clear` verb: validate `scope`, resolve the box, then run the injected bare action. The action arrives in the signature (never imported) so this file stays a pure resolver with no dependency on the action/agent layers.
export function clear(clearAction) {
  return async function run(scope, {path = '.'} = {}) {
    if (scope !== undefined && !SCOPES.includes(scope)) {
      throw new Error(`slopbox: unknown clear scope "${scope}" (expected "docker", "agent-repo", or nothing)`)
    }

    const box = resolveBase({path})
    return clearAction(box, {scope})
  }
}
