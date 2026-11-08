import {createHash} from 'node:crypto'
import {basename} from 'node:path'
import {fileURLToPath} from 'node:url'

import {repoClonePath} from '#runner/lib/config.js'

// The agent service in docker/compose.yml, and the agent port it serves.
export const SERVICE = 'agent'
export const AGENT_PORT = 3080

// The service that publishes the agent UI port to the host: the guard (the agent sits on the internal proxy-net, where Docker won't publish ports; the guard relays to it).
export const UI_PUBLISH_SERVICE = 'guard'

// Every box's compose project name starts with this prefix (see projectName).
const PROJECT_PREFIX = 'slopbox_'

// `slopbox list` matches this shape so it only reports box stacks, never unrelated projects.
export const PROJECT_NAME_PATTERN = /^slopbox_[a-z0-9_-]+-[0-9a-f]{8}$/

// True when `name` looks like one of our box project names.
export function isBoxProject(name) {
  return PROJECT_NAME_PATTERN.test(name)
}

// The compose file for every box stack lives at <repo>/docker/compose.yml.
export const COMPOSE_FILE = fileURLToPath(new URL('../../docker/compose.yml', import.meta.url))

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
