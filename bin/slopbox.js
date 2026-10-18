#!/usr/bin/env node

import {statSync} from 'node:fs'
import {resolve} from 'node:path'
import {Command} from 'commander'

import {SERVICE, RELAY_PORT, up, hostPort, waitForToken, followLogs} from '#lib/index.js'

function resolvePath(value) {
  return resolve(value)
}
function isDirectory(value) {
  try {
    return statSync(value).isDirectory()
  } catch {
    return false
  }
}
// Builds and starts the agent stack, then prints the host URL. The resolved
// box path travels as SLOPBOX_PATH so docker-compose.yml can interpolate it
// into the workspace mount once dir/repo mode lands.
async function runUp(box, {logs = false} = {}) {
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
  // the last thing on screen. --logs opts into tailing the agent afterwards.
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

  if (logs) {
    const {code, signal} = await followLogs(env)
    if (signal) return // interrupted (Ctrl-C); leave the exit code as-is
    process.exitCode = code ?? 1
  }
}

function buildProgram() {
  const program = new Command()

  program
    .name('slopbox')
    .description('Give a folder to a sandboxed dsh agent.')
    .version('0.1.0')
    .allowExcessArguments(false)

  // Explicit help command so `slopbox help` behaves git-like.
  program
    .command('help')
    .description('display help for a command')
    .argument('[command]', 'command to show help for')
    .allowExcessArguments(false)
    .action((command) => {
      console.error('help (not implemented)')
    })

  program
    .command('start')
    .description('start the agent (resume if one already exists)')
    .argument('[path]', 'path to launch the agent on', '.')
    .option('--logs', 'follow the agent\'s output after the URL prints')
    .allowExcessArguments(false)
    .action(async (path, options) => {
      const box = resolvePath(path)
      if (!isDirectory(box)) {
        throw new Error(`slopbox: no directory at ${box}`)
      }
      console.log(`starting agent on ${box}`)
      await runUp(box, {logs: options.logs})
    })

  program
    .command('status')
    .description('show the session, mode, mounted scope, and config')
    .argument('[path]', 'path of the box', '.')
    .action((path) => {
      console.error(`status: ${resolvePath(path)} (not implemented)`)
    })

  program
    .command('logs')
    .description('tail the agent\'s output')
    .argument('[path]', 'path of the box', '.')
    .action((path) => {
      console.error(`logs: ${resolvePath(path)} (not implemented)`)
    })

  program
    .command('stop')
    .description('stop the agent')
    .argument('[path]', 'path of the box', '.')
    .action((path) => {
      console.error(`stop: ${resolvePath(path)} (not implemented)`)
    })

  program
    .command('rm')
    .description('delete the agent and its session')
    .argument('[path]', 'path of the box', '.')
    .action((path) => {
      console.error(`rm: ${resolvePath(path)} (not implemented)`)
    })

  program
    .command('list')
    .description('list all boxes on this machine')
    .action(() => {
      console.error('list (not implemented)')
    })

  return program
}

function run(argv = process.argv) {
  console.log()
  return buildProgram().parseAsync(argv)
}

run().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
