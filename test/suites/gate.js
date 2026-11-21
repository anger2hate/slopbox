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
import {readDeclaredMode, writeDeclaredMode} from '#runner/util/mode.js'
import {configPath, stateDir, workdirPath, mountStorePath} from '#runner/resolvers/host.js'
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
      // A REAL .slopbox dir at the root (pre-migration layout or pre-staged .slopbox/config.yaml — ensureSymlink leaves it) holds box state, not user content: the box CA key must never leak into even the count.
      await mkdir(join(dir, '.slopbox', 'ca'), {recursive: true})
      await writeFile(join(dir, '.slopbox', 'ca', 'ca.key'), 'PRIVATE')
      // A user-owned .slopbox at depth is dropped by the copy (copyTree's ignore matches by name at any depth), so it must not be counted either.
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
      // Everything else is dropped by the copy, so none of it counts — and a link to an outside directory is never walked, so the outside secret cannot leak into the count.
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
  it('names the path, the destination, the counts, and the nested-repo count', () => {
    const msg = renderGateMessage('/data', '/store/workdir', {files: 3412, bytes: 214 * 1024 * 1024, nestedGit: 2, capped: false})

    expect(msg).toContain('/data is not a git repository')
    expect(msg).toContain('/store/workdir')
    expect(msg).toContain('3,412 files')
    expect(msg).toContain('nested git repositories .... 2')
    expect(msg).toContain('slopbox up --mode=dir')
    expect(msg).toContain('workdir.mode: dir')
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

      expect(msg).toContain('dir mode must be declared explicitly')
      expect(msg).toContain(dir)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})

describe('resolveDeclared / resolveMode precedence', () => {
  it('prefers the flag, then config, then the state record', async () => {
    const dir = await tempDir()

    try {
      await writeConfig(dir, 'workdir:\n  mode: repo\n')
      await writeDeclaredMode(stateDir(dir), 'repo')

      // flag wins over config + record
      expect(await resolveDeclared(dir, {flag: 'dir'})).toBe('dir')
      expect(await resolveMode(dir, {flag: 'dir'})).toBe('dir')

      // config wins over record
      expect(await resolveDeclared(dir)).toBe('repo')
      expect(await resolveMode(dir)).toBe('repo')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('falls back to the state record when there is no config declaration', async () => {
    const dir = await tempDir()

    try {
      await writeDeclaredMode(stateDir(dir), 'dir')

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

describe('declared-mode record', () => {
  it('round-trips a written declaration and reads back null when absent', async () => {
    const dir = await tempDir()

    try {
      expect(readDeclaredMode(stateDir(dir))).toBeNull()

      await writeDeclaredMode(stateDir(dir), 'dir')
      expect(readDeclaredMode(stateDir(dir))).toBe('dir')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('treats an invalid record as absent', async () => {
    const dir = await tempDir()

    try {
      await writeDeclaredMode(stateDir(dir), 'dir')
      await writeFile(join(stateDir(dir), 'declared-mode'), 'bogus\n')
      expect(readDeclaredMode(stateDir(dir))).toBeNull()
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
      await expect(gateMount({scratch: false, host: src, mode: 'repo', declared_mode: false, store_path: mountStorePath(src, '/code')})).resolves.toBeNull()
    } finally {
      await rm(src, {recursive: true, force: true})
    }
  })

  it('lets a declared dir mount through', async () => {
    const dir = await tempDir()
    try {
      await expect(gateMount({scratch: false, host: dir, mode: 'dir', declared_mode: true, store_path: mountStorePath(dir, '/data')})).resolves.toBeNull()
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
      const msg = await gateMount({scratch: false, host: dir, mode: 'dir', declared_mode: false, store_path: mountStorePath(dir, '/data')})
      expect(msg).toContain('dir mode must be declared explicitly')
      expect(msg).toContain(dir)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})

describe('up (dir-mode gate)', () => {
  it('errors on an undeclared dir before creating any state', async () => {
    const dir = await tempDir()

    try {
      await writeFile(join(dir, 'note.txt'), 'x')

      // up returns (not throws); the gate sets a non-zero exit code and exits early.
      process.exitCode = undefined
      await up({path: dir})

      expect(process.exitCode).toBe(1)
      // Nothing was provisioned: no state dir bytes.
      expect(existsSync(stateDir(dir))).toBe(false)
      expect(existsSync(workdirPath(dir))).toBe(false)
    } finally {
      process.exitCode = undefined
      await rm(dir, {recursive: true, force: true})
    }
  })
})
