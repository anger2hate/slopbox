import {readFileSync} from 'node:fs'

import {AGENT_CA_CERT, AGENT_MANIFEST, AGENT_MANIFEST_REL} from '#runner/util/agent-paths.js'
import {writeYaml} from '#runner/util/yaml.js'

/* Assembly of the box's Docker bind mounts.
 *
 * Compose's `${VAR}` interpolation is scalar-only — a single env var cannot expand into a
 * multi-entry `volumes:` sequence. So the runner, which already resolves every concrete
 * host path (store dir, mount/workdir, mounts) plus the mode→read-only decision, assembles
 * the agent's whole `volumes:` array here and renders it to a generated override file
 * (docker/compose.volumes.yaml). The checked-in compose.yaml pulls that list in wholesale via a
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
    `${box.host.store_path}/.dsh:/root/.slopbox/dsh/default`,
    `${box.host.store_path}/ca/ca.crt:${AGENT_CA_CERT}:ro`,
    workdirBind,
    `${box.host.store_path}/${AGENT_MANIFEST_REL}:${AGENT_MANIFEST}:ro`,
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
      `compose bind source "${source}" is outside the store root "${storeRoot}" — store-mediation invariant violated`
    )
  }
}

// The override document as a plain object (rendered by writeVolumesOverride).
export function volumesOverride(box) {
  return {services: {agent: {volumes: agentVolumes(box)}}}
}

// Build the complete Docker Compose invocation options for one up, including runtime secrets.
export function upOptions(box, {secretsBlob, secretsKey}) {
  return {
    files: [box.host.compose_path, box.host.compose_volumes_path],
    env: {
      ...process.env,
      SLOPBOX_PATH: box.host.path,
      SLOPBOX_STORE_DIR: box.host.store_path,
      SLOPBOX_MODE: box.config.mode,
      SLOPBOX_WORKDIR: box.agent.workdir,
      SLOPBOX_SUBNET: box.network.subnet,
      SLOPBOX_GUARD_IP: box.network.guard_ip,
      SLOPBOX_AGENT_IP: box.network.agent_ip,
      SLOPBOX_UI_PORT: String(box.ui_relay.host_port),
      SLOPBOX_EGRESS: box.network.egress,
      SLOPBOX_ALLOWLIST: JSON.stringify(box.network.allowlist ?? []),
      // agent.dind feeds compose's boolean `privileged` and the Dockerfile dockerd gate.
      SLOPBOX_AGENT_DIND: box.agent.dind ? 'true' : 'false',
      SLOPBOX_SECRETS_KEY: secretsKey,
      SLOPBOX_SECRETS_ENCRYPTED: secretsBlob,
      // Ambient intercepting CA (the box slopbox runs inside); builds trust re-signed HTTPS when nested.
      SLOPBOX_BUILD_CA: ambientBuildCa()
    },
    project: box.host.project
  }
}

/* Reads the ambient TLS-intercepting CA PEM from SLOPBOX_CA_CERT (set by the outer agent into
   its own environment, pointing at its guard CA). When slopbox is nested — the runner is itself
   inside a slopbox agent — image builds on this host are MITM'd by that CA, and the base images
   lack its trust, so `apt-get update` fails. We hand the PEM through to `docker compose build`
   as a build arg; empty when not nested (plain builds work with the distro trust store). */
function ambientBuildCa() {
  const path = process.env.SLOPBOX_CA_CERT
  if (!path) return ''
  try {
    return readFileSync(path, 'utf8').trim()
  } catch {
    return ''
  }
}

/* Writes the generated override below the store's docker/ dir (removed by `reset`).
 * `up` calls this after the store dir + workdir + mounts are provisioned, so every source
 * path exists; `box.host.compose_volumes_path`'s parent is created here so the nested write
 * never depends on an incidental earlier mkdir (store-artifact-layout §cutover 1). */
export async function writeVolumesOverride(box) {
  await writeYaml(box.host.compose_volumes_path, volumesOverride(box))
}
