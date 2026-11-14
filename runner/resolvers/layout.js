import {join} from 'node:path'

/*
 * The single source of truth for a box's on-disk layout. Everything that needs to
 * know where a box's durable state lives — config, clone/mount, CA, dsh home, logs —
 * imports these constants and path builders from here.
 *
 * This is deliberately a *leaf* within `resolvers/`: it imports nothing from its
 * siblings (and never from `box.js`). Ownership of the layout constants once lived in
 * `box.js` and was re-exported by `paths.js`, which produced a two-node import cycle
 * (`box.js` <-> `paths.js`); hoisting the layout into its own leaf breaks that cycle and
 * gives every consumer a single, acyclic dependency.
 */

// The box's durable-state directory, relative to the box path.
export const CONFIG_DIR = '.slopbox'
// The box's config file name within CONFIG_DIR.
export const CONFIG_FILE = 'config.yml'
// The agent clone/synced-input directory name within CONFIG_DIR.
export const CLONE_DIR = 'agent-repo'

// <box>/.slopbox — accepts a raw path string or the box-facts object carrying `.path`.
export function configDir(box) {
  const root = typeof box === 'string' ? box : box.path
  return join(root, CONFIG_DIR)
}

// <box>/.slopbox/config.yml — accepts a raw path string (the box root path).
export function configPath(box) {
  return join(box, CONFIG_DIR, CONFIG_FILE)
}

// <box>/.slopbox/clone — accepts a raw path string (the box root path).
export function clonePath(box) {
  return join(box, CONFIG_DIR, CLONE_DIR)
}

// The host path mounted at the agent's workdir. Repo mode mounts the clone; dir mode mounts the box itself. This is the *only* place the mode→mount decision lives, so `box.mount` and the compose bind source can both derive from it without drifting.
export function mountPath(box, mode) {
  return mode === 'repo' ? clonePath(box) : box
}
