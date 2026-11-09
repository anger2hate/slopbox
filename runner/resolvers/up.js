import {wrap} from '#runner/resolvers/wrap.js'
import {resolveBox} from '#runner/resolvers/resolve-box.js'

// Functional wrapper for the `up` verb: resolve the box from CLI opts, then run the injected bare action.
export const up = wrap(async (upAction, {path = '.', logs = false} = {}) =>
  upAction(await resolveBox({path}), {logs}))
