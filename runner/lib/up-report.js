import * as logger from '#runner/util/logger.js'

export function preBuild(box) {
  outProxyWarnings(box)

  logger.out(`starting agent on ${box.host.path}`)
  logger.out(`  → store at ${box.host.store_path}`)
  if (box.config.mode === 'repo') {
    const readonly = box.config.read_only ? 'read-only clone' : 'writable clone'
    logger.out(`  → repo mode — ${readonly} at ${box.host.workdir_path} (mounted at ${box.agent.workdir})`)
  } else {
    const copy = box.config.read_only ? 'read-only synced copy' : 'writable synced copy'
    logger.out(`  → dir mode — ${copy} at ${box.host.workdir_path} (mounted at ${box.agent.workdir})`)
  }
  for (const mount of box.mounts) outMount(mount)
}

export function waitingForUrl() {
  logger.out('waiting for dsh to print its URL (up to 90s on a cold boot) ...')
}

export function started(box, token) {
  const host = `127.0.0.1:${box.ui_relay.host_port}`
  const compose = composePrefix(box)

  logger.out()
  if (token) {
    logger.out(`  agent UI : http://${host}/?token=${token}`)
  } else {
    logger.out(`  agent UI : http://${host}/?token=<not printed yet>`)
    logger.out('              no dsh web: line found — dsh may still be booting.')
    logger.out(`              check: ${compose} logs ${box.agent.service}`)
    logger.out('              or simply re-run this command once it\'s up (it\'s quick).')
  }
  logger.out()
  logger.out(`  logs     : ${compose} logs -f ${box.agent.service}   (Ctrl-C keeps it running)`)
  logger.out(`  down     : ${compose} down`)
  logger.out()
}

export function leftoverSecretsKey(box) {
  logger.err('  ! the guard never consumed its secrets key — leftover key deleted, but this')
  logger.err('  !   box is running WITHOUT credentials. Check the guard logs:')
  logger.err(`  !   ${composePrefix(box)} logs guard`)
  logger.out()
}

function outProxyWarnings(box) {
  const services = box.api_proxy ?? []
  if (services.length === 0) {
    logger.out('  ! no `api_proxy:` found in slopbox.yaml or .slopbox/config/local.yaml — the interceptor')
    logger.out('  ! will pipe all traffic raw (no credential swap). Declare each LLM service')
    logger.out('  ! under `api_proxy:` (endpoint + credentials + fake) to re-enable proxying.')
    return
  }
  if (!services.some((service) => !service.key)) return

  logger.out('  ! some api_proxy entries resolve no real key (credentials.path/name unreadable); those')
  logger.out('  ! hosts will not get a fake swap.')
  for (const service of services) {
    if (service.key) continue
    const hostPath = service.host?.path
    const hostName = service.host?.name
    logger.out(`  !   - ${service.name}: key not resolved (host.path=${JSON.stringify(hostPath)}, host.name=${JSON.stringify(hostName)})`)
  }
  logger.out('  !   Check the secrets:<name>.host.path is absolute, or relative to the box root (a leading ./ is fine),')
  logger.out('  !   and that the name slots into the credential file. A relative path no longer resolves against $HOME.')
}

function outMount(mount) {
  if (mount.scratch) {
    logger.out(`  → scratch  — empty store dir at ${mount.store_path} (mounted at ${mount.agent}, writable, persists)`)
    return
  }
  const mode = mount.mode === 'repo' ? 'clone' : 'synced copy'
  const ro = mount.read_only ? 'read-only' : 'writable'
  logger.out(`  → mount    — ${ro} ${mode} at ${mount.store_path} (mounted at ${mount.agent})`)
}

// Full compose -f/-p prefix, so copied commands work from any directory.
function composePrefix(box) {
  return `docker compose -f ${box.host.compose_path} -f ${box.host.compose_volumes_path} -p ${box.host.project}`
}
