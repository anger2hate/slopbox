import {createHash} from 'node:crypto'
import {basename} from 'node:path'

import {repoClonePath} from '#runner/resolvers/paths.js'

// Every box's compose project name starts with this prefix (see projectName).
const PROJECT_PREFIX = 'slopbox_'

// `slopbox list` matches this shape so it only reports box stacks, never unrelated projects.
export const PROJECT_NAME_PATTERN = /^slopbox_[a-z0-9_-]+-[0-9a-f]{8}$/

// True when `name` looks like one of our box project names.
export function isBoxProject(name) {
  return PROJECT_NAME_PATTERN.test(name)
}

// One path → one agent: the project derives from the normalized box path, so same-named boxes stay distinct.
export function projectName(box) {
  const slug = basename(box)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30)
    .replace(/-+$/g, '')
  const digest = createHash('sha256').update(box).digest('hex').slice(0, 8)
  return `${PROJECT_PREFIX}${slug || 'box'}-${digest}`
}

// The container WORKDIR: the box's directory name, rooted at /.
export function containerWorkdir(box) {
  return `/${basename(box) || 'slopbox'}`
}

// The host path mounted at containerWorkdir(box): the box in dir mode, the clone in repo mode.
export function mountSource(box, mode) {
  return mode === 'repo' ? repoClonePath(box) : box
}
