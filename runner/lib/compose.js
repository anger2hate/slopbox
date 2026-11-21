import {writeYaml} from '#runner/util/yaml.js'

/* Assembly of the box's Docker bind mounts.
 *
 * Compose's `${VAR}` interpolation is scalar-only — a single env var cannot expand into a
 * multi-entry `volumes:` sequence. So the runner, which already resolves every concrete
 * host path (state dir, mount/workdir, mounts) plus the mode→read-only decision, assembles
 * the agent's whole `volumes:` array here and renders it to a generated override file
 * (compose.volumes.yaml). The checked-in compose.yaml pulls that list in wholesale via a
 * second `-f` file, instead of splicing "${MOUNT}:${WORKDIR}${MOUNT_RO}" across three
 * env vars.
 *
 * Scope note: only the *agent* service's mounts live here (they are the box-local paths
 * that change per box). The guard's mounts reference guard-internal container constants and
 * stay in compose.yaml, keyed off SLOPBOX_STATE_DIR.
 */

// The primary workdir bind, followed by one bind per declared extra mount. The workdir bind
// mounts box.host.mount (== workdir_path) at box.agent.workdir with workdir read-onlyness; each
// extra mount binds its store dir (`mounts/<basename(agent)>/`) at its `agent` target with its
// own resolved read-only flag. Every source lands under the canonical store root — asserted in
// assertStoreRoot.
export function agentVolumes(box) {
  const workdirRo = box.config.read_only ? ':ro' : ''
  const workdirBind = `${box.host.mount}:${box.agent.workdir}${workdirRo}`

  const mountsBinds = (box.mounts ?? []).map((m) => {
    const ro = m.scratch ? '' : m.read_only ? ':ro' : ''
    return `${m.store_path}:${m.agent}${ro}`
  })

  const binds = [
    `${box.host.state_dir}/.dsh:/root/.dsh`,
    `${box.host.state_dir}/ca/ca.crt:/slopbox-ca.crt:ro`,
    workdirBind,
    `${box.host.state_dir}/fakes:/slopbox-fakes:ro`,
    `${box.host.state_dir}/agent.config.yaml:/slopbox-agent-config.yaml:ro`,
    ...mountsBinds
  ]

  assertStoreRoot(binds, box.host.store_root)
  return binds
}

/* Design invariant (docs/workdir-mounts.md §store-mediation): every volume `source` a bind
   references must start with the canonical store root (the `~/.slopbox` file-share the colima /
   Docker-Desktop file-share is shrunk to). This keeps the file-share shrinkable regardless of
   how many mounts exist. Each bind string is `<source>:<target>[:ro]`; any bind whose source
   the code routed outside the store is a bug — fail hard, not silently. */
export function assertStoreRoot(binds, storeRoot) {
  for (const bind of binds) {
    const source = bind.split(':')[0]
    if (source === storeRoot || source.startsWith(storeRoot + '/')) continue
    throw new Error(
      `slopbox: compose bind source "${source}" is outside the store root "${storeRoot}" — store-mediation invariant violated`
    )
  }
}

// The override document as a plain object (rendered by writeVolumesOverride).
export function volumesOverride(box) {
  return {services: {agent: {volumes: agentVolumes(box)}}}
}

/* Writes the generated override next to the box's other durable state (removed by `clear`).
 * `up` calls this after the state dir + workdir + mounts are provisioned, so every source
 * path exists and `box.host.compose_volumes_file`'s parent is present. */
export async function writeVolumesOverride(box) {
  await writeYaml(box.host.compose_volumes_file, volumesOverride(box))
}
