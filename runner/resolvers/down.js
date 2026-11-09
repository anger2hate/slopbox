import {wrap} from '#runner/resolvers/wrap.js'
import {resolveBase} from '#runner/resolvers/resolve-base.js'

// Functional wrapper for the `down` verb: resolve the box, then run the injected bare action.
export const down = wrap((downAction, {path = '.'} = {}) => downAction(resolveBase({path})))
