import {log, output, style} from '#runner/util/renderer.js'

export function preparing(master) {
  log.info(`preparing dsh configuration at ${style.path(master)}`)
}

export function building() {
  log.info('building the setup image ...')
}

export function starting() {
  log.info('waiting for dsh to print its URL ...')
}

// The setup URL is the sole stdout deliverable; instructions use stderr (spec §4).
export function ready(address, token) {
  const url = `http://${address}/?token=${token}`
  output.line(url)
  log.hintUrl(url) // blue/underlined clickable copy on stderr (never the stdout contract)
  log.info('Open Settings → Models to configure a provider and API key.')
  log.info('Use this instance for setup only, not for agent tasks.')
  log.info('Press Ctrl-C when finished.')
}

// Successful intentional shutdown: the container is already gone (cleanup precedes this).
export function stopped(master) {
  log.success('setup container stopped and removed')
  log.info(`  dsh configuration remains at ${style.path(master)}`)
}

// An intentional Ctrl-C that arrived before the URL was ready (still cleaned up).
export function interrupted() {
  log.info('setup interrupted')
}

export function nextSteps() {
  log.info(`  next: cd ~/repo && ${style.cmd('slopbox up')}`)
  log.info('  note: rerun `slopbox up` in each existing box after changing credentials')
}

export function postflight({hasProfiles, hasCredentials}) {
  if (!hasProfiles) log.warn('no profiles/ directory found — setup may be incomplete.')
  if (!hasCredentials) log.warn('no .credentials.yaml found — setup may be incomplete.')
}

// Actionable text for a concurrent/leftover auth instance; the action raises it as UserError.
export function duplicateAuthText(containerName) {
  return `an auth setup is already running (container "${containerName}"). Stop it or, ` +
    `if it is an orphan from a crashed run, remove it with:\n  docker rm -f ${containerName}`
}

// A container already uses the deterministic name but is NOT an auth setup (no labels).
export function nameCollisionText(containerName) {
  return `a container named "${containerName}" already exists but is not a ` +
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
  const lines = [`${reason}.`]
  if (error) lines.push(`  last error: ${error.message}`)
  if (logs) lines.push(`  recent output:\n${indent(safeLogTail(logs))}`)
  return lines.join('\n')
}

// A container existed and could not be removed during cleanup (surfaced alongside another error).
export function cleanupWarning(containerName) {
  log.warn(`could not remove the setup container "${containerName}"; remove it manually with:\n  docker rm -f ${containerName}`)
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
