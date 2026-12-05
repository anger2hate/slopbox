#!/usr/bin/env node

import {Command} from 'commander'

import {up, down, list, clear, status, auth, git, showHelp} from '#runner/actions/index.js'
import {err, out} from '#runner/util/logger.js'
import {UserError} from '#runner/util/user-error.js'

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
    .command('up')
    .description('start the agent (resume if one already exists)')
    .option('--path <path>', 'path of the box (defaults to the current directory)', '.')
    .option('--mode <mode>', 'declare the workdir mode (dir | repo) for a non-repo directory')
    .option('--logs', 'follow the agent\'s output after the URL prints')
    .allowExcessArguments(false)
    .action(up)

  program
    .command('status')
    .description('show the session, mode, mounted scope, and config')
    .option('--path <path>', 'path of the box (defaults to the current directory)', '.')
    .allowExcessArguments(false)
    .action(status)

  program
    .command('down')
    .description('tear down the agent')
    .option('--path <path>', 'path of the box (defaults to the current directory)', '.')
    .allowExcessArguments(false)
    .action(down)

  program
    .command('clear')
    .description('remove the agent and slopbox store for a box')
    .argument('[scope]', 'what to clear: docker, workdir, or omit for everything')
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

  program
    .command('auth')
    .description('start a temporary dsh setup UI to configure providers and credentials')
    .allowExcessArguments(false)
    .action(auth)

  program
    .command('git')
    .description('run git in the box workdir (passthrough)')
    .argument('[args...]', 'git arguments')
    .option('--path <path>', 'path of the box (defaults to the current directory)', '.')
    .allowUnknownOption(true)
    .allowExcessArguments(false)
    .action(git)

  return program
}

function run(argv = process.argv) {
  out()
  return buildProgram().parseAsync(argv)
}

run().catch((cause) => {
  err(cause instanceof UserError ? cause.message : cause)
  process.exitCode = 1
})
