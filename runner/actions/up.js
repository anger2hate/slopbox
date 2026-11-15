import {homedir} from 'node:os'
import {join} from 'node:path'

import * as clone from '#runner/lib/clone.js'
import * as config from '#runner/lib/config.js'
import * as dsh from '#runner/agent/dsh.js'
import * as credentials from '#runner/agent/credentials.js'
import * as docker from '#runner/wrappers/docker.js'
import {readMasterCredentials, sealSecrets, writeSecretsKey} from '#runner/lib/secrets.js'
import * as ca from '#runner/lib/ca.js'
import * as state from '#runner/lib/state.js'
import {writeVolumesOverride} from '#runner/lib/compose.js'
import {err, out} from '#runner/util/logger.js'
import {resolveBox} from '#runner/resolvers/box.js'

export async function up({path = '.', logs = false} = {}) {
  const box = await resolveBox({path})

  // 1. Provision the canonical state dir + the <box>/.slopbox symlink view.
  await state.ensureSymlink(box)

  // 2. Provision the box's durable runtime state (write config, clone repo).
  await config.ensureConfig(box.configPath, {mode: box.mode})

  // 3. Ensure the agent clone exists for both modes (repo: git clone; dir: one-way synced copy).
  await clone.ensureClone(box)

  // 4. Ensure the box-local CA (so the guard's plaintext read-only mount has key+cert). The CA is not secret.
  await ca.ensureBoxCa(box)

  // 5. Seed the agent-side fake credentials (the generated `.credentials.yaml` the copied profile's `apiKeyEnv` slots resolve against) and emit agent.config.yml. Produces the fakes the guard must swap to, so it runs before sealing.
  const seeded = await seedAgentCredentials(box)

  // 6. Seal slopbox's secrets (credentials + reconciled api_proxy table, with each host's proxy_secret bound to its generated fake) — the runtime's secret-touching step.
  const {secretsBlob, secretsKey} = await sealBoxSecrets(box, seeded)

  // 7. Seed the agent's durable home (profiles + first-run workspace.json) — agent-only.
  await dsh.seedDshHome(box)

  // 8. Ensure the writable workspace (always present; the dir-mode agent's output location).
  await state.ensureWorkspace(box)

  // 9. Render the agent's assembled `volumes:` list to a generated override (Compose can't expand a single env var into a list, so the runner writes the concrete mounts here).
  await writeVolumesOverride(box)

  // Log pre build info.
  outPreBuildInfo(box)

  // Env for the docker compose up call.
  const env = {
    ...process.env,
    SLOPBOX_PATH: box.path,
    SLOPBOX_STATE_DIR: box.stateDir,
    SLOPBOX_MODE: box.mode,
    // SLOPBOX_WORKDIR still feeds build.args.WORKDIR in compose.yml; the mounts themselves are now assembled into the generated volumes override (see lib/compose.js).
    SLOPBOX_WORKDIR: box.workdir,
    SLOPBOX_SUBNET: box.subnet,
    SLOPBOX_GUARD_IP: box.guardIp,
    SLOPBOX_AGENT_IP: box.agentIp,
    SLOPBOX_UI_PORT: String(box.uiHostPort),
    /* Network egress policy (on | off): NOT secret, so it ships as a plain env var the
       guard's egress.sh + interceptor read, rather than inside SECRETS_ENCRYPTED. */
    SLOPBOX_EGRESS: box.egress,
    /* Guard wiring: the AES-encrypted real credentials. The blob ships as env; the raw key is
       mounted via the key file (compose.yml) so the guard can decrypt then delete it. An
       explicit env var wins. */
    SLOPBOX_SECRETS_KEY: secretsKey,
    SLOPBOX_SECRETS_ENCRYPTED: secretsBlob
  }

  // Docker options
  const opts = {
    file: box.composeFile,
    files: [box.composeFile, box.composeVolumesFile],
    env,
    project: box.project
  }

  // Docker compose up sets up the entire stack.
  await docker.up(opts)

  // Where the GUI actually lives on the host, e.g. 127.0.0.1:52186.
  const host = await docker.hostPort({...opts, service: box.uiPublishService, port: box.agentPort})
  if (!host) {
    errNoAgentPort(box)
    process.exitCode = 1
    return
  }

  // dsh prints its URL line some time after boot — up to 90s on a cold start.
  out('waiting for dsh to print its URL (up to 90s on a cold boot) ...')
  const token = await dsh.waitForToken(box, {env})

  // The URL is the deliverable — print it last, then optionally tail logs.
  out()
  outUrlSection(host, token, box)
  out()

  if (!logs) return

  const {code, signal} = await docker.followLogs({...opts, service: box.service})
  if (signal) return // interrupted (Ctrl-C); leave the exit code as-is
  process.exitCode = code ?? 1
}

