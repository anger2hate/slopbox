import {existsSync} from 'node:fs'
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {beforeEach, afterEach, describe, expect, it, vi} from 'vitest'

import {resolveBox} from '#runner/resolvers/box.js'
import {repoClonePath} from '#runner/resolvers/paths.js'
import {setEnabled} from '#runner/util/logger.js'

// Stub the runtime docker + git seams so read-only resolution returns clean facts without touching the host.
vi.mock('#runner/wrappers/docker.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    isRunning: vi.fn(async () => false),
    hostPort: vi.fn(async () => null)
  }
})

beforeEach(() => {
  setEnabled(false)
})
afterEach(() => setEnabled(true))

async function tempDir() {
  return await mkdtemp(join(tmpdir(), 'slopbox-resolve-box-'))
}

describe('resolveBox', () => {
  it('rejects a path that is not a directory', async () => {
    await expect(resolveBox({path: '/definitely/not/here'})).rejects.toThrow('no directory at')
  })

  it('materializes a dir-mode box: mode, mount, name, workdir, project', async () => {
    const dir = await tempDir()

    try {
      const box = await resolveBox({path: dir})

      expect(box.path).toBe(dir)
      expect(box.name).toBe(dir.split('/').pop())
      expect(box.workdir).toBe(`/${box.name}`)
      expect(box.project).toMatch(/^slopbox_[a-z0-9_-]+-[0-9a-f]{8}$/)
      expect(box.mode).toBe('dir')
      expect(box.mount).toBe(dir)
      // Resolution is read-only — no config.yml materializes (that is `up`'s job).
      expect(box.configExists).toBe(false)
      expect(box.config).toBeNull()
      expect(existsSync(join(dir, '.slopbox', 'config.yml'))).toBe(false)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('materializes config + api_proxy from config.yml', async () => {
    const dir = await tempDir()
    await mkdir(join(dir, '.slopbox'), {recursive: true})
    await writeFile(
      join(dir, '.slopbox', 'config.yml'),
      'mode: dir\nguard:\n  api_proxy:\n    deepinfra:\n      endpoint: https://api.deepinfra.com\n'
    )

    try {
      const box = await resolveBox({path: dir})

      expect(box.mode).toBe('dir')
      expect(box.config.mode).toBe('dir')
      expect(box.configExists).toBe(true)
      expect(box.apiProxy[0]).toMatchObject({name: 'deepinfra', endpoint: 'https://api.deepinfra.com'})
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('materializes a repo-mode box with a clone mount and repoExists fact (read-only, no clone)', async () => {
    const dir = await tempDir()
    await mkdir(join(dir, '.git'))

    try {
      const box = await resolveBox({path: dir})

      expect(box.mode).toBe('repo')
      expect(box.mount).toBe(repoClonePath(dir))
      // The resolver only REPORTS the clone fact; it never clones (up does).
      expect(box.repoExists).toBe(false)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('fails closed on an invalid config.yml', async () => {
    const dir = await tempDir()
    await mkdir(join(dir, '.slopbox'), {recursive: true})
    await writeFile(join(dir, '.slopbox', 'config.yml'), 'mode: bogus\n')

    try {
      await expect(resolveBox({path: dir})).rejects.toThrow('invalid .slopbox/config.yml')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('rejects an invalid network.egress value', async () => {
    const dir = await tempDir()
    await mkdir(join(dir, '.slopbox'), {recursive: true})
    await writeFile(join(dir, '.slopbox', 'config.yml'), 'network:\n  egress: bogus\n')

    try {
      await expect(resolveBox({path: dir})).rejects.toThrow('invalid .slopbox/config.yml')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('materializes egress from network.egress (default "on")', async () => {
    const dir = await tempDir()
    await mkdir(join(dir, '.slopbox'), {recursive: true})
    await writeFile(join(dir, '.slopbox', 'config.yml'), 'network:\n  egress: off\n')

    try {
      const box = await resolveBox({path: dir})
      expect(box.egress).toBe('off')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('never writes state — resolution is read-only even with no config.yml', async () => {
    const dir = await tempDir()

    try {
      const box = await resolveBox({path: dir})

      expect(box.mode).toBe('dir')
      expect(existsSync(join(dir, '.slopbox', 'config.yml'))).toBe(false)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})
