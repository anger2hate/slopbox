import {homedir} from 'node:os'
import {join} from 'node:path'

import {projectName} from '#runner/resolvers/name.js'

/*
 * The single source of truth for a box's on-disk layout. Everything that needs to
 * know where a box's durable state lives — config, clone/mount, CA, dsh home, logs —
 * imports these constants and path builders from here.
 *
 * This is deliberately a *leaf* within `resolvers/`: it imports nothing from its
 * siblings except `name.js` (for the deterministic per-project directory identity),
 * and never from `box.js`. Ownership of the layout constants once lived in `box.js`
 * and was re-exported by `paths.js`, which produced a two-node import cycle
 * (`box.js` <-> `paths.js`); hoisting the layout into its own leaf breaks that cycle
 * and gives every consumer a single, acyclic dependency.
 *
 * ## Canonical store (~/.slopbox)
 *
 * All durable bytes live under a single host-level root — `~/.slopbox` — not inside
 * the box's own directory. This is what lets the colima/Docker-Desktop file-share be
 * shrunk to exactly `~/.slopbox` (see docs/colima.md): an escaped VM see only the
 * non-secret box state, never the rest of `$HOME` (notably `~/.ssh`, `~/.aws`, shell
 * history, and unrelated projects).
 *
 * Each box gets a deterministic subdirectory keyed by `projectName(box.path)` minus
 * its `slopbox_` prefix (see stateDirName below). A symlink at `<box>/.slopbox`
 * points at that directory so the files still appear "next to the project" exactly
 * where the README documents them — the bytes live under `~/.slopbox`, the view lives
 * under `<box>/.slopbox`. Direction is fixed: project -> store, NEVER store -> project.
 */

// The durable-state directory name, relative to the box path (the human-facing view).
export const CONFIG_DIR = '.slopbox'
// The box's config file name within the state dir.
export const CONFIG_FILE = 'config.yml'
// The agent clone/synced-input directory name within the state dir.
export const CLONE_DIR = 'clone'
// The writable workspace directory name within the state dir (mounted at /workspace; the dir-mode agent's output location, but always present as writable scratch).
export const WORKSPACE_DIR = 'workspace'
// The generated compose override that carries the agent's fully-assembled `volumes:` list (written once per `up`, so the checked-in compose.yml never splices mount specs across env vars).
export const VOLUMES_FILE = 'compose.volumes.yml'

// The single host-level root all box state nests under. Defaults to `~/.slopbox` (the directory the colima/Docker-Desktop file-share must be shrunk to); `SLOPBOX_STORE` overrides it for tests and for users who want the store elsewhere. Evaluated lazily so callers/tests can set the env var after import.
export function storeRoot() {
  return process.env.SLOPBOX_STORE || join(homedir(), CONFIG_DIR)
}

// The directory name for a box's state within storeRoot(). This is `projectName`'s stable `<slug>-<digest8>` identity with the `slopbox_` compose prefix stripped, so the on-disk name matches what README documents (`~/.slopbox/projects/<projectName>/`) while remaining deterministic and collision-resistant.
export function stateDirName(box) {
  const root = typeof box === 'string' ? box : box.path
  return projectName(root).slice('slopbox_'.length)
}

// ~/.slopbox/projects/<projectName> — the canonical directory for a box's bytes.
export function stateDir(box) {
  const root = typeof box === 'string' ? box : box.path
  return join(storeRoot(), 'projects', stateDirName(root))
}

// <box>/.slopbox — the symlink/dir view, rooted at the canonical state dir.
export function configDir(box) {
  return stateDir(box)
}

// <box>/.slopbox/config.yml — accepts a raw path string (the box root path).
export function configPath(box) {
  return join(stateDir(box), CONFIG_FILE)
}

// <box>/.slopbox/clone — accepts a raw path string (the box root path).
export function clonePath(box) {
  return join(stateDir(box), CLONE_DIR)
}

// <box>/.slopbox/workspace — accepts a raw path string (the box root path). Writable scratch / dir-mode output.
export function workspacePath(box) {
  return join(stateDir(box), WORKSPACE_DIR)
}

// <box>/.slopbox/compose.volumes.yml — the generated override carrying the agent's assembled volumes (written by `up`).
export function volumesFile(box) {
  return join(stateDir(box), VOLUMES_FILE)
}

// The host path mounted at the agent's workdir. Repo mode mounts the clone; dir mode mounts the synced (read-only) clone. This is the *only* place the mode→mount decision lives, so `box.host.mount` and the compose bind source can both derive from it without drifting.
export function mountPath(box, mode) {
  return clonePath(box)
}
