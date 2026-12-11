import {existsSync} from 'node:fs'
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {reset} from '#runner/actions/reset.js'
import {down, isRunning} from '#runner/wrappers/docker.js'
import {setEnabled} from '#runner/util/renderer.js'
import {configPath, workdirPath, storeDir} from '#runner/resolvers/host.js'

// The action resolves its own box facts internally, so the tests call it directly.

// Stub the compose seam at the module boundary, so the runtime stays clean.
vi.mock('#runner/wrappers/docker.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    down: vi.fn(async () => {}),
    isRunning: vi.fn(async () => true)
  }
})

// Point the canonical store at a temp dir so reset() never deletes the real $HOME.
let store
beforeEach(async () => {
  store = await mkdtemp(join(tmpdir(), 'slopbox-reset-store-'))
  process.env.SLOPBOX_STORE = store
})
afterEach(async () => {
  delete process.env.SLOPBOX_STORE
  await rm(store, {recursive: true, force: true})
})

// Builds a repo-mode box whose canonical store bytes (config + workdir) lives under the temp store.
async function tempBox() {
  const dir = await mkdtemp(join(tmpdir(), 'slopbox-reset-'))
  await mkdir(workdirPath(dir), {recursive: true})
  await mkdir(join(configPath(dir), '..'), {recursive: true})
  await writeFile(configPath(dir), 'workdir:\n  mode: repo\n')
  await writeFile(join(workdirPath(dir), 'work.txt'), 'agent output\n')
  return dir
}

describe('reset', () => {
  beforeEach(() => {
    setEnabled(false)
    down.mockClear()
    isRunning.mockClear()
    isRunning.mockResolvedValue(true)
  })
  afterEach(() => setEnabled(true))

  it('rejects an unknown scope', async () => {
    const dir = await tempBox()

    try {
      await expect(reset('everything', {path: dir})).rejects.toThrow('unknown reset scope')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('rejects when the box path is not a directory', async () => {
    await expect(reset(undefined, {path: '/definitely/not/here'})).rejects.toThrow('no directory at')
  })

  it('bare reset stops the stack and removes the box store (and its symlink view)', async () => {
    const dir = await tempBox()

    await reset(undefined, {path: dir})

    expect(down).toHaveBeenCalledTimes(1)
    expect(existsSync(storeDir(dir))).toBe(false)
    expect(existsSync(dir)).toBe(true) // the box directory itself stays

    await rm(dir, {recursive: true, force: true})
  })

  it('bare reset removes the store even when nothing is running', async () => {
    const dir = await tempBox()
    isRunning.mockResolvedValue(false)

    await reset(undefined, {path: dir})

    expect(down).not.toHaveBeenCalled()
    expect(existsSync(storeDir(dir))).toBe(false)

    await rm(dir, {recursive: true, force: true})
  })

  it('reset docker only stops the stack and keeps the box store intact', async () => {
    const dir = await tempBox()

    await reset('docker', {path: dir})

    expect(down).toHaveBeenCalledTimes(1)
    expect(existsSync(configPath(dir))).toBe(true)
    expect(existsSync(workdirPath(dir))).toBe(true)

    await rm(dir, {recursive: true, force: true})
  })

  it('reset docker is a no-op when the agent is not running', async () => {
    const dir = await tempBox()
    isRunning.mockResolvedValue(false)

    await reset('docker', {path: dir})

    expect(down).not.toHaveBeenCalled()
    expect(existsSync(configPath(dir))).toBe(true)

    await rm(dir, {recursive: true, force: true})
  })

  it('reset workdir removes only the workdir and keeps the rest of the store', async () => {
    const dir = await tempBox()

    await reset('workdir', {path: dir})

    expect(down).not.toHaveBeenCalled()
    expect(existsSync(workdirPath(dir))).toBe(false)
    expect(existsSync(configPath(dir))).toBe(true)

    await rm(dir, {recursive: true, force: true})
  })

  it('reset workdir is a no-op when the workdir does not exist', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'slopbox-reset-'))
    await mkdir(join(configPath(dir), '..'), {recursive: true})
    await writeFile(configPath(dir), 'workdir:\n  mode: dir\n')

    try {
      await reset('workdir', {path: dir})
      expect(existsSync(configPath(dir))).toBe(true)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})
