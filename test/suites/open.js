import {describe, expect, it, vi} from 'vitest'

import {shouldAutoOpen, openCommand, openUrl} from '#runner/wrappers/open.js'
import {log} from '#runner/util/renderer.js'

/* The host-side "open in browser" decision + transport (spec §4: interactive local TTY only). */

describe('shouldAutoOpen', () => {
  it('opens on a local interactive TTY', () => {
    expect(shouldAutoOpen({tty: true, env: {}})).toBe(true)
  })

  it('stays closed when stdout is piped (no TTY)', () => {
    expect(shouldAutoOpen({tty: false, env: {}})).toBe(false)
  })

  it('stays closed over SSH even with a TTY', () => {
    expect(shouldAutoOpen({tty: true, env: {SSH_TTY: '/dev/pts/0'}})).toBe(false)
    expect(shouldAutoOpen({tty: true, env: {SSH_CONNECTION: '1.2.3.4 5.6.7.8'}})).toBe(false)
  })

  it('honors the SLOPBOX_OPEN escape hatch in either direction', () => {
    expect(shouldAutoOpen({tty: false, env: {SLOPBOX_OPEN: '1'}})).toBe(true)
    expect(shouldAutoOpen({tty: true, env: {SLOPBOX_OPEN: '0'}})).toBe(false)
  })
})

describe('openCommand', () => {
  it('uses `open` on macOS', () => {
    expect(openCommand({platform: 'darwin'}).command).toBe('open')
  })

  it('uses cmd start on Windows', () => {
    const {command, args} = openCommand({platform: 'win32', env: {COMSPEC: 'cmd.exe'}})
    expect(command).toBe('cmd.exe')
    expect(args).toEqual(['/c', 'start', '""'])
  })

  it('uses xdg-open elsewhere', () => {
    expect(openCommand({platform: 'linux'}).command).toBe('xdg-open')
  })
})

describe('openUrl', () => {
  it('calls the opener with the command, args, and URL', async () => {
    const calls = []
    await openUrl('http://x/?token=t', {
      opener: async (cmd, args, url) => { calls.push([cmd, args, url]) }
    })
    expect(calls).toHaveLength(1)
    expect(calls[0][2]).toBe('http://x/?token=t')
  })

  it('resolves false (no throw) when the opener fails', async () => {
    const result = await openUrl('http://x/?token=t', {
      opener: async () => { throw new Error('no display') }
    })
    expect(result).toBe(false)
  })

  it('warns when the opener reports failure without throwing', async () => {
    const warning = vi.spyOn(log, 'warn').mockImplementation(() => {})
    try {
      const result = await openUrl('http://x/?token=t', {
        opener: async () => ({failed: true, message: 'exit 1'})
      })

      expect(result).toBe(false)
      expect(warning).toHaveBeenCalledWith(expect.stringContaining('could not open a browser automatically'))
    } finally {
      warning.mockRestore()
    }
  })
})
