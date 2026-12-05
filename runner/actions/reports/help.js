import {log, output} from '#runner/util/renderer.js'

export function unknownCommand(command) {
  log.error(`no help for unknown command "${command}"`)
}

export function commandHelp(command) {
  output.raw(command.helpInformation())
}

export function generalHelp(program) {
  output.raw(program.helpInformation())
}
