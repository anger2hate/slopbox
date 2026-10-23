import {existsSync} from 'node:fs'
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {describe, expect, it} from 'vitest'

import {seedDshHome, boxDshHome} from '#runner/lib/dsh-seed.js'

async function tempDir() {
  return await mkdtemp(join(tmpdir(), 'slopbox-dsh-seed-'))
}

describe('boxDshHome', () => {
  it('lives under .slopbox/.dsh', () => {
    expect(boxDshHome('/data/my-box')).toBe('/data/my-box/.slopbox/.dsh')
  })
})

describe('seedDshHome', () => {
  it('copies master profiles and credentials and seeds a default workspace', async () => {
    const box = await tempDir()
    const master = await tempDir()

    try {
      await mkdir(join(master, 'profiles', 'web'), {recursive: true})
      await writeFile(join(master, 'profiles', 'web', 'cordis.yml'), '[]\n')
      await writeFile(join(master, '.credentials.yaml'), 'version: 1\n')

      await seedDshHome(box, '/my-box', master)

      expect(existsSync(join(box, '.slopbox', '.dsh', 'profiles', 'web', 'cordis.yml'))).toBe(true)
      expect(existsSync(join(box, '.slopbox', '.dsh', '.credentials.yaml'))).toBe(true)

      const ws = JSON.parse(await readFile(join(box, '.slopbox', '.dsh', 'storages', 'workspace.json'), 'utf8'))
      expect(ws.unit).toEqual({name: 'workspace', version: 2})
      expect(ws.global.initialized).toBe(true)
      expect(ws.global.workspaceIds).toHaveLength(1)
      expect(ws.global.defaultWorkspaceId).toBe(ws.global.workspaceIds[0])
      expect(Object.keys(ws.tables.workspaces)).toHaveLength(1)
      const record = ws.tables.workspaces[ws.global.defaultWorkspaceId]
      expect(record.path).toBe('/my-box')
      expect(record.title).toBe('my-box')
      expect(record.sessionIds).toEqual([])
    } finally {
      await rm(box, {recursive: true, force: true})
      await rm(master, {recursive: true, force: true})
    }
  })

  it('skips missing master profiles and credentials without error', async () => {
    const box = await tempDir()
    const master = await tempDir()

    try {
      await seedDshHome(box, '/my-box', master)

      expect(existsSync(join(box, '.slopbox', '.dsh', 'profiles'))).toBe(false)
      expect(existsSync(join(box, '.slopbox', '.dsh', '.credentials.yaml'))).toBe(false)
      expect(existsSync(join(box, '.slopbox', '.dsh', 'storages', 'workspace.json'))).toBe(true)
    } finally {
      await rm(box, {recursive: true, force: true})
      await rm(master, {recursive: true, force: true})
    }
  })

  it('does not overwrite an existing workspace.json', async () => {
    const box = await tempDir()
    const master = await tempDir()

    try {
      const dir = join(box, '.slopbox', '.dsh', 'storages')
      await mkdir(dir, {recursive: true})
      const existing = '{"keep": true}\n'
      await writeFile(join(dir, 'workspace.json'), existing)

      await seedDshHome(box, '/my-box', master)

      expect(await readFile(join(dir, 'workspace.json'), 'utf8')).toBe(existing)
    } finally {
      await rm(box, {recursive: true, force: true})
      await rm(master, {recursive: true, force: true})
    }
  })
})
