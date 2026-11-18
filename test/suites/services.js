import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {beforeEach, afterEach, describe, expect, it} from 'vitest'
import {stringify} from 'yaml'

import {resolveApiProxy} from '#runner/resolvers/guard.js'
import {configPath} from '#runner/resolvers/layout.js'

// Point the canonical store at a temp dir so config reads never touch the real $HOME.
let store
beforeEach(async () => {
  store = await mkdtemp(join(tmpdir(), 'slopbox-services-store-'))
  process.env.SLOPBOX_STORE = store
})
afterEach(async () => {
  delete process.env.SLOPBOX_STORE
  await rm(store, {recursive: true, force: true})
})

async function tempDir() {
  return await mkdtemp(join(tmpdir(), 'slopbox-services-'))
}

async function writeConfig(box, config) {
  await mkdir(join(configPath(box), '..'), {recursive: true})
  await writeFile(configPath(box), stringify(config))
}

// Writes the example deepinfra service — lifted to top-level `secrets:` and paired to `guard.api_proxy` by matching key — plus its credential file into a temp box.
async function writeExample(box) {
  await writeConfig(box, {
    secrets: {
      deepinfra: {
        secret_transform: 'default',
        host: {type: 'yaml', path: join(box, '.credentials'), name: 'refs.DEEPINFRA_API_KEY'},
        agent: {type: 'yaml', path: join(box, '.dsh', '.credentials.yaml'), name: 'refs.DEEPINFRA_API_KEY'}
      }
    },
    guard: {
      api_proxy: {
        deepinfra: {
          endpoint: 'https://api.deepinfra.com',
          auth: 'header'
        }
      }
    }
  })
  await writeFile(join(box, '.credentials.yaml'), 'version: 1\nrefs:\n  DEEPINFRA_API_KEY: real-deepinfra-key\n')
}

