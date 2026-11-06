import {homedir} from 'node:os'
import {join} from 'node:path'

import {SERVICE, AGENT_PORT, COMPOSE_FILE, projectName, proxySubnet, guardIp, agentIp, up as upStack, hostPort, waitForToken, followLogs} from '#runner/lib/compose.js'
import {resolvePath, isDirectory} from '#runner/util/path.js'
import {resolveMode, mountSource, ensureRepoClone, containerWorkdir} from '#runner/lib/mode.js'
import {seedDshHome} from '#runner/lib/dsh-seed.js'
import {err, out} from '#runner/util/logger.js'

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

  const {proxyKey, secretsBlob, secretsKey, refs} = await seedDshHome(box, workdir, dshHomeMaster)

  const masterRefs = refs
  if (Object.keys(masterRefs).length === 0) {
    out('  ! no upstream model keys found in the master credentials — the guard will')
    out('  ! start but fail upstream calls. Set refs (e.g. refs.DEEPINFRA_API_KEY) in')
    out(`  ! ${dshHomeMaster}/.credentials.yaml before starting.`)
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
    /* Guard wiring: the fake key the agent presents (and the guard validates), plus the AES-
       encrypted real credentials. The blob goes as env; the raw key is mounted via the key
       file (compose.yml) so the guard can decrypt then delete it. An explicit env var wins. */
    SLOPBOX_PROXY_KEY: process.env.SLOPBOX_PROXY_KEY || proxyKey,
    SLOPBOX_SECRETS_KEY: process.env.SLOPBOX_SECRETS_KEY || secretsKey,
    SLOPBOX_SECRETS_ENCRYPTED: process.env.SLOPBOX_SECRETS_ENCRYPTED || secretsBlob
  }
  const opts = {env, project}

  await upStack(opts)

  // Where the GUI actually lives on the host, e.g. 127.0.0.1:52186.
  const host = await hostPort(opts)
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

  const {code, signal} = await followLogs(opts)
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
