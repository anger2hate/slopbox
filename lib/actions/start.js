import {SERVICE, RELAY_PORT, up, hostPort, waitForToken, followLogs} from '#lib/compose.js'
import {resolvePath, isDirectory} from '#lib/util/path.js'

// `slopbox start [path] [--logs]` — build and start the agent stack, then
// print the working GUI URL. The resolved box path travels as SLOPBOX_PATH
// so docker-compose.yml can interpolate it into the workspace mount once
// dir/repo mode lands.
export async function start(path, {logs = false} = {}) {
  const box = resolvePath(path)
  if (!isDirectory(box)) {
    throw new Error(`slopbox: no directory at ${box}`)
  }

  console.log(`starting agent on ${box}`)

  const env = {...process.env, SLOPBOX_PATH: box}
  await up(env)

  // Where the GUI actually lives on the host, e.g. 127.0.0.1:52186.
  const host = await hostPort(env)
  if (!host) {
    console.error(`up: the container is up but port ${RELAY_PORT} is not published.`)
    console.error(`    check: docker compose ps && docker compose logs ${SERVICE}`)
    process.exitCode = 1
    return
  }

  // dsh prints its URL line (with token) some time after boot — on a cold
  // start this can take well over 30s, so wait up to 90s.
  console.log('waiting for dsh to print its URL (up to 90s on a cold boot) ...')
  const token = await waitForToken({env})

  // The URL is the deliverable — exit right after printing it so it stays
  // the last thing on screen. --logs opts into tailing the agent after.
  console.log()
  if (token) {
    console.log(`  agent UI : http://${host}/?token=${token}`)
  } else {
    console.log(`  agent UI : http://${host}/?token=<not printed yet>`)
    console.log('              no dsh web: line found — dsh may still be booting.')
    console.log(`              check: docker compose logs ${SERVICE}`)
    console.log('              or simply re-run this command once it\'s up (it\'s quick).')
  }
  console.log()
  console.log(`  logs     : docker compose logs -f ${SERVICE}   (Ctrl-C keeps it running)`)
  console.log('  stop     : docker compose down')
  console.log()

  if (!logs) return

  const {code, signal} = await followLogs(env)
  if (signal) return // interrupted (Ctrl-C); leave the exit code as-is
  process.exitCode = code ?? 1
}
