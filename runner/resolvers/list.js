import {resolveBoxes} from '#runner/resolvers/resolve-boxes.js'

// Functional wrapper for the `list` verb: enumerate the boxes, then run the injected bare action.
export function list(listAction) {
  return async function run({all = false, quiet = false} = {}) {
    const boxes = await resolveBoxes({all})
    return listAction(boxes, {quiet})
  }
}
