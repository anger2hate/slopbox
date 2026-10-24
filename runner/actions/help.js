// git-like help. `showHelp` delegates to the commander Command owning the verb.
import {out as logOut} from '#runner/util/logger.js'

export function showHelp(command, program, {out = logOut} = {}) {
  if (command) {
    const target = program.commands.find((cmd) => cmd.name() === command)
    if (!target) {
      console.error(`slopbox: no help for unknown command "${command}"`)
      out(program.helpInformation())
      process.exitCode = 1
      return
    }
    out(target.helpInformation())
    return
  }

  out(program.helpInformation())
}
