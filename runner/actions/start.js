import {SERVICE, RELAY_PORT, COMPOSE_FILE, projectName, up, hostPort, waitForToken, followLogs} from '#runner/lib/compose.js'
import {resolvePath, isDirectory} from '#runner/util/path.js'
import {resolveMode, mountSource, ensureRepoClone, containerWorkdir} from '#runner/lib/mode.js'

// `slopbox start [--path <path>] [--logs]` — resolve the box (mode + what
// gets mounted), build and start its agent stack, then print the working
// GUI URL. The box defaults to the current directory; `--path` overrides it.
// The resolved box travels as SLOPBOX_PATH / SLOPBOX_MOUNT /
// SLOPBOX_WORKDIR so docker/compose.yml can interpolate the workspace
// mount and the container's working directory.
export async function start({path = '.', logs = false} = {}) {
  const box = resolvePath(path)
  if (!isDirectory(box)) {
    throw new Error(`slopbox: no directory at ${box}`)
  }

  const mode = await resolveMode(box)
  const mount = mode === 'repo' ? await ensureRepoClone(box) : mountSource(box, mode)
  const workdir = containerWorkdir(box)

  console.log(`starting agent on ${box}`)
  if (mode === 'repo') {
    console.log(`  → repo mode — working on a clone at ${mount} (mounted at ${workdir})`)
  } else {
    console.log(`  → dir mode — mounting ${mount} directly at ${workdir} (read + write)`)
  }

  const project = projectName(box)
  // The full `docker compose` prefix for hints, so they work when pasted
  // from any directory (the compose file lives at docker/compose.yml).
  const compose = `docker compose -f ${COMPOSE_FILE} -p ${project}`
  const env = {
    ...process.env,
    SLOPBOX_PATH: box,
    SLOPBOX_MODE: mode,
    SLOPBOX_MOUNT: mount,
    SLOPBOX_WORKDIR: workdir
  }
  const opts = {env, project}

  await up(opts)

  // Where the GUI actually lives on the host, e.g. 127.0.0.1:52186.
  const host = await hostPort(opts)
  if (!host) {
    console.error(`up: the container is up but port ${RELAY_PORT} is not published.`)
    console.error(`    check: ${compose} ps && ${compose} logs ${SERVICE}`)
    process.exitCode = 1
    return
  }

  // dsh prints its URL line (with token) some time after boot — on a cold
  // start this can take well over 30s, so wait up to 90s.
  console.log('waiting for dsh to print its URL (up to 90s on a cold boot) ...')
  const token = await waitForToken(opts)

  // The URL is the deliverable — exit right after printing it so it stays
  // the last thing on screen. --logs opts into tailing the agent after.
  console.log()
  if (token) {
    console.log(`  agent UI : http://${host}/?token=${token}`)
  } else {
    console.log(`  agent UI : http://${host}/?token=<not printed yet>`)
    console.log('              no dsh web: line found — dsh may still be booting.')
    console.log(`              check: ${compose} logs ${SERVICE}`)
    console.log('              or simply re-run this command once it\'s up (it\'s quick).')
  }
  console.log()
  console.log(`  logs     : ${compose} logs -f ${SERVICE}   (Ctrl-C keeps it running)`)
  console.log(`  stop     : ${compose} down`)
  console.log()

  if (!logs) return

  const {code, signal} = await followLogs(opts)
  if (signal) return // interrupted (Ctrl-C); leave the exit code as-is
  process.exitCode = code ?? 1
}
