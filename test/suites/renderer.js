import process from 'node:process'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {
  log,
  setColorMode,
  setEnabled,
  setError,
  setSilent,
  setVerbosity,
  stopSpinner,
  withSpinner
} from '#runner/util/renderer.js'

const mock = vi.hoisted(() => {
  const spinner = {
    text: '',
    start: vi.fn(),
    stop: vi.fn(),
    clear: vi.fn(),
    render: vi.fn()
  }
  spinner.start.mockReturnValue(spinner)
  return {spinner, ora: vi.fn(() => spinner)}
})

vi.mock('ora', () => ({default: mock.ora}))

const originalTty = Object.getOwnPropertyDescriptor(process.stderr, 'isTTY')

function setTty(value) {
  Object.defineProperty(process.stderr, 'isTTY', {configurable: true, value})
}

describe('withSpinner', () => {
  beforeEach(() => {
    setEnabled(true)
    setSilent(false)
    setVerbosity(1)
    setColorMode('never')
    setTty(true)
    setError(() => {})
    mock.spinner.text = ''
  })

  afterEach(() => {
    stopSpinner()
    if (originalTty) Object.defineProperty(process.stderr, 'isTTY', originalTty)
    else delete process.stderr.isTTY
    vi.clearAllMocks()
  })

  it('returns the operation result and renders redacted, attributed child progress', async () => {
    const result = await withSpinner('starting agent', async (progress) => {
      progress('downloading ?token=secret')
      return 42
    }, {tool: 'docker'})

    expect(result).toBe(42)
    expect(mock.ora.mock.calls[0][0].text).toBe('docker: starting agent')
    expect(mock.spinner.text).toBe('docker: downloading ?token=<REDACTED>')
    expect(mock.spinner.stop).toHaveBeenCalledOnce()
  })

  it('stops the spinner when the operation fails', async () => {
    const outcome = withSpinner('starting agent', async () => {
      throw new Error('failed')
    })

    await expect(outcome).rejects.toThrow('failed')
    expect(mock.spinner.stop).toHaveBeenCalledOnce()
  })

  it('emits plain progress when animation is unavailable', async () => {
    setTty(false)
    const errors = []
    setError((msg) => errors.push(msg))

    await expect(withSpinner('web UI starting', async () => 'ready', {tool: 'agent'})).resolves.toBe('ready')

    expect(errors).toEqual(['agent: web UI starting'])
    expect(mock.ora).not.toHaveBeenCalled()
  })

  it('can suppress a duplicate fallback when the action already reported progress', async () => {
    setTty(false)
    const errors = []
    setError((msg) => errors.push(msg))

    await withSpinner('starting agent', async () => {}, {tool: 'docker', fallback: false})

    expect(errors).toEqual([])
  })

  it('clears and redraws the active spinner around child diagnostics', async () => {
    const events = []
    mock.spinner.clear.mockImplementation(() => events.push('clear'))
    mock.spinner.render.mockImplementation(() => events.push('render'))
    setError(() => events.push('write'))

    await withSpinner('web UI starting', async () => {
      log.child('docker', 'waiting')
    }, {tool: 'agent'})

    expect(events).toEqual(['clear', 'write', 'render'])
  })
})
