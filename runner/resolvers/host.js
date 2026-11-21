/*
 * Assembles `box.host` — the actual machine: path-derived facts and the box's
 * on-disk identity. `host` is the namespace for machine/path facts per the path
 * ownership rule (docs/slo-18-box-refactor.md): every host-filesystem path lands
 * here, even the ones the agent/guard consume via mounts (`workdir_path`, `mount`,
 * `state_dir`, `config_path`, `config_dir`, the compose files).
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

// Every box's compose project name starts with this prefix (`slopbox list` matches on it — see boxes.js).
const PROJECT_PREFIX = 'slopbox_'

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

// The compose file for every box stack lives at <repo>/docker/compose.yaml.
export const COMPOSE_FILE = fileURLToPath(new URL('../../docker/compose.yaml', import.meta.url))

// The durable-state directory name, relative to the box path (the human-facing view).
export const CONFIG_DIR = '.slopbox'
// The box's config file name within the state dir (the `.yml` legacy fallback lives in lib/config.js, not here).
export const CONFIG_FILE = 'config.yaml'
// The primary workdir directory name within the state dir (repo mode: git clone; dir mode: read-only one-way synced copy).
export const WORKDIR_DIR = 'workdir'
// The extra-mounts directory name within the state dir (created only when mounts are declared; per-mount <name> = basename(agent path)).
export const MOUNTS_DIR = 'mounts'
// The generated compose override that carries the agent's fully-assembled `volumes:` list (written once per `up`, so the checked-in compose.yaml never splices mount specs across env vars).
export const VOLUMES_FILE = 'compose.volumes.yaml'

// The single host-level root all box state nests under. Defaults to `~/.slopbox` (the directory the colima/Docker-Desktop file-share must be shrunk to); `SLOPBOX_STORE` overrides it for tests and for users who want the store elsewhere. Evaluated lazily so callers/tests can set the env var after import.
export function storeRoot() {
  return process.env.SLOPBOX_STORE || join(homedir(), CONFIG_DIR)
}

// The directory name for a box's state within storeRoot(). This is `projectName`'s stable `<slug>-<digest8>` identity with the compose prefix stripped, so the on-disk name matches what README documents (`~/.slopbox/projects/<projectName>/`) while remaining deterministic and collision-resistant.
export function stateDirName(box) {
  const root = typeof box === 'string' ? box : box.path
  return projectName(root).slice(PROJECT_PREFIX.length)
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

// <box>/.slopbox/config.yaml — accepts a raw path string (the box root path).
export function configPath(box) {
  return join(stateDir(box), CONFIG_FILE)
}

// <box>/.slopbox/workdir — accepts a raw path string (the box root path).
export function workdirPath(box) {
  return join(stateDir(box), WORKDIR_DIR)
}

// <box>/.slopbox/compose.volumes.yaml — the generated override carrying the agent's assembled volumes (written by `up`).
export function volumesFile(box) {
  return join(stateDir(box), VOLUMES_FILE)
}

// The store path for an extra mount, keyed by its agent target: mounts/<basename(agent)>/ under the state dir. The `agent` value is the mount's name — unique targets give unique, human-meaningful store paths.
export function mountStorePath(box, agentTarget) {
  return join(stateDir(box), MOUNTS_DIR, basename(agentTarget))
}

// The host path mounted at the agent's workdir. Repo mode mounts the workdir clone; dir mode mounts the synced (read-only) workdir. This is the *only* place the mode→mount decision lives, so `box.host.mount` and the compose bind source can both derive from it without drifting.
export function mountPath(box, mode) {
  return workdirPath(box)
}

export function resolveHost(base) {
  return Object.freeze({
    // Path-derived core (from box.js) plus the on-disk identity.
    path: base.path,
    name: base.name,
    project: base.project,
    // Every host-filesystem path lands here (path ownership rule).
    config_path: configPath(base.path),
    config_dir: configDir(base.path),
    state_dir: stateDir(base.path),
    workdir_path: workdirPath(base.path),
    // Host path mounted at `agent.workdir` (== `workdir_path` in dir/repo mode).
    mount: mountPath(base.path),
    compose_file: COMPOSE_FILE,
    // Generated override carrying the assembled `volumes:` list (see lib/compose.js); passed as a second `-f` so Compose merges it into the base file.
    compose_volumes_file: volumesFile(base.path),
    // The canonical store root (~/.slopbox, or SLOPBOX_STORE). Every box's state nests under
    // it; compose asserts each bind source stays beneath it (store-mediation invariant). A host
    // path fact, so lib/compose.js reads it off `box` rather than importing a resolver.
    store_root: storeRoot()
  })
}
