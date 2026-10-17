#!/usr/bin/env node

import {spawn} from 'node:child_process'
import {statSync} from 'node:fs'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {Command} from 'commander'
const upSh = fileURLToPath(new URL('./up.sh', import.meta.url))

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
// Start the agent stack by delegating to bin/up.sh: it builds, starts, and
// prints the host URL. The resolved box path travels as SLOPBOX_PATH so
// docker-compose.yml can interpolate it into the workspace mount once
// dir/repo mode lands.
function runUp(box, {logs = false} = {}) {
  return new Promise((finish, reject) => {
    const args = logs ? [upSh, '--logs'] : [upSh]
    const child = spawn('sh', args, {
      stdio: 'inherit',
      env: {...process.env, SLOPBOX_PATH: box}
    })
    child.on('error', reject)
    child.on('close', (code) => {
      process.exitCode = code ?? 1
      finish()
    })
  })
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
