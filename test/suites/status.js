import {existsSync} from 'node:fs'
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {beforeEach, describe, expect, it, vi} from 'vitest'

import {status as statusAction} from '#runner/actions/status.js'
import {status as resolveStatus} from '#runner/resolvers/status.js'
import {isRunning, hostPort} from '#runner/wrappers/docker.js'
import {setOutput} from '#runner/util/logger.js'

// Compose the resolver with its bare action, exactly as the CLI barrel does.
const status = resolveStatus(statusAction)

// Stub the compose seam at the module boundary, so the runtime stays clean.
vi.mock('#runner/wrappers/docker.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    isRunning: vi.fn(async () => false),
    hostPort: vi.fn(async () => null)
  }
})

async function tempBox() {
  return await mkdtemp(join(tmpdir(), 'slopbox-status-'))
}

let lines

describe('status', () => {
  beforeEach(() => {
    lines = []
    setOutput((...args) => lines.push(...args))
    isRunning.mockClear()
    hostPort.mockClear()
    isRunning.mockResolvedValue(false)
  })

  it('rejects when the box path is not a directory', async () => {
    await expect(status({path: '/definitely/not/here'})).rejects.toThrow('no directory at')
  })

  it('reports an unconfigured, stopped box without creating state', async () => {
    const dir = await tempBox()

    try {
      await status({path: dir})

      const out = lines.join('\n')
      expect(out).toContain(`Box     ${dir}`)
      expect(out).toContain('Mode    auto (detected on start)')
      expect(out).toContain('Mount   <resolved on start>')
      expect(out).toContain('(not written yet)')
      expect(out).toContain('Status  stopped')
      // status is read-only — no config.yml materializes.
      expect(existsSync(join(dir, '.slopbox'))).toBe(false)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('reports mode, mount, and config from config.yml', async () => {
    const dir = await tempBox()
    await mkdir(join(dir, '.slopbox'), {recursive: true})
    await writeFile(join(dir, '.slopbox', 'config.yml'), 'mode: repo\n')

    try {
      await status({path: dir})

      const out = lines.join('\n')
      expect(out).toContain('Mode    repo')
      expect(out).toContain(`Mount   ${join(dir, '.slopbox', 'agent-repo')}`)
      expect(out).toContain(join(dir, '.slopbox', 'config.yml'))
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('reports a running box with its agent UI address', async () => {
    const dir = await tempBox()
    isRunning.mockResolvedValue(true)
    hostPort.mockResolvedValue('127.0.0.1:52186')

    try {
      await status({path: dir})

      expect(lines.join('\n')).toContain('Status  running — 127.0.0.1:52186')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('reports a running box without an address when no port is published', async () => {
    const dir = await tempBox()
    isRunning.mockResolvedValue(true)

    try {
      await status({path: dir})

      expect(lines.join('\n')).toContain('Status  running')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})
