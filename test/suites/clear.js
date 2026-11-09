import {existsSync} from 'node:fs'
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {clear as clearAction} from '#runner/actions/clear.js'
import {clear as resolveClear} from '#runner/resolvers/clear.js'
import {down, isRunning} from '#runner/wrappers/docker.js'
import {setEnabled} from '#runner/util/logger.js'

// Compose the resolver with its bare action, exactly as the CLI barrel does.
const clear = resolveClear(clearAction)

// Stub the compose seam at the module boundary, so the runtime stays clean.
vi.mock('#runner/wrappers/docker.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    down: vi.fn(async () => {}),
    isRunning: vi.fn(async () => true)
  }
})

async function tempBox() {
  const dir = await mkdtemp(join(tmpdir(), 'slopbox-clear-'))
  await mkdir(join(dir, '.slopbox', 'agent-repo'), {recursive: true})
  await writeFile(join(dir, '.slopbox', 'config.yml'), 'mode: repo\n')
  await writeFile(join(dir, '.slopbox', 'agent-repo', 'work.txt'), 'agent output\n')
  return dir
}

describe('clear', () => {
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
      await expect(clear('everything', {path: dir})).rejects.toThrow('unknown clear scope')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('rejects when the box path is not a directory', async () => {
    await expect(clear(undefined, {path: '/definitely/not/here'})).rejects.toThrow('no directory at')
  })

  it('bare clear stops the stack and removes the whole .slopbox directory', async () => {
    const dir = await tempBox()

    await clear(undefined, {path: dir})

    expect(down).toHaveBeenCalledTimes(1)
    expect(existsSync(join(dir, '.slopbox'))).toBe(false)
    expect(existsSync(dir)).toBe(true) // the box directory itself stays

    await rm(dir, {recursive: true, force: true})
  })

  it('bare clear removes .slopbox even when nothing is running', async () => {
    const dir = await tempBox()
    isRunning.mockResolvedValue(false)

    await clear(undefined, {path: dir})

    expect(down).not.toHaveBeenCalled()
    expect(existsSync(join(dir, '.slopbox'))).toBe(false)

    await rm(dir, {recursive: true, force: true})
  })

  it('clear docker only stops the stack and keeps .slopbox intact', async () => {
    const dir = await tempBox()

    await clear('docker', {path: dir})

    expect(down).toHaveBeenCalledTimes(1)
    expect(existsSync(join(dir, '.slopbox'))).toBe(true)
    expect(existsSync(join(dir, '.slopbox', 'config.yml'))).toBe(true)
    expect(existsSync(join(dir, '.slopbox', 'agent-repo'))).toBe(true)

    await rm(dir, {recursive: true, force: true})
  })

  it('clear docker is a no-op when the agent is not running', async () => {
    const dir = await tempBox()
    isRunning.mockResolvedValue(false)

    await clear('docker', {path: dir})

    expect(down).not.toHaveBeenCalled()
    expect(existsSync(join(dir, '.slopbox'))).toBe(true)

    await rm(dir, {recursive: true, force: true})
  })

  it('clear agent-repo removes only the clone and keeps the rest of .slopbox', async () => {
    const dir = await tempBox()

    await clear('agent-repo', {path: dir})

    expect(down).not.toHaveBeenCalled()
    expect(existsSync(join(dir, '.slopbox', 'agent-repo'))).toBe(false)
    expect(existsSync(join(dir, '.slopbox', 'config.yml'))).toBe(true)

    await rm(dir, {recursive: true, force: true})
  })

  it('clear agent-repo is a no-op when the clone does not exist', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'slopbox-clear-'))
    await mkdir(join(dir, '.slopbox'), {recursive: true})
    await writeFile(join(dir, '.slopbox', 'config.yml'), 'mode: dir\n')

    try {
      await clear('agent-repo', {path: dir})
      expect(existsSync(join(dir, '.slopbox', 'config.yml'))).toBe(true)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})
