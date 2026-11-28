// git-like help. `showHelp` delegates to the commander Command owning the verb.
import * as report from '#runner/actions/reports/help.js'

export function showHelp(command, program) {
  if (command) {
    const target = program.commands.find((cmd) => cmd.name() === command)
    if (!target) {
      report.unknownCommand(command)
      report.generalHelp(program)
      process.exitCode = 1
      return
    }
    report.commandHelp(target)
    return
  }

  report.generalHelp(program)
}
