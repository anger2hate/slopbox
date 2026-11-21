import {afterEach, beforeEach, describe, expect, it} from 'vitest'

import {agentVolumes, assertStoreRoot, volumesOverride} from '#runner/lib/compose.js'
import {storeRoot} from '#runner/resolvers/host.js'

// The store root the fixtures reference: every bind source below must start with it, or the
// store-mediation invariant assertion in agentVolumes throws.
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
    state_path: '/store/projects/data-abc12345',
    mount: '/store/projects/data-abc12345/workdir',
    workdir_path: '/store/projects/data-abc12345/workdir',
    compose_volumes_file: '/store/projects/data-abc12345/compose.volumes.yaml',
    store_root: '/store'
  },
  agent: {workdir: '/data'},
  // No declared extra mounts — the default of one workdir bind.
  mounts: []
}

describe('agentVolumes', () => {
  it('lists the five agent mounts in compose short syntax', () => {
    expect(agentVolumes(dirBox)).toEqual([
      '/store/projects/data-abc12345/.dsh:/root/.dsh',
      '/store/projects/data-abc12345/ca/ca.crt:/slopbox-ca.crt:ro',
      '/store/projects/data-abc12345/workdir:/data:ro',
      '/store/projects/data-abc12345/fakes:/slopbox-fakes:ro',
      '/store/projects/data-abc12345/agent.config.yaml:/slopbox-agent-config.yaml:ro'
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
    expect(volumes.slice(5)).toEqual([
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

describe('volumesOverride', () => {
  it('renders a valid override document with the agent volumes array', () => {
    expect(volumesOverride(dirBox)).toEqual({services: {agent: {volumes: agentVolumes(dirBox)}}})
  })
})
