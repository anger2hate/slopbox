/*
 * Assembles `box.host` — the actual machine: path-derived facts and the box's
 * on-disk identity. `host` is the namespace for machine/path facts per the path
 * ownership rule (docs/slo-18-box-refactor.md): every host-filesystem path lands
 * here, even the ones the agent/guard consume via mounts (`workdir_path`,
 * `store_path`, `config_path`, the compose paths).
 *
 * This module is also the single source of truth for a box's on-disk layout: the
 * identity (`projectName`) and path builders below are exactly what `resolveHost`
 * assembles, and every consumer of a box path imports them from here.
 *
 * ## Canonical store (~/.slopbox)
 *
 * All durable bytes live under a single host-level root — `~/.slopbox` — not inside
 * the box's own directory. This is what allows the colima/Docker-Desktop file-share be
 * shrunk to exactly `~/.slopbox`: an escaped VM sees only the
 * non-secret box store, never the rest of `$HOME` (notably `~/.ssh`, `~/.aws`, shell
 * history, and unrelated projects).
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
export const COMPOSE_PATH = fileURLToPath(new URL('../../docker/compose.yaml', import.meta.url))

// The durable store directory name, relative to the box path (the human-facing view).
export const CONFIG_DIR = '.slopbox'
/* Config subdir + file name within the store dir (the machine-local overlay); the `.yml`
   fallback lives in lib/config.js. */
export const LOCAL_CONFIG_DIR = 'config'
export const CONFIG_FILE = 'local.yaml'
// The canonical, committed config file at the box root (`.yml` fallback lives in lib/config.js).
export const ROOT_CONFIG_FILE = 'slopbox.yaml'
// Workdir directory name within the store dir (repo: git clone; dir: read-only synced copy).
export const WORKDIR_DIR = 'workdir'
// Extra-mounts dir name (only when mounts are declared; per-mount name = basename of agent path).
export const MOUNTS_DIR = 'mounts'
// Generated consumer-side subdirs within the store (see docs/store-artifact-layout.md).
export const DOCKER_DIR = 'docker'
export const DEBUG_DIR = 'debug'
// Generated compose override carrying the agent's assembled volumes list (written once per up).
export const VOLUMES_FILE = 'compose.volumes.yaml'
// Generated redacted diagnostic snapshot of the resolved box (written on up).
export const RESOLVED_BOX_FILE = 'resolved-box.json'

// Host-level store root: `~/.slopbox` or SLOPBOX_STORE; evaluated lazily for tests.
export function storeRoot() {
  return process.env.SLOPBOX_STORE || join(homedir(), CONFIG_DIR)
}

// Box store dir name: projectName's `<slug>-<digest8>` minus the compose prefix.
export function storeDirName(box) {
  const root = typeof box === 'string' ? box : box.path
  return projectName(root).slice(PROJECT_PREFIX.length)
}

// ~/.slopbox/projects/<projectName> — the canonical directory for a box's bytes.
export function storeDir(box) {
  const root = typeof box === 'string' ? box : box.path
  return join(storeRoot(), 'projects', storeDirName(root))
}

// <box>/.slopbox/config/local.yaml — accepts a raw path string (the box root path).
export function configPath(box) {
  return join(storeDir(box), LOCAL_CONFIG_DIR, CONFIG_FILE)
}

// <box>/slopbox.yaml — the canonical, committed root config; accepts a raw path string.
export function rootConfigPath(box) {
  return join(resolveBoxRoot(box), ROOT_CONFIG_FILE)
}

// The box root directory as a plain path string (already normalized when given a box object).
function resolveBoxRoot(box) {
  return typeof box === 'string' ? box : box.path
}

// <box>/.slopbox/workdir — accepts a raw path string (the box root path).
export function workdirPath(box) {
  return join(storeDir(box), WORKDIR_DIR)
}

// <box>/.slopbox/docker/compose.volumes.yaml — the generated override written by `up`.
export function volumesFile(box) {
  return join(storeDir(box), DOCKER_DIR, VOLUMES_FILE)
}

// <box>/.slopbox/debug/resolved-box.json — the generated redacted diagnostic snapshot.
export function resolvedBoxPath(box) {
  const store = typeof box === 'string' ? storeDir(box) : box.host.store_path
  return join(store, DEBUG_DIR, RESOLVED_BOX_FILE)
}

// Store path for an extra mount: mounts/<basename(agent)>/ under the store dir.
export function mountStorePath(box, agentTarget) {
  return join(storeDir(box), MOUNTS_DIR, basename(agentTarget))
}

export function resolveHost(base, {isRepo}) {
  return Object.freeze({
    // Path-derived core (from box.js) plus the on-disk identity and physical repo fact.
    path: base.path,
    name: base.name,
    project: base.project,
    is_repo: isRepo,
    // Every host-filesystem path lands here (path ownership rule).
    config_path: configPath(base.path),
    root_config_path: rootConfigPath(base.path),
    store_path: storeDir(base.path),
    // The host path bound at `agent.workdir` — always the materialized workdir.
    workdir_path: workdirPath(base.path),
    compose_path: COMPOSE_PATH,
    // Generated volumes override (see lib/compose.js); passed as a second `-f` to Compose.
    compose_volumes_path: volumesFile(base.path),
    // Redacted diagnostic snapshot (written by lib/diagnostics.js).
    resolved_box_path: resolvedBoxPath(base.path),
    // Store root: compose asserts every bind source stays beneath it (store-mediation invariant).
    store_root_path: storeRoot()
  })
}
