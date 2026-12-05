import {log, output, style} from '#runner/util/renderer.js'

export function preBuild(box) {
  outProxyWarnings(box)

  log.info(`starting agent on ${style.path(box.host.path)}`)
  log.info(`  → store at ${style.path(box.host.store_path)}`)
  if (box.config.mode === 'repo') {
    const readonly = box.config.read_only ? 'read-only clone' : 'writable clone'
    log.info(`  → ${style.mode('repo')} mode — ${readonly} at ${style.path(box.host.workdir_path)} (mounted at ${style.path(box.agent.workdir)})`)
  } else {
    const copy = box.config.read_only ? 'read-only synced copy' : 'writable synced copy'
    log.info(`  → ${style.mode('dir')} mode — ${copy} at ${style.path(box.host.workdir_path)} (mounted at ${style.path(box.agent.workdir)})`)
  }
  for (const mount of box.mounts) outMount(mount)
}

export function waitingForUrl() {
  log.info('waiting for dsh to print its URL (up to 90s on a cold boot) ...')
}

// The authenticated URL is the sole stdout deliverable; hints use stderr (spec §4).
export function ready(box, token) {
  const host = `127.0.0.1:${box.ui_relay.host_port}`
  const url = `http://${host}/?token=${token}`
  const compose = composePrefix(box)

  output.line(url)
  log.hintUrl(url) // blue/underlined clickable copy on stderr (never the stdout contract)
  log.success('agent ready')
  log.info(`  logs : ${style.cmd(`${compose} logs -f ${box.agent.service}`)}   (Ctrl-C keeps it running)`)
  log.info(`  down : ${style.cmd(`${compose} down`)}`)
}

// Tokenless readiness: empty stdout and a stderr explanation (spec §4 failed-readiness).
export function notReady(box) {
  const compose = composePrefix(box)
  log.warn('no dsh web: line found by the deadline — the agent may still be booting.')
  log.info(`  check: ${style.cmd(`${compose} logs ${box.agent.service}`)}`)
  log.info('  or re-run this command once it\'s up (it\'s quick).')
}

export function leftoverSecretsKey(box) {
  log.warn(
    'the guard never consumed its secrets key — leftover key deleted, but this box is ' +
    `running WITHOUT credentials. Check the guard logs:\n  ${composePrefix(box)} logs guard`
  )
}

function outProxyWarnings(box) {
  const services = box.api_proxy ?? []
  if (services.length === 0) {
    log.warn(
      'no `api_proxy:` found in slopbox.yaml or .slopbox/config/local.yaml — the interceptor ' +
      'will pipe all traffic raw (no credential swap). Declare each LLM service under ' +
      '`api_proxy:` (endpoint + credentials + fake) to re-enable proxying.'
    )
    return
  }
  if (!services.some((service) => !service.key)) return

  const lines = ['some api_proxy entries resolve no real key (credentials.path/name unreadable); ' +
    'those hosts will not get a fake swap.']
  for (const service of services) {
    if (service.key) continue
    const hostPath = service.host?.path
    const hostName = service.host?.name
    lines.push(`- ${service.name}: key not resolved (host.path=${JSON.stringify(hostPath)}, host.name=${JSON.stringify(hostName)})`)
  }
  lines.push('Check the secrets:<name>.host.path is absolute, or relative to the box root ' +
    '(a leading ./ is fine), and that the name slots into the credential file.')
  log.warn(lines.join('\n'))
}

function outMount(mount) {
  if (mount.scratch) {
    log.info(`  → scratch  — empty store dir at ${style.path(mount.store_path)} (mounted at ${style.path(mount.agent)}, writable, persists)`)
    return
  }
  const mode = mount.mode === 'repo' ? 'clone' : 'synced copy'
  const ro = mount.read_only ? 'read-only' : 'writable'
  log.info(`  → mount    — ${ro} ${mode} at ${style.path(mount.store_path)} (mounted at ${style.path(mount.agent)})`)
}

// Full compose -f/-p prefix, so copied commands work from any directory.
function composePrefix(box) {
  return `docker compose -f ${box.host.compose_path} -f ${box.host.compose_volumes_path} -p ${box.host.project}`
}
