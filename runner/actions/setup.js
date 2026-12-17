import {access, stat} from 'node:fs/promises'
import {constants} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'

import * as home from '#runner/agent/home.js'
import * as dsh from '#runner/agent/dsh.js'
import * as docker from '#runner/wrappers/docker.js'
import * as report from '#runner/actions/reports/setup.js'
import * as renderer from '#runner/util/renderer.js'
import * as browser from '#runner/wrappers/open.js'
import {UserError} from '#runner/util/user-error.js'

/* The thin lifecycle controller for `slopbox setup` (spec §7): prepare the canonical master
   home, build the pinned setup image, run dsh Web as root in a loopback-only setup
   container, discover the token, wait for Ctrl-C, then clean up while preserving the home. */

const AGENT_DOCKERFILE = fileURLToPath(new URL('../../docker/agent/Dockerfile', import.meta.url))
const AGENT_CONTEXT = fileURLToPath(new URL('../../docker/agent/', import.meta.url))

// The container-resident exposed dsh Web port (the listen patch lives in the image).
const WEB_PORT = 3080

// Container-side mount point for the whole master home and a writable, non-project HOME.
const CONTAINER_HOME = '/dsh-home'
const CONTAINER_WORKDIR = '/tmp'

// Sentinel thrown when an intentional Ctrl-C/SIGTERM arrives outside the token poller.
const INTERRUPTED = Symbol('interrupted')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function setup({timeoutMs, intervalMs, open = true} = {}) {
  const startedAt = performance.now()
  const canonical = await home.prepareMasterHome()

  // Provisioning: the durable master home the setup container binds — settled before Docker.
  report.section('provisioning')
  report.preparing(canonical)

  const name = home.authContainerName(canonical)
  const labels = home.authLabels(canonical)

  // Register signal -> abort before any Docker call (no pre-listener orphan window).
  const controller = new AbortController()
  // A newline on Ctrl-C: `^C` echoes no newline, so the next report line would run into it.
  const onAbort = () => {
    renderer.log.info('')
    controller.abort()
  }
  process.on('SIGINT', onAbort)
  process.on('SIGTERM', onAbort)

  let started = false
  let interrupted = false
  let error = null

  try {
    throwInterruptedIf(controller.signal)
    await assertNoExistingAuth(name, labels)
    throwInterruptedIf(controller.signal)

    report.section('starting')
    await report.buildingImage((onOutput) => docker.build({
      tag: home.AUTH_IMAGE_TAG,
      file: AGENT_DOCKERFILE,
      context: AGENT_CONTEXT,
      onOutput
    }))
    throwInterruptedIf(controller.signal)

    await docker.runDetached({args: runArgsFor(canonical, name, labels)})
    started = true

    const result = await report.startingAgent(() => dsh.pollDshToken({
      poll: async () => docker.containerLogs({name}),
      hasExited: async () => !(await containerRunning(name)),
      timeoutMs,
      intervalMs,
      signal: controller.signal
    }))

    if (result.kind === 'interrupted') throw INTERRUPTED
    if (result.kind === 'stopped') {
      throw new UserError(report.startupFailureText({
        reason: 'the setup container exited before printing its URL',
        error: result.error,
        logs: result.logs
      }))
    }
    if (result.kind === 'timeout') {
      throw new UserError(report.startupFailureText({
        reason: 'timed out waiting for the setup URL',
        error: result.error,
        logs: result.logs
      }))
    }

    const address = await docker.publishedPort({name, port: WEB_PORT})
    if (!address) {
      throw new UserError('could not read the published setup port')
    }
    const url = dsh.webUrl(address, result.token)
    report.ready(url, performance.now() - startedAt)

    // Raw mode turns Ctrl-C into a byte; a prompt interrupt aborts like a real SIGINT.
    if (open && browser.shouldAutoOpen()) {
      await browser.promptToOpen(url, {idleMs: 0, onInterrupt: () => controller.abort()})
      throwInterruptedIf(controller.signal)
    }

    // Keep the CLI alive until Ctrl-C or an unexpected container exit.
    while (!controller.signal.aborted && (await containerRunning(name))) {
      await sleep(250)
    }
    if (!controller.signal.aborted) {
      throw new UserError('the setup container exited unexpectedly')
    }
    // Intentional Ctrl-C after the URL printed: fall through to the success path.
  } catch (cause) {
    if (cause === INTERRUPTED) interrupted = true
    else error = cause
  } finally {
    process.removeListener('SIGINT', onAbort)
    process.removeListener('SIGTERM', onAbort)
  }

  // Clean up the container (if created) before reporting success, on every exit path.
  if (started) {
    try {
      await teardown(name)
    } catch (teardownCause) {
      if (error) report.cleanupWarning(name)
      else error = teardownCause // success/interrupt path: cleanup failure is the real problem
    }
  }

  if (error) throw error

  if (interrupted) {
    report.interrupted()
    return
  }

  report.stopped(canonical)
  await postflight(canonical)
  report.nextSteps()
}

