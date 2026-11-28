import * as logger from '#runner/util/logger.js'

export function unknownCommand(command) {
  logger.err(`slopbox: no help for unknown command "${command}"`)
}

export function commandHelp(command) {
  logger.out(command.helpInformation())
}

export function generalHelp(program) {
  logger.out(program.helpInformation())
}
