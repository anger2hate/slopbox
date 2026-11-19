import {homedir} from 'node:os'
import {join} from 'node:path'
import * as fs from 'node:fs'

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
import {getPath} from '#runner/util/credentials.js'
import {resolveBox} from '#runner/resolvers/box.js'

export async function up({path = '.', logs = false} = {}) {
  const box = await resolveBox({path})

  // Host setup.
  await state.ensureSymlink(box)

  // Debugging.
  fs.writeFileSync('./.slopbox/box.json', JSON.stringify(box, null, 2))

  // Runner configuration.
  await config.ensureConfig(box.configPath, {mode: box.mode})

  // Repo clone.
  await clone.ensureClone(box)

  // Setup guard certificate authority.
  await ca.ensureBoxCa(box)

  // Get agent config for automatic inference setup.
  const seeded = await credentials.seedAgentConfig(box)

  // Get envrionment secrets blob and secret key for guard.
  const {secretsBlob, secretsKey} = await sealBoxSecrets(box, seeded)

  // Seed agents dsh home from host's dsh home.
  await dsh.seedDshHome(box)

  // Hacky workaround for `dir` mode. Consider rethinking this.
  await state.ensureWorkspace(box)

  // Render the agents volumes overrides compose file.
  await writeVolumesOverride(box)

  // Log pre build info.
  outPreBuildInfo(box)

  // Env for the docker compose up call.
  const env = {
    ...process.env,
    SLOPBOX_PATH: box.path,
    SLOPBOX_STATE_DIR: box.stateDir,
    SLOPBOX_MODE: box.mode,
    SLOPBOX_WORKDIR: box.workdir,
    SLOPBOX_SUBNET: box.subnet,
    SLOPBOX_GUARD_IP: box.guardIp,
    SLOPBOX_AGENT_IP: box.agentIp,
    SLOPBOX_UI_PORT: String(box.uiHostPort),
    SLOPBOX_EGRESS: box.egress,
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

  // TODO: I think this is completely unnecessary now that we derive the host port from project hash.
  const host = await docker.hostPort({...opts, service: box.uiPublishService, port: box.agentPort})
  if (!host) {
    errNoAgentPort(box)
    process.exitCode = 1
    return
  }

  // DSH prints its URL line some time after boot — up to 90s on a cold start.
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

// TODO: Why the fuck is this not in `runner/lib/secrets.js`?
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

function outPreBuildInfo(box) {
  const underProxy = box.apiProxy ?? []
  if (underProxy.length === 0) {
    out('  ! no `guard.api_proxy:` found in .slopbox/config.yml — the transparent interceptor')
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
