import {afterEach, beforeEach, describe, expect, it} from 'vitest'

import {agentVolumes, assertStoreRoot, upOptions, volumesOverride} from '#runner/lib/compose.js'
import {storeRoot} from '#runner/resolvers/host.js'

// Every bind source below must start with this store root or agentVolumes' invariant throws.
let storeRootNow
beforeEach(() => {
  process.env.SLOPBOX_STORE = '/store'
  storeRootNow = storeRoot()
})
afterEach(() => {
  delete process.env.SLOPBOX_STORE
})

const dirBox = {
  config: {mode: 'dir', read_only: true, raw: null},
  host: {
    store_path: '/store/projects/data-abc12345',
    mount: '/store/projects/data-abc12345/workdir',
    workdir_path: '/store/projects/data-abc12345/workdir',
    compose_volumes_path: '/store/projects/data-abc12345/docker/compose.volumes.yaml',
    store_root_path: '/store'
  },
  agent: {workdir: '/data', dind: false},
  // No declared extra mounts — the default of one workdir bind.
  mounts: []
}

describe('agentVolumes', () => {
  it('lists the four base agent mounts in compose short syntax', () => {
    expect(agentVolumes(dirBox)).toEqual([
      '/store/projects/data-abc12345/.dsh:/root/.slopbox/dsh/default',
      '/store/projects/data-abc12345/ca/ca.crt:/root/.slopbox/ca/ca.crt:ro',
      '/store/projects/data-abc12345/workdir:/data:ro',
      '/store/projects/data-abc12345/agent/manifest.json:/root/.slopbox/agent/manifest.json:ro'
    ])
  })

  it('drops the :ro suffix in repo mode (the workdir is writable)', () => {
    const repoBox = {...dirBox, config: {mode: 'repo', read_only: false, raw: null}}
    expect(agentVolumes(repoBox)[2]).toBe('/store/projects/data-abc12345/workdir:/data')
  })

  it('honors workdir.read_only: false in dir mode (writable workdir, no :ro)', () => {
    const writableDirBox = {...dirBox, config: {mode: 'dir', read_only: false, raw: {workdir: {read_only: false}}}}
    expect(agentVolumes(writableDirBox)[2]).toBe('/store/projects/data-abc12345/workdir:/data')
  })

  it('honors workdir.read_only: true in repo mode (read-only workdir, :ro)', () => {
    const readOnlyRepoBox = {...dirBox, config: {mode: 'repo', read_only: true, raw: {workdir: {read_only: true}}}}
    expect(agentVolumes(readOnlyRepoBox)[2]).toBe('/store/projects/data-abc12345/workdir:/data:ro')
  })

  it('appends one bind per declared extra mount (store path → agent target, per-mount read-only)', () => {
    const withMounts = {
      ...dirBox,
      mounts: [
        {agent: '/data', host: '/store/projects/data-abc12345/mounts/data', store_path: '/store/projects/data-abc12345/mounts/data', mode: 'dir', read_only: true, scratch: false},
        {agent: '/scratch', store_path: '/store/projects/data-abc12345/mounts/scratch', scratch: true},
        {agent: '/writable', host: '/store/projects/data-abc12345/mounts/writable', store_path: '/store/projects/data-abc12345/mounts/writable', mode: 'dir', read_only: false, scratch: false}
      ]
    }

    const volumes = agentVolumes(withMounts)
    expect(volumes.slice(4)).toEqual([
      '/store/projects/data-abc12345/mounts/data:/data:ro', // dir, read-only → :ro
      '/store/projects/data-abc12345/mounts/scratch:/scratch', // scratch → no :ro
      '/store/projects/data-abc12345/mounts/writable:/writable' // writable → no :ro
    ])
  })
})

describe('assertStoreRoot', () => {
  it('accepts binds whose sources live under the store root', () => {
    expect(() => assertStoreRoot([
      `${storeRootNow}/projects/box-abc12345/workdir:/data`,
      `${storeRootNow}/projects/box-abc12345/mounts/notes:/notes:ro`
    ], storeRootNow)).not.toThrow()
  })

  it('rejects a bind whose source escapes the store root', () => {
    expect(() => assertStoreRoot([
      `${storeRootNow}/projects/box-abc12345/workdir:/data`,
      '/etc/passwd:/leak:ro'
    ], storeRootNow)).toThrow(/outside the store root/)
  })
})

describe('upOptions', () => {
  it('assembles compose files, project, and the full runtime environment', () => {
    const box = {
      ...dirBox,
      host: {
        ...dirBox.host,
        path: '/work/data',
        project: 'slopbox_data-abc12345',
        compose_path: '/src/docker/compose.yaml'
      },
      network: {
        subnet: '10.200.0.0/24',
        guard_ip: '10.200.0.2',
        agent_ip: '10.200.0.3',
        egress: 'on',
        allowlist: [{host: 'registry.example', ports: [443]}]
      },
      ui_relay: {host_port: 42_000}
    }

    const opts = upOptions(box, {secretsBlob: 'encrypted-blob', secretsKey: 'secret-key'})

    expect(opts.files).toEqual(['/src/docker/compose.yaml', dirBox.host.compose_volumes_path])
    expect(opts.project).toBe('slopbox_data-abc12345')
    expect(opts.env).toMatchObject({
      SLOPBOX_PATH: '/work/data',
      SLOPBOX_STORE_DIR: dirBox.host.store_path,
      SLOPBOX_MODE: 'dir',
      SLOPBOX_WORKDIR: '/data',
      SLOPBOX_SUBNET: '10.200.0.0/24',
      SLOPBOX_GUARD_IP: '10.200.0.2',
      SLOPBOX_AGENT_IP: '10.200.0.3',
      SLOPBOX_UI_PORT: '42000',
      SLOPBOX_EGRESS: 'on',
      SLOPBOX_ALLOWLIST: '[{"host":"registry.example","ports":[443]}]',
      SLOPBOX_AGENT_DIND: 'false',
      SLOPBOX_SECRETS_KEY: 'secret-key',
      SLOPBOX_SECRETS_ENCRYPTED: 'encrypted-blob'
    })
  })

  it('flags the agent privileged/dind when agent.dind is true', () => {
    const box = {
      ...dirBox,
      network: {subnet: '10.200.0.0/24', guard_ip: '10.200.0.2', agent_ip: '10.200.0.3', egress: 'on'},
      ui_relay: {host_port: 42_000},
      agent: {workdir: '/data', dind: true}
    }
    const opts = upOptions(box, {secretsBlob: 'encrypted-blob', secretsKey: 'secret-key'})
    expect(opts.env).toMatchObject({SLOPBOX_AGENT_DIND: 'true'})
  })
})

describe('volumesOverride', () => {
  it('renders a valid override document with the agent volumes array', () => {
    expect(volumesOverride(dirBox)).toEqual({services: {agent: {volumes: agentVolumes(dirBox)}}})
  })
})
