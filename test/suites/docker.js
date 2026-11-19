import {describe, expect, it, vi} from 'vitest'

import {isRunning, hostPort} from '#runner/wrappers/docker.js'

// Stub the docker CLI at the process boundary: execFile reports a compose failure ("no such service") via its error callback — the "stack was never brought up" shape that previously crashed the idempotent down/status/clear read path.
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    execFile: vi.fn((_cmd, _args, _opts, cb) => {
      process.nextTick(() => cb(new Error('exit 1'), '', 'no such service: agent\n'))
    })
  }
})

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
