/*
 * Assembles `box.host` — the actual machine: path-derived facts and the box's
 * on-disk identity. `host` is the namespace for machine/path facts per the path
 * ownership rule (docs/slo-18-box-refactor.md): every host-filesystem path lands
 * here, even the ones the agent/guard consume via mounts (`workdir_path`,
 * `state_path`, `config_path`, the compose files).
 *
 * This module is also the single source of truth for a box's on-disk layout: the
 * identity (`projectName`) and path builders below are exactly what `resolveHost`
 * assembles, and every consumer of a box path imports them from here.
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
import {createHash} from 'node:crypto'
import {homedir} from 'node:os'
import {basename, join} from 'node:path'
import {fileURLToPath} from 'node:url'

// Compose project name prefix (`slopbox list` matches on it — see boxes.js).
const PROJECT_PREFIX = 'slopbox_'

// One path → one project: derives from the box path, so same-named boxes stay distinct.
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

// The compose file for every box stack lives at <repo>/docker/compose.yaml.
export const COMPOSE_FILE = fileURLToPath(new URL('../../docker/compose.yaml', import.meta.url))

// The durable-state directory name, relative to the box path (the human-facing view).
export const CONFIG_DIR = '.slopbox'
// Config file name within the state dir (the `.yml` legacy fallback lives in lib/config.js).
export const CONFIG_FILE = 'config.yaml'
// Workdir directory name within the state dir (repo: git clone; dir: read-only synced copy).
export const WORKDIR_DIR = 'workdir'
// Extra-mounts dir name (only when mounts are declared; per-mount name = basename of agent path).
export const MOUNTS_DIR = 'mounts'
// Generated compose override carrying the agent's assembled volumes list (written once per up).
export const VOLUMES_FILE = 'compose.volumes.yaml'

// Host-level box-state root: `~/.slopbox` or SLOPBOX_STORE; evaluated lazily for tests.
export function storeRoot() {
  return process.env.SLOPBOX_STORE || join(homedir(), CONFIG_DIR)
}

// Box state dir name: projectName's `<slug>-<digest8>` minus the compose prefix.
export function stateDirName(box) {
  const root = typeof box === 'string' ? box : box.path
  return projectName(root).slice(PROJECT_PREFIX.length)
}

// ~/.slopbox/projects/<projectName> — the canonical directory for a box's bytes.
export function stateDir(box) {
  const root = typeof box === 'string' ? box : box.path
  return join(storeRoot(), 'projects', stateDirName(root))
}

// <box>/.slopbox/config.yaml — accepts a raw path string (the box root path).
export function configPath(box) {
  return join(stateDir(box), CONFIG_FILE)
}

// <box>/.slopbox/workdir — accepts a raw path string (the box root path).
export function workdirPath(box) {
  return join(stateDir(box), WORKDIR_DIR)
}

// <box>/.slopbox/compose.volumes.yaml — the generated override written by `up`.
export function volumesFile(box) {
  return join(stateDir(box), VOLUMES_FILE)
}

// Store path for an extra mount: mounts/<basename(agent)>/ under the state dir.
export function mountStorePath(box, agentTarget) {
  return join(stateDir(box), MOUNTS_DIR, basename(agentTarget))
}

export function resolveHost(base) {
  return Object.freeze({
    // Path-derived core (from box.js) plus the on-disk identity.
    path: base.path,
    name: base.name,
    project: base.project,
    // Every host-filesystem path lands here (path ownership rule).
    config_path: configPath(base.path),
    state_path: stateDir(base.path),
    // The host path bound at `agent.workdir` — always the materialized workdir.
    workdir_path: workdirPath(base.path),
    compose_file: COMPOSE_FILE,
    // Generated volumes override (see lib/compose.js); passed as a second `-f` to Compose.
    compose_volumes_file: volumesFile(base.path),
    // Store root: compose asserts every bind source stays beneath it (store-mediation invariant).
    store_root: storeRoot()
  })
}
