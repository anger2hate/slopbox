import * as renderer from '#runner/util/renderer.js'

// Neutral detail lines (a dim glyph), not success frames — only the final line is green.

// ---- Provisioning section ---------------------------------------------------------------

/* The "beginning" block: config/store/repo/secrets — the durable bytes `up` lays down before
   Docker. Wording is static ("ready"/"sealed"), not "created vs. existed": the ensure steps are
   idempotent and do not report which branch they took, so we confirm presence, not novelty. */
export function configResolved(box) {
  const where = box.status.config_exists
    ? `config ${renderer.style.path(box.host.config_path)}`
    : 'config defaults (no slopbox.yaml)'
  renderer.log.info(`  ${renderer.style.dim('✓')} ${where}`)
}

export function storeReady(box) {
  renderer.log.info(`  ${renderer.style.dim('✓')} store ${renderer.style.dim('ready')} at ${renderer.style.path(box.host.store_path)}`)
}

export function repoReady(box) {
  const readonly = box.config.read_only ? 'read-only' : 'writable'
  renderer.log.info(`  ${renderer.style.dim('✓')} repo ${renderer.style.dim('ready')} — ${readonly} at ${renderer.style.path(box.host.workdir_path)}`)
}

export function secretsSealed() {
  renderer.log.info(`  ${renderer.style.dim('✓')} secrets sealed`)
}

// A dim section heading, visually distinct from the check lines it groups.
export function section(label) {
  renderer.log.info(renderer.style.dim(label))
}

// ---- Started section (post-docker probes, like down.js) ---------------------------------

/* Each probe reflects the stack's real post-up state — parallel to down.js's
   `resourceRemoved` checks — rather than claiming success from the docker invocation alone. */
export function networkStarted(network, started) {
  resourceStarted(network, 'network', started)
}

export function agentStarted(started) {
  resourceStarted('agent', 'container', started)
}

export function guardStarted(started) {
  resourceStarted('guard', 'container', started)
}

function resourceStarted(component, type, started) {
  if (started) renderer.log.info(`  ${renderer.style.dim('✓')} ${renderer.style.dim(component)} ${type} started`)
  else renderer.log.warn(`${renderer.style.dim(component)} ${type} not running after up`)
}

export function preBuild(box) {
  renderer.log.info(`${renderer.style.path('initializing')} agent at ${renderer.style.path(box.host.path)}`)
  if (box.config.mode === 'repo') {
    const readonly = box.config.read_only ? 'read-only clone' : 'writable clone'
    renderer.log.info(`  → ${renderer.style.dim('repo')} mode — ${readonly} at ${renderer.style.path(box.host.workdir_path)} (mounted at ${renderer.style.path(box.agent.workdir)})`)
  } else {
    const copy = box.config.read_only ? 'read-only synced copy' : 'writable synced copy'
    renderer.log.info(`  → ${renderer.style.dim('dir')} mode — ${copy} at ${renderer.style.path(box.host.workdir_path)} (mounted at ${renderer.style.path(box.agent.workdir)})`)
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

export function ready(url, elapsedMs) {

  renderer.log.info(`  ${renderer.style.dim('✓ agent')} web url ${renderer.style.link(url)}`)
  //renderer.log.info(`${renderer.style.dim('agent')}`)
  renderer.log.info(renderer.style.green(`✓ slopbox instance up (${seconds(elapsedMs)})`))
  renderer.log.info(' ')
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
