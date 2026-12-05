import {existsSync} from 'node:fs'
import {mkdtemp, mkdir, rm, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {beforeEach, afterEach, describe, expect, it, vi} from 'vitest'

import {status} from '#runner/actions/status.js'
import {resolveBox} from '#runner/resolvers/box.js'
import {isRunning, hostPort} from '#runner/wrappers/docker.js'
import {setOutput} from '#runner/util/renderer.js'
import {configPath, rootConfigPath, workdirPath, mountStorePath, storeDir} from '#runner/resolvers/host.js'

// The action resolves its own box facts internally, so the tests call it directly.

// Stub the compose seam at the module boundary, so the runtime stays clean.
vi.mock('#runner/wrappers/docker.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    isRunning: vi.fn(async () => false),
    hostPort: vi.fn(async () => null)
  }
})

// Point the canonical store at a temp dir so resolution never writes into the real $HOME.
let store
beforeEach(async () => {
  store = await mkdtemp(join(tmpdir(), 'slopbox-status-store-'))
  process.env.SLOPBOX_STORE = store
})
afterEach(async () => {
  delete process.env.SLOPBOX_STORE
  await rm(store, {recursive: true, force: true})
})

async function tempBox() {
  return await mkdtemp(join(tmpdir(), 'slopbox-status-'))
}

let lines

describe('status', () => {
  beforeEach(() => {
    lines = []
    setOutput((...args) => lines.push(...args))
    isRunning.mockClear()
    hostPort.mockClear()
    isRunning.mockResolvedValue(false)
  })

  it('rejects when the box path is not a directory', async () => {
    await expect(status({path: '/definitely/not/here'})).rejects.toThrow('no directory at')
  })

  it('reports an unconfigured, stopped box without writing to the store', async () => {
    const dir = await tempBox()

    try {
      await status({path: dir})

      const out = lines.join('\n')
      expect(out).toContain(`Box     ${dir}`)
      expect(out).toContain('Mode    dir  (auto-detected)')
      expect(out).toContain('Workdir <resolved on start>')
      expect(out).toContain('(not written yet)')
      expect(out).toContain('Status  stopped')
      // status is read-only — no config materializes, and the box is not yet provisioned.
      expect(existsSync(configPath(dir))).toBe(false)
      expect(existsSync(rootConfigPath(dir))).toBe(false)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('reports mode, mount, and config from local.yaml', async () => {
    const dir = await tempBox()
    await mkdir(join(configPath(dir), '..'), {recursive: true})
    await writeFile(configPath(dir), 'workdir:\n  mode: repo\n')

    try {
      await status({path: dir})

      const out = lines.join('\n')
      expect(out).toContain('Mode    repo  (.slopbox/config/local.yaml)')
      expect(out).toContain(`Workdir ${workdirPath(dir)} → /${dir.split('/').pop()}`)
      expect(out).toContain(`Config  ${configPath(dir)}`)
      expect(out).not.toContain(rootConfigPath(dir))
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('lists the workdir and every declared extra mount with its store path', async () => {
    const dir = await tempBox()
    const src = await tempBox()
    await mkdir(join(configPath(dir), '..'), {recursive: true})
    await writeFile(
      configPath(dir),
      `workdir:\n  mode: dir\nmounts:\n  - host: ${src}\n    agent: /data\n  - agent: /scratch\n`
    )

    try {
      await status({path: dir})

      const out = lines.join('\n')
      expect(out).toContain(`Workdir ${workdirPath(dir)} → /${dir.split('/').pop()}`)
      expect(out).toContain(`Mount   /data  (read-only dir → ${mountStorePath(dir, '/data')})`)
      expect(out).toContain(`Mount   /scratch  (scratch → ${mountStorePath(dir, '/scratch')})`)
    } finally {
      await rm(dir, {recursive: true, force: true})
      await rm(src, {recursive: true, force: true})
    }
  })

  it('reports mode origin from a root slopbox.yaml', async () => {
    const dir = await tempBox()
    await writeFile(rootConfigPath(dir), 'workdir:\n  mode: repo\n')

    try {
      await status({path: dir})

      const out = lines.join('\n')
      expect(out).toContain('Mode    repo  (slopbox.yaml)')
      expect(out).toContain(`Config  ${rootConfigPath(dir)}`)
      expect(out).not.toContain(configPath(dir))
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('lists both config paths when both layers exist', async () => {
    const dir = await tempBox()
    await mkdir(join(configPath(dir), '..'), {recursive: true})
    await writeFile(configPath(dir), 'network:\n  egress: off\n')
    await writeFile(rootConfigPath(dir), 'workdir:\n  mode: repo\n')

    try {
      await status({path: dir})

      const out = lines.join('\n')
      expect(out).toContain(`Config  ${rootConfigPath(dir)} + ${configPath(dir)}`)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('reports a box as provisioned once the store symlink exists', async () => {
    const dir = await tempBox()
    await mkdir(storeDir(dir), {recursive: true})
    await symlink(storeDir(dir), join(dir, '.slopbox'), 'dir')

    try {
      const box = await resolveBox({path: dir})
      expect(box.status.provisioned).toBe(true)
      expect(box.status.mode_origin).toBe('detected')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('reports an un-provisioned box as not provisioned', async () => {
    const dir = await tempBox()

    try {
      const box = await resolveBox({path: dir})
      expect(box.status.provisioned).toBe(false)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('reports a running box with its agent UI address', async () => {
    const dir = await tempBox()
    isRunning.mockResolvedValue(true)
    hostPort.mockResolvedValue('127.0.0.1:52186')

    try {
      await status({path: dir})

      expect(lines.join('\n')).toContain('Status  running — 127.0.0.1:52186')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('reports a running box without an address when no port is published', async () => {
    const dir = await tempBox()
    isRunning.mockResolvedValue(true)

    try {
      await status({path: dir})

      expect(lines.join('\n')).toContain('Status  running')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})
