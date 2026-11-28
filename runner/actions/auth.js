import {access, stat} from 'node:fs/promises'
import {constants} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'

import * as home from '#runner/agent/home.js'
import * as dsh from '#runner/agent/dsh.js'
import * as docker from '#runner/wrappers/docker.js'
import * as report from '#runner/actions/reports/auth.js'
import {UserError} from '#runner/util/user-error.js'

/* The thin lifecycle controller for `slopbox auth` (spec §7): prepare the master home,
   build the pinned setup image, run dsh Web as a non-root, loopback-only setup container,
   discover the token, wait for Ctrl-C, then clean up while preserving the host home. */

const AGENT_DOCKERFILE = fileURLToPath(new URL('../../docker/agent/Dockerfile', import.meta.url))
const AGENT_CONTEXT = fileURLToPath(new URL('../../docker/agent/', import.meta.url))

// The container-resident dsh Web listen patch + exposed port (already in the image).
const CONTAINER_PATCH = '/usr/local/etc/slopbox.patch.yaml'
const WEB_PORT = 3080

// Container-side mount point for the whole master home and a writable, non-project HOME.
const CONTAINER_HOME = '/dsh-home'
const CONTAINER_WORKDIR = '/tmp'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function auth({timeoutMs, intervalMs} = {}) {
  const master = home.masterHome()
  await home.prepareMasterHome(master)
  report.preparing(master)

  const name = home.authContainerName(master)
  const labels = home.authLabels(master)

  await assertNoExistingAuth(name)

  report.building()
  await docker.build({tag: home.AUTH_IMAGE_TAG, file: AGENT_DOCKERFILE, context: AGENT_CONTEXT})

  report.starting()
  const runArgs = runArgsFor(master, name, labels)
  await docker.runDetached({args: runArgs})

  return runSetup({master, name, timeoutMs, intervalMs})
}

/*
 * Run the setup loop from container creation onward: discover the token (or report a
 * startup failure), then keep the foreground CLI alive until an intentional Ctrl-C or an
 * unexpected exit. `finally` guarantees cleanup while the host home is preserved.
 */
async function runSetup({master, name, timeoutMs, intervalMs}) {
  const stop = async () => {
    try {
      await docker.stop({name, timeout: 10})
    } catch {
      // `--rm` removes a stopped container; a stop failure must not hide the primary error.
    }
  }

  let interruptedBySignal = false
  const onSignal = () => { interruptedBySignal = true }
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)

  try {
    const poll = async () => docker.containerLogs({name})
    const hasExited = async () => !(await running(name))

    const result = await dsh.pollDshToken({poll, hasExited, timeoutMs, intervalMs})

    if (result.kind === 'stopped') {
      throw new UserError('slopbox: the setup container exited before printing its URL')
    }
    if (result.kind === 'timeout') {
      throw new UserError('slopbox: timed out waiting for the setup URL')
    }

    const address = await docker.publishedPort({name, port: WEB_PORT})
    if (!address) {
      throw new UserError('slopbox: could not read the published setup port')
    }
    report.ready(address, result.token)

    // Keep the CLI alive until Ctrl-C or an unexpected container exit.
    while (!interruptedBySignal && (await running(name))) {
      await sleep(250)
    }

    if (!interruptedBySignal) {
      throw new UserError('slopbox: the setup container exited unexpectedly')
    }

    report.stopped(master)
    await postflight(master)
    report.nextSteps()
  } finally {
    process.removeListener('SIGINT', onSignal)
    process.removeListener('SIGTERM', onSignal)
    await stop()
  }
}

// Build the `docker run` argument list per spec §4.3 (non-root, loopback-only, no DinD/socket).
export function runArgsFor(master, name, labels) {
  const uid = process.getuid?.()
  const gid = process.getgid?.()
  if (uid == null || gid == null) {
    throw new UserError('slopbox: auth requires a POSIX host (host-native Windows is unsupported)')
  }

  const labelArgs = Object.entries(labels).flatMap(([key, value]) => ['--label', `${key}=${value}`])

  return [
    '--init',
    '--name', name,
    ...labelArgs,
    '--entrypoint', 'dsh',
    '--user', `${uid}:${gid}`,
    '--workdir', CONTAINER_WORKDIR,
    '--env', `DSH_HOME=${CONTAINER_HOME}`,
    '--env', `HOME=${CONTAINER_WORKDIR}`,
    '--volume', `${master}:${CONTAINER_HOME}`,
    '--publish', `127.0.0.1::${WEB_PORT}`,
    '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges',
    home.AUTH_IMAGE_TAG,
    '--profile', 'web',
    '--patch', CONTAINER_PATCH,
    '--no-open'
  ]
}

// Is a named container currently running? inspect failure (missing container) => false.
async function running(name) {
  try {
    const raw = await docker.inspect({ids: [name]})
    const info = JSON.parse(raw)[0]
    return info?.State?.Running === true
  } catch {
    return false
  }
}

// Fail fast when a setup container for this master path already exists (spec §5/§4.5).
async function assertNoExistingAuth(name) {
  let exists = false
  try {
    const raw = await docker.inspect({ids: [name]})
    exists = JSON.parse(raw).length > 0
  } catch {
    // inspect failed (no such container) — nothing to guard against.
  }
  if (exists) throw new UserError(report.duplicateAuthText(name))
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
