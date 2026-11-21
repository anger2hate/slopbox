import {describe, expect, it} from 'vitest'

import {agentVolumes, volumesOverride} from '#runner/lib/compose.js'

const dirBox = {
  config: {mode: 'dir'},
  host: {
    state_dir: '/store/projects/data-abc12345',
    mount: '/store/projects/data-abc12345/clone',
    workspace_path: '/store/projects/data-abc12345/workspace',
    compose_volumes_file: '/store/projects/data-abc12345/compose.volumes.yaml'
  },
  agent: {workdir: '/data'}
}

describe('agentVolumes', () => {
  it('lists the six agent mounts in compose short syntax', () => {
    expect(agentVolumes(dirBox)).toEqual([
      '/store/projects/data-abc12345/.dsh:/root/.dsh',
      '/store/projects/data-abc12345/ca/ca.crt:/slopbox-ca.crt:ro',
      '/store/projects/data-abc12345/clone:/data:ro',
      '/store/projects/data-abc12345/workspace:/workspace',
      '/store/projects/data-abc12345/fakes:/slopbox-fakes:ro',
      '/store/projects/data-abc12345/agent.config.yaml:/slopbox-agent-config.yaml:ro'
    ])
  })

  it('drops the :ro suffix in repo mode (the clone is writable)', () => {
    const repoBox = {...dirBox, config: {mode: 'repo'}}
    expect(agentVolumes(repoBox)[2]).toBe('/store/projects/data-abc12345/clone:/data')
  })
})

describe('volumesOverride', () => {
  it('renders a valid override document with the agent volumes array', () => {
    expect(volumesOverride(dirBox)).toEqual({services: {agent: {volumes: agentVolumes(dirBox)}}})
  })
})
