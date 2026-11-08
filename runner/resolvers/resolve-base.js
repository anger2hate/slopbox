import {basename} from 'node:path'

import {resolvePath, isDirectory} from '#runner/util/path.js'
import {containerWorkdir, projectName} from '#runner/lib/box.js'

// The path-derived core every verb needs: an absolute, directory-guarded box path plus its compose project name, container workdir, and basename. Mode/clone/config/services are added by the verb-specific resolvers (resolve-box.js for up, lighter inline reads for the rest).
export function resolveBase({path = '.'} = {}) {
  const absolute = resolvePath(path)
  if (!isDirectory(absolute)) {
    throw new Error(`slopbox: no directory at ${absolute}`)
  }

  return Object.freeze({
    path: absolute,
    name: basename(absolute) || 'slopbox',
    workdir: containerWorkdir(absolute),
    project: projectName(absolute)
  })
}
