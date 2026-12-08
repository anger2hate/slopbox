import {EventEmitter} from 'node:events'
import {describe, expect, it, vi} from 'vitest'

import {isRunning, hostPort, exec, networkExists} from '#runner/wrappers/docker.js'

// Stub execa: docker CLI fails "no such service" (the never-up stack shape that crashed reads).
vi.mock('execa', () => ({
  execa: vi.fn(() => {
    const subprocess = Promise.resolve({failed: true, exitCode: 1, signal: null})
    subprocess.stdout = new EventEmitter()
    subprocess.stderr = new EventEmitter()
    return subprocess
  })
}))

// Capture `docker ...` spawn args so `exec` (passthrough) can be asserted without a daemon.
const spawn = vi.hoisted(() => vi.fn(() => {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  setImmediate(() => child.emit('close', 0, null))
  return child
}))
vi.mock('node:child_process', () => ({spawn}))

describe('isRunning', () => {
  it('returns false (not an exception) when compose ps fails — e.g. no such service', async () => {
    await expect(
      isRunning({files: ['/c.yml'], project: 'p', service: 'agent'})
    ).resolves.toBe(false)
  })
})

describe('hostPort', () => {
  it('returns null when compose port fails', async () => {
    await expect(
      hostPort({files: ['/c.yml'], project: 'p', service: 'guard', port: 3080})
    ).resolves.toBeNull()
  })
})

describe('networkExists', () => {
  it('returns false (not an exception) when the network is gone', async () => {
    await expect(
      networkExists({name: 'p_sandbox_net'})
    ).resolves.toBe(false)
  })
})

describe('exec', () => {
  it('defaults to bash (not sh) and folds -e prompt pairs before the service', async () => {
    spawn.mockClear()
    await exec({
      files: ['/c.yml'],
      project: 'p',
      service: 'agent',
      envPairs: ['SLOPBOX_PROMPT_SERVICE=agent']
    })
    const args = spawn.mock.calls[0][1]
    expect(args).toContain('exec')
    expect(args).toContain('-e')
    expect(args).toContain('SLOPBOX_PROMPT_SERVICE=agent')
    // Service immediately precedes the shell command.
    expect(args[args.indexOf('agent') + 1]).toBe('bash')
    expect(args).toContain('bash')
    expect(args).not.toContain('sh')
  })
})
