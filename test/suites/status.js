import {existsSync} from 'node:fs'
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {describe, expect, it, vi} from 'vitest'

import {status} from '#runner/actions/status.js'

async function tempBox() {
  return await mkdtemp(join(tmpdir(), 'slopbox-status-'))
}

const running = vi.fn(async () => true)
const stopped = vi.fn(async () => false)

describe('status', () => {
  it('rejects when the box path is not a directory', async () => {
    await expect(status({path: '/definitely/not/here'})).rejects.toThrow('no directory at')
  })

  it('reports an unconfigured, stopped box without creating state', async () => {
    const dir = await tempBox()
    const lines = []
    const log = (line) => lines.push(line)

    try {
      await status({path: dir, isRunning: stopped, hostPort: vi.fn(), log})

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
    const lines = []
    const log = (line) => lines.push(line)

    try {
      await status({path: dir, isRunning: stopped, hostPort: vi.fn(), log})

      const out = lines.join('\n')
      expect(out).toContain('Mode    repo')
      expect(out).toContain(`Mount   ${join(dir, '.slopbox', 'agent-repo')}`)
      expect(out).toContain(join(dir, '.slopbox', 'config.yml'))
      expect(out).toContain('mode: repo')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('reports a running box with its agent UI address', async () => {
    const dir = await tempBox()
    const lines = []
    const log = (line) => lines.push(line)

    try {
      await status({path: dir, isRunning: running, hostPort: vi.fn(async () => '127.0.0.1:52186'), log})

      expect(lines.join('\n')).toContain('Status  running — 127.0.0.1:52186')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('reports a running box without an address when no port is published', async () => {
    const dir = await tempBox()
    const lines = []
    const log = (line) => lines.push(line)

    try {
      await status({path: dir, isRunning: running, hostPort: vi.fn(async () => null), log})

      expect(lines.join('\n')).toContain('Status  running')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})
