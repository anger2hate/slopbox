import * as renderer from '#runner/util/renderer.js'

export function preBuild(box) {
  outProxyWarnings(box)

  renderer.log.info(`starting agent on ${renderer.style.path(box.host.path)}`)
  renderer.log.info(`  → store at ${renderer.style.path(box.host.store_path)}`)
  if (box.config.mode === 'repo') {
    const readonly = box.config.read_only ? 'read-only clone' : 'writable clone'
    renderer.log.info(`  → ${renderer.style.mode('repo')} mode — ${readonly} at ${renderer.style.path(box.host.workdir_path)} (mounted at ${renderer.style.path(box.agent.workdir)})`)
  } else {
    const copy = box.config.read_only ? 'read-only synced copy' : 'writable synced copy'
    renderer.log.info(`  → ${renderer.style.mode('dir')} mode — ${copy} at ${renderer.style.path(box.host.workdir_path)} (mounted at ${renderer.style.path(box.agent.workdir)})`)
  }
  for (const mount of box.mounts) outMount(mount)
}

// The action owns the operation; this report owns its visible progress and child attribution.
export function startingAgent(operation) {
  return renderer.withSpinner('starting agent', operation, {tool: 'docker', fallback: false})
}

export function webUiStarting(operation) {
  return renderer.withSpinner(
    'web UI starting (up to 90s on a cold boot)',
    operation,
    {tool: 'agent'}
  )
}

// The authenticated URL is the sole stdout deliverable, rendered as a clickable blue link.
export function ready(url, elapsedMs) {
  renderer.output.link(url)
  renderer.log.success(`agent up (${seconds(elapsedMs)})`)
}

// Hundredths-of-a-second precision ("3.23s").
function seconds(ms) {
  return `${(ms / 1000).toFixed(2)}s`
}

// Tokenless readiness: empty stdout and a stderr explanation (spec §4 failed-readiness).
export function notReady(box) {
  const compose = composePrefix(box)
  renderer.log.warn('no dsh web: line found by the deadline — the agent may still be booting.')
  renderer.log.info(`  check: ${renderer.style.cmd(`${compose} logs ${box.agent.service}`)}`)
  renderer.log.info('  or re-run this command once it\'s up (it\'s quick).')
}

export function leftoverSecretsKey(box) {
  renderer.log.warn(
    'the guard never consumed its secrets key — leftover key deleted, but this box is ' +
    `running WITHOUT credentials. Check the guard logs:\n  ${composePrefix(box)} logs guard`
  )
}

function outProxyWarnings(box) {
  const services = box.api_proxy ?? []
  if (services.length === 0) {
    renderer.log.warn(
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
  renderer.log.warn(lines.join('\n'))
}

function outMount(mount) {
  if (mount.scratch) {
    renderer.log.info(`  → scratch  — empty store dir at ${renderer.style.path(mount.store_path)} (mounted at ${renderer.style.path(mount.agent)}, writable, persists)`)
    return
  }
  const mode = mount.mode === 'repo' ? 'clone' : 'synced copy'
  const ro = mount.read_only ? 'read-only' : 'writable'
  renderer.log.info(`  → mount    — ${ro} ${mode} at ${renderer.style.path(mount.store_path)} (mounted at ${renderer.style.path(mount.agent)})`)
}

// Full compose -f/-p prefix, so copied commands work from any directory.
function composePrefix(box) {
  return `docker compose -f ${box.host.compose_path} -f ${box.host.compose_volumes_path} -p ${box.host.project}`
}
