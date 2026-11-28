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

export function stopped(master) {
  logger.out('  setup container stopped and removed')
  logger.out(`  dsh configuration remains at ${master}`)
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
