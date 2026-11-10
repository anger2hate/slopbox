import {wrap} from '#runner/resolvers/wrap.js'
import {resolveBox} from '#runner/resolvers/resolve-box.js'

// Functional wrapper for the `up` verb: resolve the full box facts, then run the injected bare action (which performs the clone + config write + stack start).
export const up = wrap(async (upAction, {path = '.', logs = false} = {}) =>
  upAction(await resolveBox({path}), {logs}))
