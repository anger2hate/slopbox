import * as logger from '#runner/util/logger.js'

export function preparing(master) {
  logger.out(`preparing dsh configuration at ${master}`)
}

export function building() {
  logger.out('building the setup image ...')
}

export function starting() {
  logger.out('waiting for dsh to print its URL ...')
}

// The setup URL the authenticated dsh UI serves; address is the Docker-assigned loopback host.
export function ready(address, token) {
  logger.out()
  logger.out(`  setup UI : http://${address}/?token=${token}`)
  logger.out()
  logger.out('Open Settings → Models to configure a provider and API key.')
  logger.out('Use this instance for setup only, not for agent tasks.')
  logger.out('Press Ctrl-C when finished.')
}

// Successful intentional shutdown: the container is already gone (cleanup precedes this).
export function stopped(master) {
  logger.out('  setup container stopped and removed')
  logger.out(`  dsh configuration remains at ${master}`)
}

// An intentional Ctrl-C that arrived before the URL was ready (still cleaned up).
export function interrupted() {
  logger.out()
  logger.out('  setup interrupted')
}

export function nextSteps() {
  logger.out()
  logger.out('  next: cd ~/repo && slopbox up')
  logger.out('  note: rerun `slopbox up` in each existing box after changing credentials')
}

export function postflight({hasProfiles, hasCredentials}) {
  logger.out()
  if (!hasProfiles) logger.err('  ! no profiles/ directory found — setup may be incomplete.')
  if (!hasCredentials) logger.err('  ! no .credentials.yaml found — setup may be incomplete.')
}

// Actionable text for a concurrent/leftover auth instance; the action raises it as UserError.
export function duplicateAuthText(containerName) {
  return 'slopbox: an auth setup is already running ' +
    `(container "${containerName}"). Stop it or, if it is an orphan from a ` +
    `crashed run, remove it with:\n  docker rm -f ${containerName}`
}

// A container already uses the deterministic name but is NOT an auth setup (no labels).
export function nameCollisionText(containerName) {
  return `slopbox: a container named "${containerName}" already exists but is not a ` +
    'slopbox auth setup. Rename or remove that container yourself before retrying; ' +
    'slopbox will not touch it.'
}

/*
 * A startup failure message that preserves actionable, credential-safe diagnostics before
 * the container is removed. `reason` is the specific failure; `logs` is a small tail of
 * dsh's own boot output with any token-bearing URL line stripped; `error` is the last poll
 * failure (if any).
 */
export function startupFailureText({reason, error, logs}) {
  const lines = []
  lines.push(`slopbox: ${reason}.`)
  if (error) lines.push(`  last error: ${error.message}`)
  if (logs) lines.push(`  recent output:\n${indent(safeLogTail(logs))}`)
  return lines.join('\n')
}

// A container existed and could not be removed during cleanup (surfaced alongside another error).
export function cleanupWarning(containerName) {
  logger.err(`  ! could not remove the setup container "${containerName}"; remove it manually with:`)
  logger.err(`  !   docker rm -f ${containerName}`)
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
