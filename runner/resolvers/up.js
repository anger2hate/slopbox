import {resolveBox} from '#runner/resolvers/resolve-box.js'

// Functional wrapper for the `up` verb: resolve the box from CLI opts, then run the injected bare action.
export function up(upAction) {
  return async function run({path = '.', logs = false} = {}) {
    const box = await resolveBox({path})
    return upAction(box, {logs})
  }
}
