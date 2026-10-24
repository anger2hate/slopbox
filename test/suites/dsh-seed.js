import {existsSync, statSync} from 'node:fs'
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {describe, expect, it} from 'vitest'

import {parse} from 'yaml'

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
  it('copies master profiles, seeds a fake credential, and returns the proxy + upstream keys', async () => {
    const box = await tempDir()
    const master = await tempDir()

    try {
      await mkdir(join(master, 'profiles', 'web'), {recursive: true})
      await writeFile(join(master, 'profiles', 'web', 'cordis.yml'), '[]\n')
      await writeFile(join(master, '.credentials.yaml'), 'version: 1\nrefs:\n  DEEPINFRA_API_KEY: real-upstream-key\n')

      const {proxyKey, upstreamKey} = await seedDshHome(box, '/my-box', master)

      // The real upstream key is handed back for the guard, never copied into the box.
      expect(upstreamKey).toBe('real-upstream-key')
      expect(proxyKey).toMatch(/^[A-Za-z0-9_-]+$/)
      expect(proxyKey).not.toBe('real-upstream-key')

      expect(existsSync(join(box, '.slopbox', '.dsh', 'profiles', 'web', 'cordis.yml'))).toBe(true)

      // The box sees only the fake proxy token, not the real key.
      const creds = parse(await readFile(join(box, '.slopbox', '.dsh', '.credentials.yaml'), 'utf8'))
      expect(creds.version).toBe(1)
      expect(creds.refs).toEqual({DEEPINFRA_API_KEY: proxyKey})

      // The credentials file must be owner-only (0o600) or DSH refuses to load it.
      expect(statSync(join(box, '.slopbox', '.dsh', '.credentials.yaml')).mode & 0o777).toBe(0o600)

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

  it('seeds a fake credential even when the master has no profiles or credentials', async () => {
    const box = await tempDir()
    const master = await tempDir()

    try {
      const {proxyKey, upstreamKey} = await seedDshHome(box, '/my-box', master)

      expect(upstreamKey).toBeUndefined()
      expect(proxyKey).toMatch(/^[A-Za-z0-9_-]+$/)

      expect(existsSync(join(box, '.slopbox', '.dsh', 'profiles'))).toBe(false)
      expect(existsSync(join(box, '.slopbox', '.dsh', 'storages', 'workspace.json'))).toBe(true)

      const creds = parse(await readFile(join(box, '.slopbox', '.dsh', '.credentials.yaml'), 'utf8'))
      expect(creds.refs).toEqual({DEEPINFRA_API_KEY: proxyKey})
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

  it('reuses the seeded proxy token on re-run instead of regenerating', async () => {
    const box = await tempDir()
    const master = await tempDir()

    try {
      const first = await seedDshHome(box, '/my-box', master)
      const second = await seedDshHome(box, '/my-box', master)

      expect(second.proxyKey).toBe(first.proxyKey)

      const creds = parse(await readFile(join(box, '.slopbox', '.dsh', '.credentials.yaml'), 'utf8'))
      expect(creds.refs.DEEPINFRA_API_KEY).toBe(first.proxyKey)
    } finally {
      await rm(box, {recursive: true, force: true})
      await rm(master, {recursive: true, force: true})
    }
  })
})
