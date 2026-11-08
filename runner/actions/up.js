import {homedir} from 'node:os'
import {join} from 'node:path'

import {SERVICE, AGENT_PORT, UI_PUBLISH_SERVICE, COMPOSE_FILE, projectName, containerWorkdir, mountSource} from '#runner/lib/box.js'
import {waitForToken} from '#runner/lib/dsh.js'
import {up as upStack, hostPort, followLogs} from '#runner/wrappers/docker.js'
import {resolvePath, isDirectory} from '#runner/util/path.js'
import {resolveMode} from '#runner/lib/mode.js'
import {ensureRepoClone} from '#runner/actions/clone.js'
import {seedDshHome} from '#runner/lib/dsh-seed.js'
import {err, out} from '#runner/util/logger.js'
import {proxySubnet, guardIp, agentIp} from '#runner/lib/network.js'

// Resolve the box, build/start its agent stack, then print the GUI URL.
export async function up({path = '.', logs = false} = {}) {
  const box = resolvePath(path)
  if (!isDirectory(box)) {
    throw new Error(`slopbox: no directory at ${box}`)
  }

  const mode = await resolveMode(box)
  const mount = mode === 'repo' ? await ensureRepoClone(box) : mountSource(box, mode)
  const workdir = containerWorkdir(box)

  // The shared "master" dsh home (profiles + credentials) every box seeds from. Defaults to ~/.dsh; overridable via DSH_HOME_MASTER.
  const dshHomeMaster = process.env.DSH_HOME_MASTER || join(homedir(), '.dsh')

  const {secretsBlob, secretsKey, services} = await seedDshHome(box, workdir, dshHomeMaster)

  const underProxy = services ?? []
  if (underProxy.length === 0) {
    out('  ! no `services:` found in .slopbox/config.yml — the transparent interceptor')
    out('  ! will pipe all traffic raw (no credential swap). Declare each LLM service')
    out('  ! under `services:` (endpoint + credentials + proxy_secret) to re-enable proxying.')
  } else if (underProxy.some((s) => !s.key)) {
    out('  ! some services resolve no real key (credentials.path/name unreadable); those')
    out('  ! hosts will not get a proxy_secret swap.')
  }

  out(`starting agent on ${box}`)
  if (mode === 'repo') {
    out(`  → repo mode — working on a clone at ${mount} (mounted at ${workdir})`)
  } else {
    out(`  → dir mode — mounting ${mount} directly at ${workdir} (read + write)`)
  }

  const project = projectName(box)
  // The box's unique subnet (so multiple boxes never collide on a hard-coded pool); the guard stays at a stable .10 address on it, which the agent's `dns:` entry points at so the guard keeps observing DNS (domain logging).
  const subnet = proxySubnet(box)
  // Full compose prefix for hints, so they work when pasted from any directory.
  const compose = `docker compose -f ${COMPOSE_FILE} -p ${project}`
  const env = {
    ...process.env,
    SLOPBOX_PATH: box,
    DSH_HOME_MASTER: dshHomeMaster,
    SLOPBOX_MODE: mode,
    SLOPBOX_MOUNT: mount,
    SLOPBOX_WORKDIR: workdir,
    SLOPBOX_SUBNET: subnet,
    SLOPBOX_GUARD_IP: guardIp(box),
    SLOPBOX_AGENT_IP: agentIp(box),
    /* Guard wiring: the AES-encrypted real credentials. The blob ships as env; the raw key is
       mounted via the key file (compose.yml) so the guard can decrypt then delete it. An
       explicit env var wins. */
    SLOPBOX_SECRETS_KEY: process.env.SLOPBOX_SECRETS_KEY || secretsKey,
    SLOPBOX_SECRETS_ENCRYPTED: process.env.SLOPBOX_SECRETS_ENCRYPTED || secretsBlob,
    TLS_DEBUG_HEAD: process.env.TLS_DEBUG_HEAD || '0'
  }
  const opts = {file: COMPOSE_FILE, env, project}

  await upStack(opts)

  // Where the GUI actually lives on the host, e.g. 127.0.0.1:52186.
  const host = await hostPort({...opts, service: UI_PUBLISH_SERVICE, port: AGENT_PORT})
  if (!host) {
    errNoAgentPort(SERVICE, compose)
    process.exitCode = 1
    return
  }

  // dsh prints its URL line some time after boot — up to 90s on a cold start.
  out('waiting for dsh to print its URL (up to 90s on a cold boot) ...')
  const token = await waitForToken(opts)

  // The URL is the deliverable — print it last, then optionally tail logs.
  out()
  outUrlSection(host, token, compose, SERVICE)
  out()

  if (!logs) return

  const {code, signal} = await followLogs({...opts, service: SERVICE})
  if (signal) return // interrupted (Ctrl-C); leave the exit code as-is
  process.exitCode = code ?? 1
}

// Print the reason the agent port was never published, plus the command to diagnose it.
function errNoAgentPort(service, compose) {
  err(`up: the container is up but port ${AGENT_PORT} is not published.`)
  err(`    check: ${compose} ps && ${compose} logs ${service}`)
}

// Print the agent UI URL and hints for tailing/stopping the stack.
function outUrlSection(host, token, compose, service) {
  if (token) {
    out(`  agent UI : http://${host}/?token=${token}`)
  } else {
    out(`  agent UI : http://${host}/?token=<not printed yet>`)
    out('              no dsh web: line found — dsh may still be booting.')
    out(`              check: ${compose} logs ${service}`)
    out('              or simply re-run this command once it\'s up (it\'s quick).')
  }
  out()
  out(`  logs     : ${compose} logs -f ${service}   (Ctrl-C keeps it running)`)
  out(`  down     : ${compose} down`)
}
