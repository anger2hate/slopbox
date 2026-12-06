import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {shell} from '#runner/actions/shell.js'
import {logs} from '#runner/actions/logs.js'
import {setEnabled} from '#runner/util/renderer.js'

// Stub docker runtime/seam fns so resolution + delegation are read-only (no live daemon).
const {isRunning, hostPort, exec, logsPassthrough} = vi.hoisted(() => ({
  isRunning: vi.fn(async () => false),
  hostPort: vi.fn(async () => null),
  exec: vi.fn(async () => ({code: 0, signal: null})),
  logsPassthrough: vi.fn(async () => ({code: 0, signal: null}))
}))

vi.mock('#runner/wrappers/docker.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    isRunning,
    hostPort,
    exec,
    logsPassthrough
  }
})

let store
beforeEach(async () => {
  store = await mkdtemp(join(tmpdir(), 'slopbox-shell-logs-store-'))
  process.env.SLOPBOX_STORE = store
  setEnabled(false)
  isRunning.mockReset().mockResolvedValue(false)
  hostPort.mockReset().mockResolvedValue(null)
  exec.mockReset().mockResolvedValue({code: 0, signal: null})
  logsPassthrough.mockReset().mockResolvedValue({code: 0, signal: null})
})
afterEach(async () => {
  setEnabled(true)
  delete process.env.SLOPBOX_STORE
  await rm(store, {recursive: true, force: true})
})

async function tempDir() {
  return await mkdtemp(join(tmpdir(), 'slopbox-shell-logs-'))
}

describe('shell action', () => {
  it('fails with an actionable message when the box is not running (never invokes docker)', async () => {
    const dir = await tempDir()
    try {
      await expect(shell(undefined, {path: dir})).rejects.toThrow('the box isn\'t running — run `slopbox up`')
      expect(exec).not.toHaveBeenCalled()
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('rejects an unknown service with the clear-style framing', async () => {
    const dir = await tempDir()
    isRunning.mockResolvedValue(true)
    try {
      await expect(shell('wat', {path: dir})).rejects.toThrow('unknown service "wat" (expected "agent" or "guard")')
      expect(exec).not.toHaveBeenCalled()
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('delegates to compose exec sh for the default agent service', async () => {
    const dir = await tempDir()
    isRunning.mockResolvedValue(true)
    try {
      await shell(undefined, {path: dir})
      expect(exec).toHaveBeenCalledTimes(1)
      const call = exec.mock.calls[0][0]
      expect(call.service).toBe('agent')
      expect(call.project).toBeTruthy()
      expect(call.files).toEqual([expect.stringContaining('compose.yaml')])
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('maps the guard positional to the guard service', async () => {
    const dir = await tempDir()
    isRunning.mockResolvedValue(true)
    try {
      await shell('guard', {path: dir})
      expect(exec.mock.calls[0][0].service).toBe('guard')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})

describe('logs action', () => {
  it('fails with an actionable message when the box is not running (never invokes docker)', async () => {
    const dir = await tempDir()
    try {
      await expect(logs(undefined, {path: dir})).rejects.toThrow('the box isn\'t running — run `slopbox up`')
      expect(logsPassthrough).not.toHaveBeenCalled()
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('rejects an unknown service with the clear-style framing', async () => {
    const dir = await tempDir()
    isRunning.mockResolvedValue(true)
    try {
      await expect(logs('db', {path: dir})).rejects.toThrow('unknown service "db" (expected "agent" or "guard")')
      expect(logsPassthrough).not.toHaveBeenCalled()
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('delegates one-shot logs (no follow) for the default agent service', async () => {
    const dir = await tempDir()
    isRunning.mockResolvedValue(true)
    try {
      await logs(undefined, {path: dir})
      expect(logsPassthrough).toHaveBeenCalledTimes(1)
      const call = logsPassthrough.mock.calls[0][0]
      expect(call.service).toBe('agent')
      expect(call.follow).toBe(false)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('delegates follow logs for the guard service when -f is set', async () => {
    const dir = await tempDir()
    isRunning.mockResolvedValue(true)
    try {
      await logs('guard', {path: dir, follow: true})
      const call = logsPassthrough.mock.calls[0][0]
      expect(call.service).toBe('guard')
      expect(call.follow).toBe(true)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})
