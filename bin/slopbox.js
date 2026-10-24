#!/usr/bin/env node

import {Command} from 'commander'

import {start} from '#runner/actions/start.js'
import {stop} from '#runner/actions/stop.js'
import {list} from '#runner/actions/list.js'
import {clear} from '#runner/actions/clear.js'
import {status} from '#runner/actions/status.js'
import {showHelp} from '#runner/actions/help.js'
import {error, out} from '#runner/util/logger.js'

function buildProgram() {
  const program = new Command()

  program
    .name('slopbox')
    .description('Give a folder to a sandboxed dsh agent.')
    .version('0.1.0')
    .allowExcessArguments(false)

  program
    .command('help')
    .description('display help for a command')
    .argument('[command]', 'command to show help for')
    .allowExcessArguments(false)
    .action((command, _options, cmd) => {
      showHelp(command, cmd.parent)
    })

  program
    .command('start')
    .description('start the agent (resume if one already exists)')
    .option('--path <path>', 'path of the box (defaults to the current directory)', '.')
    .option('--logs', 'follow the agent\'s output after the URL prints')
    .allowExcessArguments(false)
    .action(start)

  program
    .command('status')
    .description('show the session, mode, mounted scope, and config')
    .option('--path <path>', 'path of the box (defaults to the current directory)', '.')
    .allowExcessArguments(false)
    .action(status)

  program
    .command('stop')
    .description('stop the agent')
    .option('--path <path>', 'path of the box (defaults to the current directory)', '.')
    .allowExcessArguments(false)
    .action(stop)

  program
    .command('clear')
    .description('remove the agent and slopbox state for a box')
    .argument('[scope]', 'what to clear: docker, agent-repo, or omit for everything')
    .option('--path <path>', 'path of the box (defaults to the current directory)', '.')
    .allowExcessArguments(false)
    .action(clear)

  program
    .command('list')
    .description('list all boxes on this machine')
    .option('-a, --all', 'include stopped boxes')
    .option('-q, --quiet', 'print one box name per line')
    .allowExcessArguments(false)
    .action(list)

  return program
}

function run(argv = process.argv) {
  out()
  return buildProgram().parseAsync(argv)
}

run().catch((err) => {
  error(err)
  process.exitCode = 1
})
