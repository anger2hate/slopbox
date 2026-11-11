import {homedir} from 'node:os'
import {join} from 'node:path'

import * as clone from '#runner/lib/clone.js'
import * as config from '#runner/config.js'
import * as dsh from '#runner/agent/dsh.js'
import * as docker from '#runner/wrappers/docker.js'
import {readMasterCredentials, sealSecrets, writeSecretsKey} from '#runner/lib/secrets.js'
import {ensureBoxCa} from '#runner/lib/ca.js'
import {err, out} from '#runner/util/logger.js'
import {resolveBox} from '#runner/resolvers/box.js'

export async function up({path = '.', logs = false} = {}) {
  const box = await resolveBox({path})

  // 1. Provision the box's durable runtime state (write config, clone repo).
  if (!box.configExists) await config.writeConfig(box.path, {mode: box.mode})
  if (box.mode === 'repo') await clone.ensureRepoClone(box.path)

  // 2. Seal slopbox's secrets (credentials + resolved services allowlist) — the runtime's only credential-touching step; nothing agent-specific here. The box CA is also ensured here (so the guard's plaintext read-only mount has key+cert), but it is NOT sealed: the CA is not secret.
  const {secretsBlob, secretsKey, services} = await sealBoxSecrets(box)

  // 3. Seed the agent's durable home (profiles + first-run workspace.json) — agent-only.
  await dsh.seedDshHome(box)

  // Log pre build info.
  outPreBuildInfo(box, services)

  // Env for the docker compose up call.
  const env = {
    ...process.env,
    SLOPBOX_PATH: box.path,
    SLOPBOX_MODE: box.mode,
    SLOPBOX_MOUNT: box.mount,
    SLOPBOX_WORKDIR: box.workdir,
    SLOPBOX_SUBNET: box.subnet,
    SLOPBOX_GUARD_IP: box.guardIp,
    SLOPBOX_AGENT_IP: box.agentIp,
    /* Guard wiring: the AES-encrypted real credentials. The blob ships as env; the raw key is
       mounted via the key file (compose.yml) so the guard can decrypt then delete it. An
       explicit env var wins. */
    SLOPBOX_SECRETS_KEY: process.env.SLOPBOX_SECRETS_KEY || secretsKey,
    SLOPBOX_SECRETS_ENCRYPTED: process.env.SLOPBOX_SECRETS_ENCRYPTED || secretsBlob,
    TLS_DEBUG_HEAD: process.env.TLS_DEBUG_HEAD || '0'
  }

  // Docker options
  const opts = {file: box.composeFile, env, project: box.project}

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

// Slopbox-runtime secret sealing: joins the master credentials + resolved `services` (already on the box facts from resolveBox) into one AES-256-GCM payload (SECRETS_ENCRYPTED). The box CA is ensured (files for the guard's plaintext mount) but deliberately excluded from the blob — the certs have no intrinsic value and only the real credentials warrant encryption. It lives in the action layer because lib never imports lib, and actions are the one place that composes multiple lib modules. Returns {secretsBlob, secretsKey, services} for the compose env + pre-build log.
export async function sealBoxSecrets(box) {
  const master = process.env.DSH_HOME_MASTER || join(homedir(), '.dsh')
  const credentials = await readMasterCredentials(master)
  await ensureBoxCa(box.path)
  const {blob, key} = sealSecrets(JSON.stringify({credentials, services: box.services}))
  await writeSecretsKey(box.path, key)
  return {secretsBlob: blob, secretsKey: key, services: box.services}
}

function outPreBuildInfo(box, services) {
  const underProxy = services ?? []
  if (underProxy.length === 0) {
    out('  ! no `services:` found in .slopbox/config.yml — the transparent interceptor')
    out('  ! will pipe all traffic raw (no credential swap). Declare each LLM service')
    out('  ! under `services:` (endpoint + credentials + proxy_secret) to re-enable proxying.')
  } else if (underProxy.some((s) => !s.key)) {
    out('  ! some services resolve no real key (credentials.path/name unreadable); those')
    out('  ! hosts will not get a proxy_secret swap.')
  }

  out(`starting agent on ${box.path}`)
  if (box.mode === 'repo') {
    out(`  → repo mode — working on a clone at ${box.mount} (mounted at ${box.workdir})`)
  } else {
    out(`  → dir mode — mounting ${box.mount} directly at ${box.workdir} (read + write)`)
  }
}

// Print the reason the agent port was never published, plus the command to diagnose it.
function errNoAgentPort(box) {
  err(`up: the container is up but port ${box.agentPort} is not published.`)
  err(`    check: docker compose -f ${box.composeFile} -p ${box.project} ps && docker compose -f ${box.composeFile} -p ${box.project} logs ${box.service}`)
}

// Print the agent UI URL and hints for tailing/stopping the stack.
function outUrlSection(host, token, box) {
  // Full compose prefix for hints, so they work when pasted from any directory.
  const compose = `docker compose -f ${box.composeFile} -p ${box.project}`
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
