import {writeYaml} from '#runner/util/yaml.js'

/* Assembly of the box's Docker bind mounts.
 *
 * Compose's `${VAR}` interpolation is scalar-only — a single env var cannot expand into a
 * multi-entry `volumes:` sequence. So the runner, which already resolves every concrete
 * host path (state dir, mount/workdir) plus the mode→read-only decision, assembles the
 * agent's whole `volumes:` array here and renders it to a generated override file
 * (compose.volumes.yaml). The checked-in compose.yaml pulls that list in wholesale via a
 * second `-f` file, instead of splicing "${MOUNT}:${WORKDIR}${MOUNT_RO}" across three
 * env vars.
 *
 * Scope note: only the *agent* service's mounts live here (they are the box-local paths
 * that change per box). The guard's mounts reference guard-internal container constants and
 * stay in compose.yaml, keyed off SLOPBOX_STATE_DIR. */

// The agent's five bind mounts, as `src:target[:ro]` strings in compose short-syntax order. (The old `/workspace` scratch mount is gone — the workdir is the single mount until the extra-mount pipeline lands.)
export function agentVolumes(box) {
  const ro = box.config.mode === 'dir' ? ':ro' : ''
  return [
    `${box.host.state_dir}/.dsh:/root/.dsh`,
    `${box.host.state_dir}/ca/ca.crt:/slopbox-ca.crt:ro`,
    `${box.host.mount}:${box.agent.workdir}${ro}`,
    `${box.host.state_dir}/fakes:/slopbox-fakes:ro`,
    `${box.host.state_dir}/agent.config.yaml:/slopbox-agent-config.yaml:ro`
  ]
}

// The override document as a plain object (rendered by writeVolumesOverride).
export function volumesOverride(box) {
  return {services: {agent: {volumes: agentVolumes(box)}}}
}

/* Writes the generated override next to the box's other durable state (removed by `clear`).
 * `up` calls this after the state dir + workdir are provisioned, so every source
 * path exists and `box.host.compose_volumes_file`'s parent is present. */
export async function writeVolumesOverride(box) {
  await writeYaml(box.host.compose_volumes_file, volumesOverride(box))
}
