import {existsSync} from 'node:fs'
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it} from 'vitest'

import {ensureStoreIgnored} from '#runner/lib/gitignore.js'
import {setOutput} from '#runner/util/logger.js'

let lines
beforeEach(() => {
  lines = []
  setOutput((...args) => lines.push(...args))
})
afterEach(() => {
  setOutput((...args) => {})
})

async function tempRepo() {
  const dir = await mkdtemp(join(tmpdir(), 'slopbox-gitignore-'))
  await mkdir(join(dir, '.git'))
  return dir
}

function boxFor(path, isRepo = true) {
  return {host: {path, is_repo: isRepo}}
}

describe('ensureStoreIgnored', () => {
  it('appends .slopbox to an existing .gitignore exactly once', async () => {
    const dir = await tempRepo()
    await writeFile(join(dir, '.gitignore'), 'node_modules\n')

    try {
      ensureStoreIgnored(boxFor(dir))
      expect(await readFile(join(dir, '.gitignore'), 'utf8')).toBe('node_modules\n.slopbox\n')
      expect(lines.join('\n')).toContain('added \'.slopbox\' to .gitignore')

      // Idempotent: a second call is a no-op and appends nothing more.
      lines = []
      ensureStoreIgnored(boxFor(dir))
      expect(await readFile(join(dir, '.gitignore'), 'utf8')).toBe('node_modules\n.slopbox\n')
      expect(lines.join('\n')).not.toContain('added \'.slopbox\' to .gitignore')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('is a no-op when the bare .slopbox entry is already present', async () => {
    const dir = await tempRepo()
    await writeFile(join(dir, '.gitignore'), 'node_modules\n.slopbox\n')

    try {
      ensureStoreIgnored(boxFor(dir))
      expect(await readFile(join(dir, '.gitignore'), 'utf8')).toBe('node_modules\n.slopbox\n')
      expect(lines.join('\n')).not.toContain('added \'.slopbox\'')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('adds the bare entry when only the ineffective .slopbox/ entry exists', async () => {
    const dir = await tempRepo()
    await writeFile(join(dir, '.gitignore'), '.slopbox/\n')

    try {
      ensureStoreIgnored(boxFor(dir))
      expect(await readFile(join(dir, '.gitignore'), 'utf8')).toBe('.slopbox/\n.slopbox\n')
      expect(lines.join('\n')).toContain('added \'.slopbox\'')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('starts a new line when the existing file has no trailing newline', async () => {
    const dir = await tempRepo()
    await writeFile(join(dir, '.gitignore'), 'node_modules')

    try {
      ensureStoreIgnored(boxFor(dir))
      expect(await readFile(join(dir, '.gitignore'), 'utf8')).toBe('node_modules\n.slopbox\n')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('respects a `!.slopbox` negation silently', async () => {
    const dir = await tempRepo()
    await writeFile(join(dir, '.gitignore'), '!.slopbox\n')

    try {
      ensureStoreIgnored(boxFor(dir))
      expect(await readFile(join(dir, '.gitignore'), 'utf8')).toBe('!.slopbox\n')
      expect(lines.join('\n')).not.toContain('added \'.slopbox\'')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('prints a note (and creates nothing) when .gitignore is absent', async () => {
    const dir = await tempRepo()

    try {
      ensureStoreIgnored(boxFor(dir))
      expect(existsSync(join(dir, '.gitignore'))).toBe(false)
      expect(lines.join('\n')).toContain('add ".slopbox" to .gitignore')
      expect(lines.join('\n')).toContain('.git/info/exclude')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('leaves boxes without the resolved physical repo fact untouched', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'slopbox-gitignore-dir-'))

    try {
      ensureStoreIgnored(boxFor(dir, false))
      expect(existsSync(join(dir, '.gitignore'))).toBe(false)
      expect(lines.join('\n')).toBe('')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})