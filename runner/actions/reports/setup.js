import * as renderer from '#runner/util/renderer.js'

// ---- Provisioning section ---------------------------------------------------------------

// A dim section heading, visually distinct from the check lines it groups (mirrors up.js).
export function section(label) {
  renderer.log.info(renderer.style.dim(label))
}

// The "beginning" check: the canonical master home the setup container will bind.
export function preparing(master) {
  renderer.log.info(`  ${renderer.style.dim('✓')} dsh config ${renderer.style.dim('ready')} at ${renderer.style.path(master)}`)
}

// ---- Starting section (post-docker probes, mirroring up.js) -----------------------------

// The action owns the operation; this report owns its visible progress and child attribution.
export function buildingImage(operation) {
  return renderer.withSpinner('building the setup image', operation, {tool: 'docker', fallback: false})
}

export function startingAgent(operation) {
  return renderer.withSpinner('waiting for dsh to print its URL', operation, {tool: 'agent'})
}

// The URL is the sole stdout deliverable, rendered as a clickable blue link (spec §4).
export function ready(url, elapsedMs) {
  renderer.log.info(`  ${renderer.style.dim('✓ setup')} web url ${renderer.style.link(url)}`)
  renderer.log.info(renderer.style.green(`✓ slopbox setup up (${seconds(elapsedMs)})`))
  renderer.log.info(' ')
  renderer.log.info('Open Settings → Models to configure a provider and API key.')
  renderer.log.info('Press Ctrl-C when finished.')
  renderer.log.info(' ')
}

// Hundredths-of-a-second precision ("3.23s").
function seconds(ms) {
  return `${(ms / 1000).toFixed(2)}s`
}

// Successful intentional shutdown: the container is already gone (cleanup precedes this).
export function stopped(master) {
  renderer.log.success('setup container stopped and removed')
}

// An intentional Ctrl-C that arrived before the URL was ready (still cleaned up).
export function interrupted() {
  renderer.log.info('setup interrupted')
}

export function nextSteps() {
}

export function postflight({hasProfiles, hasCredentials}) {
  if (!hasProfiles) renderer.log.warn('no profiles/ directory found — setup may be incomplete.')
  if (!hasCredentials) renderer.log.warn('no .credentials.yaml found — setup may be incomplete.')
}

// Actionable text for a concurrent/leftover auth instance; the action raises it as UserError.
export function duplicateAuthText(containerName) {
  return `a setup is already running (container "${containerName}"). Stop it or, ` +
    `if it is an orphan from a crashed run, remove it with:\n  docker rm -f ${containerName}`
}

// A container already uses the deterministic name but is NOT an auth setup (no labels).
export function nameCollisionText(containerName) {
  return `a container named "${containerName}" already exists but is not a ` +
    'slopbox setup. Rename or remove that container yourself before retrying; ' +
    'slopbox will not touch it.'
}

/*
 * A startup failure message that preserves actionable, credential-safe diagnostics before
 * the container is removed. `reason` is the specific failure; `logs` is a small tail of
 * dsh's own boot output with any token-bearing URL line stripped; `error` is the last poll
 * failure (if any).
 */
export function startupFailureText({reason, error, logs}) {
  const lines = [`${reason}.`]
  if (error) lines.push(`  last error: ${error.message}`)
  if (logs) lines.push(`  recent output:\n${indent(safeLogTail(logs))}`)
  return lines.join('\n')
}

// A container existed and could not be removed during cleanup (surfaced alongside another error).
export function cleanupWarning(containerName) {
  renderer.log.warn(`could not remove the setup container "${containerName}"; remove it manually with:\n  docker rm -f ${containerName}`)
}

// Strip token-bearing URL lines and truncate to a short, printable tail (no secrets).
function safeLogTail(raw) {
  const kept = String(raw ?? '')
    .split('\n')
    .filter((line) => !line.includes('token='))
    .slice(-10)
    .join('\n')
  return kept.length > 600 ? `${kept.slice(0, 600)}\n  …` : kept
}

function indent(text) {
  return String(text).split('\n').map((line) => `    | ${line}`).join('\n')
}
