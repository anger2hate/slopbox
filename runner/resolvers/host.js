/*
 * Assembles `box.host` — the actual machine: path-derived facts and the box's
 * identity. `host` is the namespace for machine/path facts per the path ownership
 * rule (docs/slo-18-box-refactor.md): every host-filesystem path lands here, even
 * the ones the agent/guard consume via mounts (`clone_path`, `mount`,
 * `workspace_path`, `state_dir`, `config_path`, `config_dir`, the compose files).
 *
 * A pure leaf: aggregates the path-derived core from `base.js` plus the `layout.js`
 * path builders; imports nothing from `box.js`.
 */
import {configDir, clonePath, configPath, mountPath, workspacePath, stateDir, volumesFile} from '#runner/resolvers/layout.js'
import {COMPOSE_FILE} from '#runner/resolvers/topology.js'

export function resolveHost(base) {
  return Object.freeze({
    // Path-derived core (from resolveBase) plus the on-disk identity.
    path: base.path,
    name: base.name,
    project: base.project,
    // Every host-filesystem path lands here (path ownership rule).
    config_path: configPath(base.path),
    config_dir: configDir(base.path),
    state_dir: stateDir(base.path),
    clone_path: clonePath(base.path),
    // Host path mounted at `agent.workdir` (== `clone_path` in dir/repo mode).
    mount: mountPath(base.path),
    workspace_path: workspacePath(base.path),
    compose_file: COMPOSE_FILE,
    // Generated override carrying the assembled `volumes:` list (see lib/compose.js); passed as a second `-f` so Compose merges it into the base file.
    compose_volumes_file: volumesFile(base.path)
  })
}