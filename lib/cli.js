import {Command} from 'commander'

// Stub command handlers. Each handler exists only to wire up the CLI surface
// described in the README; the actual behavior is not implemented yet.
// They all return/resolve without side effects.

function resolvePath(value) {
  return value
}

export function buildProgram() {
  const program = new Command()

  program
    .name('slopbox')
    .description('Give a folder to a sandboxed dsh agent.')
    .version('0.1.0')
    // Fail fast on stray operands instead of silently dropping them, so a
    // typo like `slopbox ~/repo staus` doesn't launch on a nonsense path.
    .allowExcessArguments(false)

  // Explicit help command so `slopbox help` and `slopbox help status` behave
  // git-like, and so `help` is visible to the isVerb check in run().
  program
    .command('help')
    .description('display help for a command')
    .argument('[command]', 'command to show help for')
    .allowExcessArguments(false)
    .action((command) => {
      // Stubbed: real per-command help output lands when the commands do.
      console.error('help (not implemented)')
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

export function run(argv = process.argv) {
  const program = buildProgram()

  // `slopbox [path]` is the launch shortcut: the first argument is treated as
  // a verb only when it names a known command; anything else is a path that
  // launches (or resumes) the agent.
  const first = argv[2]
  const isVerb = program.commands.some((command) => command.name() === first)

  if (!isVerb) {
    program
      .argument('[path]', 'path to launch the agent on', '.')
      .allowExcessArguments(false)
      .action((path) => {
        console.error(`launch: ${resolvePath(path)} (not implemented)`)
      })
  }

  return program.parseAsync(argv)
}
