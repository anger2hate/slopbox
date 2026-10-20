#!/usr/bin/env node

import {Command} from 'commander'

import {resolvePath} from '#runner/util/path.js'
import {start} from '#runner/actions/start.js'
import {stop} from '#runner/actions/stop.js'
import {list} from '#runner/actions/list.js'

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
    .action(start)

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
    .action(stop)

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
    .option('-a, --all', 'include stopped boxes')
    .option('-q, --quiet', 'print one box name per line')
    .action(list)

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
