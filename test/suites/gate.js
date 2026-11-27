import {existsSync} from 'node:fs'
import {mkdtemp, mkdir, rm, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, relative} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {
  enumerate,
  gateWorkdir,
  gateMount,
  renderGateMessage,
  FILE_CAP,
  BYTE_CAP
} from '#runner/lib/gate.js'
import {detectMode, resolveDeclared, resolveMode} from '#runner/resolvers/mode.js'
import {configPath, storeDir, workdirPath, mountStorePath, rootConfigPath} from '#runner/resolvers/host.js'
import {ensureStoreIgnored} from '#runner/lib/gitignore.js'
import {up} from '#runner/actions/up.js'
import {setEnabled} from '#runner/util/logger.js'

/* The `up` action resolves full box facts (which queries docker), so stub the docker seams;
   the gate short-circuits before any real docker work, so only the runtime probes are hit. */
vi.mock('#runner/wrappers/docker.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    isRunning: vi.fn(async () => false),
    hostPort: vi.fn(async () => null)
  }
})

// Point the canonical store at a temp dir so gate/up never touch $HOME.
let store
beforeEach(async () => {
  store = await mkdtemp(join(tmpdir(), 'slopbox-gate-store-'))
  process.env.SLOPBOX_STORE = store
  setEnabled(false)
})
afterEach(async () => {
  setEnabled(true)
  delete process.env.SLOPBOX_STORE
  await rm(store, {recursive: true, force: true})
})

async function tempDir() {
  return await mkdtemp(join(tmpdir(), 'slopbox-gate-'))
}

async function writeConfig(dir, body) {
  await mkdir(join(configPath(dir), '..'), {recursive: true})
  await writeFile(configPath(dir), body)
}

async function writeRootConfig(dir, body) {
  await writeFile(rootConfigPath(dir), body)
}

// Create the store symlink layout a prior `up` would have made (store dir + <box>/.slopbox link).
async function provisionStore(dir) {
  await mkdir(storeDir(dir), {recursive: true})
  await symlink(storeDir(dir), join(dir, '.slopbox'), 'dir')
}

