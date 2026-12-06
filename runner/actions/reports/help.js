import * as renderer from '#runner/util/renderer.js'

export function unknownCommand(command) {
  renderer.log.error(`no help for unknown command "${command}"`)
}

export function commandHelp(command) {
  renderer.output.raw(command.helpInformation())
}

export function generalHelp(program) {
  renderer.output.raw(program.helpInformation())
}
