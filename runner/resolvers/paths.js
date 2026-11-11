import {join} from 'node:path'

import {CONFIG_DIR, CONFIG_FILE, CLONE_DIR} from '#runner/resolvers/box.js'

// Path builders for a box's on-disk layout. `box` here is the box's root path (a plain string), not the box-facts object.

export {CONFIG_DIR, CONFIG_FILE, CLONE_DIR}

export function configPath(box) {
  return join(box, CONFIG_DIR, CONFIG_FILE)
}

// The agent clone lives at <box>/.slopbox/agent-repo (repo mode only).
export function repoClonePath(box) {
  return join(box, CONFIG_DIR, CLONE_DIR)
}
