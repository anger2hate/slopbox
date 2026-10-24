import {Command} from 'commander'
import {beforeEach, describe, expect, it} from 'vitest'

import {showHelp} from '#runner/actions/help.js'
import {setError, setOutput} from '#runner/util/logger.js'

function buildProgram() {
  const program = new Command()
  program
    .name('slopbox')
    .description('Give a folder to a sandboxed dsh agent.')
  program.command('start').description('start the agent')
  program.command('stop').description('stop the agent')
  return program
}

let lines
let errors

describe('showHelp', () => {
  beforeEach(() => {
    lines = []
    errors = []
    setOutput((...args) => lines.push(...args))
    setError((...args) => errors.push(...args))
  })

  it('prints general help when no command is named', () => {
    showHelp(undefined, buildProgram())

    expect(lines.join('\n')).toContain('Usage: slopbox')
    expect(lines.join('\n')).toContain('start the agent')
    expect(errors).toEqual([])
  })

  it('prints the named command\'s help', () => {
    showHelp('start', buildProgram())

    expect(lines.join('\n')).toContain('slopbox start')
    expect(lines.join('\n')).toContain('start the agent')
  })

  it('flags an unknown command and falls back to general help', () => {
    showHelp('bogus', buildProgram())

    expect(errors[0]).toContain('no help for unknown command "bogus"')
    expect(lines.join('\n')).toContain('Usage: slopbox')
  })
})
