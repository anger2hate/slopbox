import {describe, expect, it} from 'vitest'

import {agentVolumes, volumesOverride} from '#runner/lib/compose.js'

const dirBox = {
  config: {mode: 'dir', read_only: true, raw: null},
  host: {
    state_dir: '/store/projects/data-abc12345',
    mount: '/store/projects/data-abc12345/workdir',
    workdir_path: '/store/projects/data-abc12345/workdir',
    compose_volumes_file: '/store/projects/data-abc12345/compose.volumes.yaml'
  },
  agent: {workdir: '/data'}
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
})

describe('volumesOverride', () => {
  it('renders a valid override document with the agent volumes array', () => {
    expect(volumesOverride(dirBox)).toEqual({services: {agent: {volumes: agentVolumes(dirBox)}}})
  })
})
