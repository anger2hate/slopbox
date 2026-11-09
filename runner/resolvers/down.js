import {resolveBase} from '#runner/resolvers/resolve-base.js'

// Functional wrapper for the `down` verb: resolve the box, then run the injected bare action.
export function down(downAction) {
  return async function run({path = '.'} = {}) {
    const box = resolveBase({path})
    return downAction(box)
  }
}
