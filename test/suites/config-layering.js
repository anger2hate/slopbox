import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {beforeEach, afterEach, describe, expect, it, vi} from 'vitest'

import {readConfig, readConfigLayers, readMergedConfig, mergeConfigs} from '#runner/lib/config.js'
import {resolveBox} from '#runner/resolvers/box.js'
import {configPath, rootConfigPath} from '#runner/resolvers/host.js'
import {setEnabled, setError} from '#runner/util/renderer.js'

// Stub docker so read-only resolution returns clean facts.
vi.mock('#runner/wrappers/docker.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    isRunning: vi.fn(async () => false),
    hostPort: vi.fn(async () => null)
  }
})

let store
beforeEach(async () => {
  store = await mkdtemp(join(tmpdir(), 'slopbox-layering-store-'))
  process.env.SLOPBOX_STORE = store
  setEnabled(false)
})
afterEach(async () => {
  setEnabled(true)
  delete process.env.SLOPBOX_STORE
  await rm(store, {recursive: true, force: true})
})

async function tempDir() {
  return await mkdtemp(join(tmpdir(), 'slopbox-layering-'))
}

async function writeHidden(dir, body) {
  await mkdir(join(configPath(dir), '..'), {recursive: true})
  await writeFile(configPath(dir), body)
}

async function writeRoot(dir, body) {
  await writeFile(rootConfigPath(dir), body)
}

describe('mergeConfigs', () => {
  it('deep-merges tables key-by-key', () => {
    const out = mergeConfigs({workdir: {mode: 'dir', read_only: true}}, {workdir: {mode: 'repo'}})
    expect(out).toEqual({workdir: {mode: 'repo', read_only: true}})
  })

  it('replaces lists wholesale (never concatenates)', () => {
    const out = mergeConfigs({mounts: [{agent: '/a'}, {agent: '/b'}]}, {mounts: [{agent: '/c'}]})
    expect(out).toEqual({mounts: [{agent: '/c'}]})
  })

  it('replaces scalars and lets null clear a base key', () => {
    const out = mergeConfigs({runtime: 'node:22', api_proxy: {deepinfra: {endpoint: 'https://x'}}}, {runtime: null, api_proxy: null})
    expect(out).toEqual({runtime: null, api_proxy: null})
  })

  it('returns an empty object when both layers are null', () => {
    expect(mergeConfigs(null, null)).toEqual({})
  })
})

describe('readConfigLayers / readMergedConfig', () => {
  it('reads both layers independently, null when absent', async () => {
    const dir = await tempDir()
    try {
      const {store: storeLayer, root: rootLayer} = await readConfigLayers(configPath(dir), rootConfigPath(dir))
      expect(storeLayer).toBeNull()
      expect(rootLayer).toBeNull()

      await writeHidden(dir, 'workdir:\n  mode: dir\n')
      await writeRoot(dir, 'workdir:\n  mode: repo\n')

      const layers = await readConfigLayers(configPath(dir), rootConfigPath(dir))
      expect(layers.store.workdir.mode).toBe('dir')
      expect(layers.root.workdir.mode).toBe('repo')

      const merged = await readMergedConfig(configPath(dir), rootConfigPath(dir))
      expect(merged.workdir.mode).toBe('dir') // local (store) wins
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('loads a root slopbox.yml legacy sibling via the fallback', async () => {
    const dir = await tempDir()
    try {
      await writeFile(join(dir, 'slopbox.yml'), 'workdir:\n  mode: repo\n')

      const merged = await readMergedConfig(configPath(dir), rootConfigPath(dir))
      expect(merged.workdir.mode).toBe('repo')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('returns null only when neither the .yaml nor its .yml sibling exists', async () => {
    const dir = await tempDir()
    try {
      expect(await readConfig(configPath(dir))).toBeNull()
      expect(await readConfig(rootConfigPath(dir))).toBeNull()
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('throws (fail closed) on a malformed existing config instead of reading as absent', async () => {
    const dir = await tempDir()
    try {
      await writeRoot(dir, 'workdir: [unclosed\n  mode: repo\n')
      await expect(readConfig(rootConfigPath(dir))).rejects.toThrow(/failed to read config/)
      await expect(readMergedConfig(configPath(dir), rootConfigPath(dir)))
        .rejects.toThrow(/failed to read config/)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('throws (fail closed) on a malformed local layer and names the effective path', async () => {
    const dir = await tempDir()
    try {
      await writeHidden(dir, 'network: { egress: off, allowlist: ][\n')
      await expect(readConfig(configPath(dir))).rejects.toThrow(/failed to read config/)
      await expect(readConfigLayers(configPath(dir), rootConfigPath(dir)))
        .rejects.toThrow(new RegExp(configPath(dir)))
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('throws (fail closed) on an unreadable existing file', async () => {
    const dir = await tempDir()
    try {
      // A directory in place of the config file is an existing path that cannot be read as YAML.
      await mkdir(rootConfigPath(dir), {recursive: true})
      await expect(readConfig(rootConfigPath(dir))).rejects.toThrow(/failed to read config/)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})

describe('resolveBox layering', () => {
  it('reads a root-only slopbox.yaml (no hidden layer)', async () => {
    const dir = await tempDir()
    await writeRoot(dir, 'workdir:\n  mode: repo\n')

    try {
      const box = await resolveBox({path: dir})
      expect(box.config.mode).toBe('repo')
      expect(box.status.mode_origin).toBe('slopbox.yaml')
      expect(box.status.config_exists).toBe(true)
      expect(box.config.raw.workdir.mode).toBe('repo')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('attributes an invalid root file as "invalid slopbox.yaml"', async () => {
    const dir = await tempDir()
    await writeRoot(dir, 'workdir:\n  mode: bogus\n')

    try {
      await expect(resolveBox({path: dir})).rejects.toThrow('invalid slopbox.yaml')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('attributes an invalid hidden file as "invalid .slopbox/config/local.yaml"', async () => {
    const dir = await tempDir()
    await writeHidden(dir, 'workdir:\n  mode: bogus\n')

    try {
      await expect(resolveBox({path: dir})).rejects.toThrow('invalid .slopbox/config/local.yaml')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})

describe('config conflict warnings', () => {
  let warnings
  beforeEach(() => {
    warnings = []
    setEnabled(true)
    setError((...args) => warnings.push(...args))
  })
  afterEach(() => {
    setError(() => {})
    setEnabled(false)
  })

  it('stays quiet for one-sided keys and matching shared values', async () => {
    const dir = await tempDir()
    await writeHidden(dir, 'workdir:\n  mode: repo\nnetwork:\n  egress: off\n')
    await writeRoot(dir, 'workdir:\n  mode: repo\n  read_only: false\nruntime: node:22\n')

    try {
      await resolveBox({path: dir})
      expect(warnings.join('\n')).toBe('')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('warns only for keys that actually diverge across layers', async () => {
    const dir = await tempDir()
    await writeHidden(dir, 'workdir:\n  mode: dir\n  read_only: true\n')
    await writeRoot(dir, 'workdir:\n  mode: repo\n')

    try {
      await resolveBox({path: dir})
      const output = warnings.join('\n')
      expect(output).toContain('.slopbox/config/local.yaml overrides slopbox.yaml on 1 key(s)')
      expect(output).toContain('workdir.mode: dir')
      expect(output).not.toContain('read_only')
      expect(output).not.toContain('undefined')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})