describe('enumerate', () => {
  it('counts files, bytes, and nested repositories', async () => {
    const dir = await tempDir()

    try {
      await writeFile(join(dir, 'a.txt'), 'hello')
      await writeFile(join(dir, 'b.txt'), 'world!')
      await mkdir(join(dir, 'nested', '.git'), {recursive: true})
      await writeFile(join(dir, 'nested', 'other.txt'), 'ignored by nothing')

      const stats = await enumerate(dir)

      expect(stats.files).toBe(3)
      expect(stats.bytes).toBe('hello'.length + 'world!'.length + 'ignored by nothing'.length)
      expect(stats.nestedGit).toBe(1)
      expect(stats.capped).toBe(false)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('skips .slopbox entries at any depth, mirroring the copy predicate', async () => {
    const dir = await tempDir()

    try {
      await writeFile(join(dir, 'doc.txt'), 'v1')
      // Real root .slopbox dir (pre-migration/pre-staged) holds store bytes; the CA key must not count.
      await mkdir(join(dir, '.slopbox', 'ca'), {recursive: true})
      await writeFile(join(dir, '.slopbox', 'ca', 'ca.key'), 'PRIVATE')
      // User-owned .slopbox at depth is dropped by copyTree's name-match ignore, so it must not count.
      await mkdir(join(dir, 'sub', '.slopbox'), {recursive: true})
      await writeFile(join(dir, 'sub', '.slopbox', 'state.json'), '{}')
      await writeFile(join(dir, 'sub', 'keep.txt'), 'keep')

      const stats = await enumerate(dir)

      expect(stats.files).toBe(2)
      expect(stats.bytes).toBe('v1'.length + 'keep'.length)
      expect(stats.nestedGit).toBe(0)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('counts only the symlinks the copy would carry (relative, in-tree), never chasing any', async () => {
    const dir = await tempDir()
    const outside = await tempDir()

    try {
      await writeFile(join(dir, 'doc.txt'), 'v1')
      await symlink('doc.txt', join(dir, 'alias'))                  // carried: relative + resolves in-tree
      // The rest is dropped by the copy so it never counts; outside dirs are never walked, so no leak.
      await symlink(outside, join(dir, 'out-abs'))                  // drops: absolute, outside
      await symlink(relative(dir, outside), join(dir, 'out-rel'))   // drops: relative, escapes
      await symlink(dir, join(dir, 'in-abs'))                       // drops: absolute (host-path leak), in-tree
      await symlink('missing.txt', join(dir, 'dangling'))           // drops: dangling
      await writeFile(join(outside, 'secret.txt'), 'hidden')

      const stats = await enumerate(dir)

      expect(stats.files).toBe(2)
      expect(stats.bytes).toBe('v1'.length + 'doc.txt'.length)
      expect(stats.nestedGit).toBe(0)
    } finally {
      await rm(dir, {recursive: true, force: true})
      await rm(outside, {recursive: true, force: true})
    }
  })

  it('caps enumeration at the file/byte budget and reports lower bounds', async () => {
    const dir = await tempDir()

    try {
      await writeFile(join(dir, 'one.txt'), 'x')
      await writeFile(join(dir, 'two.txt'), 'y')

      const stats = await enumerate(dir, {fileCap: 1, byteCap: BYTE_CAP})

      expect(stats.capped).toBe(true)
      expect(stats.files).toBeGreaterThanOrEqual(1)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('respects the byte budget independently of the file cap', async () => {
    const dir = await tempDir()

    try {
      await writeFile(join(dir, 'big.bin'), 'x'.repeat(64))

      const stats = await enumerate(dir, {fileCap: FILE_CAP, byteCap: 16})

      expect(stats.capped).toBe(true)
      expect(stats.bytes).toBeGreaterThanOrEqual(16)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})

describe('renderGateMessage', () => {
  it('names the path, the counts, and the nested-repo count', () => {
    const msg = renderGateMessage('/data', '/store/workdir', {files: 3412, bytes: 214 * 1024 * 1024, nestedGit: 2, capped: false})

    expect(msg).toContain('warning: "/data" is not a git repository')
    expect(msg).toContain('3,412 files')
    expect(msg).toContain('nested git repositories .... 2')
    expect(msg).toContain('slopbox up --mode=dir')
    expect(msg).not.toContain('enumeration stopped')
  })

  it('notes when enumeration stopped at the cap', () => {
    const msg = renderGateMessage('/data', '/store/workdir', {files: 1, bytes: 1, nestedGit: 0, capped: true})

    expect(msg).toContain('enumeration stopped')
  })
})

describe('gateWorkdir', () => {
  it('lets a repo path through without a declaration', async () => {
    const dir = await tempDir()

    try {
      await mkdir(join(dir, '.git'))

      expect(await gateWorkdir({path: dir, workdir: workdirPath(dir), isRepo: true, declared: null})).toBeNull()
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('lets an explicitly declared dir through', async () => {
    const dir = await tempDir()

    try {
      expect(await gateWorkdir({path: dir, workdir: workdirPath(dir), isRepo: false, declared: 'dir'})).toBeNull()
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('errors (returns the onboarding message) for an undeclared non-repo path', async () => {
    const dir = await tempDir()

    try {
      await writeFile(join(dir, 'secret.env'), 'KEY=value')

      const msg = await gateWorkdir({path: dir, workdir: workdirPath(dir), isRepo: false, declared: null})

      expect(msg).toContain('is not a git repository')
      expect(msg).toContain('slopbox up --mode=dir')
      expect(msg).toContain(dir)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})

describe('resolveDeclared / resolveMode precedence', () => {
  it('prefers the flag, then the hidden file, then the root file', async () => {
    const dir = await tempDir()

    try {
      await writeConfig(dir, 'workdir:\n  mode: dir\n')
      await writeRootConfig(dir, 'workdir:\n  mode: repo\n')

      // flag wins over both layers
      expect(await resolveDeclared(dir, {flag: 'dir'})).toBe('dir')
      expect(await resolveMode(dir, {flag: 'dir'})).toBe('dir')

      // hidden (local) layer wins over the root layer
      expect(await resolveDeclared(dir)).toBe('dir')
      expect(await resolveMode(dir)).toBe('dir')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('resolves a declaration from the root slopbox.yaml alone', async () => {
    const dir = await tempDir()

    try {
      await writeRootConfig(dir, 'workdir:\n  mode: dir\n')

      expect(await resolveDeclared(dir)).toBe('dir')
      expect(await resolveMode(dir)).toBe('dir')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('auto-detects repo (never dir) when nothing is declared', async () => {
    const dir = await tempDir()

    try {
      await mkdir(join(dir, '.git'))
      expect(detectMode(dir)).toBe('repo')
      expect(await resolveMode(dir)).toBe('repo')
      expect(await resolveDeclared(dir)).toBeNull()
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})

describe('consent-by-existence', () => {
  it('lets an undeclared dir-mode re-up through when the store symlink already exists', async () => {
    const dir = await tempDir()

    try {
      await provisionStore(dir)

      expect(await gateWorkdir({path: dir, workdir: workdirPath(dir), isRepo: false, declared: null, provisioned: true})).toBeNull()
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('does not count a real .slopbox directory as consent', async () => {
    const dir = await tempDir()

    try {
      await mkdir(join(dir, '.slopbox'), {recursive: true})

      const msg = await gateWorkdir({path: dir, workdir: workdirPath(dir), isRepo: false, declared: null, provisioned: false})
      expect(msg).toContain('is not a git repository')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('still gates an undeclared dir when nothing was provisioned before', async () => {
    const dir = await tempDir()

    try {
      const msg = await gateWorkdir({path: dir, workdir: workdirPath(dir), isRepo: false, declared: null, provisioned: false})
      expect(msg).toContain('is not a git repository')
      expect(msg).toContain('slopbox.yaml')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})

describe('gateMount (per-mount declaration)', () => {
  it('lets a repo mount through without a declaration', async () => {
    const src = await tempDir()
    await mkdir(join(src, '.git'))
    try {
      await expect(gateMount({scratch: false, host: src, mode: 'repo', mode_declared: false, store_path: mountStorePath(src, '/code')})).resolves.toBeNull()
    } finally {
      await rm(src, {recursive: true, force: true})
    }
  })

  it('lets a declared dir mount through', async () => {
    const dir = await tempDir()
    try {
      await expect(gateMount({scratch: false, host: dir, mode: 'dir', mode_declared: true, store_path: mountStorePath(dir, '/data')})).resolves.toBeNull()
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('always lets a scratch mount through', async () => {
    await expect(gateMount({scratch: true, store_path: '/x/notes'})).resolves.toBeNull()
  })

  it('errors (returns the onboarding message) for an auto-detected dir mount with no declaration', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'secret.env'), 'KEY=value')
    try {
      const msg = await gateMount({scratch: false, host: dir, mode: 'dir', mode_declared: false, store_path: mountStorePath(dir, '/data')})
      expect(msg).toContain('is not a git repository')
      expect(msg).toContain('slopbox up --mode=dir')
      expect(msg).toContain(dir)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})

describe('up (dir-mode gate)', () => {
  it('errors on an undeclared dir before creating any store bytes', async () => {
    const dir = await tempDir()

    try {
      await writeFile(join(dir, 'note.txt'), 'x')

      // up returns (not throws); the gate sets a non-zero exit code and exits early.
      process.exitCode = undefined
      await up({path: dir})

      expect(process.exitCode).toBe(1)
      // Nothing was provisioned: no store dir bytes.
      expect(existsSync(storeDir(dir))).toBe(false)
      expect(existsSync(workdirPath(dir))).toBe(false)
    } finally {
      process.exitCode = undefined
      await rm(dir, {recursive: true, force: true})
    }
  })
})
