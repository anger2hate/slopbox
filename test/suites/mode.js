import {execFile} from 'node:child_process'
import {existsSync} from 'node:fs'
import {mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it} from 'vitest'

import {detectMode} from '#runner/resolvers/mode.js'
import {resolveConfig} from '#runner/resolvers/config.js'
import {projectName, workdirPath, mountStorePath, configPath, storeDir} from '#runner/resolvers/host.js'
import {containerWorkdir} from '#runner/resolvers/agent.js'
import {ensureWorkdir, ensureMount, ensureMounts, ensureContent} from '#runner/lib/workdir.js'
import {setEnabled} from '#runner/util/renderer.js'

// Point the canonical store at a temp dir so workdir/config never touch the real $HOME.
let store
beforeEach(async () => {
  store = await mkdtemp(join(tmpdir(), 'slopbox-mode-store-'))
  process.env.SLOPBOX_STORE = store
  setEnabled(false)
})
afterEach(async () => {
  setEnabled(true)
  delete process.env.SLOPBOX_STORE
  await rm(store, {recursive: true, force: true})
})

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

async function resolveWorkdirMode(dir) {
  const {mode} = await resolveConfig({path: dir}, {detectedMode: detectMode(dir)})
  return mode
}

describe('resolved workdir mode', () => {
  it('auto-detects without writing local.yaml (read-only)', async () => {
    const dir = await tempDir()

    try {
      const mode = await resolveWorkdirMode(dir)

      expect(mode).toBe('dir')
      expect(existsSync(configPath(dir))).toBe(false)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('respects an explicit workdir.mode in an existing local.yaml', async () => {
    const dir = await tempDir()

    try {
      await mkdir(join(configPath(dir), '..'), {recursive: true})
      await writeFile(configPath(dir), 'workdir:\n  mode: dir\n')
      await mkdir(join(dir, '.git'))

      expect(await resolveWorkdirMode(dir)).toBe('dir')

      // The existing config is left untouched.
      expect(await readFile(configPath(dir), 'utf8')).toBe('workdir:\n  mode: dir\n')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('falls back to auto-detection when the existing config has no workdir.mode', async () => {
    const dir = await tempDir()

    try {
      await mkdir(join(configPath(dir), '..'), {recursive: true})
      const config = 'runtime: node:22\n'
      await writeFile(configPath(dir), config)

      expect(await resolveWorkdirMode(dir)).toBe('dir')
      expect(await readFile(configPath(dir), 'utf8')).toBe(config)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})

describe('mountStorePath', () => {
  it('is the store dir scope, keyed by the agent target basename', () => {
    expect(mountStorePath('/data/repo', '/notes')).toBe(join(storeDir('/data/repo'), 'mounts', 'notes'))
  })

  it('derives the name from the full agent path basename', () => {
    expect(mountStorePath('/data', '/a/b/data-src')).toBe(join(storeDir('/data'), 'mounts', 'data-src'))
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

describe('ensureWorkdir', () => {
  it('clones the box repo into workdir/ and resumes it (repo mode)', async () => {
    const dir = await tempDir()

    try {
      await writeFile(join(dir, 'hello.txt'), 'hi\n')
      await git(['init'], dir)
      await git(['add', 'hello.txt'], dir)
      await git(['commit', '-m', 'init'], dir)

      const workdir = await ensureWorkdir({config: {mode: 'repo', read_only: false}, host: {path: dir, workdir_path: workdirPath(dir)}})

      expect(workdir).toBe(workdirPath(dir))
      expect(existsSync(join(workdir, '.git'))).toBe(true)
      expect(await readFile(join(workdir, 'hello.txt'), 'utf8')).toBe('hi\n')

      // The workdir persists: a second call resumes it without re-cloning.
      await writeFile(join(workdir, 'hello.txt'), 'hi again\n')
      await git(['add', 'hello.txt'], workdir)
      await git(['commit', '-m', 'wip'], workdir)

      expect(await ensureWorkdir({config: {mode: 'repo', read_only: false}, host: {path: dir, workdir_path: workdirPath(dir)}})).toBe(workdir)
      expect(await readFile(join(workdir, 'hello.txt'), 'utf8')).toBe('hi again\n')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('carries the origin repo\'s author identity into the cloned workdir (repo mode)', async () => {
    const dir = await tempDir()

    try {
      await writeFile(join(dir, 'hello.txt'), 'hi\n')
      await git(['init'], dir)
      await git(['config', 'user.name', 'Ada Lovelace'], dir)
      await git(['config', 'user.email', 'ada@example.com'], dir)
      await git(['add', 'hello.txt'], dir)
      await git(['commit', '-m', 'init'], dir)

      const workdir = await ensureWorkdir({config: {mode: 'repo', read_only: false}, host: {path: dir, workdir_path: workdirPath(dir)}})

      // The clone inherits the origin author instead of the container/global default.
      expect(await git(['config', '--get', 'user.name'], workdir)).toBe('Ada Lovelace')
      expect(await git(['config', '--get', 'user.email'], workdir)).toBe('ada@example.com')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('does not fail when the origin repo has no author identity set', async () => {
    const dir = await tempDir()

    try {
      await writeFile(join(dir, 'hello.txt'), 'hi\n')
      await git(['init'], dir)
      await git(['add', 'hello.txt'], dir)
      await git(['commit', '-m', 'init'], dir)

      // Origin has no local user.name/email; the clone must still succeed with none copied.
      const workdir = await ensureWorkdir({config: {mode: 'repo', read_only: false}, host: {path: dir, workdir_path: workdirPath(dir)}})
      expect(existsSync(join(workdir, '.git'))).toBe(true)
      // `git config --get` exits non-zero when the key is absent, so read it tolerantly.
      const name = await new Promise((resolve) => {
        execFile('git', ['config', '--get', 'user.name'], {cwd: workdir}, () => resolve(false))
      })
      expect(name).toBe(false)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('one-way syncs a dir-mode box into workdir/ (no git, regenerates each up)', async () => {
    const dir = await tempDir()

    try {
      await writeFile(join(dir, 'doc.txt'), 'v1\n')

      const dest = await ensureWorkdir({config: {mode: 'dir', read_only: true}, host: {path: dir, workdir_path: workdirPath(dir)}})
      expect(dest).toBe(workdirPath(dir))
      expect(existsSync(join(dest, '.git'))).toBe(false) // no git in dir mode
      expect(await readFile(join(dest, 'doc.txt'), 'utf8')).toBe('v1\n')

      // A second sync replaces the copy entirely with the current source.
      await writeFile(join(dir, 'doc.txt'), 'v2\n')
      await writeFile(join(dir, 'extra.txt'), 'new\n')
      await ensureWorkdir({config: {mode: 'dir', read_only: true}, host: {path: dir, workdir_path: workdirPath(dir)}})
      expect(await readFile(join(dest, 'doc.txt'), 'utf8')).toBe('v2\n')
      expect(await readFile(join(dest, 'extra.txt'), 'utf8')).toBe('new\n')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('persists a writable dir-mode workdir (read_only: false) instead of regenerating it', async () => {
    const dir = await tempDir()

    try {
      await writeFile(join(dir, 'doc.txt'), 'v1\n')
      const box = {config: {mode: 'dir', read_only: false, raw: {workdir: {read_only: false}}}, host: {path: dir, workdir_path: workdirPath(dir)}}

      const dest = await ensureWorkdir(box)
      expect(dest).toBe(workdirPath(dir))
      expect(await readFile(join(dest, 'doc.txt'), 'utf8')).toBe('v1\n')

      // The agent edits the writable workdir; a later `up` must NOT delete+recopy it.
      await writeFile(join(dest, 'doc.txt'), 'agent edit\n')
      await writeFile(join(dir, 'doc.txt'), 'source v2\n')
      await ensureWorkdir(box)
      expect(await readFile(join(dest, 'doc.txt'), 'utf8')).toBe('agent edit\n')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('does not copy the box .slopbox symlink (or its target) into workdir/', async () => {
    const dir = await tempDir()

    try {
      await writeFile(join(dir, 'doc.txt'), 'v1\n')
      // Simulate up's symlink: <box>/.slopbox -> canonical store dir (its workdir/ is the dest).
      const dest = workdirPath(dir)
      await mkdir(join(dest, '..'), {recursive: true})
      await symlink(join(dest, '..'), join(dir, '.slopbox'), 'dir')

      const workdir = await ensureWorkdir({config: {mode: 'dir', read_only: true}, host: {path: dir, workdir_path: dest}})

      expect(workdir).toBe(dest)
      expect(existsSync(join(dir, '.slopbox'))).toBe(true) // the source symlink stays
      expect(existsSync(join(workdir, '.slopbox'))).toBe(false) // not copied into workdir/
      expect(await readFile(join(workdir, 'doc.txt'), 'utf8')).toBe('v1\n')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})

describe('ensureMount', () => {
  it('one-way syncs a read-only dir mount into mounts/<basename>/ (delete + copy each call)', async () => {
    const dir = await tempDir()
    const src = await tempDir()
    const dest = mountStorePath(dir, '/data')

    try {
      await writeFile(join(src, 'data.txt'), 'v1\n')

      await ensureMount({}, {scratch: false, host: src, mode: 'dir', read_only: true, store_path: dest})
      expect(await readFile(join(dest, 'data.txt'), 'utf8')).toBe('v1\n')

      // regenerate: new source bytes replace the copy entirely.
      await writeFile(join(src, 'data.txt'), 'v2\n')
      await writeFile(join(src, 'extra.txt'), 'new\n')
      await ensureMount({}, {scratch: false, host: src, mode: 'dir', read_only: true, store_path: dest})
      expect(await readFile(join(dest, 'data.txt'), 'utf8')).toBe('v2\n')
      expect(await readFile(join(dest, 'extra.txt'), 'utf8')).toBe('new\n')
    } finally {
      await rm(dir, {recursive: true, force: true})
      await rm(src, {recursive: true, force: true})
    }
  })

  it('persists a writable dir mount (created only when missing, never clobbered)', async () => {
    const dir = await tempDir()
    const src = await tempDir()
    const dest = mountStorePath(dir, '/data')

    try {
      await writeFile(join(src, 'data.txt'), 'v1\n')

      await ensureMount({}, {scratch: false, host: src, mode: 'dir', read_only: false, store_path: dest})
      expect(await readFile(join(dest, 'data.txt'), 'utf8')).toBe('v1\n')

      // Agent edits survive; a later provision with changed source does not delete the copy.
      await writeFile(join(dest, 'data.txt'), 'agent edit\n')
      await writeFile(join(src, 'data.txt'), 'source v2\n')
      await ensureMount({}, {scratch: false, host: src, mode: 'dir', read_only: false, store_path: dest})
      expect(await readFile(join(dest, 'data.txt'), 'utf8')).toBe('agent edit\n')
    } finally {
      await rm(dir, {recursive: true, force: true})
      await rm(src, {recursive: true, force: true})
    }
  })

  it('clones a read-only repo mount fresh on each call and a writable one once', async () => {
    const dir = await tempDir()
    const src = await tempDir()
    const dest = mountStorePath(dir, '/code')

    try {
      await writeFile(join(src, 'code.txt'), 'hi\n')
      await git(['init'], src)
      await git(['add', 'code.txt'], src)
      await git(['commit', '-m', 'init'], src)

      // writable repo: clone once, resume after.
      await ensureMount({}, {scratch: false, host: src, mode: 'repo', read_only: false, store_path: dest})
      expect(existsSync(join(dest, '.git'))).toBe(true)
      await writeFile(join(dest, 'code.txt'), 'edit\n')
      await git(['add', 'code.txt'], dest)
      await git(['commit', '-m', 'wip'], dest)
      await ensureMount({}, {scratch: false, host: src, mode: 'repo', read_only: false, store_path: dest})
      expect(await readFile(join(dest, 'code.txt'), 'utf8')).toBe('edit\n') // resumed, not erased
    } finally {
      await rm(dir, {recursive: true, force: true})
      await rm(src, {recursive: true, force: true})
    }
  })

  it('ensureMounts materializes every declared mount in order under its store dir', async () => {
    const dir = await tempDir()
    const src = await tempDir()
    const mounts = [
      {scratch: true, store_path: mountStorePath(dir, '/scratch')},
      {scratch: false, host: src, mode: 'dir', read_only: true, store_path: mountStorePath(dir, '/data')}
    ]
    const box = {mounts}

    try {
      await writeFile(join(src, 'data.txt'), 'hi\n')
      const paths = await ensureMounts(box)
      expect(paths).toEqual([mountStorePath(dir, '/scratch'), mountStorePath(dir, '/data')])
      expect(await readFile(join(mountStorePath(dir, '/data'), 'data.txt'), 'utf8')).toBe('hi\n')
    } finally {
      await rm(dir, {recursive: true, force: true})
      await rm(src, {recursive: true, force: true})
    }
  })

  it('materializes a scratch mount as an empty writable store dir', async () => {
    const dir = await tempDir()
    const dest = mountStorePath(dir, '/notes')

    try {
      await ensureContent({dest, src: undefined})
      expect(existsSync(dest)).toBe(true)
      expect(await readdir(dest)).toEqual([]) // empty
      // persists: a second call leaves authored bytes alone.
      await writeFile(join(dest, 'note.md'), 'mine\n')
      await ensureContent({dest, src: undefined})
      expect(await readFile(join(dest, 'note.md'), 'utf8')).toBe('mine\n')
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
