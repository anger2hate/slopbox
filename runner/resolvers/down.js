import {wrap} from '#runner/resolvers/wrap.js'
import {resolveBox} from '#runner/resolvers/resolve-box.js'

// Functional wrapper for the `down` verb: resolve the full box facts, then run the injected bare action.
export const down = wrap(async (downAction, {path = '.'} = {}) =>
  downAction(await resolveBox({path})))
