import {resolveBase} from '#runner/resolvers/resolve-base.js'
import {resolveMode} from '#runner/lib/mode.js'
import {ensureRepoClone} from '#runner/lib/clone.js'
import {mountSource} from '#runner/lib/box.js'
import {resolveServices} from '#runner/lib/services.js'
import {readValidatedConfig} from '#runner/lib/config-schema.js'

// Resolve `path` into a materialized box. Facts (mode + validated config + services) are read first, with `persist` gating whether mode resolution may write a missing config.yml; the repo clone is the one materialize side effect and only runs when persisting (up). Read-only callers (persist:false) get mode/mount/config/services without any write or clone.
export async function resolveBox({path = '.', persist = true} = {}) {
  const base = resolveBase({path})

  const mode = await resolveMode(base.path, persist)
  const mount = mode === 'repo'
    ? (persist ? await ensureRepoClone(base.path) : mountSource(base.path, mode))
    : mountSource(base.path, mode)

  return Object.freeze({
    ...base,
    mode,
    mount,
    config: await readValidatedConfig(base.path),
    services: await resolveServices(base.path)
  })
}
