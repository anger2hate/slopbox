import {existsSync} from 'node:fs'
import {mkdtemp, mkdir, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {beforeEach, afterEach, describe, expect, it} from 'vitest'

import {parse} from 'yaml'

import {
  configPath,
  resolvedBoxPath,
  storeDir,
  volumesFile
} from '#runner/resolvers/host.js'
import {agentManifestPath, writeAgentManifest} from '#runner/agent/credentials.js'
import {writeVolumesOverride, volumesOverride} from '#runner/lib/compose.js'
import {writeResolvedBox} from '#runner/lib/diagnostics.js'

// Point the canonical store at a temp dir so no test touches the real $HOME.
let store
beforeEach(async () => {
  store = await mkdtemp(join(tmpdir(), 'slopbox-layout-store-'))
  process.env.SLOPBOX_STORE = store
})
afterEach(async () => {
  delete process.env.SLOPBOX_STORE
  await rm(store, {recursive: true, force: true})
})

function boxFor() {
  return mkdtemp(join(tmpdir(), 'slopbox-layout-box-'))
}

describe('store artifact path map', () => {
  it('places every renamed artifact at its target path', async () => {
    const dir = await boxFor()
    const storePath = join(store, 'projects', 'demo-abc12345')
    const box = {host: {store_path: storePath}}
    try {
      // Human local overlay: config/local.yaml (was .slopbox/config.yaml).
      expect(configPath(dir)).toBe(join(storeDir(dir), 'config', 'local.yaml'))
      // Generated Compose override: docker/compose.volumes.yaml.
      expect(volumesFile(dir)).toBe(join(storeDir(dir), 'docker', 'compose.volumes.yaml'))
      // Generated agent contract: agent/manifest.json.
      expect(agentManifestPath(box)).toBe(join(storePath, 'agent', 'manifest.json'))
      // Generated diagnostic snapshot: debug/resolved-box.json.
      expect(resolvedBoxPath(box)).toBe(join(storePath, 'debug', 'resolved-box.json'))
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('derives the debug + manifest paths from store_path (never cwd)', async () => {
    const dir = await boxFor()
    const storePath = join(store, 'projects', 'elsewhere-11111111')
    const box = {host: {store_path: storePath}}
    try {
      // The box "path" (cwd) can differ from the store; the artifact must anchor on store_path.
      expect(agentManifestPath(box)).toBe(join(storePath, 'agent', 'manifest.json'))
      expect(resolvedBoxPath(box)).toBe(join(storePath, 'debug', 'resolved-box.json'))
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})

describe('fresh-store directory creation', () => {
  it('writeAgentManifest creates the agent/ parent dir and writes JSON', async () => {
    const dir = await boxFor()
    const storePath = join(dir, '.slopbox')
    const box = {host: {store_path: storePath}}
    try {
      const manifest = await writeAgentManifest(box, [], new Map())
      expect(manifest).toEqual({secrets: {}})

      const path = agentManifestPath(box)
      expect(existsSync(path)).toBe(true)
      // Parses specifically as JSON (not merely as a YAML subset).
      expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(manifest)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('writeVolumesOverride creates the docker/ parent dir and writes YAML', async () => {
    const dir = await boxFor()
    const box = {
      host: {
        store_path: storeDir(dir),
        store_root_path: storeDir(dir),
        workdir_path: join(storeDir(dir), 'workdir'),
        compose_volumes_path: volumesFile(dir)
      },
      config: {read_only: true},
      agent: {workdir: '/data'},
      mounts: []
    }
    try {
      // Give the workdir/mount sources + CA so the bind list resolves under the store root.
      await mkdir(join(storeDir(dir), 'workdir'), {recursive: true})
      await writeVolumesOverride(box)

      const path = volumesFile(dir)
      expect(existsSync(path)).toBe(true)
      // The override remains a YAML Compose document.
      const doc = parse(await readFile(path, 'utf8'))
      expect(doc.services.agent.volumes).toEqual(volumesOverride(box).services.agent.volumes)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })

  it('writeResolvedBox creates debug/, redacts credentials, and leaves box facts unchanged', async () => {
    const dir = await boxFor()
    const storePath = join(store, 'projects', 'diagnostic-abc12345')
    const path = join(storePath, 'debug', 'resolved-box.json')
    const box = {
      host: {store_path: storePath, resolved_box_path: path},
      network: {egress: 'off', allowlist: [{host: 'registry.example', ports: [443]}]},
      api_proxy: [{name: 'example', key: 'real-key', fake: 'fake-key'}]
    }
    const original = JSON.stringify(box)

    try {
      await writeResolvedBox(box)

      const snapshot = JSON.parse(await readFile(path, 'utf8'))
      expect(snapshot.host.store_path).toBe(storePath)
      expect(snapshot.api_proxy).toEqual([{name: 'example', key: '<REDACTED>', fake: '<REDACTED>'}])
      expect(snapshot.network.allowlist).toEqual([{host: 'registry.example', ports: [443]}])
      expect(snapshot).not.toHaveProperty(['api_proxy', 0, 'key'], 'real-key')
      expect(JSON.stringify(box)).toBe(original)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})
