/*
 * The dotted-path write companion to the runner's util/credentials.js `getPath`: sets the leaf
 * named by a dotted `name` (e.g. refs.DEEPINFRA_API_KEY), creating intermediate objects as
 * needed. Always overwrites the slot with `value`.
 *
 * Backed by `dot-prop` (setProperty) so its traversal semantics are shared with the runner's
 * `getPath` and cannot drift. The credential store is fail-loud on bad input, so we reject the
 * two ways a fake could be silently dropped:
 *   - `obj` must be a plain object (setProperty no-ops on primitives, which would hide a bad
 *     store); we throw a TypeError instead.
 *   - numeric path segments (e.g. `refs.0.x`) make `dot-prop` materialize an array, which
 *     YAML stringifies as a list and drops the key — out of contract for this config store, so
 *     we throw rather than write a key that would vanish on the round-trip.
 * `dot-prop` itself rejects `__proto__`/`constructor` pollution (silently), which we want.
 */

import {setProperty} from 'dot-prop'

export function setPath(obj, name, value) {
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) {
    throw new TypeError('setPath: target must be a plain object')
  }
  if (typeof name !== 'string' || name === '' || /(^|\.)\d+(\.|$)/.test(name)) {
    throw new TypeError(`setPath: invalid dotted name ${JSON.stringify(name)}`)
  }
  return setProperty(obj, name, value)
}
