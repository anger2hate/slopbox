import {existsSync} from 'node:fs'
import {lstat, mkdtemp, mkdir, readlink, realpath, rm, stat, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, relative} from 'node:path'
import {afterEach, beforeEach, describe, expect, it} from 'vitest'

import {copyTree, readCarriedLink} from '#runner/util/fs.js'

/* copyTree's symlink policy (see util/fs.js): carry relative links whose resolved target stays
   inside the copied root; drop absolute links (host-path leak), escaping links, and dangling
   links. Nothing is ever chased. */

let dir
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'slopbox-fs-'))
})
afterEach(async () => {
  await rm(dir, {recursive: true, force: true})
})

async function copied(dest) {
  return await copyTree(dir, dest)
}

describe('copyTree symlinks', () => {
  it('reproduces a relative in-tree symlink verbatim (relative string, works at any mountpoint)', async () => {
    await writeFile(join(dir, 'pkg.js'), 'x')
    await mkdir(join(dir, 'bin'))
    await symlink('../pkg.js', join(dir, 'bin', 'tool'))

    const dest = await mkdtemp(join(tmpdir(), 'slopbox-fs-copy-'))
    try {
      await copied(dest)
      const link = join(dest, 'bin', 'tool')

      expect((await lstat(link)).isSymbolicLink()).toBe(true)
      expect(await readlink(link)).toBe(join('..', 'pkg.js'))
      expect((await stat(link)).isFile()).toBe(true) // resolves within the copy
    } finally {
      await rm(dest, {recursive: true, force: true})
    }
  })

  it('reproduces a relative symlink to an in-tree directory', async () => {
    await mkdir(join(dir, 'lib'))
    await writeFile(join(dir, 'lib', 'real.js'), 'x')
    await symlink('lib', join(dir, 'alias'))

    const dest = await mkdtemp(join(tmpdir(), 'slopbox-fs-copy-'))
    try {
      await copied(dest)

      expect(await readlink(join(dest, 'alias'))).toBe('lib')
      expect(existsSync(join(dest, 'alias', 'real.js'))).toBe(true)
    } finally {
      await rm(dest, {recursive: true, force: true})
    }
  })

  it('drops absolute symlinks, even ones that resolve inside the tree (host-path leak)', async () => {
    await writeFile(join(dir, 'pkg.js'), 'x')
    await symlink(join(dir, 'pkg.js'), join(dir, 'abs-in'))
    expect(await readCarriedLink(await realpath(dir), join(dir, 'abs-in'))).toBeNull()

    const dest = await mkdtemp(join(tmpdir(), 'slopbox-fs-copy-'))
    try {
      await copied(dest)

      expect(existsSync(join(dest, 'pkg.js'))).toBe(true)
      expect(existsSync(join(dest, 'abs-in'))).toBe(false)
    } finally {
      await rm(dest, {recursive: true, force: true})
    }
  })

  it('drops relative symlinks that escape the tree (and never touches the outside content)', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'slopbox-fs-out-'))
    try {
      await writeFile(join(outside, 'secret.txt'), 'hidden')
      await symlink(relative(dir, outside), join(dir, 'esc'))
      await symlink('..', join(dir, 'esc-parent'))

      const dest = await mkdtemp(join(tmpdir(), 'slopbox-fs-copy-'))
      try {
        await copied(dest)

        expect(existsSync(join(dest, 'esc'))).toBe(false)
        expect(existsSync(join(dest, 'esc-parent'))).toBe(false)
        expect(existsSync(join(dest, 'secret.txt'))).toBe(false)
      } finally {
        await rm(dest, {recursive: true, force: true})
      }
    } finally {
      await rm(outside, {recursive: true, force: true})
    }
  })

  it('drops dangling symlinks', async () => {
    await symlink('missing.txt', join(dir, 'dead'))

    const dest = await mkdtemp(join(tmpdir(), 'slopbox-fs-copy-'))
    try {
      await copied(dest)

      expect(existsSync(join(dest, 'dead'))).toBe(false)
    } finally {
      await rm(dest, {recursive: true, force: true})
    }
  })

  it('never copies a real .slopbox directory (box state material), at the root or any depth', async () => {
    await writeFile(join(dir, 'run.sh'), '#!/bin/sh\n', {mode: 0o755})
    // Pre-migration layout: a real .slopbox dir at the root, holding the box CA — state material, never user content.
    await mkdir(join(dir, '.slopbox', 'ca'), {recursive: true})
    await writeFile(join(dir, '.slopbox', 'ca', 'ca.key'), 'PRIVATE')
    await mkdir(join(dir, 'sub', '.slopbox'), {recursive: true})
    await writeFile(join(dir, 'sub', '.slopbox', 'state.json'), '{}')

    const dest = await mkdtemp(join(tmpdir(), 'slopbox-fs-copy-'))
    try {
      await copyTree(dir, dest, {ignore: (entry) => entry === '.slopbox'})

      expect((await stat(join(dest, 'run.sh'))).mode & 0o111).not.toBe(0)
      expect(existsSync(join(dest, '.slopbox'))).toBe(false)
      expect(existsSync(join(dest, 'sub'))).toBe(true)
      expect(existsSync(join(dest, 'sub', '.slopbox'))).toBe(false)
    } finally {
      await rm(dest, {recursive: true, force: true})
    }
  })
})
