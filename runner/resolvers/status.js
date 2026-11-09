import {wrap} from '#runner/resolvers/wrap.js'
import {resolveView} from '#runner/resolvers/resolve-view.js'

// Functional wrapper for the `status` verb: resolve a read-only view of the box, then run the injected bare action. Unlike `up`, this never auto-detects mode or writes state — it only reports what is.
export const status = wrap(async (statusAction, {path = '.'} = {}) =>
  statusAction(await resolveView({path})))
