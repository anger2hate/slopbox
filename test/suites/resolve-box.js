import {existsSync} from 'node:fs'
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {beforeEach, afterEach, describe, expect, it, vi} from 'vitest'

import {resolveBox} from '#runner/resolvers/resolve-box.js'
import {clone} from '#runner/wrappers/git.js'
import {repoClonePath} from '#runner/config.js'
import {setEnabled} from '#runner/util/logger.js'

// Stub the git seam so repo-mode resolution never spawns a real `git clone`.
vi.mock('#runner/wrappers/git.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {...actual, clone: vi.fn(async () => {})}
})

beforeEach(() => {
  setEnabled(false)
  clone.mockClear()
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
      // A missing config.yml is written during up-style resolution (persist defaults true).
      expect(existsSync(join(dir, '.slopbox', 'config.yml'))).toBe(true)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('materializes config + services from config.yml', async () => {
    const dir = await tempDir()
    await mkdir(join(dir, '.slopbox'), {recursive: true})
    await writeFile(
      join(dir, '.slopbox', 'config.yml'),
      'mode: dir\nservices:\n  deepinfra:\n    endpoint: https://api.deepinfra.com\n'
    )

    try {
      const box = await resolveBox({path: dir})

      expect(box.mode).toBe('dir')
      expect(box.config.mode).toBe('dir')
      expect(box.services[0]).toMatchObject({name: 'deepinfra', endpoint: 'https://api.deepinfra.com'})
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('materializes a repo-mode box with a clone mount (git stubbed)', async () => {
    const dir = await tempDir()
    await mkdir(join(dir, '.git'))

    try {
      const box = await resolveBox({path: dir})

      expect(box.mode).toBe('repo')
      expect(box.mount).toBe(repoClonePath(dir))
      expect(clone).toHaveBeenCalledWith(dir, repoClonePath(dir))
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

  it('does not write state when persist is false (read-only verb)', async () => {
    const dir = await tempDir()

    try {
      const box = await resolveBox({path: dir, persist: false})

      expect(box.mode).toBe('dir')
      expect(existsSync(join(dir, '.slopbox', 'config.yml'))).toBe(false)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})
