import {Command} from 'commander'
import {describe, expect, it, vi} from 'vitest'

import {showHelp} from '#runner/actions/help.js'

function buildProgram() {
  const program = new Command()
  program
    .name('slopbox')
    .description('Give a folder to a sandboxed dsh agent.')
  program.command('start').description('start the agent')
  program.command('stop').description('stop the agent')
  return program
}

describe('showHelp', () => {
  it('prints general help when no command is named', () => {
    const lines = []
    const out = (line) => lines.push(line)
    const errors = []
    const error = vi.spyOn(console, 'error').mockImplementation((msg) => errors.push(msg))

    try {
      showHelp(undefined, buildProgram(), {out})
    } finally {
      error.mockRestore()
    }

    expect(lines.join('\n')).toContain('Usage: slopbox')
    expect(lines.join('\n')).toContain('start the agent')
    expect(errors).toEqual([])
  })

  it('prints the named command\'s help', () => {
    const lines = []
    const out = (line) => lines.push(line)

    showHelp('start', buildProgram(), {out})

    expect(lines.join('\n')).toContain('slopbox start')
    expect(lines.join('\n')).toContain('start the agent')
  })

  it('flags an unknown command and falls back to general help', () => {
    const lines = []
    const out = (line) => lines.push(line)
    const errors = []
    const error = vi.spyOn(console, 'error').mockImplementation((msg) => errors.push(msg))

    try {
      showHelp('bogus', buildProgram(), {out})
    } finally {
      error.mockRestore()
    }

    expect(errors[0]).toContain('no help for unknown command "bogus"')
    expect(lines.join('\n')).toContain('Usage: slopbox')
  })
})
