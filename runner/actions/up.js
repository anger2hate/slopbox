import * as fs from 'node:fs'

import * as workdir from '#runner/lib/workdir.js'
import * as config from '#runner/lib/config.js'
import * as dsh from '#runner/agent/dsh.js'
import * as credentials from '#runner/agent/credentials.js'
import * as docker from '#runner/wrappers/docker.js'
import {sealBoxSecrets, reapSecretsKey} from '#runner/lib/secrets.js'
import * as ca from '#runner/lib/ca.js'
import * as state from '#runner/lib/state.js'
import {writeVolumesOverride} from '#runner/lib/compose.js'
import {gateWorkdir, gateMount} from '#runner/lib/gate.js'
import {detectMode, resolveDeclared} from '#runner/resolvers/mode.js'
import {isMode, writeFlagMode} from '#runner/util/mode.js'
import {out, err} from '#runner/util/logger.js'
import {resolveBox} from '#runner/resolvers/box.js'

export async function up({path = '.', mode, logs = false} = {}) {
  // Validate the flag up front; an unknown mode is a usage error, not a silent fall-through.
  if (mode !== undefined && !isMode(mode)) {
    throw new Error(`slopbox: unknown mode "${mode}" (expected "dir" or "repo")`)
  }

  const box = await resolveBox({path, mode})

  // The dir-mode declaration gate: an undeclared non-repo path errors before anything exists.
  const isRepo = detectMode(box.host.path) === 'repo'
  const declared = await resolveDeclared(box.host.path, {flag: mode})
  const gateMessage = await gateWorkdir({
    path: box.host.path,
    workdir: box.host.workdir_path,
    isRepo,
    declared
  })
  if (gateMessage !== null) {
    err(gateMessage)
    process.exitCode = 1
    return
  }

  // The same gate per declared extra mount: an undeclared dir-mode mount host errors before
  // anything is created (design: auto-detection only yields `repo`; dir must be declared).
  for (const mount of box.mounts) {
    const mountGate = await gateMount(mount)
    if (mountGate !== null) {
      err(mountGate)
      process.exitCode = 1
      return
    }
  }

  // Host setup.
  await state.ensureSymlink(box)

  // Remember a flag-declared mode so repeat ups are flag-free (config.yaml is the durable path).
  if (mode !== undefined) {
    await writeFlagMode(box.host.state_path, mode)
  }

  // Debugging — write the resolved box with credential material redacted.
  fs.writeFileSync('./.slopbox/box.json', JSON.stringify(redactBoxForDump(box), null, 2))

  // Runner configuration.
  await config.ensureConfig(box.host.config_path, {workdir: {mode: box.config.mode}})

  // Provision the agent workdir (repo: clone; dir: one-way synced copy).
  await workdir.ensureWorkdir(box)

  // Provision every declared extra mount under mounts/<basename(agent)>/ (clone/copy/scratch
  // per each mount's mode + read_only).
  await workdir.ensureMounts(box)

  // Setup guard certificate authority.
  await ca.ensureBoxCa(box)

  // Get agent config for automatic inference setup.
  const seeded = await credentials.seedAgentConfig(box)

  // Get envrionment secrets blob and secret key for guard.
  const {secretsBlob, secretsKey} = await sealBoxSecrets(box, seeded)

  // Seed agents dsh home from host's dsh home.
  await dsh.seedDshHome(box)

  // Render the agents volumes overrides compose file.
  await writeVolumesOverride(box)

  // Log pre build info.
  outPreBuildInfo(box)

  // Env for the docker compose up call.
  const env = {
    ...process.env,
    SLOPBOX_PATH: box.host.path,
    SLOPBOX_STATE_DIR: box.host.state_path,
    SLOPBOX_MODE: box.config.mode,
    SLOPBOX_WORKDIR: box.agent.workdir,
    SLOPBOX_SUBNET: box.network.subnet,
    SLOPBOX_GUARD_IP: box.network.guard_ip,
    SLOPBOX_AGENT_IP: box.network.agent_ip,
    SLOPBOX_UI_PORT: String(box.ui_relay.host_port),
    SLOPBOX_EGRESS: box.network.egress,
    SLOPBOX_SECRETS_KEY: secretsKey,
    SLOPBOX_SECRETS_ENCRYPTED: secretsBlob
  }

  // Docker options
  const opts = {
    files: [box.host.compose_file, box.host.compose_volumes_file],
    env,
    project: box.host.project
  }

  // Docker compose up sets up the entire stack.
  await docker.up(opts)

  // The UI port is published on loopback at the deterministic project-hash port (compose.yaml's `127.0.0.1:${SLOPBOX_UI_PORT}` + resolvers/network.js).
  const host = `127.0.0.1:${box.ui_relay.host_port}`

  // DSH prints its URL line some time after boot — up to 90s on a cold start.
  out('waiting for dsh to print its URL (up to 90s on a cold boot) ...')
  const token = await dsh.waitForToken(box, {env})

  // The URL is the deliverable — print it last, then optionally tail logs.
  out()
  outUrlSection(host, token, box)
  out()

  // Runner-side backstop to the guard's delete-on-use: by the time dsh boots (or the 90s wait lapses) the guard has long run decryptSecrets (module load, before any listener binds), so its key is already deleted and this just harvests the empty secrets/ dir — a key STILL on disk was never consumed, so delete it and warn loudly, because the guard is running without credentials.
  if (await reapSecretsKey(box)) {
    err('  ! the guard never consumed its secrets key — leftover key deleted, but this')
    err('  !   box is running WITHOUT credentials. Check the guard logs:')
    err(`  !   ${composePrefix(box)} logs guard`)
    out()
  }

  if (!logs) return

  const {code, signal} = await docker.followLogs({...opts, service: box.agent.service})
  if (signal) return // interrupted (Ctrl-C); leave the exit code as-is
  process.exitCode = code ?? 1
}

