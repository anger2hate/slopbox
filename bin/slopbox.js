#!/usr/bin/env node

import {Command} from 'commander'

import {up, down, list, reset, status, setup, git, shell, logs, showHelp} from '#runner/actions/index.js'
import {
  log,
  output,
  setVerbosity,
  setSilent,
  setColorMode,
  getVerbosity
} from '#runner/util/renderer.js'
import {UserError} from '#runner/util/user-error.js'

const VERSION = '0.1.0'

// Environment-derived verbosity policy; the command line overrides both (spec §1.2).
const envVerbose = Math.max(0, Math.min(2, Number(process.env.SLOPBOX_VERBOSE) || 0))
const envQuiet = process.env.SLOPBOX_QUIET === '1'

function buildProgram() {
  const program = new Command()

  program
    .name('slopbox')
    .description('Give a folder to a sandboxed dsh agent.')
    .version(VERSION)
    .allowExcessArguments(false)
    .option('-s, --silent', 'suppress progress, spinners, and informational frames')
    .option('-v, --verbose', 'verbose diagnostics (repeat for stack traces)', (_, total) => total + 1, 0)
    .option('--color <mode>', 'color policy: auto, always, or never', 'auto')

  // Commander writes help/version to stdout and usage errors to stderr via the renderer (spec §1.1).
  program.configureOutput({
    writeOut: (str) => output.raw(str),
    writeErr: (str) => log.raw(str)
  })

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
    .option('--no-open', 'do not open the agent UI in the browser')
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
    .command('reset')
    .description('remove the agent and slopbox store for a box')
    .argument('[scope]', 'what to reset: docker, workdir, or omit for everything')
    .option('--path <path>', 'path of the box (defaults to the current directory)', '.')
    .allowExcessArguments(false)
    .action(reset)

  program
    .command('list')
    .description('list all boxes on this machine')
    .option('-a, --all', 'include stopped boxes')
    .option('-q, --quiet', 'print one box name per line')
    .allowExcessArguments(false)
    .action(list)

  program
    .command('setup')
    .description('start a temporary dsh setup UI to configure providers and credentials')
    .option('--no-open', 'do not open the setup UI in the browser')
    .allowExcessArguments(false)
    .action(setup)

  program
    .command('git')
    .description('run git in the box workdir (passthrough)')
    .argument('[args...]', 'git arguments')
    .option('--path <path>', 'path of the box (defaults to the current directory)', '.')
    .allowUnknownOption(true)
    .allowExcessArguments(false)
    .action(git)

  program
    .command('shell')
    .description('open an interactive shell in a running container')
    .argument('[service]', 'service: agent (default) or guard', undefined)
    .option('--path <path>', 'path of the box (defaults to the current directory)', '.')
    .allowExcessArguments(false)
    .action(shell)

  program
    .command('logs')
    .description('capture or follow a running container\'s logs')
    .argument('[service]', 'service: agent (default) or guard', undefined)
    .option('--path <path>', 'path of the box (defaults to the current directory)', '.')
    .option('-f, --follow', 'follow the log output', false)
    .allowExcessArguments(false)
    .action(logs)

  // Resolve the global verbosity/color policy before any action runs (spec §1.2).
  program.hook('preAction', (_thisCommand, actionCommand) => {
    const opts = actionCommand.optsWithGlobals()
    const cliVerbose = opts.verbose > 0
    const cliSilent = opts.silent === true

    // Conflicting explicit verbosity flags are a usage error, not an order-dependent choice.
    if (cliVerbose && cliSilent) {
      throw new UserError('--silent and --verbose are mutually exclusive')
    }

    const verbose = cliVerbose ? opts.verbose : envVerbose
    const silent = cliSilent ? true : (cliVerbose ? false : envQuiet)

    setVerbosity(verbose)
    setSilent(silent)
    setColorMode(opts.color === 'always' || opts.color === 'never' ? opts.color : 'auto')
  })

  return program
}

function run(argv = process.argv) {
  return buildProgram().parseAsync(argv)
}

run().catch((cause) => {
  const isUser = cause instanceof UserError
  log.error(cause?.message ?? String(cause))
  // Unexpected errors surface a stack only at verbosity ≥ 2 (spec §4).
  if (!isUser && getVerbosity() >= 2 && cause?.stack) {
    log.raw(cause.stack)
  }
  process.exitCode = 1
})
