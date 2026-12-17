import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {EventEmitter} from 'node:events'

import {shouldAutoOpen, openCommand, openUrl, promptToOpen} from '#runner/wrappers/open.js'
import {log} from '#runner/util/renderer.js'
import * as renderer from '#runner/util/renderer.js'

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

describe('promptToOpen', () => {
  // A minimal TTY-stand-in with just enough stream surface for the prompt path.
  const fakeStdin = () => {
    const emitter = new EventEmitter()
    emitter.isTTY = true
    emitter.setRawMode = vi.fn()
    emitter.resume = vi.fn()
    emitter.pause = vi.fn()
    emitter.off = emitter.removeListener.bind(emitter)
    return emitter
  }

  let started
  let stopped
  beforeEach(() => {
    started = vi.spyOn(renderer, 'startSpinner').mockReturnValue({text: ''})
    stopped = vi.spyOn(renderer, 'stopSpinner').mockImplementation(() => {})
  })
  afterEach(() => {
    started.mockRestore()
    stopped.mockRestore()
  })

  it('opens directly without a prompt when stdin is not a TTY', async () => {
    const calls = []
    const stdin = {
      isTTY: false,
      on: vi.fn(), off: vi.fn(), resume: vi.fn()
    }
    const result = await promptToOpen('http://x/?token=t', {
      opener: async (cmd, args, url) => { calls.push(url) },
      stdin
    })

    expect(result).toBe(true)
    expect(calls).toEqual(['http://x/?token=t'])
    expect(stdin.resume).not.toHaveBeenCalled()
  })

  it('opens on ENTER and restores raw mode', async () => {
    const stdin = fakeStdin()
    let opened
    const promise = promptToOpen('http://x/?token=t', {
      opener: async (_c, _a, url) => { opened = url },
      stdin
    })

    stdin.emit('data', Buffer.from('\r'))
    await promise

    expect(opened).toBe('http://x/?token=t')
    expect(stdin.setRawMode).toHaveBeenLastCalledWith(false)
  })

  it('does not open on Esc', async () => {
    const stdin = fakeStdin()
    let opened = false
    const promise = promptToOpen('http://x/?token=t', {
      opener: async () => { opened = true },
      stdin
    })

    stdin.emit('data', Buffer.from('\u001b'))
    await promise

    expect(opened).toBe(false)
    expect(stdin.setRawMode).toHaveBeenLastCalledWith(false)
  })

  it('does not open on Ctrl-C', async () => {
    const stdin = fakeStdin()
    let opened = false
    const promise = promptToOpen('http://x/?token=t', {
      opener: async () => { opened = true },
      stdin
    })

    stdin.emit('data', Buffer.from('\u0003'))
    await promise

    expect(opened).toBe(false)
    expect(stdin.setRawMode).toHaveBeenLastCalledWith(false)
  })

  it('invokes onInterrupt on Ctrl-C instead of opening', async () => {
    const stdin = fakeStdin()
    let opened = false
    let interrupted = false
    const promise = promptToOpen('http://x/?token=t', {
      opener: async () => { opened = true },
      onInterrupt: () => { interrupted = true },
      stdin
    })

    stdin.emit('data', Buffer.from('\u0003'))
    await promise

    expect(opened).toBe(false)
    expect(interrupted).toBe(true)
    expect(stdin.setRawMode).toHaveBeenLastCalledWith(false)
  })

  it('dismisses without interrupting on Ctrl-D', async () => {
    const stdin = fakeStdin()
    let opened = false
    let interrupted = false
    const promise = promptToOpen('http://x/?token=t', {
      opener: async () => { opened = true },
      onInterrupt: () => { interrupted = true },
      stdin
    })

    stdin.emit('data', Buffer.from('\u0004'))
    await promise

    expect(opened).toBe(false)
    expect(interrupted).toBe(false)
    expect(stdin.setRawMode).toHaveBeenLastCalledWith(false)
  })

  it('skips opening after the idle timeout', async () => {
    vi.useFakeTimers()
    try {
      const stdin = fakeStdin()
      let opened = false
      const promise = promptToOpen('http://x/?token=t', {
        opener: async () => { opened = true },
        stdin,
        idleMs: 15000
      })

      vi.advanceTimersByTime(15000)
      await promise

      expect(opened).toBe(false)
      expect(stdin.setRawMode).toHaveBeenLastCalledWith(false)
    } finally {
      vi.useRealTimers()
    }
  })
})