/* Returns a deep copy of `box` safe to serialize for the debug dump: the resolved api_proxy
   `key`/`proxySecret` values (real/fake credentials) are replaced with a marker so the dump
   never writes secret material to disk. Everything else is preserved verbatim. `box` is plain
   JSON-shaped data (it is written with JSON.stringify), so a JSON round-trip is a safe clone. */
function redactBoxForDump(box) {
  const copy = JSON.parse(JSON.stringify(box))
  for (const entry of copy.config?.api_proxy ?? []) {
    if (typeof entry.key === 'string') entry.key = '<REDACTED>'
    if (typeof entry.proxySecret === 'string') entry.proxySecret = '<REDACTED>'
  }
  return copy
}

function outPreBuildInfo(box) {
  const underProxy = box.config.api_proxy ?? []
  if (underProxy.length === 0) {
    out('  ! no `guard.api_proxy:` found in .slopbox/config.yaml — the transparent interceptor')
    out('  ! will pipe all traffic raw (no credential swap). Declare each LLM service')
    out('  ! under `guard.api_proxy:` (endpoint + credentials + proxy_secret) to re-enable proxying.')
  } else if (underProxy.some((s) => !s.key)) {
    out('  ! some api_proxy entries resolve no real key (credentials.path/name unreadable); those')
    out('  ! hosts will not get a proxy_secret swap.')
    for (const s of underProxy) {
      if (s.key) continue
      const hostPath = s.host?.path
      const hostName = s.host?.name
      out(`  !   - ${s.name}: key not resolved (host.path=${JSON.stringify(hostPath)}, host.name=${JSON.stringify(hostName)})`)
    }
    out('  !   Check the secrets:<name>.host.path is absolute, or relative to the box root (a leading ./ is fine),')
    out('  !   and that the name slots into the credential file. A relative path no longer resolves against $HOME.')
  }

  out(`starting agent on ${box.host.path}`)
  out(`  → state at ${box.host.state_path}`)
  if (box.config.mode === 'repo') {
    const readonly = box.config.read_only ? 'read-only clone' : 'writable clone'
    out(`  → repo mode — ${readonly} at ${box.host.workdir_path} (mounted at ${box.agent.workdir})`)
  } else {
    const copy = box.config.read_only ? 'read-only synced copy' : 'writable synced copy'
    out(`  → dir mode — ${copy} at ${box.host.workdir_path} (mounted at ${box.agent.workdir})`)
  }
  for (const mount of box.mounts) {
    outMountInfo(mount)
  }
}

// Reports one extra mount. Scratch mounts have a store-backed empty dir; others summarize their mode + read-only oneness.
function outMountInfo(mount) {
  if (mount.scratch) {
    out(`  → scratch  — empty store dir at ${mount.store_path} (mounted at ${mount.agent}, writable, persists)`)
    return
  }
  const mode = mount.mode === 'repo' ? 'clone' : 'synced copy'
  const ro = mount.read_only ? 'read-only' : 'writable'
  out(`  → mount    — ${ro} ${mode} at ${mount.store_path} (mounted at ${mount.agent})`)
}

// Full compose `-f base -f override -p <project>` prefix, so hints work when pasted from any directory.
function composePrefix(box) {
  return `docker compose -f ${box.host.compose_file} -f ${box.host.compose_volumes_file} -p ${box.host.project}`
}

// Print the agent UI URL and hints for tailing/stopping the stack.
function outUrlSection(host, token, box) {
  const compose = composePrefix(box)
  if (token) {
    out(`  agent UI : http://${host}/?token=${token}`)
  } else {
    out(`  agent UI : http://${host}/?token=<not printed yet>`)
    out('              no dsh web: line found — dsh may still be booting.')
    out(`              check: ${compose} logs ${box.agent.service}`)
    out('              or simply re-run this command once it\'s up (it\'s quick).')
  }
  out()
  out(`  logs     : ${compose} logs -f ${box.agent.service}   (Ctrl-C keeps it running)`)
  out(`  down     : ${compose} down`)
}
