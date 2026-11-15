import {writeYaml} from '#runner/util/yaml.js'

/* Assembly of the box's Docker bind mounts.
 *
 * Compose's `${VAR}` interpolation is scalar-only — a single env var cannot expand into a
 * multi-entry `volumes:` sequence. So the runner, which already resolves every concrete
 * host path (state dir, mount/clone, workdir, workspace) plus the mode→read-only decision,
 * assembles the agent's whole `volumes:` array here and renders it to a generated override
 * file (compose.volumes.yml). The checked-in compose.yml pulls that list in wholesale via
 * a second `-f` file, instead of splicing "${MOUNT}:${WORKDIR}${MOUNT_RO}" across three
 * env vars.
 *
 * Scope note: only the *agent* service's mounts live here (they are the box-local paths
 * that change per box). The guard's mounts reference guard-internal container constants and
 * stay in compose.yml, keyed off SLOPBOX_STATE_DIR. */

// The agent's six bind mounts, as `src:target[:ro]` strings in compose short-syntax order.
export function agentVolumes(box) {
  const ro = box.mode === 'dir' ? ':ro' : ''
  return [
    `${box.stateDir}/.dsh:/root/.dsh`,
    `${box.stateDir}/ca/ca.crt:/slopbox-ca.crt:ro`,
    `${box.mount}:${box.workdir}${ro}`,
    `${box.workspacePath}:/workspace`,
    `${box.stateDir}/fakes:/slopbox-fakes:ro`,
    `${box.stateDir}/agent.config.yml:/slopbox-agent-config.yml:ro`
  ]
}

// The override document as a plain object (rendered by writeVolumesOverride).
export function volumesOverride(box) {
  return {services: {agent: {volumes: agentVolumes(box)}}}
}

/* Writes the generated override next to the box's other durable state (removed by `clear`).
 * `up` calls this after the state dir + clone/workspace are provisioned, so every source
 * path exists and `box.composeVolumesFile`'s parent is present. */
export async function writeVolumesOverride(box) {
  await writeYaml(box.composeVolumesFile, volumesOverride(box))
}