// Resolves a dotted path (e.g. refs.DEEPINFRA_API_KEY) against a plain object.
function getPath(obj, name) {
  if (!obj || typeof name !== 'string') return undefined
  let cur = obj
  for (const part of name.split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined
    cur = cur[part]
  }
  return cur
}

// Slopbox-runtime secret sealing: joins the master credentials + the reconciled api_proxy table into one AES-256-GCM payload (SECRETS_ENCRYPTED). Each entry's `proxy_secret` is bound to its generated fake, and any auto-derived entry (from cordis.patch.yml, key not yet resolved) reads its real key from the master store. It lives in the action layer because lib never imports lib, and actions are the one place that composes multiple lib modules. Returns {secretsBlob, secretsKey} for the compose env + pre-build log.
export async function sealBoxSecrets(box, seeded) {
  const master = process.env.DSH_HOME_MASTER || join(homedir(), '.dsh')
  const masterCreds = await readMasterCredentials(master)

  const fakes = seeded?.fakes
  const services = seeded?.services ?? box.apiProxy ?? []

  // Bind each service's proxy_secret to its generated fake (or a manual literal), and resolve the real key for auto-derived entries from the master store (host half). A service whose key still does not resolve ships null and gets no swap (warn-not-fail).
  const apiProxy = services.map((s) => {
    const fake = fakes?.get(s.name)
    const proxySecret = typeof fake === 'string' ? fake : (typeof s.proxySecret === 'string' ? s.proxySecret : null)
    let key = s.key
    if (typeof key !== 'string' && typeof s.host?.name === 'string') {
      const resolved = getPath(masterCreds, s.host.name)
      if (typeof resolved === 'string' && resolved.length > 0) key = resolved
    }
    return {name: s.name, endpoint: s.endpoint, hostname: s.hostname, auth: s.auth, apiKeyEnv: s.apiKeyEnv, proxySecret, key: typeof key === 'string' ? key : null}
  })

  const {blob, key: aesKey} = sealSecrets(JSON.stringify({credentials: masterCreds, api_proxy: apiProxy}))
  await writeSecretsKey(box, aesKey)
  return {secretsBlob: blob, secretsKey: aesKey}
}

// Agent-side fake-credential seeding: reads the master cordis.patch.yml for the `apiKeyEnv` names the agent references, reconciles with the box's resolved api_proxy (config.yml secrets:), seeds the generated/reused fakes into the agent's `.credentials.yaml`, and emits agent.config.yml — always, even on a fresh install with no config.yml. Returns {manifest, fakes} where fakes is a Map of service name -> fake value.
export async function seedAgentCredentials(box) {
  return credentials.seedAgentConfig(box)
}

function outPreBuildInfo(box) {
  const underProxy = box.apiProxy ?? []
  if (underProxy.length === 0) {
    out('  ! no `guard.api_proxy:` found in .slopbox/config.yml — the transparent interceptor')
    out('  ! will pipe all traffic raw (no credential swap). Declare each LLM service')
    out('  ! under `guard.api_proxy:` (endpoint + credentials + proxy_secret) to re-enable proxying.')
  } else if (underProxy.some((s) => !s.key)) {
    out('  ! some api_proxy entries resolve no real key (credentials.path/name unreadable); those')
    out('  ! hosts will not get a proxy_secret swap.')
  }

  out(`starting agent on ${box.path}`)
  out(`  → state at ${box.stateDir}`)
  if (box.mode === 'repo') {
    out(`  → repo mode — working on a clone at ${box.mount} (mounted at ${box.workdir})`)
  } else {
    out(`  → dir mode — read-only synced copy at ${box.mount} (mounted at ${box.workdir}); writable output at /workspace`)
  }
}

// Print the reason the agent port was never published, plus the command to diagnose it.
function errNoAgentPort(box) {
  err(`up: the container is up but port ${box.agentPort} is not published.`)
  err(`    check: ${composePrefix(box)} ps && ${composePrefix(box)} logs ${box.service}`)
}

// Full compose `-f base -f override -p <project>` prefix, so hints work when pasted from any directory.
function composePrefix(box) {
  return `docker compose -f ${box.composeFile} -f ${box.composeVolumesFile} -p ${box.project}`
}

// Print the agent UI URL and hints for tailing/stopping the stack.
function outUrlSection(host, token, box) {
  const compose = composePrefix(box)
  if (token) {
    out(`  agent UI : http://${host}/?token=${token}`)
  } else {
    out(`  agent UI : http://${host}/?token=<not printed yet>`)
    out('              no dsh web: line found — dsh may still be booting.')
    out(`              check: ${compose} logs ${box.service}`)
    out('              or simply re-run this command once it\'s up (it\'s quick).')
  }
  out()
  out(`  logs     : ${compose} logs -f ${box.service}   (Ctrl-C keeps it running)`)
  out(`  down     : ${compose} down`)
}
