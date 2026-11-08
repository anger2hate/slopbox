import {resolveBase} from '#runner/resolvers/resolve-base.js'
import {down as downAction} from '#runner/actions/down.js'

// Adapter for the `down` verb: resolve the box, then run the bare action.
export async function down({path = '.'} = {}) {
  const box = resolveBase({path})
  return downAction(box)
}
