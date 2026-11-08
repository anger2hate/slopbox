import {resolveBoxes} from '#runner/resolvers/resolve-boxes.js'
import {list as listAction} from '#runner/actions/list.js'

// Adapter for the `list` verb: enumerate the boxes, then render them.
export async function list({all = false, quiet = false} = {}) {
  const boxes = await resolveBoxes({all})
  return listAction(boxes, {quiet})
}
