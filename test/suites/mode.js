import {execFile} from 'node:child_process'
import {existsSync} from 'node:fs'
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it} from 'vitest'

import {
  detectMode,
  resolveMode
} from '#runner/resolvers/mode.js'
import {repoClonePath} from '#runner/resolvers/paths.js'
import {mountSource, containerWorkdir, projectName} from '#runner/resolvers/name.js'
import {ensureRepoClone} from '#runner/lib/clone.js'
import {setEnabled} from '#runner/util/logger.js'

beforeEach(() => setEnabled(false))
afterEach(() => setEnabled(true))

async function tempDir() {
  return await mkdtemp(join(tmpdir(), 'slopbox-mode-'))
}

function git(args, cwd) {
  return new Promise((resolve, reject) => {
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
    execFile('git', args, {cwd, env}, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(`git ${args.join(' ')}: ${stderr}`.trim()))
      } else {
        resolve(String(stdout).trim())
      }
    })
  })
}

describe('detectMode', () => {
  it('detects repo mode when .git is a directory directly in the path', async () => {
    const dir = await tempDir()

    try {
      await mkdir(join(dir, '.git'))
      expect(detectMode(dir)).toBe('repo')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('detects repo mode when .git is a file (worktrees, submodules)', async () => {
    const dir = await tempDir()

    try {
      await writeFile(join(dir, '.git'), 'gitdir: /elsewhere\n')
      expect(detectMode(dir)).toBe('repo')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('detects dir mode when there is no .git directly in the path', async () => {
    const dir = await tempDir()

    try {
      await mkdir(join(dir, 'src'))
      expect(detectMode(dir)).toBe('dir')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('does not walk up the tree looking for a repository', async () => {
    const outer = await tempDir()

    try {
      await mkdir(join(outer, '.git'))
      const inner = join(outer, 'src')
      await mkdir(inner)
      expect(detectMode(inner)).toBe('dir')
    } finally {
      await rm(outer, {recursive: true, force: true})
    }
  })
})

describe('resolveMode', () => {
  it('auto-detects without writing .slopbox/config.yml (read-only)', async () => {
    const dir = await tempDir()

    try {
      const mode = await resolveMode(dir)

      expect(mode).toBe('dir')
      expect(existsSync(join(dir, '.slopbox', 'config.yml'))).toBe(false)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('respects an explicit mode in an existing config.yml', async () => {
    const dir = await tempDir()

    try {
      await mkdir(join(dir, '.slopbox'), {recursive: true})
      await writeFile(join(dir, '.slopbox', 'config.yml'), 'mode: dir\n')
      await mkdir(join(dir, '.git'))

      expect(await resolveMode(dir)).toBe('dir')

      // The existing config is left untouched.
      expect(await readFile(join(dir, '.slopbox', 'config.yml'), 'utf8')).toBe('mode: dir\n')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('falls back to auto-detection when the existing config has no mode', async () => {
    const dir = await tempDir()

    try {
      await mkdir(join(dir, '.slopbox'), {recursive: true})
      const config = 'runtime: node:22\n'
      await writeFile(join(dir, '.slopbox', 'config.yml'), config)

      expect(await resolveMode(dir)).toBe('dir')
      expect(await readFile(join(dir, '.slopbox', 'config.yml'), 'utf8')).toBe(config)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})

describe('mountSource', () => {
  it('is the box itself in dir mode', () => {
    expect(mountSource('/data', 'dir')).toBe('/data')
  })

  it('is the agent clone in repo mode', () => {
    expect(repoClonePath('/data/repo')).toBe('/data/repo/.slopbox/agent-repo')
    expect(mountSource('/data/repo', 'repo')).toBe('/data/repo/.slopbox/agent-repo')
  })
})

describe('containerWorkdir', () => {
  it('is the original directory name, rooted at /', () => {
    expect(containerWorkdir('/Users/me/Code/slopbox')).toBe('/slopbox')
    expect(containerWorkdir('/data/my-new-repo')).toBe('/my-new-repo')
  })

  it('keeps the full name including dots and dashes', () => {
    expect(containerWorkdir('/a/.config')).toBe('/.config')
    expect(containerWorkdir('/a/my-repo-2.0')).toBe('/my-repo-2.0')
  })

  it('falls back for the filesystem root', () => {
    expect(containerWorkdir('/')).toBe('/slopbox')
  })
})

describe('ensureRepoClone', () => {
  it('clones the box repo into .slopbox/agent-repo and resumes it', async () => {
    const dir = await tempDir()

    try {
      await writeFile(join(dir, 'hello.txt'), 'hi\n')
      await git(['init'], dir)
      await git(['add', 'hello.txt'], dir)
      await git(['commit', '-m', 'init'], dir)

      const clone = await ensureRepoClone({mode: 'repo', path: dir, clonePath: repoClonePath(dir)})

      expect(clone).toBe(repoClonePath(dir))
      expect(existsSync(join(clone, '.git'))).toBe(true)
      expect(await readFile(join(clone, 'hello.txt'), 'utf8')).toBe('hi\n')

      // The clone persists: a second call resumes it without re-cloning.
      await writeFile(join(clone, 'hello.txt'), 'hi again\n')
      await git(['add', 'hello.txt'], clone)
      await git(['commit', '-m', 'wip'], clone)

      expect(await ensureRepoClone({mode: 'repo', path: dir, clonePath: repoClonePath(dir)})).toBe(clone)
      expect(await readFile(join(clone, 'hello.txt'), 'utf8')).toBe('hi again\n')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})

describe('projectName', () => {
  const PATTERN = /^slopbox_[a-z0-9_-]{1,30}-[0-9a-f]{8}$/

  it('is stable for the same path', () => {
    expect(projectName('/data/box')).toBe(projectName('/data/box'))
  })

  it('uses the base directory name, not the full path', () => {
    expect(projectName('/Users/me/Code/my-new-repo')).toMatch(/^slopbox_my-new-repo-[0-9a-f]{8}$/)
  })

  it('differs for different paths, even with the same base name', () => {
    expect(projectName('/data/box')).not.toBe(projectName('/other/box'))
    expect(projectName('/data/box-a')).not.toBe(projectName('/data/box-b'))
  })

  it('only contains safe, compose-legal characters', () => {
    expect(projectName('/My/Box/ Name!')).toMatch(PATTERN)
    expect(projectName('/x/MY BOX.')).toMatch(PATTERN)
    expect(projectName('/a/b_c-2.0')).toMatch(PATTERN)
  })

  it('caps an overlong directory name', () => {
    expect(projectName(`/data/${'x'.repeat(100)}`)).toMatch(PATTERN)
  })

  it('falls back to "box" when the base name has no safe characters', () => {
    expect(projectName('/')).toMatch(/^slopbox_box-[0-9a-f]{8}$/)
    expect(projectName('/x/!!!')).toMatch(/^slopbox_box-[0-9a-f]{8}$/)
  })
})
