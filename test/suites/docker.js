import {EventEmitter} from 'node:events'
import {describe, expect, it, vi} from 'vitest'

import {isRunning, hostPort} from '#runner/wrappers/docker.js'

// Stub execa: docker CLI fails "no such service" (the never-up stack shape that crashed reads).
vi.mock('execa', () => ({
  execa: vi.fn(() => {
    const subprocess = Promise.resolve({failed: true, exitCode: 1, signal: null})
    subprocess.stdout = new EventEmitter()
    subprocess.stderr = new EventEmitter()
    return subprocess
  })
}))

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