// Throw the interruption sentinel when the signal has already aborted.
function throwInterruptedIf(signal) {
  if (signal?.aborted) throw INTERRUPTED
}

// Build the `docker run` args (spec §4.3); the setup entrypoint owns the dsh flags + bind.
export function runArgsFor(master, name, labels) {
  const labelArgs = Object.entries(labels).flatMap(([key, value]) => ['--label', `${key}=${value}`])

  return [
    '--init',
    '--name', name,
    ...labelArgs,
    '--entrypoint', '/usr/local/bin/setup-entrypoint.sh',
    '--workdir', CONTAINER_WORKDIR,
    '--env', `DSH_HOME=${CONTAINER_HOME}`,
    '--volume', `${master}:${CONTAINER_HOME}`,
    '--publish', `127.0.0.1::${WEB_PORT}`,
    home.AUTH_IMAGE_TAG
  ]
}

// Stop the setup container gracefully, force-remove as fallback, then verify it is gone.
async function teardown(name) {
  try {
    await docker.stop({name, timeout: 10})
  } catch {
    // Graceful stop failed (or already removed); fall through to forced removal.
  }
  try {
    await docker.remove({name})
  } catch (cause) {
    // "already in progress" and "not found" both mean the container is already going/gone.
    if (!isAlreadyGone(cause)) {
      throw new UserError(`failed to remove setup container "${name}": ${cause.message}`)
    }
  }
  // `rm --force` racing --rm auto-removal may leave the container visible briefly; wait.
  if (await containerGone(name)) {
    throw new UserError(`setup container "${name}" still exists after cleanup`)
  }
}

/* Has a named container fully disappeared from inspect? Polls a short bounded window so a
   still-in-flight `--rm` removal is not mistaken for a failed cleanup. */
async function containerGone(name) {
  for (let i = 0; i < 20; i++) {
    if (!(await inspectOne(name))) return false
    await sleep(50)
  }
  return true
}

// Inspect a named container: null when absent, raw object otherwise; failures become UserError.
async function inspectOne(name) {
  let raw
  try {
    raw = await docker.inspect({ids: [name]})
  } catch (cause) {
    if (isNotFound(cause)) return null
    throw new UserError(`could not inspect setup container "${name}": ${cause.message}`)
  }
  return JSON.parse(raw)[0] ?? null
}

// Is a named container currently running? Absent => false; inspection failure propagates.
async function containerRunning(name) {
  const info = await inspectOne(name)
  return info?.State?.Running === true
}

// A Docker CLI "no such object" is absence, not an error; everything else is a real failure.
function isNotFound(error) {
  const msg = String(error?.message ?? error ?? '')
  return /no such (object|container)/i.test(msg) || /\bnot found\b/i.test(msg)
}

/* Absence or in-flight removal: both mean the container no longer needs our cleanup. `--rm`
   auto-removal runs concurrently with an explicit `rm --force`, so the daemon may answer an
   explicit remove with "already in progress" while it is, in fact, completing the removal. */
function isAlreadyGone(error) {
  const msg = String(error?.message ?? error ?? '')
  return isNotFound(error) || /\balready in progress\b/i.test(msg)
}

// Fail fast on a name collision (auth-labelled duplicate/orphan vs unrelated container).
async function assertNoExistingAuth(name, expectedLabels) {
  const info = await inspectOne(name)
  if (!info) return

  const actual = info.Config?.Labels ?? {}
  const isOurs =
    actual[home.AUTH_LABEL] === expectedLabels[home.AUTH_LABEL] &&
    actual[home.AUTH_HOME_LABEL] === expectedLabels[home.AUTH_HOME_LABEL]

  if (isOurs) throw new UserError(report.duplicateAuthText(name))
  throw new UserError(report.nameCollisionText(name))
}

/*
 * Postflight (spec §4.6): never read credential values. Checks `profiles/` is a directory
 * and `.credentials.yaml` exists, is readable, is owner-only where modes are exposed, and is
 * manageable by the invoking user; warns (not fail) when setup looks incomplete.
 */
async function postflight(master) {
  const credentialsPath = join(master, '.credentials.yaml')
  const profilesPath = join(master, 'profiles')

  let hasProfiles = false
  let hasCredentials = false
  try {
    hasProfiles = (await stat(profilesPath)).isDirectory()
  } catch {
    // no profiles dir — setup incomplete; warn below.
  }
  try {
    await access(credentialsPath, constants.R_OK)
    const cred = await stat(credentialsPath)
    hasCredentials = cred.isFile()
    // Owner-only (0600) where the host exposes POSIX modes; the invoking user must manage it.
    if (process.platform !== 'win32' && (cred.mode & 0o077) !== 0) {
      hasCredentials = false
    }
  } catch {
    // missing/unreadable credentials — setup incomplete; warn below.
  }

  report.postflight({hasProfiles, hasCredentials})
}
