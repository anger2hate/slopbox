import {err, out} from '#runner/util/logger.js'

export function unknownCommand(command) {
  err(`slopbox: no help for unknown command "${command}"`)
}

export function commandHelp(command) {
  out(command.helpInformation())
}

export function generalHelp(program) {
  out(program.helpInformation())
}
