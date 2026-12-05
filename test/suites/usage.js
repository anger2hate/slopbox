import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {projectDiskAndMemory} from '#runner/lib/usage.js'

// Stub docker probes so the store-size path is testable in isolation.
vi.mock('#runner/wrappers/docker.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    ps: vi.fn(async () => ''),
    inspect: vi.fn(async () => '[]'),
    stats: vi.fn(async () => '')
  }
})

let store
beforeEach(async () => {
  store = await mkdtemp(join(tmpdir(), 'slopbox-usage-store-'))
  process.env.SLOPBOX_STORE = store
})
afterEach(async () => {
  delete process.env.SLOPBOX_STORE
  await rm(store, {recursive: true, force: true})
})

// The project name -> store dir name mapping mirrors resolvers/host.js: strip the prefix.
function storePath(name) {
  return join(process.env.SLOPBOX_STORE, 'projects', name.slice('slopbox_'.length))
}

describe('projectDiskAndMemory store size', () => {
  it('counts on-disk store bytes in diskBytes even with no containers', async () => {
    const dir = storePath('slopbox_alpha-11111111')
    await mkdir(join(dir, 'nested'), {recursive: true})
    await writeFile(join(dir, 'a.bin'), '12345') // 5 bytes
    await writeFile(join(dir, 'nested', 'b.bin'), '1234567') // 7 bytes

    const {diskBytes, memoryBytes} = await projectDiskAndMemory('slopbox_alpha-11111111')

    expect(diskBytes).toBe(12)
    expect(memoryBytes).toBe(0)
  })

  it('returns 0 for a box with no store dir', async () => {
    const {diskBytes} = await projectDiskAndMemory('slopbox_missing-22222222')
    expect(diskBytes).toBe(0)
  })

  it('does not follow symlinks inside the store', async () => {
    const dir = storePath('slopbox_link-33333333')
    await mkdir(dir, {recursive: true})
    // A symlink target outside the store: its bytes must not be counted.
    const target = join(store, 'outside.bin')
    await writeFile(target, '1234567890')
    const {symlink} = await import('node:fs/promises')
    await symlink(target, join(dir, 'link.bin'))

    const {diskBytes} = await projectDiskAndMemory('slopbox_link-33333333')
    expect(diskBytes).toBe(0)
  })
})
