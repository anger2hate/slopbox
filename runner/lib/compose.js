import {AGENT_CA_CERT, AGENT_CONFIG} from '#runner/util/agent-paths.js'
import {writeYaml} from '#runner/util/yaml.js'

/* Assembly of the box's Docker bind mounts.
 *
 * Compose's `${VAR}` interpolation is scalar-only — a single env var cannot expand into a
 * multi-entry `volumes:` sequence. So the runner, which already resolves every concrete
 * host path (store dir, mount/workdir, mounts) plus the mode→read-only decision, assembles
 * the agent's whole `volumes:` array here and renders it to a generated override file
 * (compose.volumes.yaml). The checked-in compose.yaml pulls that list in wholesale via a
 * second `-f` file, instead of splicing "${MOUNT}:${WORKDIR}${MOUNT_RO}" across three
 * env vars.
 *
 * Scope note: only the *agent* service's mounts live here (they are the box-local paths
 * that change per box). The guard's mounts reference guard-internal container constants and
 * stay in compose.yaml, keyed off SLOPBOX_STORE_DIR.
 */

// Build the agent's bind list; every source must sit under the store root (see assertStoreRoot).
export function agentVolumes(box) {
  const workdirRo = box.config.read_only ? ':ro' : ''
  const workdirBind = `${box.host.workdir_path}:${box.agent.workdir}${workdirRo}`

  const mountsBinds = (box.mounts ?? []).map((m) => {
    const ro = m.scratch ? '' : m.read_only ? ':ro' : ''
    return `${m.store_path}:${m.agent}${ro}`
  })

  const binds = [
    `${box.host.store_path}/.dsh:/root/.dsh`,
    `${box.host.store_path}/ca/ca.crt:${AGENT_CA_CERT}:ro`,
    workdirBind,
    `${box.host.store_path}/agent.config.yaml:${AGENT_CONFIG}:ro`,
    ...mountsBinds
  ]

  assertStoreRoot(binds, box.host.store_root_path)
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

/* Writes the generated override next to the box's other durable store bytes (removed by `clear`).
 * `up` calls this after the store dir + workdir + mounts are provisioned, so every source
 * path exists and `box.host.compose_volumes_path`'s parent is present. */
export async function writeVolumesOverride(box) {
  await writeYaml(box.host.compose_volumes_path, volumesOverride(box))
}
