import {existsSync} from 'node:fs'
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {beforeEach, afterEach, describe, expect, it, vi} from 'vitest'

import {resolveBox} from '#runner/resolvers/box.js'
import {workdirPath, mountStorePath, configPath, resolvedBoxPath} from '#runner/resolvers/host.js'
import {setEnabled} from '#runner/util/renderer.js'

// Stub docker + git seams so read-only resolution returns clean facts without touching the host.
vi.mock('#runner/wrappers/docker.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    isRunning: vi.fn(async () => false),
    hostPort: vi.fn(async () => null)
  }
})

// Point the canonical store at a temp dir so resolution reads/writes nothing under $HOME.
let store
beforeEach(async () => {
  store = await mkdtemp(join(tmpdir(), 'slopbox-resolve-box-store-'))
  process.env.SLOPBOX_STORE = store
  setEnabled(false)
})
afterEach(async () => {
  setEnabled(true)
  delete process.env.SLOPBOX_STORE
  await rm(store, {recursive: true, force: true})
})

async function tempDir() {
  return await mkdtemp(join(tmpdir(), 'slopbox-resolve-box-'))
}

async function writeConfig(dir, body) {
  await mkdir(join(configPath(dir), '..'), {recursive: true})
  await writeFile(configPath(dir), body)
}

