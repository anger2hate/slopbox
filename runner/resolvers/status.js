import {wrap} from '#runner/resolvers/wrap.js'
import {resolveBox} from '#runner/resolvers/resolve-box.js'

// Functional wrapper for the `status` verb: resolve the full read-only box facts, then run the injected bare action. Like every resolver, this only reads — it never auto-writes config or clones.
export const status = wrap(async (statusAction, {path = '.'} = {}) =>
  statusAction(await resolveBox({path})))
