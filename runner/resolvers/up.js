import {resolveBox} from '#runner/resolvers/resolve-box.js'
import {up as upAction} from '#runner/actions/up.js'

// Adapter for the `up` verb: resolve the box from CLI opts, then run the bare action.
export async function up({path = '.', logs = false} = {}) {
  const box = await resolveBox({path})
  return upAction(box, {logs})
}