describe('resolveBox', () => {
  it('rejects a path that is not a directory', async () => {
    await expect(resolveBox({path: '/definitely/not/here'})).rejects.toThrow('no directory at')
  })

  it('materializes a dir-mode box: mode, mount, name, workdir, project', async () => {
    const dir = await tempDir()

    try {
      const box = await resolveBox({path: dir})

      expect(box.host.path).toBe(dir)
      expect(box.host.name).toBe(dir.split('/').pop())
      expect(box.agent.workdir).toBe(`/${box.host.name}`)
      expect(box.host.project).toMatch(/^slopbox_[a-z0-9_-]+-[0-9a-f]{8}$/)
      expect(box.config.mode).toBe('dir')
      expect(box.config.mode_declared).toBe(false)
      expect(box.host.is_repo).toBe(false)
      expect(box.host.workdir_path).toBe(workdirPath(dir))
      expect(box.host.resolved_box_path).toBe(resolvedBoxPath(dir))
      expect('workspace_path' in box.host).toBe(false)
      // Resolution is read-only — no local.yaml materializes (that is `up`'s job).
      expect(box.status.config_exists).toBe(false)
      expect(box.config.raw).toBeNull()
      expect(existsSync(configPath(dir))).toBe(false)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('exposes the namespaced box shape with each sub-object frozen', async () => {
    const dir = await tempDir()

    try {
      const box = await resolveBox({path: dir})

      // Top-level segmentation mirrors the resolver files (host ... runtime).
      expect(Object.keys(box)).toEqual(
        ['host', 'agent', 'guard', 'network', 'ui_relay', 'mounts', 'status', 'api_proxy', 'config', 'runtime']
      )
      expect(Object.isFrozen(box)).toBe(true)
      for (const ns of ['host', 'agent', 'guard', 'network', 'ui_relay', 'mounts', 'status', 'config', 'runtime']) {
        expect(Object.isFrozen(box[ns])).toBe(true)
      }

      // Static identity + constants land in their namespaces (snake_case).
      expect(box.host.path).toBe(dir)
      expect(box.host.name).toBe(dir.split('/').pop())
      expect(box.agent.service).toBe('agent')
      expect(box.agent.port).toBe(3080)
      expect(box.ui_relay.publish_service).toBe('guard')
      expect(box.network.subnet).toMatch(/^10\./)
      expect(box.network.egress).toBe('off')
      expect(box.runtime.running).toBe(false)
      expect(box.runtime.address).toBeNull()
      expect(box.config.raw).toBeNull()
      expect(box.status.workdir_exists).toBe(false)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('materializes config + api_proxy from local.yaml', async () => {
    const dir = await tempDir()
    await writeConfig(
      dir,
      'workdir:\n  mode: dir\napi_proxy:\n  deepinfra:\n    endpoint: https://api.deepinfra.com\n'
    )

    try {
      const box = await resolveBox({path: dir})

      expect(box.config.mode).toBe('dir')
      expect(box.config.mode_declared).toBe(true)
      expect(box.host.is_repo).toBe(false)
      expect(box.config.raw.workdir.mode).toBe('dir')
      expect(box.status.config_exists).toBe(true)
      expect(box.api_proxy[0]).toMatchObject({name: 'deepinfra', endpoint: 'https://api.deepinfra.com'})
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('accepts an inline api_proxy secret without a secrets: registry', async () => {
    const dir = await tempDir()
    await writeConfig(
      dir,
      [
        'api_proxy:',
        '  slack:',
        '    endpoint: https://slack.com',
        '    auth: header',
        '    secret:',
        '      type: env',
        '      path: ./.env',
        '      name: SLACK_API_KEY'
      ].join('\n')
    )

    try {
      const box = await resolveBox({path: dir})

      expect(box.api_proxy).toHaveLength(1)
      expect(box.api_proxy[0]).toMatchObject({
        name: 'slack',
        endpoint: 'https://slack.com',
        hostname: 'slack.com',
        host: {type: 'env', path: './.env', name: 'SLACK_API_KEY'}
      })
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('validates and normalizes network.allowlist before any Compose action', async () => {
    const dir = await tempDir()
    await writeConfig(
      dir,
      'network:\n  egress: off\n  allowlist:\n    - host: Registry.EXAMPLE\n      ports: [8443, 443]\n'
    )
    try {
      const box = await resolveBox({path: dir})
      expect(box.network.egress).toBe('off')
      expect(box.network.allowlist).toEqual([{host: 'registry.example', ports: [443, 8443]}])
      expect(Object.isFrozen(box.network.allowlist)).toBe(true)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('schema-rejects missing allowlist fields and additional properties', async () => {
    for (const entry of ['host: example.com', 'ports: [443]', 'host: example.com\n      ports: [443]\n      scheme: https']) {
      const dir = await tempDir()
      await writeConfig(dir, `network:\n  allowlist:\n    - ${entry}\n`)
      try {
        await expect(resolveBox({path: dir})).rejects.toThrow('invalid .slopbox/config/local.yaml')
      } finally {
        await rm(dir, {recursive: true, force: true})
      }
    }
  })

  it('materializes a repo-mode box with a workdir mount and repoExists fact (read-only, no clone)', async () => {
    const dir = await tempDir()
    await mkdir(join(dir, '.git'))

    try {
      const box = await resolveBox({path: dir})

      expect(box.config.mode).toBe('repo')
      expect(box.config.mode_declared).toBe(false)
      expect(box.host.is_repo).toBe(true)
      expect(box.host.workdir_path).toBe(workdirPath(dir))
      // The resolver only REPORTS the workdir fact; it never provisions it (up does).
      expect(box.status.workdir_exists).toBe(false)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('keeps physical repo detection separate from an explicit dir-mode override', async () => {
    const dir = await tempDir()
    await mkdir(join(dir, '.git'))

    try {
      const box = await resolveBox({path: dir, mode: 'dir'})
      expect(box.host.is_repo).toBe(true)
      expect(box.config.mode).toBe('dir')
      expect(box.config.mode_declared).toBe(true)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('rejects an invalid explicit mode during resolution', async () => {
    const dir = await tempDir()
    try {
      await expect(resolveBox({path: dir, mode: 'bogus'})).rejects.toThrow('unknown mode "bogus"')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('rejects a stale top-level mode with the migration error', async () => {
    const dir = await tempDir()
    await writeConfig(dir, 'mode: dir\n')

    try {
      await expect(resolveBox({path: dir})).rejects.toThrow('top-level "mode" moved to "workdir.mode"')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('rejects a stale top-level mount key', async () => {
    const dir = await tempDir()
    await writeConfig(dir, 'mount:\n  read_only: false\n')

    try {
      await expect(resolveBox({path: dir})).rejects.toThrow('top-level "mount" removed')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('rejects a stale guard.api_proxy table with the migration error', async () => {
    const dir = await tempDir()
    await writeConfig(dir, 'guard:\n  api_proxy:\n    deepinfra:\n      endpoint: https://api.deepinfra.com\n')

    try {
      await expect(resolveBox({path: dir})).rejects.toThrow('"guard.api_proxy" flattened to top-level "api_proxy"')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('fails closed on an invalid local.yaml', async () => {
    const dir = await tempDir()
    await writeConfig(dir, 'workdir:\n  mode: bogus\n')

    try {
      await expect(resolveBox({path: dir})).rejects.toThrow('invalid .slopbox/config/local.yaml')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('rejects an invalid network.egress value', async () => {
    const dir = await tempDir()
    await writeConfig(dir, 'network:\n  egress: bogus\n')

    try {
      await expect(resolveBox({path: dir})).rejects.toThrow('invalid .slopbox/config/local.yaml')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('materializes egress from network.egress (default "off")', async () => {
    const dir = await tempDir()
    await writeConfig(dir, 'network:\n  egress: off\n')

    try {
      const box = await resolveBox({path: dir})
      expect(box.network.egress).toBe('off')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('never writes to the store — resolution is read-only even with no local.yaml', async () => {
    const dir = await tempDir()

    try {
      const box = await resolveBox({path: dir})

      expect(box.config.mode).toBe('dir')
      expect(existsSync(configPath(dir))).toBe(false)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('accepts workdir.read_only and resolves mounts (host + agent)', async () => {
    const dir = await tempDir()
    const dataDir = await tempDir()
    await writeConfig(
      dir,
      `workdir:\n  mode: dir\n  read_only: true\nmounts:\n  - host: ${dataDir}\n    agent: /data\n`
    )

    try {
      const box = await resolveBox({path: dir})

      expect(box.config.mode).toBe('dir')
      expect(box.config.raw.workdir.read_only).toBe(true)
      expect(box.config.read_only).toBe(true) // derived fact surfaced for compose + provisioning
      // The raw config is passed through unchanged; the resolved per-mount record is under box.mounts.
      expect(box.config.raw.mounts).toEqual([{host: dataDir, agent: '/data'}])
      expect(box.mounts).toHaveLength(1)
      expect(box.mounts[0]).toMatchObject({
        agent: '/data',
        host: dataDir,
        scratch: false,
        store_path: mountStorePath(dir, '/data')
      })
    } finally {
      await rm(dir, {recursive: true, force: true})
      await rm(dataDir, {recursive: true, force: true})
    }
  })

  it('accepts a scratch mount (agent only)', async () => {
    const dir = await tempDir()
    await writeConfig(dir, 'mounts:\n  - agent: /notes\n')

    try {
      const box = await resolveBox({path: dir})
      expect(box.config.raw.mounts).toEqual([{agent: '/notes'}])
      expect(box.mounts).toHaveLength(1)
      expect(box.mounts[0]).toMatchObject({
        agent: '/notes',
        host: undefined,
        scratch: true,
        mode: undefined,
        read_only: undefined,
        store_path: mountStorePath(dir, '/notes')
      })
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('rejects a scratch mount that sets a mode', async () => {
    const dir = await tempDir()
    await writeConfig(dir, 'mounts:\n  - agent: /notes\n    mode: dir\n')

    try {
      await expect(resolveBox({path: dir})).rejects.toThrow('scratch mount sets agent only')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('rejects a scratch mount that sets read_only', async () => {
    const dir = await tempDir()
    await writeConfig(dir, 'mounts:\n  - agent: /notes\n    read_only: false\n')

    try {
      await expect(resolveBox({path: dir})).rejects.toThrow('scratch mount sets agent only')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('rejects a mount without an agent path', async () => {
    const dir = await tempDir()
    await writeConfig(dir, 'mounts:\n  - host: ~/data\n')

    try {
      await expect(resolveBox({path: dir})).rejects.toThrow('invalid .slopbox/config/local.yaml')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('rejects a relative mount agent path', async () => {
    const dir = await tempDir()
    await writeConfig(dir, 'mounts:\n  - agent: data\n')

    try {
      await expect(resolveBox({path: dir})).rejects.toThrow('invalid .slopbox/config/local.yaml')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('derives config.read_only from workdir.read_only ?? mode default', async () => {
    const dir = await tempDir()
    await writeConfig(
      dir,
      'workdir:\n  mode: dir\n  read_only: false\n'
    )

    try {
      const box = await resolveBox({path: dir})
      expect(box.config.read_only).toBe(false) // explicit writable beats the dir default (true)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('defaults config.read_only from mode (dir → true)', async () => {
    const dir = await tempDir()
    await writeConfig(dir, 'workdir:\n  mode: dir\n')

    try {
      const box = await resolveBox({path: dir})
      expect(box.config.mode).toBe('dir')
      expect(box.config.read_only).toBe(true)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('rejects an invalid workdir mode', async () => {
    const dir = await tempDir()
    await writeConfig(dir, 'workdir:\n  mode: bogus\n')

    try {
      await expect(resolveBox({path: dir})).rejects.toThrow('invalid .slopbox/config/local.yaml')
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('rejects a mount whose host path does not exist or is not a directory', async () => {
    const dir = await tempDir()
    await writeConfig(dir, `mounts:\n  - host: ${join(dir, 'nope')}\n    agent: /data\n`)

    try {
      await expect(resolveBox({path: dir})).rejects.toThrow(/host path ".*nope" does not exist or is not a directory/)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('resolves mount mode/read_only by auto-detection with default read-onlyness (dir → true)', async () => {
    const dir = await tempDir()
    const dataDir = await tempDir()
    await writeConfig(dir, `mounts:\n  - host: ${dataDir}\n    agent: /data\n`)

    try {
      const box = await resolveBox({path: dir})
      // The mount source has no .git, so it auto-detects dir → read_only true by default.
      expect(box.mounts[0].mode).toBe('dir')
      expect(box.mounts[0].read_only).toBe(true)
    } finally {
      await rm(dir, {recursive: true, force: true})
      await rm(dataDir, {recursive: true, force: true})
    }
  })

  it('auto-detects a repo mount and defaults read_only to false', async () => {
    const dir = await tempDir()
    const dataDir = await tempDir()
    await mkdir(join(dataDir, '.git'))
    await writeConfig(dir, `mounts:\n  - host: ${dataDir}\n    agent: /data\n`)

    try {
      const box = await resolveBox({path: dir})
      expect(box.mounts[0].mode).toBe('repo')
      expect(box.mounts[0].read_only).toBe(false)
    } finally {
      await rm(dir, {recursive: true, force: true})
      await rm(dataDir, {recursive: true, force: true})
    }
  })

  it('honors an explicit mount mode and read_only', async () => {
    const dir = await tempDir()
    const dataDir = await tempDir()
    await writeConfig(dir, `mounts:\n  - host: ${dataDir}\n    agent: /data\n    mode: dir\n    read_only: false\n`)

    try {
      const box = await resolveBox({path: dir})
      expect(box.mounts[0].mode).toBe('dir')
      expect(box.mounts[0].read_only).toBe(false)
      expect(box.mounts[0].mode_declared).toBe(true)
    } finally {
      await rm(dir, {recursive: true, force: true})
      await rm(dataDir, {recursive: true, force: true})
    }
  })

  it('rejects duplicate mount agent paths', async () => {
    const dir = await tempDir()
    const a = await tempDir()
    const b = await tempDir()
    await writeConfig(dir, `mounts:\n  - host: ${a}\n    agent: /data\n  - host: ${b}\n    agent: /data\n`)

    try {
      await expect(resolveBox({path: dir})).rejects.toThrow('duplicate mount agent')
    } finally {
      await rm(dir, {recursive: true, force: true})
      await rm(a, {recursive: true, force: true})
      await rm(b, {recursive: true, force: true})
    }
  })

  it('rejects mounts whose agent targets collide with the workdir agent path', async () => {
    const dir = await tempDir()
    const dataDir = await tempDir()
    // The workdir's derived agent path is /<basename(box)>.
    const basename = dir.split('/').pop()
    await writeConfig(dir, `mounts:\n  - host: ${dataDir}\n    agent: /${basename}\n`)

    try {
      await expect(resolveBox({path: dir})).rejects.toThrow(/duplicate mount agent.*not collide with the workdir/)
    } finally {
      await rm(dir, {recursive: true, force: true})
      await rm(dataDir, {recursive: true, force: true})
    }
  })

  it('rejects mounts whose store-dir names collide (same basename(agent))', async () => {
    const dir = await tempDir()
    const a = await tempDir()
    const b = await tempDir()
    await writeConfig(dir, `mounts:\n  - host: ${a}\n    agent: /a/data\n  - host: ${b}\n    agent: /b/data\n`)

    try {
      await expect(resolveBox({path: dir})).rejects.toThrow(/store-dir names.*must be unique/)
    } finally {
      await rm(dir, {recursive: true, force: true})
      await rm(a, {recursive: true, force: true})
      await rm(b, {recursive: true, force: true})
    }
  })
})
