import {wrap} from '#runner/resolvers/wrap.js'
import {resolveBoxes} from '#runner/resolvers/resolve-boxes.js'

// Functional wrapper for the `list` verb: enumerate the boxes, then run the injected bare action.
export const list = wrap(async (listAction, {all = false, quiet = false} = {}) =>
  listAction(await resolveBoxes({all}), {quiet}))