describe('resolveApiProxy', () => {
  it('resolves the example deepinfra service, pairing guard.api_proxy with secrets: by key', async () => {
    const box = await tempDir()
    try {
      await writeExample(box)

      const services = await resolveApiProxy(box)

      expect(services).toHaveLength(1)
      expect(services[0]).toEqual({
        name: 'deepinfra',
        endpoint: 'https://api.deepinfra.com',
        hostname: 'api.deepinfra.com',
        auth: 'header',
        apiKeyEnv: 'DEEPINFRA_API_KEY',
        proxySecret: null,
        key: 'real-deepinfra-key',
        secretTransform: 'default',
        host: {type: 'yaml', path: join(box, '.credentials'), name: 'refs.DEEPINFRA_API_KEY'},
        agent: {type: 'yaml', path: join(box, '.dsh', '.credentials.yaml'), name: 'refs.DEEPINFRA_API_KEY'}
      })
    } finally {
      await rm(box, {recursive: true, force: true})
    }
  })

  it('returns [] when config.yml has no api_proxy table', async () => {
    const box = await tempDir()
    try {
      await mkdir(join(configPath(box), '..'), {recursive: true})
      await writeFile(configPath(box), 'mode: dir\n')
      expect(await resolveApiProxy(box)).toEqual([])
    } finally {
      await rm(box, {recursive: true, force: true})
    }
  })

  it('skips a service with no parseable endpoint host', async () => {
    const box = await tempDir()
    try {
      await writeConfig(box, {
        secrets: {
          broken: {host: {path: join(box, '.credentials'), name: 'refs.X'}}
        },
        guard: {api_proxy: {broken: {endpoint: 'not-a-url'}}}
      })
      expect(await resolveApiProxy(box)).toEqual([])
    } finally {
      await rm(box, {recursive: true, force: true})
    }
  })

  it('leaves key null when the credential file is missing', async () => {
    const box = await tempDir()
    try {
      await writeConfig(box, {
        secrets: {
          deepinfra: {
            host: {path: join(box, '.credentials'), name: 'refs.DEEPINFRA_API_KEY'}
          }
        },
        guard: {api_proxy: {deepinfra: {endpoint: 'https://api.deepinfra.com'}}}
      })
      const [service] = await resolveApiProxy(box)
      expect(service.key).toBeNull()
      expect(service.hostname).toBe('api.deepinfra.com')
    } finally {
      await rm(box, {recursive: true, force: true})
    }
  })

  it('leaves key null (no swap) when an api_proxy key has no matching secrets: entry', async () => {
    const box = await tempDir()
    try {
      await writeConfig(box, {
        guard: {api_proxy: {deepinfra: {endpoint: 'https://api.deepinfra.com'}}}
      })
      const [service] = await resolveApiProxy(box)
      expect(service).toBeTruthy()
      expect(service.key).toBeNull()
      expect(service.host).toEqual({})
      expect(service.agent).toEqual({})
      expect(service.apiKeyEnv).toBeNull()
    } finally {
      await rm(box, {recursive: true, force: true})
    }
  })

  it('resolves a manual literal fake from agent.proxy_secret (non-random value case)', async () => {
    const box = await tempDir()
    try {
      await writeConfig(box, {
        secrets: {
          deepinfra: {
            host: {path: join(box, '.credentials'), name: 'refs.DEEPINFRA_API_KEY'},
            agent: {name: 'refs.DEEPINFRA_API_KEY', proxy_secret: 'literal-fake'}
          }
        },
        guard: {api_proxy: {deepinfra: {endpoint: 'https://api.deepinfra.com'}}}
      })
      await writeFile(join(box, '.credentials.yaml'), 'version: 1\nrefs:\n  DEEPINFRA_API_KEY: real-deepinfra-key\n')
      const [service] = await resolveApiProxy(box)
      expect(service.proxySecret).toBe('literal-fake')
      expect(service.key).toBe('real-deepinfra-key')
    } finally {
      await rm(box, {recursive: true, force: true})
    }
  })

  it('resolves a real key from a .json host file', async () => {
    const box = await tempDir()
    try {
      await writeConfig(box, {
        secrets: {
          deepinfra: {
            host: {type: 'json', path: join(box, '.credentials'), name: 'refs.DEEPINFRA_API_KEY'}
          }
        },
        guard: {api_proxy: {deepinfra: {endpoint: 'https://api.deepinfra.com'}}}
      })
      // No extension: resolveCredential probes .json sibling; `type: json` disambiguates.
      await writeFile(join(box, '.credentials.json'), JSON.stringify({refs: {DEEPINFRA_API_KEY: 'real-json-key'}}))
      const [service] = await resolveApiProxy(box)
      expect(service.key).toBe('real-json-key')
    } finally {
      await rm(box, {recursive: true, force: true})
    }
  })

  it('resolves a real key from a .env host file (flat name, no dotted path)', async () => {
    const box = await tempDir()
    try {
      await writeConfig(box, {
        secrets: {
          deepinfra: {
            host: {type: 'env', path: join(box, '.env'), name: 'DEEPINFRA_API_KEY'}
          }
        },
        guard: {api_proxy: {deepinfra: {endpoint: 'https://api.deepinfra.com'}}}
      })
      await writeFile(join(box, '.env'), '# comment\nDEEPINFRA_API_KEY=real-env-key\nOTHER=unrelated\n')
      const [service] = await resolveApiProxy(box)
      expect(service.key).toBe('real-env-key')
    } finally {
      await rm(box, {recursive: true, force: true})
    }
  })

  it('resolves a relative host.path against the box root (not $HOME)', async () => {
    const box = await tempDir()
    try {
      await writeConfig(box, {
        secrets: {
          slack: {
            host: {type: 'env', path: './env', name: 'SLACK_API_KEY'}
          }
        },
        guard: {api_proxy: {slack: {endpoint: 'https://slack.com'}}}
      })
      await writeFile(join(box, 'env'), 'SLACK_API_KEY=real-slack-key\n')
      const [service] = await resolveApiProxy(box)
      expect(service.hostname).toBe('slack.com')
      expect(service.key).toBe('real-slack-key')
    } finally {
      await rm(box, {recursive: true, force: true})
    }
  })

  it('retrieves from yaml while the agent fake targets a .env file (host/agent types differ)', async () => {
    const box = await tempDir()
    try {
      await writeConfig(box, {
        secrets: {
          deepinfra: {
            host: {type: 'yaml', path: join(box, '.credentials'), name: 'refs.DEEPINFRA_API_KEY'},
            agent: {type: 'env', path: join(box, '.dsh', '.env'), name: 'DEEPINFRA_API_KEY'}
          }
        },
        guard: {api_proxy: {deepinfra: {endpoint: 'https://api.deepinfra.com'}}}
      })
      await writeFile(join(box, '.credentials.yaml'), 'version: 1\nrefs:\n  DEEPINFRA_API_KEY: real-deepinfra-key\n')
      const [service] = await resolveApiProxy(box)
      expect(service.key).toBe('real-deepinfra-key')
      expect(service.host.type).toBe('yaml')
      expect(service.agent.type).toBe('env')
    } finally {
      await rm(box, {recursive: true, force: true})
    }
  })
})
